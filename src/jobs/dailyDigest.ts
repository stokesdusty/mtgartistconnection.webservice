import ArtistChange from '../models/ArtistChange';
import User from '../models/User';
import { sendEmail } from '../services/emailService';
import { generateDigestEmail } from '../templates/digestEmail';

interface DigestRecipient {
  _id: { toString(): string };
  email: string;
  followedArtists?: string[];
  emailPreferences?: { artistUpdates?: boolean; allArtistUpdates?: boolean };
}

export interface UserDigest {
  email: string;
  allArtists: boolean;
  artistChanges: { artistName: string; changes: any[] }[];
}

/**
 * Picks the artists each user's digest covers. Users with allArtistUpdates get
 * every changed artist (followed ones first); everyone else gets the changed
 * artists they follow, and only if artistUpdates is on.
 */
export const buildUserDigests = (
  users: DigestRecipient[],
  changesByArtist: Record<string, any[]>,
): Map<string, UserDigest> => {
  const digests = new Map<string, UserDigest>();
  const changedArtists = Object.keys(changesByArtist).sort((a, b) => a.localeCompare(b));

  for (const user of users) {
    const followedWithChanges = (user.followedArtists ?? []).filter(name => changesByArtist[name]);
    const allArtists = !!user.emailPreferences?.allArtistUpdates;

    let artistNames: string[];
    if (allArtists) {
      const followed = new Set(followedWithChanges);
      artistNames = [...followedWithChanges, ...changedArtists.filter(name => !followed.has(name))];
    } else if (user.emailPreferences?.artistUpdates) {
      artistNames = followedWithChanges;
    } else {
      artistNames = [];
    }

    if (artistNames.length > 0) {
      digests.set(user._id.toString(), {
        email: user.email,
        allArtists,
        artistChanges: artistNames.map(artistName => ({ artistName, changes: changesByArtist[artistName] })),
      });
    }
  }

  return digests;
};

export const runDailyDigest = async (): Promise<void> => {
  console.log('Starting daily digest job...');

  try {
    // 1. Get unprocessed changes (new_artist changes are handled by the new artist digest)
    const changes = await ArtistChange.find({ processed: false, changeType: { $ne: 'new_artist' } });

    if (changes.length === 0) {
      console.log('No unprocessed changes found');
      return;
    }

    console.log(`Found ${changes.length} unprocessed changes`);

    // 2. Group by artist
    const changesByArtist = changes.reduce((acc, change) => {
      if (!acc[change.artistName]) {
        acc[change.artistName] = [];
      }
      acc[change.artistName].push(change);
      return acc;
    }, {} as Record<string, any[]>);

    console.log(`Changes grouped for ${Object.keys(changesByArtist).length} artists`);

    // 3. Build user digest map
    const artistsWithChanges = Object.keys(changesByArtist);

    // Single query: followers of any changed artist, plus everyone who wants every artist
    const recipients = await User.find({
      $or: [
        { followedArtists: { $in: artistsWithChanges }, 'emailPreferences.artistUpdates': true },
        { 'emailPreferences.allArtistUpdates': true },
      ],
    });
    console.log(`Found ${recipients.length} users to consider for the artist digest`);

    const userDigests = buildUserDigests(recipients, changesByArtist);

    console.log(`Preparing to send emails to ${userDigests.size} users`);

    // 4. Send emails
    let emailsSent = 0;
    let emailsFailed = 0;

    for (const [userId, digest] of userDigests) {
      try {
        const html = generateDigestEmail(digest.artistChanges, { allArtists: digest.allArtists });
        const today = new Date().toLocaleDateString('en-US', {
          month: 'long',
          day: 'numeric',
          year: 'numeric'
        });
        await sendEmail(
          digest.email,
          `Your Daily MTG Artist Updates - ${today}`,
          html
        );
        emailsSent++;
        console.log(`Email sent to user ${userId}`);
      } catch (error) {
        console.error(`Failed to send digest to user ${userId}:`, error);
        emailsFailed++;
      }
    }

    // 5. Mark as processed
    const updateResult = await ArtistChange.updateMany(
      { processed: false, changeType: { $ne: 'new_artist' } },
      {
        $set: {
          processed: true,
          processedAt: new Date()
        }
      }
    );

    console.log(`Daily digest complete:`);
    console.log(`- Emails sent: ${emailsSent}`);
    console.log(`- Emails failed: ${emailsFailed}`);
    console.log(`- Changes processed: ${updateResult.modifiedCount}`);

  } catch (error) {
    console.error('Error running daily digest:', error);
    throw error;
  }
};
