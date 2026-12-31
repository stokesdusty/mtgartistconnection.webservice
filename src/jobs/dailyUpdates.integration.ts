import ActivityEvent from '../models/ActivityEvent';
import ArtistChange from '../models/ArtistChange';
import EventChange from '../models/EventChange';
import Notification from '../models/Notification';
import User from '../models/User';
import { sendEmail } from '../services/emailService';
import { readUnsubscribeToken } from '../services/unsubscribe';
import { runDailyUpdates } from './dailyUpdates';
import { users, useTestDatabase } from '../handlers/groupOrderTestHarness';

// The daily updates email against a real MongoDB, with sending mocked: one email per person
// with the sections their settings ask for, their own unsubscribe links, and what gets marked sent.

jest.mock('../services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue(undefined), sendWelcomeEmail: jest.fn() }));
const sendMock = sendEmail as jest.Mock;

useTestDatabase();

const NONE = { siteUpdates: false, artistUpdates: false, allArtistUpdates: false, localSigningEvents: false, newArtistNotifications: false };
const setUser = (userId: string, prefs: Record<string, boolean>, extra: Record<string, unknown> = {}) =>
    User.updateOne({ _id: userId }, { $set: { emailPreferences: { ...NONE, ...prefs }, followedArtists: [], monitoredStates: [], ...extra } });

const event = (state: string, name = `Con in ${state}`) => ({
    eventId: `e-${name}`, eventName: name, city: 'Town', state, startDate: new Date('2027-02-01'), endDate: new Date('2027-02-02'), changeType: 'new_event',
});
const sentTo = () => sendMock.mock.calls.map(([to, subject]) => [to, subject]).sort();
const callFor = (email: string) => sendMock.mock.calls.find(([to]) => to === email)!;

let quiet: jest.SpyInstance;
beforeEach(async () => {
    sendMock.mockReset().mockResolvedValue(undefined);
    quiet = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    await Promise.all([ArtistChange.deleteMany({}), EventChange.deleteMany({}), Notification.deleteMany({}), ActivityEvent.deleteMany({})]);
    await Promise.all([users.organizer, users.alice, users.bob].map((id) => setUser(id, {})));
});
afterEach(() => quiet.mockRestore());

describe('daily updates email', () => {
    it('sends one email per person with only the sections they turned on', async () => {
        await setUser(users.alice, { artistUpdates: true, localSigningEvents: true, newArtistNotifications: true }, { followedArtists: ['Mark Tedin'], monitoredStates: ['WA'] });
        await setUser(users.bob, { localSigningEvents: true }, { monitoredStates: ['OR'] });
        // Follows and monitors, but every email is off.
        await setUser(users.organizer, {}, { followedArtists: ['Mark Tedin'], monitoredStates: ['WA'] });
        await ArtistChange.create([
            { artistName: 'Mark Tedin', changeType: 'update', fieldsChanged: ['bio'] },
            { artistName: 'New Painter', changeType: 'new_artist' },
        ]);
        await EventChange.create([event('WA'), event('OR'), event('TX')]);

        await runDailyUpdates();

        expect(sentTo()).toEqual([
            ['alice@test.local', 'Your MTG Artist Connection update: 1 artist update, 1 event near you, 1 new artist'],
            ['bob@test.local', 'Your MTG Artist Connection update: 1 event near you'],
        ]);
        const bobHtml = callFor('bob@test.local')[2] as string;
        expect(bobHtml).toContain('Con in OR');
        expect(bobHtml).not.toContain('Con in WA');
        expect(bobHtml).not.toContain('Artists you follow');

        // Counted for the analytics page: one per email, and one per section in it.
        const counted = (await ActivityEvent.find({ type: { $in: ['daily_email_sent', 'daily_email_section'] } }).lean())
            .map((e: any) => [e.type, e.detail ?? null].join(':')).sort();
        expect(counted).toEqual([
            'daily_email_section:artists', 'daily_email_section:events', 'daily_email_section:events', 'daily_email_section:new_artists',
            'daily_email_sent:', 'daily_email_sent:',
        ]);
    });

    it('gives each email the reader’s own links, with one-click for everything', async () => {
        await setUser(users.alice, { newArtistNotifications: true });
        await ArtistChange.create({ artistName: 'New Painter', changeType: 'new_artist' });
        await runDailyUpdates();
        const [, , html, options] = callFor('alice@test.local');
        expect(readUnsubscribeToken(new URL(options.unsubscribeUrl).searchParams.get('t'))).toEqual({ kind: 'all_updates', id: users.alice });
        const tokens = [...(html as string).matchAll(/unsubscribe\?t=([^"&]+)/g)].map((m) => readUnsubscribeToken(decodeURIComponent(m[1]))?.kind);
        expect(tokens).toEqual(['new_artists', 'all_updates']);
    });

    it('carries on past a failed send, and marks only what it covered', async () => {
        await setUser(users.alice, { localSigningEvents: true }, { monitoredStates: ['WA'] });
        await setUser(users.bob, { localSigningEvents: true }, { monitoredStates: ['WA'] });
        await EventChange.create(event('WA'));
        await ArtistChange.create({ artistName: 'Mark Tedin', changeType: 'update', fieldsChanged: ['bio'] });
        const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        sendMock.mockImplementation(async (to: string) => {
            if (to === 'alice@test.local') throw new Error('Address bounced');
            // Recorded while sending: tomorrow's.
            await EventChange.create(event('WA', 'Late con'));
        });

        await runDailyUpdates();
        errors.mockRestore();

        expect(sendMock).toHaveBeenCalledTimes(2);
        expect((await EventChange.find({ processed: false }).lean()).map((c) => c.eventName)).toEqual(['Late con']);
        // Nobody follows Mark Tedin, but the change is still covered.
        expect(await ArtistChange.countDocuments({ processed: false })).toBe(0);
    });

    it('sends nothing on a quiet day', async () => {
        await setUser(users.alice, { allArtistUpdates: true });
        await runDailyUpdates();
        expect(sendMock).not.toHaveBeenCalled();
    });
});

describe('likes and comments in the daily email', () => {
    /** A notification for alice, from bob, `hoursAgo` old. */
    const notify = (extra: Record<string, unknown> = {}) => Notification.create({
        userId: users.alice, type: 'collection_like', photoId: null, actorIds: [users.bob], readAt: null,
        openKey: `collection_like:${Math.random()}`, ...extra,
    });

    it('goes to owners who turned it on, with their own stop link', async () => {
        await setUser(users.alice, { collectionActivity: true });
        await notify();
        await notify({ type: 'collection_comment' });
        // bob has activity too, but the emails are off.
        await Notification.create({ userId: users.bob, type: 'collection_like', actorIds: [users.alice], openKey: 'x' });

        await runDailyUpdates();

        expect(sentTo()).toEqual([['alice@test.local', 'Your MTG Artist Connection update: 2 new on your collection']]);
        const html = callFor('alice@test.local')[2] as string;
        expect(html).toContain('bob liked your collection');
        expect(html).toContain('bob commented on your collection');
        expect(html).toContain('https://www.mtgartistconnection.com/u/alice#comments');
        const kinds = [...html.matchAll(/unsubscribe\?t=([^"&]+)/g)].map((m) => readUnsubscribeToken(decodeURIComponent(m[1]))?.kind);
        expect(kinds).toEqual(['collection_activity', 'all_updates']);
    });

    it('emails each bit of activity once, and again only when there is more', async () => {
        await setUser(users.alice, { collectionActivity: true });
        const n = await notify();
        await runDailyUpdates();
        expect(sendMock).toHaveBeenCalledTimes(1);

        sendMock.mockClear();
        await runDailyUpdates();
        expect(sendMock).not.toHaveBeenCalled();

        // The organizer ("runner") likes it too: the grouped notification has new activity.
        await Notification.updateOne({ _id: n._id }, { $push: { actorIds: users.organizer } });
        await runDailyUpdates();
        expect(sendMock).toHaveBeenCalledTimes(1);
        expect(callFor('alice@test.local')[2]).toContain('runner and bob liked your collection');
    });

    it('leaves out what the owner already read on the site', async () => {
        await setUser(users.alice, { collectionActivity: true });
        await notify({ readAt: new Date(), openKey: undefined });
        await runDailyUpdates();
        expect(sendMock).not.toHaveBeenCalled();
    });

    it('tries again tomorrow when the send fails', async () => {
        await setUser(users.alice, { collectionActivity: true });
        await notify();
        const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        sendMock.mockRejectedValueOnce(new Error('Throttled'));
        await runDailyUpdates();
        errors.mockRestore();
        await runDailyUpdates();
        expect(sendMock).toHaveBeenCalledTimes(2);
    });
});
