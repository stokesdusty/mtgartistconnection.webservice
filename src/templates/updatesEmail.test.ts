import { activityLink, dateRange, generateUpdatesEmail, LOGO_URL, SECTION_LIMITS, updatesSubject, UpdatesEmailInput, whoDidIt } from './updatesEmail';
import type { DescribedNotification } from '../services/notifications';

const note = (extra: Partial<DescribedNotification> = {}): DescribedNotification => ({
    id: 'n1', type: 'collection_like', photoId: null, cardName: null, actors: ['bob_cards'], actorCount: 1,
    read: false, updatedAt: new Date('2026-12-30T00:00:00Z'), ...extra,
});

const unsubscribe = { all: 'https://api.test/u?t=all', artists: 'https://api.test/u?t=art', events: 'https://api.test/u?t=ev', newArtists: 'https://api.test/u?t=new' };
const event = (name: string, extra = {}) => ({
    eventName: name, city: 'Seattle', state: 'WA', startDate: new Date('2027-02-01T00:00:00Z'), endDate: new Date('2027-02-03T00:00:00Z'),
    url: 'https://con.test', artists: ['Mark Tedin', 'Rebecca Guay'], changeType: 'new_event' as const, ...extra,
});
const full: UpdatesEmailInput = {
    artists: {
        allArtists: false,
        list: [{ artistName: 'Mark Tedin', changes: [
            { changeType: 'update', fieldsChanged: ['instagram', 'signing'] },
            { changeType: 'added_to_event', eventName: 'MagicCon', eventLocation: 'Chicago', eventStartDate: '2027-03-05T00:00:00Z', eventEndDate: '2027-03-07T00:00:00Z' },
        ] }],
    },
    events: [event('Emerald City Signing'), event('PAX', { changeType: 'artist_added', artistsAdded: ['Rebecca Guay'] })],
    newArtists: ['New Painter', 'Another Artist'],
    unsubscribe,
    date: new Date('2026-12-30T16:00:00Z'),
};

describe('collection activity', () => {
    const activity = { username: 'alice_cards', items: [
        note({ type: 'collection_comment', photoId: 'p1', cardName: 'Sol Ring', actors: ['carol_cards', 'bob_cards'], actorCount: 4 }),
        note(),
    ] };

    it('comes first, says who did what, and links to it', () => {
        const html = generateUpdatesEmail({ activity, newArtists: ['New Painter'], unsubscribe: { ...unsubscribe, activity: 'https://api.test/u?t=act' } });
        expect(html.indexOf('Your collection')).toBeLessThan(html.indexOf('New on the site'));
        expect(html).toContain('carol_cards, bob_cards and 2 others commented on your photo of Sol Ring');
        expect(html).toContain('bob_cards liked your collection');
        expect(html).toContain('href="https://www.mtgartistconnection.com/u/alice_cards?photo=p1"');
        expect(html).toContain('href="https://api.test/u?t=act"');
        expect(updatesSubject({ activity, unsubscribe })).toBe('Your MTG Artist Connection update: 2 new on your collection');
    });

    it('links to the comments, or to notifications when there is no username', () => {
        expect(activityLink(note({ type: 'collection_comment' }), 'alice_cards')).toBe('https://www.mtgartistconnection.com/u/alice_cards#comments');
        expect(activityLink(note(), 'alice_cards')).toBe('https://www.mtgartistconnection.com/u/alice_cards');
        expect(activityLink(note({ photoId: 'p1' }), null)).toBe('https://www.mtgartistconnection.com/notifications');
    });

    it('names up to two people', () => {
        expect(whoDidIt(['a'], 1)).toBe('a');
        expect(whoDidIt(['a', 'b'], 2)).toBe('a and b');
        expect(whoDidIt(['a'], 3)).toBe('a and 2 others');
        expect(whoDidIt([], 1)).toBe('Someone');
    });

    it('caps a busy day with a link to all notifications', () => {
        const items = Array.from({ length: SECTION_LIMITS.activity + 2 }, (_, i) => note({ id: `n${i}` }));
        const html = generateUpdatesEmail({ activity: { username: 'alice_cards', items }, unsubscribe });
        expect(html).toContain('And 2 more.');
        expect(html).toContain('See all your notifications');
    });

    it('escapes card names', () => {
        const html = generateUpdatesEmail({ activity: { username: 'a', items: [note({ photoId: 'p', cardName: '<i>x</i>' })] }, unsubscribe });
        expect(html).toContain('your photo of &lt;i&gt;x&lt;/i&gt;');
    });
});

describe('updates email', () => {
    it('has the logo, a summary and a section for each kind of update', () => {
        const html = generateUpdatesEmail(full);
        expect(html).toContain(`<img src="${LOGO_URL}"`);
        expect(html).toContain('alt="MTG Artist Connection"');
        expect(html).toContain('Your update for Wednesday, December 30');
        expect(html).toContain('1 artist update &middot; 2 events near you &middot; 2 new artists');
        expect(html).toContain('Artists you follow');
        expect(html).toContain('Instagram, signing status');
        expect(html).toContain('MagicCon, Chicago &middot; Mar 5 – 7, 2027');
        expect(html).toContain('Signing events near you');
        expect(html).toContain('Seattle, WA &middot; Feb 1 – 3, 2027');
        expect(html).toContain('Artist added');
        // The newly added artist stands out.
        expect(html).toContain('<strong style="color: #1a1714;">Rebecca Guay</strong>');
        expect(html).toContain('New on the site');
        expect(html).toContain('https://www.mtgartistconnection.com/artist/New%20Painter');
    });

    it('has a "Stop these" link per section and one to unsubscribe from everything', () => {
        const html = generateUpdatesEmail(full);
        for (const url of Object.values(unsubscribe)) expect(html).toContain(`href="${url}"`);
        expect(html.match(/Stop these/g)).toHaveLength(3);
        expect(html).toContain('Unsubscribe from all updates');
    });

    it('leaves out sections with nothing in them', () => {
        const html = generateUpdatesEmail({ events: [event('Solo Con')], unsubscribe });
        expect(html).toContain('Signing events near you');
        expect(html).not.toContain('Artists you follow');
        expect(html).not.toContain('New on the site');
        expect(updatesSubject({ events: [event('Solo Con')], unsubscribe })).toBe('Your MTG Artist Connection update: 1 event near you');
        expect(updatesSubject(full)).toBe('Your MTG Artist Connection update: 1 artist update, 2 events near you, 2 new artists');
    });

    it('caps long sections with a link to the rest', () => {
        const names = Array.from({ length: SECTION_LIMITS.newArtists + 3 }, (_, i) => `Artist ${i}`);
        const html = generateUpdatesEmail({ newArtists: names, unsubscribe });
        expect(html).toContain(`Artist ${SECTION_LIMITS.newArtists - 1}<`);
        expect(html).not.toContain(`Artist ${SECTION_LIMITS.newArtists}<`);
        expect(html).toContain('And 3 artists more.');
    });

    it('escapes names and titles', () => {
        const html = generateUpdatesEmail({ events: [event('<b>Con</b>', { city: 'A&B' })], unsubscribe });
        expect(html).toContain('&lt;b&gt;Con&lt;/b&gt;');
        expect(html).toContain('A&amp;B, WA');
    });

    it('writes date ranges compactly', () => {
        const d = (s: string) => new Date(`${s}T00:00:00Z`);
        expect(dateRange(d('2027-02-01'), d('2027-02-01'))).toBe('Feb 1, 2027');
        expect(dateRange(d('2027-02-01'), d('2027-02-03'))).toBe('Feb 1 – 3, 2027');
        expect(dateRange(d('2027-01-30'), d('2027-02-02'))).toBe('Jan 30 – Feb 2, 2027');
    });
});
