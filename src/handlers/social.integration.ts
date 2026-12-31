import { graphql, GraphQLObjectType } from 'graphql';
import schema from './handlers';
import SigningEvent from '../models/SigningEvent';
import User from '../models/User';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Usernames and event attendee lists (SOCIAL_FEATURES.md, Part 1): the real schema and
// resolvers against a real MongoDB. Run with `npm run test:integration`.

// Signup sends a welcome email without waiting for it; the real one retries for seconds
// after the test ends (and fails the run with "Cannot log after tests are done").
jest.mock('../services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue(undefined), sendWelcomeEmail: jest.fn().mockResolvedValue(undefined) }));

useTestDatabase();
let organizer: string;
let alice: string;
let bob: string;
let carol: string;

const DAY_MS = 86_400_000;
// Events store dates as UTC date strings, the way the admin form does.
const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toUTCString();
const makeEvent = async (endInDays = 10) =>
    String((await SigningEvent.create({ name: 'Test Con', city: 'Reno', startDate: daysFromNow(endInDays - 2), endDate: daysFromNow(endInDays) }))._id);

const setUsername = async (userId: string, username: string) =>
    (await run(`mutation($u: String!) { setUsername(username: $u) { username } }`, { u: username }, userId)).setUsername.username;
const going = (eventId: string, userId: string, attending = true) =>
    run(`mutation($e: ID!, $a: Boolean!) { setEventAttendance(eventId: $e, attending: $a) { attendingEvents sharedEvents } }`, { e: eventId, a: attending }, userId);
const share = async (eventId: string, userId: string, sharing = true) =>
    (await run(`mutation($e: ID!, $s: Boolean!) { setEventNameSharing(eventId: $e, sharing: $s) { sharedEvents } }`, { e: eventId, s: sharing }, userId)).setEventNameSharing;
const ATTENDEES = `query($e: ID!) { eventAttendees(eventId: $e) { total sharedCount attendees { username isMe publicPhotoCount } } }`;
const attendees = async (eventId: string, userId?: string) => (await run(ATTENDEES, { e: eventId }, userId)).eventAttendees;

beforeAll(async () => {
    ({ organizer, alice, bob } = users);
    carol = String((await User.create({ name: 'carol', email: 'carol@test.local', password: 'not-a-real-hash', discordName: 'carol.cards' }))._id);
});

beforeEach(async () => {
    await User.deleteMany({ email: /@signup\.local$/ });
    await Promise.all([
        // Most tests here are about choosing per event, so automatic sharing starts off;
        // "shown by default" turns it back on.
        User.updateMany({}, { $unset: { username: 1, usernameChangedAt: 1 }, $set: { attendingEvents: [], sharedEvents: [], shareNameWhenGoing: false } }),
        SigningEvent.deleteMany({}),
    ]);
});

/** An upcoming event: organizer (gamma_ray) going and sharing, alice (quiet_owl) going but
 *  hidden, bob going with no username, carol not going. */
async function busyEvent(endInDays = 10) {
    const eventId = await makeEvent(endInDays);
    await setUsername(organizer, 'gamma_ray');
    await setUsername(alice, 'quiet_owl');
    await Promise.all([going(eventId, organizer), going(eventId, alice), going(eventId, bob)]);
    await share(eventId, organizer);
    return eventId;
}

describe('who can read attendees', () => {
    it('refuses signed-out callers', async () => {
        const eventId = await busyEvent();
        await expect(attendees(eventId)).rejects.toThrow('Authentication required');
    });

    it('refuses signed-in people who are not going', async () => {
        const eventId = await busyEvent();
        await expect(attendees(eventId, carol)).rejects.toThrow('Mark yourself as going');
    });

    it('refuses people who stopped going', async () => {
        const eventId = await busyEvent();
        await going(eventId, alice, false);
        await expect(attendees(eventId, alice)).rejects.toThrow('Mark yourself as going');
    });

    it('refuses people going to a different event', async () => {
        const eventId = await busyEvent();
        const other = await makeEvent();
        await going(other, carol);
        await expect(attendees(eventId, carol)).rejects.toThrow('Mark yourself as going');
    });

    it('rejects unknown and malformed event ids', async () => {
        await expect(attendees('64b000000000000000000000', alice)).rejects.toThrow('Event not found');
        await expect(attendees('not-an-id', alice)).rejects.toThrow('Event not found');
    });

    it('leaves the public going count as it was', async () => {
        const eventId = await busyEvent();
        expect((await run(`query($e: String!) { eventGoingCount(eventId: $e) }`, { e: eventId })).eventGoingCount).toBe(3);
    });
});

describe('hidden attendees', () => {
    it('are counted but never listed', async () => {
        const eventId = await busyEvent();
        expect(await attendees(eventId, alice)).toEqual({
            total: 3,
            sharedCount: 1,
            attendees: [{ username: 'gamma_ray', isMe: false, publicPhotoCount: null }],
        });
    });

    it('marks the caller with isMe', async () => {
        const eventId = await busyEvent();
        expect((await attendees(eventId, organizer)).attendees).toEqual([{ username: 'gamma_ray', isMe: true, publicPhotoCount: null }]);
    });

    it('lists sharers in username order once they opt in', async () => {
        const eventId = await busyEvent();
        await share(eventId, alice);
        expect((await attendees(eventId, bob)).attendees.map((a: any) => a.username)).toEqual(['gamma_ray', 'quiet_owl']);
    });

    it('cannot share without a username', async () => {
        const eventId = await busyEvent();
        await expect(share(eventId, bob)).rejects.toThrow('Choose a username');
        expect((await User.findById(bob).lean())?.sharedEvents).toEqual([]);
    });

    it('cannot share an event they are not going to', async () => {
        const eventId = await busyEvent();
        await setUsername(carol, 'carol_c');
        await expect(share(eventId, carol)).rejects.toThrow('Mark yourself as going');
        expect((await User.findById(carol).lean())?.sharedEvents).toEqual([]);
    });

    it('requires sign-in to change sharing', async () => {
        const eventId = await busyEvent();
        await expect(share(eventId, undefined as unknown as string)).rejects.toThrow('Authentication required');
    });

    it('never lists a stale sharedEvents entry for someone not going', async () => {
        const eventId = await busyEvent();
        await setUsername(carol, 'carol_c');
        await User.updateOne({ _id: carol }, { $set: { sharedEvents: [eventId] } });
        expect((await attendees(eventId, alice)).attendees.map((a: any) => a.username)).toEqual(['gamma_ray']);
    });
});

describe('private data', () => {
    it('never includes an email, name, Discord name or id', async () => {
        const eventId = await busyEvent();
        await share(eventId, alice);
        const result = await graphql({
            schema, source: ATTENDEES, variableValues: { e: eventId },
            contextValue: { isAuthenticated: true, userId: bob, userRole: 'user' },
        });
        expect(result.errors).toBeUndefined();
        const body = JSON.stringify(result.data);

        const people = await User.find({ _id: { $in: [organizer, alice, bob] } }).lean();
        for (const person of people) {
            for (const secret of [person.email, person.discordName, String(person._id)].filter(Boolean)) {
                expect(body).not.toContain(secret);
            }
            expect(body).not.toMatch(new RegExp(`"${person.name}"`));
        }
        expect(body).not.toMatch(/runner|alice|bob|test\.local|card\.runner|alice\.collects/);
    });

    it('only exposes username, isMe and publicPhotoCount per attendee', () => {
        const type = schema.getType('EventAttendeeType') as GraphQLObjectType;
        expect(Object.keys(type.getFields()).sort()).toEqual(['isMe', 'publicPhotoCount', 'username']);
    });

    it('rejects queries for account fields on attendees', async () => {
        const eventId = await busyEvent();
        await expect(run(`query($e: ID!) { eventAttendees(eventId: $e) { attendees { email } } }`, { e: eventId }, alice))
            .rejects.toThrow('Cannot query field "email"');
        await expect(run(`query($e: ID!) { eventAttendees(eventId: $e) { attendees { id } } }`, { e: eventId }, alice))
            .rejects.toThrow('Cannot query field "id"');
    });
});

describe('unmarking and ended events', () => {
    it('unmarking an event stops sharing, and re-marking starts hidden', async () => {
        const eventId = await busyEvent();
        const after = (await going(eventId, organizer, false)).setEventAttendance;
        expect(after).toEqual({ attendingEvents: [], sharedEvents: [] });

        await going(eventId, organizer);
        expect(await attendees(eventId, alice)).toEqual({ total: 3, sharedCount: 0, attendees: [] });
    });

    it('unmarking one event leaves sharing on the others', async () => {
        const eventId = await busyEvent();
        const other = await makeEvent();
        await going(other, organizer);
        await share(other, organizer);
        await going(eventId, organizer, false);
        expect((await User.findById(organizer).lean())?.sharedEvents).toEqual([other]);
    });

    it('turning sharing off hides the name and always works', async () => {
        const eventId = await busyEvent();
        expect(await share(eventId, organizer, false)).toEqual({ sharedEvents: [] });
        expect((await attendees(eventId, alice)).attendees).toEqual([]);
        // Even with no username and for an event they're not going to.
        expect(await share(eventId, carol, false)).toEqual({ sharedEvents: [] });
    });

    it('returns the count but no names once the event has ended', async () => {
        const eventId = await makeEvent(-3);
        await setUsername(organizer, 'gamma_ray');
        await setUsername(alice, 'quiet_owl');
        // Both marked going and shared while the event was on.
        await User.updateMany({ _id: { $in: [organizer, alice] } }, { $set: { attendingEvents: [eventId], sharedEvents: [eventId] } });

        expect(await attendees(eventId, alice)).toEqual({ total: 2, sharedCount: 0, attendees: [] });
        await expect(share(eventId, alice)).rejects.toThrow('This event has ended.');
    });

    it('still lists names on the last day of the event', async () => {
        const eventId = await busyEvent(0);
        expect((await attendees(eventId, alice)).attendees.map((a: any) => a.username)).toEqual(['gamma_ray']);
    });
});

describe('usernames', () => {
    it('are trimmed and lowercased', async () => {
        expect(await setUsername(alice, '  Quiet_Owl ')).toBe('quiet_owl');
        expect((await User.findById(alice).lean())?.username).toBe('quiet_owl');
    });

    it('cannot be taken twice, including by changing the capitals', async () => {
        await setUsername(alice, 'quiet_owl');
        await expect(setUsername(bob, 'quiet_owl')).rejects.toThrow('That username is taken.');
        await expect(setUsername(bob, 'QUIET_OWL')).rejects.toThrow('That username is taken.');
        await expect(setUsername(bob, ' Quiet_Owl ')).rejects.toThrow('That username is taken.');
        expect((await User.findById(bob).lean())?.username).toBeUndefined();
    });

    it('lets only one of two people racing for a name have it', async () => {
        const results = await Promise.allSettled([setUsername(bob, 'same_name'), setUsername(carol, 'Same_Name')]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
        expect(rejected.reason.message).toBe('That username is taken.');
        expect(await User.countDocuments({ username: 'same_name' })).toBe(1);
    });

    it('can be set again to the same name, or changed to free up the old one', async () => {
        await setUsername(alice, 'quiet_owl');
        expect(await setUsername(alice, 'Quiet_Owl')).toBe('quiet_owl');
        expect(await setUsername(alice, 'loud_owl')).toBe('loud_owl');
        expect(await setUsername(bob, 'quiet_owl')).toBe('quiet_owl');
    });

    it('lets any number of accounts have no username', async () => {
        expect(await User.countDocuments({ username: { $exists: false } })).toBeGreaterThanOrEqual(4);
    });

    it('rejects invalid and reserved names, and requires sign-in', async () => {
        await expect(setUsername(alice, 'ab')).rejects.toThrow('3-24 characters');
        await expect(setUsername(alice, 'quiet owl')).rejects.toThrow('letters, numbers and underscores');
        await expect(setUsername(alice, 'Admin')).rejects.toThrow("That username isn't available.");
        await expect(run(`mutation { setUsername(username: "quiet_owl") { username } }`)).rejects.toThrow('Authentication required');
    });

    it('are returned on me with the new profile fields', async () => {
        await setUsername(alice, 'quiet_owl');
        expect((await run(`{ me { username usernameChangeableAt bio collectionPublic sharedEvents } }`, {}, alice)).me)
            .toEqual({ username: 'quiet_owl', usernameChangeableAt: null, bio: '', collectionPublic: false, sharedEvents: [] });
    });
});

describe('changing a username', () => {
    const changedDaysAgo = (userId: string, days: number) =>
        User.updateOne({ _id: userId }, { $set: { usernameChangedAt: new Date(Date.now() - days * DAY_MS) } });

    it('picking a first username does not start the 30-day wait', async () => {
        await setUsername(alice, 'quiet_owl');
        expect((await User.findById(alice).lean())?.usernameChangedAt).toBeUndefined();
        expect(await setUsername(alice, 'loud_owl')).toBe('loud_owl');
    });

    it('allows one change, then refuses another for 30 days', async () => {
        await setUsername(alice, 'quiet_owl');
        await setUsername(alice, 'loud_owl');
        await expect(setUsername(alice, 'third_owl')).rejects.toThrow(/once every 30 days\. You can change it again on \w+ \d+, \d{4}\./);
        expect((await User.findById(alice).lean())?.username).toBe('loud_owl');

        const me = (await run(`{ me { usernameChangeableAt } }`, {}, alice)).me;
        const days = (new Date(me.usernameChangeableAt).getTime() - Date.now()) / DAY_MS;
        expect(days).toBeGreaterThan(29.9);
        expect(days).toBeLessThanOrEqual(30);
    });

    it('allows a change again after 30 days', async () => {
        await setUsername(alice, 'quiet_owl');
        await changedDaysAgo(alice, 29);
        await expect(setUsername(alice, 'loud_owl')).rejects.toThrow('once every 30 days');
        await changedDaysAgo(alice, 30);
        expect(await setUsername(alice, 'loud_owl')).toBe('loud_owl');
        expect((await run(`{ me { usernameChangeableAt } }`, {}, alice)).me.usernameChangeableAt).not.toBeNull();
    });

    it('lets the same name be saved again during the wait, in any capitals', async () => {
        await setUsername(alice, 'quiet_owl');
        await changedDaysAgo(alice, 1);
        expect(await setUsername(alice, 'Quiet_Owl')).toBe('quiet_owl');
    });

    it('lets only one of two changes made at once through', async () => {
        await setUsername(alice, 'quiet_owl');
        const results = await Promise.allSettled([setUsername(alice, 'loud_owl'), setUsername(alice, 'third_owl')]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message)
            .toMatch(/once every 30 days|just changed/);
    });

    it('does not use up the change on a name that is taken', async () => {
        await setUsername(bob, 'loud_owl');
        await setUsername(alice, 'quiet_owl');
        await expect(setUsername(alice, 'loud_owl')).rejects.toThrow('That username is taken.');
        expect(await setUsername(alice, 'other_owl')).toBe('other_owl');
    });
});

describe('signup', () => {
    beforeAll(() => {
        process.env.JWT_SECRET ??= 'integration-test-secret';
        process.env.REFRESH_TOKEN_SECRET ??= 'integration-test-refresh-secret';
    });

    const SIGNUP = `mutation($n: String!, $e: String!, $p: String!, $u: String!) {
        signup(name: $n, email: $e, password: $p, username: $u) { token user { username usernameChangeableAt } } }`;
    const signup = async (username: string, email = `new${Math.random().toString(36).slice(2)}@signup.local`) =>
        (await run(SIGNUP, { n: 'New Person', e: email, p: 'password123', u: username })).signup;

    it('requires a username', async () => {
        await expect(run(`mutation { signup(name: "New Person", email: "x@signup.local", password: "password123") { token } }`))
            .rejects.toThrow('argument "username" of type "String!" is required');
    });

    it("doesn't need or keep a real name", async () => {
        const withName = await signup('named_person', 'named@signup.local');
        expect(withName.token).toBeTruthy();
        expect((await User.findOne({ email: 'named@signup.local' }).lean())?.name).toBeUndefined();
        const result = (await run(`mutation { signup(email: "noname@signup.local", password: "password123", username: "no_name") { user { username name } } }`)).signup;
        expect(result.user).toEqual({ username: 'no_name', name: null });
    });

    it('starts with every email on except updates for every artist', async () => {
        await signup('emails_on', 'emails@signup.local');
        expect((await User.findOne({ email: 'emails@signup.local' }).lean())?.emailPreferences).toEqual({
            siteUpdates: true, artistUpdates: true, localSigningEvents: true, newArtistNotifications: true,
            collectionActivity: true, allArtistUpdates: false,
        });
    });

    it('saves the username trimmed and lowercased, with a first change still available', async () => {
        const result = await signup('  New_Person ');
        expect(result.token).toBeTruthy();
        expect(result.user).toEqual({ username: 'new_person', usernameChangeableAt: null });
    });

    it('refuses a taken username, including by changing the capitals', async () => {
        await setUsername(alice, 'quiet_owl');
        await expect(signup('Quiet_Owl', 'dup@signup.local')).rejects.toThrow('That username is taken.');
        expect(await User.exists({ email: 'dup@signup.local' })).toBeNull();
    });

    it('settles two signups racing for one name', async () => {
        const results = await Promise.allSettled([signup('racer'), signup('RACER')]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect((results.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason.message).toBe('That username is taken.');
        expect(await User.countDocuments({ username: 'racer' })).toBe(1);
    });

    it('rejects invalid and reserved usernames before creating the account', async () => {
        await expect(signup('ab', 'short@signup.local')).rejects.toThrow('3-24 characters');
        await expect(signup('support', 'reserved@signup.local')).rejects.toThrow("That username isn't available.");
        expect(await User.countDocuments({ email: /@signup\.local$/ })).toBe(0);
    });
});

describe('shown by default', () => {
    const SETTING = `mutation($s: Boolean!) { setShareNameWhenGoing(share: $s) { shareNameWhenGoing sharedEvents } }`;
    const setting = async (userId: string, share: boolean) => (await run(SETTING, { s: share }, userId)).setShareNameWhenGoing;
    const me = async (userId: string) => (await run(`{ me { shareNameWhenGoing sharedEvents } }`, {}, userId)).me;
    beforeEach(() => User.updateMany({}, { $set: { shareNameWhenGoing: true } }));

    it('is on for new accounts and for accounts from before the setting', async () => {
        await User.updateOne({ _id: alice }, { $unset: { shareNameWhenGoing: 1 } });
        expect((await me(alice)).shareNameWhenGoing).toBe(true);
        expect(new User({ email: 'x@test.local' }).shareNameWhenGoing).toBe(true);
    });

    it('shows the name as soon as someone with a username marks going', async () => {
        const eventId = await makeEvent();
        await setUsername(alice, 'quiet_owl');
        await setUsername(organizer, 'gamma_ray');
        expect((await going(eventId, alice)).setEventAttendance.sharedEvents).toEqual([eventId]);
        await going(eventId, organizer);
        expect((await attendees(eventId, organizer)).attendees.map((a: any) => a.username)).toEqual(['gamma_ray', 'quiet_owl']);
    });

    it('keeps a name hidden for one event, even after marking going again', async () => {
        const eventId = await makeEvent();
        await setUsername(alice, 'quiet_owl');
        await going(eventId, alice);
        await share(eventId, alice, false);
        await going(eventId, alice);
        expect((await me(alice)).sharedEvents).toEqual([]);
        // Unmarking and marking again is a new mark, so it shows again.
        await going(eventId, alice, false);
        await going(eventId, alice);
        expect((await me(alice)).sharedEvents).toEqual([eventId]);
    });

    it('waits for a username, then shows it for the events already marked', async () => {
        const [first, second] = [await makeEvent(), await makeEvent()];
        await going(first, bob);
        await going(second, bob);
        expect((await me(bob)).sharedEvents).toEqual([]);
        await setUsername(bob, 'bright_fox');
        expect((await me(bob)).sharedEvents.sort()).toEqual([first, second].sort());
        // Changing it later doesn't undo a hidden event.
        await share(first, bob, false);
        await User.updateOne({ _id: bob }, { $set: { usernameChangedAt: new Date(0) } });
        await setUsername(bob, 'brighter_fox');
        expect((await me(bob)).sharedEvents).toEqual([second]);
    });

    it("doesn't share an event that has already ended", async () => {
        const eventId = await makeEvent(-5);
        await setUsername(alice, 'quiet_owl');
        expect((await going(eventId, alice)).setEventAttendance.sharedEvents).toEqual([]);
    });

    it('can be turned off, which hides the name everywhere and for new events', async () => {
        const [first, second] = [await makeEvent(), await makeEvent()];
        await setUsername(alice, 'quiet_owl');
        await going(first, alice);
        expect(await setting(alice, false)).toEqual({ shareNameWhenGoing: false, sharedEvents: [] });
        await going(second, alice);
        expect((await me(alice)).sharedEvents).toEqual([]);
        // A single event can still be shown by hand.
        await share(second, alice);
        expect((await me(alice)).sharedEvents).toEqual([second]);
    });

    it('turned back on, shows the name for every event they are going to', async () => {
        const [first, second] = [await makeEvent(), await makeEvent()];
        await setUsername(alice, 'quiet_owl');
        await setting(alice, false);
        await going(first, alice);
        await going(second, alice);
        expect((await setting(alice, true)).sharedEvents.sort()).toEqual([first, second].sort());
    });

    it('turned on without a username, shares nothing until one is chosen', async () => {
        const eventId = await makeEvent();
        await setting(bob, false);
        await going(eventId, bob);
        expect(await setting(bob, true)).toEqual({ shareNameWhenGoing: true, sharedEvents: [] });
    });

    it('requires sign-in to change', async () => {
        await expect(run(SETTING, { s: false })).rejects.toThrow('Authentication required');
    });
});
