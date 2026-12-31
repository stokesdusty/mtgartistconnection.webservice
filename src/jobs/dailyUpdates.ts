import ArtistChange from '../models/ArtistChange';
import EventChange from '../models/EventChange';
import MapArtistToEvent from '../models/MapArtistToEvent';
import User from '../models/User';
import { sendEmail } from '../services/emailService';
import { recordActivity } from '../services/activityLog';
import { unsubscribeUrl } from '../services/unsubscribe';
import { describeNotifications, markEmailed, notificationsToEmail } from '../services/notifications';
import { ArtistUpdate, EventUpdate, generateUpdatesEmail, updatesSubject } from '../templates/updatesEmail';

// The daily updates email: one per person, with a section for each kind of update they've
// turned on in Settings (likes and comments on their collection, artist changes, signing
// events in states they monitor, new artists). Replaces the three separate digests.
//
// Each person's email is sent on its own, so one failure (a bounce, a rate limit) is logged
// and skipped. Afterwards only the changes this run loaded are marked sent: anything recorded
// while it was sending goes out tomorrow.

interface Recipient {
    _id: { toString(): string };
    email: string;
    username?: string | null;
    followedArtists?: string[];
    monitoredStates?: string[];
    emailPreferences?: { artistUpdates?: boolean; allArtistUpdates?: boolean; localSigningEvents?: boolean; newArtistNotifications?: boolean; collectionActivity?: boolean };
}

export interface UserDigest {
    email: string;
    allArtists: boolean;
    artistChanges: ArtistUpdate[];
}

/**
 * Picks the artists each user's section covers. Users with allArtistUpdates get every changed
 * artist (followed ones first); everyone else gets the changed artists they follow, and only
 * if artistUpdates is on.
 */
export const buildUserDigests = (
    users: Recipient[],
    changesByArtist: Record<string, any[]>,
): Map<string, UserDigest> => {
    const digests = new Map<string, UserDigest>();
    const changedArtists = Object.keys(changesByArtist).sort((a, b) => a.localeCompare(b));

    for (const user of users) {
        const followedWithChanges = (user.followedArtists ?? []).filter((name) => changesByArtist[name]);
        const allArtists = !!user.emailPreferences?.allArtistUpdates;

        let artistNames: string[];
        if (allArtists) {
            const followed = new Set(followedWithChanges);
            artistNames = [...followedWithChanges, ...changedArtists.filter((name) => !followed.has(name))];
        } else if (user.emailPreferences?.artistUpdates) {
            artistNames = followedWithChanges;
        } else {
            artistNames = [];
        }

        if (artistNames.length > 0) {
            digests.set(user._id.toString(), {
                email: user.email,
                allArtists,
                artistChanges: artistNames.map((artistName) => ({ artistName, changes: changesByArtist[artistName] })),
            });
        }
    }

    return digests;
};

/** One entry per event (several changes to one event combine), grouped by state, soonest first. */
export async function buildEventsByState(eventChanges: any[]): Promise<Record<string, EventUpdate[]>> {
    const withState = eventChanges.filter((c) => c.state);
    const mappings = await MapArtistToEvent.find({ eventId: { $in: withState.map((c) => c.eventId) } }).lean();
    const artistsByEvent: Record<string, string[]> = {};
    for (const m of mappings) (artistsByEvent[m.eventId] ??= []).push(m.artistName);

    const byEvent: Record<string, any[]> = {};
    for (const c of withState) (byEvent[c.eventId] ??= []).push(c);

    const byState: Record<string, EventUpdate[]> = {};
    for (const [eventId, changes] of Object.entries(byEvent)) {
        const first = changes[0];
        const isNew = changes.some((c) => (c.changeType || 'new_event') === 'new_event');
        (byState[first.state] ??= []).push({
            eventName: first.eventName,
            city: first.city,
            state: first.state,
            startDate: first.startDate,
            endDate: first.endDate,
            url: first.url,
            artists: artistsByEvent[eventId] ?? [],
            changeType: isNew ? 'new_event' : 'artist_added',
            artistsAdded: changes.filter((c) => c.changeType === 'artist_added').map((c) => c.artistName).filter(Boolean),
        });
    }
    for (const list of Object.values(byState)) list.sort((a, b) => new Date(a.startDate).getTime() - new Date(b.startDate).getTime());
    return byState;
}

export const runDailyUpdates = async (): Promise<void> => {
    // Notifications are stamped with this, so activity during the run is in tomorrow's email.
    const startedAt = new Date();
    const [artistChanges, newArtistChanges, eventChanges, activityByOwner] = await Promise.all([
        ArtistChange.find({ processed: false, changeType: { $ne: 'new_artist' } }).lean(),
        ArtistChange.find({ processed: false, changeType: 'new_artist' }).lean(),
        EventChange.find({ processed: false }).lean(),
        notificationsToEmail(),
    ]);
    if (!artistChanges.length && !newArtistChanges.length && !eventChanges.length && !activityByOwner.size) {
        console.log('Daily updates: nothing new.');
        return;
    }

    const changesByArtist: Record<string, any[]> = {};
    for (const c of artistChanges) (changesByArtist[c.artistName] ??= []).push(c);
    const newArtists = [...new Set(newArtistChanges.map((c) => c.artistName))].sort((a, b) => a.localeCompare(b));
    const eventsByState = await buildEventsByState(eventChanges);
    const states = Object.keys(eventsByState);

    const who: Record<string, unknown>[] = [];
    if (artistChanges.length) {
        who.push({ followedArtists: { $in: Object.keys(changesByArtist) }, 'emailPreferences.artistUpdates': true });
        who.push({ 'emailPreferences.allArtistUpdates': true });
    }
    if (states.length) who.push({ monitoredStates: { $in: states }, 'emailPreferences.localSigningEvents': true });
    if (newArtists.length) who.push({ 'emailPreferences.newArtistNotifications': true });
    if (activityByOwner.size) who.push({ _id: { $in: [...activityByOwner.keys()] }, 'emailPreferences.collectionActivity': true });

    const recipients: Recipient[] = who.length
        ? await User.find({ $or: who }).select('email username followedArtists monitoredStates emailPreferences').lean<Recipient[]>()
        : [];
    const artistDigests = buildUserDigests(recipients, changesByArtist);

    let sent = 0;
    let failed = 0;
    for (const user of recipients) {
        const id = user._id.toString();
        const artists = artistDigests.get(id);
        const events = user.emailPreferences?.localSigningEvents
            ? (user.monitoredStates ?? []).flatMap((s) => eventsByState[s] ?? [])
            : [];
        const theirNewArtists = user.emailPreferences?.newArtistNotifications ? newArtists : [];
        const notifications = user.emailPreferences?.collectionActivity ? activityByOwner.get(id) ?? [] : [];
        if (!artists && !events.length && !theirNewArtists.length && !notifications.length) continue;

        const all = unsubscribeUrl('all_updates', id);
        const input = {
            activity: notifications.length ? { items: await describeNotifications(notifications), username: user.username ?? null } : null,
            artists: artists ? { allArtists: artists.allArtists, list: artists.artistChanges } : null,
            events,
            newArtists: theirNewArtists,
            unsubscribe: {
                all,
                activity: unsubscribeUrl('collection_activity', id),
                artists: unsubscribeUrl('artist_updates', id),
                events: unsubscribeUrl('local_events', id),
                newArtists: unsubscribeUrl('new_artists', id),
            },
        };
        try {
            await sendEmail(user.email, updatesSubject(input), generateUpdatesEmail(input), { unsubscribeUrl: all });
            sent++;
            // Only once it's gone out; a failed send tries again tomorrow.
            if (notifications.length) await markEmailed(notifications.map((n) => n._id), startedAt);
            // Which sections people get, for the analytics page (counts only).
            const sections = [
                input.activity && 'activity', input.artists && 'artists', events.length && 'events', theirNewArtists.length && 'new_artists',
            ].filter((s): s is string => typeof s === 'string');
            await recordActivity('daily_email_sent');
            for (const s of sections) await recordActivity('daily_email_section', s);
        } catch (error) {
            failed++;
            console.error(`Daily updates email failed for user ${id}:`, error);
        }
    }

    const now = new Date();
    await Promise.all([
        ArtistChange.updateMany({ _id: { $in: [...artistChanges, ...newArtistChanges].map((c) => c._id) } }, { $set: { processed: true, processedAt: now } }),
        EventChange.updateMany({ _id: { $in: eventChanges.map((c) => c._id) } }, { $set: { processed: true, processedAt: now } }),
    ]);
    console.log(`Daily updates: ${sent} sent, ${failed} failed; ${artistChanges.length} artist, ${newArtistChanges.length} new artist and ${eventChanges.length} event changes covered.`);
};
