import { buildUserDigests } from './dailyUpdates';

const changesByArtist = {
  'Rebecca Guay': [{ changeType: 'update', fieldsChanged: ['instagram'] }],
  'Anson Maddocks': [{ changeType: 'update', fieldsChanged: ['location'] }],
  'Terese Nielsen': [{ changeType: 'added_to_event', eventName: 'MagicCon' }],
};

const user = (id: string, overrides: Record<string, unknown> = {}) => ({
  _id: id,
  email: `${id}@example.com`,
  followedArtists: [] as string[],
  emailPreferences: { artistUpdates: false, allArtistUpdates: false },
  ...overrides,
});

const artistNames = (digest: any) => digest.artistChanges.map((a: any) => a.artistName);

describe('buildUserDigests', () => {
  it('gives followers only the changed artists they follow', () => {
    const digests = buildUserDigests(
      [user('u1', { followedArtists: ['Rebecca Guay', 'Quiet Artist'], emailPreferences: { artistUpdates: true } })],
      changesByArtist,
    );

    const digest = digests.get('u1')!;
    expect(artistNames(digest)).toEqual(['Rebecca Guay']);
    expect(digest.allArtists).toBe(false);
    expect(digest.artistChanges[0].changes).toBe(changesByArtist['Rebecca Guay']);
  });

  it('gives every changed artist to users who want all artists, followed ones first', () => {
    const digests = buildUserDigests(
      [user('u1', { followedArtists: ['Terese Nielsen'], emailPreferences: { allArtistUpdates: true } })],
      changesByArtist,
    );

    const digest = digests.get('u1')!;
    expect(artistNames(digest)).toEqual(['Terese Nielsen', 'Anson Maddocks', 'Rebecca Guay']);
    expect(digest.allArtists).toBe(true);
  });

  it('covers all artists even when the user follows none and has artistUpdates off', () => {
    const digests = buildUserDigests(
      [user('u1', { emailPreferences: { artistUpdates: false, allArtistUpdates: true } })],
      changesByArtist,
    );

    expect(artistNames(digests.get('u1'))).toEqual(['Anson Maddocks', 'Rebecca Guay', 'Terese Nielsen']);
  });

  it('skips followers who turned artist updates off', () => {
    const digests = buildUserDigests(
      [user('u1', { followedArtists: ['Rebecca Guay'], emailPreferences: { artistUpdates: false } })],
      changesByArtist,
    );

    expect(digests.size).toBe(0);
  });

  it('skips users whose followed artists had no changes', () => {
    const digests = buildUserDigests(
      [user('u1', { followedArtists: ['Quiet Artist'], emailPreferences: { artistUpdates: true } })],
      changesByArtist,
    );

    expect(digests.size).toBe(0);
  });

  it('handles users with no followedArtists or preferences stored', () => {
    const digests = buildUserDigests(
      [{ _id: 'u1', email: 'u1@example.com' }],
      changesByArtist,
    );

    expect(digests.size).toBe(0);
  });
});
