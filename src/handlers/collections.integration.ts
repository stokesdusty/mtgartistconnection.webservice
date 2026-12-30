import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { graphql, GraphQLObjectType } from 'graphql';
import { Types } from 'mongoose';
import schema from './handlers';
import Artist from '../models/Artist';
import CollectionPhoto from '../models/CollectionPhoto';
import CollectionReport from '../models/CollectionReport';
import SigningEvent from '../models/SigningEvent';
import User from '../models/User';
import UserCardCollection from '../models/UserCardCollection';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Public collections (SOCIAL_FEATURES.md, Part 3) against a real MongoDB, with photos in a
// temporary folder: the owner's settings, the public page, artist pages, attendee counts
// and reports. Signed-out calls pass no user.

useTestDatabase();
let alice: string;
let bob: string;
let admin: string;
let carol: string;
let dir: string;
let storage: LocalPhotoStorage;
let artistId: string;

const NOT_FOUND = 'Collection not found.';
const signedOut = undefined;

const publicFiles = async (): Promise<string[]> => {
    const root = path.join(dir, 'public');
    try {
        const entries = await fs.readdir(root, { recursive: true }) as string[];
        const out: string[] = [];
        for (const e of entries) if ((await fs.stat(path.join(root, e))).isFile()) out.push(e.replace(/\\/g, '/'));
        return out.sort();
    } catch {
        return [];
    }
};

let jpeg: Buffer;
/** A photo straight into the database, `age` days old. Approved ones get a copy only via syncing. */
const photo = async (userId: string, { status = 'approved', kind = 'signed', cardName = 'Sol Ring', age = 1, artists = [artistId] }:
    { status?: string; kind?: string; cardName?: string; age?: number; artists?: string[] } = {}) => {
    const privateKey = await storage.putPrivate(userId, jpeg);
    const doc = await CollectionPhoto.create({
        userId, kind, cardName, artistIds: artists, status, privateKey, width: 80, height: 60, note: `${status} note`,
        ...(status === 'rejected' && { rejectionReason: 'Not a card' }),
    });
    await CollectionPhoto.collection.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(Date.now() - age * 86_400_000) } });
    return String(doc._id);
};

const PROFILE = `mutation($b: String, $p: Boolean!, $c: Boolean!) { setCollectionProfile(bio: $b, isPublic: $p, showChecklist: $c) { bio collectionPublic checklistPublic } }`;
const setProfile = async (userId: string, isPublic: boolean, { bio, showChecklist = false }: { bio?: string | null; showChecklist?: boolean } = {}) =>
    (await run(PROFILE, { b: bio ?? null, p: isPublic, c: showChecklist }, userId)).setCollectionProfile;

const PAGE = `query($u: String!, $k: String, $o: Int, $l: Int) { publicCollection(username: $u, kind: $k, offset: $o, limit: $l) {
    username bio counts { signed altered painted_ap } hasMore
    photos { id kind cardName note imageUrl width height createdAt artistIds }
    checklist { owned { cardName signedNonfoil signedFoil artistProof artistProofFoil } wishlist { cardName } } } }`;
const page = async (username: string, args: { kind?: string; offset?: number; limit?: number } = {}, userId?: string) =>
    (await run(PAGE, { u: username, k: args.kind ?? null, o: args.offset ?? null, l: args.limit ?? null }, userId)).publicCollection;

const ARTIST = `query($a: ID!, $l: Int) { artistCollectionPhotos(artistId: $a, limit: $l) { id cardName username imageUrl } }`;
const artistPhotos = async (id = artistId, limit?: number) => (await run(ARTIST, { a: id, l: limit ?? null }, signedOut)).artistCollectionPhotos;

const REPORT = `mutation($u: String!, $p: ID, $r: String!) { reportCollection(username: $u, photoId: $p, reason: $r) { success message } }`;
const report = async (userId: string | undefined, username: string, photoId?: string, reason = 'This is not their photo at all.') =>
    (await run(REPORT, { u: username, p: photoId ?? null, r: reason }, userId)).reportCollection;
const REPORTS = `{ collectionReports { id username photoId reason reporterUsername photo { cardName status } createdAt resolvedAt } }`;

beforeAll(async () => {
    ({ alice, bob, organizer: admin } = users);
    carol = String((await User.create({ name: 'carol', email: 'carol@collections.test', password: 'not-a-real-hash' }))._id);
    artistId = String((await Artist.create({ name: 'Mark Tedin' }))._id);
    await CollectionReport.init();
    jpeg = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 90, g: 120, b: 60 } } }).jpeg().toBuffer();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'public-collections-'));
    storage = new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret');
    setPhotoStorageForTests(storage);
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await Promise.all([CollectionPhoto.deleteMany({}), CollectionReport.deleteMany({}), UserCardCollection.deleteMany({}), SigningEvent.deleteMany({})]);
    await User.updateMany({}, {
        $unset: { username: 1 },
        $set: { bio: '', collectionPublic: false, checklistPublic: false, attendingEvents: [], sharedEvents: [] },
    });
    await User.updateOne({ _id: alice }, { $set: { username: 'alice_cards' } });
    await User.updateOne({ _id: bob }, { $set: { username: 'bob_cards' } });
    await User.updateOne({ _id: admin }, { $set: { username: 'the_admin' } });
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
});

describe('setCollectionProfile', () => {
    it('saves the bio and turns the page and checklist on and off', async () => {
        expect(await setProfile(alice, true, { bio: '  Old-border  cards, mostly Tedin.  ', showChecklist: true }))
            .toEqual({ bio: 'Old-border cards, mostly Tedin.', collectionPublic: true, checklistPublic: true });
        // Leaving the bio out keeps it.
        expect(await setProfile(alice, false)).toEqual({ bio: 'Old-border cards, mostly Tedin.', collectionPublic: false, checklistPublic: false });
        expect((await run(`{ me { checklistPublic collectionPublic } }`, {}, alice)).me).toEqual({ checklistPublic: false, collectionPublic: false });
        expect((await setProfile(alice, false, { bio: '' })).bio).toBe('');
    });

    it('needs sign-in', async () => {
        await expect(setProfile(signedOut as any, true)).rejects.toThrow('Authentication required');
    });

    it('needs a username to turn the page on, but not to keep it off', async () => {
        await expect(setProfile(carol, true, { bio: 'Hi' })).rejects.toThrow('Choose a username before making your collection public.');
        expect(await User.findById(carol).lean()).toMatchObject({ collectionPublic: false, bio: '' });
        expect(await setProfile(carol, false, { bio: 'Hi' })).toMatchObject({ bio: 'Hi', collectionPublic: false });
    });

    it('limits the bio to 240 characters with no contact details', async () => {
        expect((await setProfile(alice, false, { bio: 'x'.repeat(240) })).bio).toHaveLength(240);
        await expect(setProfile(alice, false, { bio: 'x'.repeat(241) })).rejects.toThrow('Keep your bio to 240 characters.');
        for (const bio of ['Mail me at alice@example.com', 'Call 916-555-0134', 'See https://example.com/mine', 'Trades at 123 Main Street']) {
            await expect(setProfile(alice, true, { bio })).rejects.toThrow("Your bio can't include emails, phone numbers, addresses or links.");
        }
        expect(await User.findById(alice).lean()).toMatchObject({ collectionPublic: false });
    });
});

describe('publicCollection', () => {
    it('works signed out, with approved photos only, newest first', async () => {
        const older = await photo(alice, { cardName: 'Older', age: 5 });
        const newer = await photo(alice, { cardName: 'Newer', kind: 'altered', age: 1 });
        for (const status of ['pending', 'rejected', 'private']) await photo(alice, { status, cardName: status, age: 0 });
        await setProfile(alice, true, { bio: 'Signed cards' });

        const result = await page('alice_cards');
        expect(result).toMatchObject({ username: 'alice_cards', bio: 'Signed cards', counts: { signed: 1, altered: 1, painted_ap: 0 }, hasMore: false, checklist: null });
        expect(result.photos.map((p: any) => [p.id, p.cardName])).toEqual([[newer, 'Newer'], [older, 'Older']]);
        expect(result.photos[0]).toMatchObject({ kind: 'altered', width: 80, height: 60, artistIds: [artistId], note: 'approved note' });
        expect(result.photos[0].imageUrl).toMatch(/^http:\/\/photos\.test\/local-photos\/public\/collection-photos\/[0-9a-f-]+\.jpg$/);
        expect(new Date(result.photos[0].createdAt).getTime()).toBeGreaterThan(new Date(result.photos[1].createdAt).getTime());
        // Each approved photo was copied; nothing else was.
        expect(await publicFiles()).toHaveLength(2);
        // The username can be typed in any case.
        expect((await page(' Alice_Cards ')).username).toBe('alice_cards');
    });

    it('gives the same answer for an unknown username, a collection that is off, and junk', async () => {
        await photo(bob);
        await setProfile(bob, false, { bio: 'Hidden' });
        for (const name of ['nobody_here', 'bob_cards', 'x', '<script>', '']) {
            await expect(page(name)).rejects.toThrow(NOT_FOUND);
        }
        // Signed in, even as the owner, it's the same.
        await expect(page('bob_cards', {}, bob)).rejects.toThrow(NOT_FOUND);
    });

    it('pages 24 at a time at most, and filters by kind', async () => {
        for (let i = 0; i < 26; i++) await photo(alice, { cardName: `Card ${i}`, age: 30 - i, kind: i % 2 ? 'altered' : 'signed' });
        await setProfile(alice, true);

        const first = await page('alice_cards', { limit: 100 });
        expect(first.photos).toHaveLength(24);
        expect(first.hasMore).toBe(true);
        expect(first.photos[0].cardName).toBe('Card 25');
        const rest = await page('alice_cards', { offset: 24 });
        expect(rest.photos.map((p: any) => p.cardName)).toEqual(['Card 1', 'Card 0']);
        expect(rest.hasMore).toBe(false);

        const altered = await page('alice_cards', { kind: 'altered', limit: 5 });
        expect(altered.photos.every((p: any) => p.kind === 'altered')).toBe(true);
        expect(altered.counts).toEqual({ signed: 13, altered: 13, painted_ap: 0 });
        await expect(page('alice_cards', { kind: 'proxy' })).rejects.toThrow('Unknown photo kind.');
    });

    it('shows the checklist only when the owner turns it on', async () => {
        await UserCardCollection.insertMany([
            { userId: alice, scryfallId: 'a', cardName: 'Ancestral Recall', set: 'lea', collectorNumber: '1', signedFoil: true },
            { userId: alice, scryfallId: 'b', cardName: 'Black Lotus', set: 'lea', collectorNumber: '2', wishlistSigned: true },
            { userId: alice, scryfallId: 'c', cardName: 'Counterspell', set: 'lea', collectorNumber: '3' },
        ]);
        await setProfile(alice, true);
        expect((await page('alice_cards')).checklist).toBeNull();

        await setProfile(alice, true, { showChecklist: true });
        expect((await page('alice_cards')).checklist).toEqual({
            owned: [{ cardName: 'Ancestral Recall', signedNonfoil: false, signedFoil: true, artistProof: false, artistProofFoil: false }],
            wishlist: [{ cardName: 'Black Lotus' }],
        });
    });

    it('has public types with none of the private fields', () => {
        const fields = (name: string) => Object.keys((schema.getType(name) as GraphQLObjectType).getFields()).sort();
        expect(fields('PublicCollectionType')).toEqual(['bio', 'checklist', 'commentCount', 'counts', 'folders', 'hasMore', 'likeCount', 'likedByMe', 'photos', 'total', 'username']);
        expect(fields('PublicFolderType')).toEqual(['count', 'id', 'name']);
        expect(fields('PublicCollectionSummaryType')).toEqual(['bio', 'coverHeight', 'coverUrl', 'coverWidth', 'photoCount', 'username']);
        expect(fields('PublicPhotoType')).toEqual([
            'artistIds', 'artistName', 'cardName', 'collectorNumber', 'commentCount', 'createdAt', 'creditName', 'height', 'id', 'imageUrl', 'kind',
            'likeCount', 'likedByMe', 'note', 'scryfallId', 'set', 'signedAt', 'width',
        ]);
        const engagement = ['commentCount', 'likeCount', 'likedByMe'];
        expect(fields('PublicArtistPhotoType')).toEqual([...fields('PublicPhotoType').filter((f) => !engagement.includes(f)), 'username'].sort());
        expect(fields('CollectionCommentType')).toEqual(['body', 'canDelete', 'createdAt', 'id', 'username']);
        for (const type of ['PublicCollectionType', 'CollectionCommentType', 'PublicCollectionSummaryType', 'PublicPhotoType', 'PublicArtistPhotoType', 'ChecklistOwnedCardType', 'ChecklistCardType']) {
            for (const banned of ['userId', 'status', 'version', 'reviewedBy', 'reviewedAt', 'rejectionReason', 'privateKey', 'publicKey', 'email', 'name', 'discordName']) {
                expect(fields(type)).not.toContain(banned);
            }
        }
    });

    it('never leaks an id, status or storage key in the response', async () => {
        await photo(alice);
        await setProfile(alice, true);
        const stored = (await CollectionPhoto.findOne({ userId: alice }).lean())!;
        const result = await graphql({
            schema,
            source: `{ publicCollection(username: "alice_cards") { username bio photos { id kind cardName imageUrl createdAt } } }`,
            contextValue: { isAuthenticated: false },
        });
        const text = JSON.stringify(result);
        expect(text).not.toContain(alice);
        expect(text).not.toContain(stored.privateKey);
        // The public copy appears only as its CDN link, never as a stored field.
        expect(text).not.toMatch(/publicKey|privateKey|userId/);
        expect(text).not.toMatch(/approved|pending|version/);
    });
});

describe('public copies', () => {
    it('publishes approved photos when a collection is turned on and deletes them when it is turned off', async () => {
        await photo(alice);
        await photo(alice, { status: 'pending' });
        expect(await publicFiles()).toEqual([]);

        await setProfile(alice, true);
        const [published] = await publicFiles();
        expect((await CollectionPhoto.findOne({ status: 'approved' }).lean())!.publicKey).toBe(published);

        await setProfile(alice, false);
        expect(await publicFiles()).toEqual([]);
        const hidden = (await CollectionPhoto.findOne({ status: 'approved' }).lean())!;
        expect(hidden.status).toBe('approved');
        expect(hidden.publicKey).toBeUndefined();

        // Back on: the approved photo comes back without another review.
        await setProfile(alice, true);
        expect(await publicFiles()).toHaveLength(1);
        expect((await page('alice_cards')).photos).toHaveLength(1);
    });

    it('lists an approval at once when the collection is public', async () => {
        await setProfile(alice, true);
        const id = await photo(alice, { status: 'pending' });
        expect((await page('alice_cards')).photos).toEqual([]);
        expect((await run(`mutation($id: ID!) { reviewCollectionPhoto(id: $id, version: 1, status: "approved") { success } }`, { id }, admin, 'admin'))
            .reviewCollectionPhoto.success).toBe(true);
        expect((await page('alice_cards')).photos.map((p: any) => p.id)).toEqual([id]);
    });

    it('drops a photo from every public list when it is taken down', async () => {
        const id = await photo(alice);
        await setProfile(alice, true);
        await run(`mutation($id: ID!) { reviewCollectionPhoto(id: $id, version: 1, status: "rejected", rejectionReason: "Not your photo") { success } }`, { id }, admin, 'admin');
        expect((await page('alice_cards')).photos).toEqual([]);
        expect(await artistPhotos()).toEqual([]);
        expect(await publicFiles()).toEqual([]);
    });

    it('never lists an approved photo of a collection that is off, even with a leftover copy', async () => {
        // A copy left behind by an interrupted sync: the setting still hides it.
        await photo(bob);
        const { key } = await storage.copyToPublic((await CollectionPhoto.findOne({ userId: bob }).lean())!.privateKey);
        await CollectionPhoto.updateOne({ userId: bob }, { $set: { publicKey: key } });
        await expect(page('bob_cards')).rejects.toThrow(NOT_FOUND);
        expect(await artistPhotos()).toEqual([]);
    });
});

describe('status checks behind the public copies', () => {
    it('never lists a pending, rejected or private photo, even one with a leftover copy', async () => {
        await setProfile(alice, true);
        for (const status of ['pending', 'rejected', 'private']) {
            const id = await photo(alice, { status, cardName: `Leftover ${status}` });
            const { key } = await storage.copyToPublic((await CollectionPhoto.findById(id).lean())!.privateKey);
            await CollectionPhoto.updateOne({ _id: id }, { $set: { publicKey: key } });
        }
        const result = await page('alice_cards');
        expect(result.photos).toEqual([]);
        expect(result.counts).toEqual({ signed: 0, altered: 0, painted_ap: 0 });
        expect(await artistPhotos()).toEqual([]);
    });
});

describe('publicCollections', () => {
    const DIRECTORY = `query($o: Int, $l: Int) { publicCollections(offset: $o, limit: $l) {
        hasMore collections { username bio photoCount coverUrl coverWidth coverHeight } } }`;
    const directory = async (args: { offset?: number; limit?: number } = {}) =>
        (await run(DIRECTORY, { o: args.offset ?? null, l: args.limit ?? null }, signedOut)).publicCollections;

    it('works signed out and lists public collections by username, with photo counts and the first photo', async () => {
        await User.updateOne({ _id: carol }, { $set: { username: 'carol_cards' } });
        await photo(bob, { cardName: 'Older', age: 3 });
        const newest = await photo(bob, { cardName: 'Newest', age: 1 });
        await photo(bob, { status: 'pending', age: 0 });
        await photo(alice, { status: 'private' });
        await setProfile(bob, true, { bio: 'Tedin and Guay' });
        await setProfile(alice, true);
        await setProfile(carol, false);

        const result = await directory();
        expect(result.hasMore).toBe(false);
        expect(result.collections.map((c: any) => [c.username, c.photoCount])).toEqual([['alice_cards', 0], ['bob_cards', 2]]);
        expect(result.collections[0]).toMatchObject({ bio: '', coverUrl: null, coverWidth: null, coverHeight: null });
        const bobs = result.collections[1];
        expect(bobs).toMatchObject({ bio: 'Tedin and Guay', coverWidth: 80, coverHeight: 60 });
        const stored = (await CollectionPhoto.findById(newest).lean())!;
        expect(bobs.coverUrl).toBe(`http://photos.test/local-photos/public/${stored.publicKey}`);
    });

    it("uses the owner's chosen first photo as the cover", async () => {
        const first = await photo(bob, { cardName: 'Chosen', age: 5 });
        const second = await photo(bob, { cardName: 'Newer', age: 1 });
        await CollectionPhoto.updateOne({ _id: first }, { $set: { position: 0 } });
        await CollectionPhoto.updateOne({ _id: second }, { $set: { position: 1 } });
        await setProfile(bob, true);
        const stored = (await CollectionPhoto.findById(first).lean())!;
        expect((await directory()).collections[0].coverUrl).toContain(stored.publicKey);
    });

    it('pages, 48 at most', async () => {
        await setProfile(alice, true);
        await setProfile(bob, true);
        await User.updateOne({ _id: admin }, { $set: { collectionPublic: true } });
        const first = await directory({ limit: 2 });
        expect(first.collections.map((c: any) => c.username)).toEqual(['alice_cards', 'bob_cards']);
        expect(first.hasMore).toBe(true);
        const rest = await directory({ offset: 2, limit: 1000 });
        expect(rest).toEqual({ hasMore: false, collections: [expect.objectContaining({ username: 'the_admin' })] });
    });
});

describe('artistCollectionPhotos', () => {
    it('works signed out and lists approved photos from public collections only, newest first', async () => {
        await photo(alice, { cardName: 'Alice old', age: 4 });
        await photo(alice, { cardName: 'Alice new', age: 1 });
        await photo(alice, { cardName: 'Alice pending', status: 'pending' });
        await photo(alice, { cardName: 'Alice private', status: 'private' });
        await photo(alice, { cardName: 'Alice rejected', status: 'rejected' });
        await photo(alice, { cardName: 'Other artist', artists: [new Types.ObjectId().toString()] });
        await photo(bob, { cardName: 'Bob, collection off' });
        await photo(admin, { cardName: 'Admin', age: 2 });
        await setProfile(alice, true);
        await setProfile(admin, true);

        expect((await artistPhotos()).map((p: any) => [p.cardName, p.username])).toEqual([
            ['Alice new', 'alice_cards'], ['Admin', 'the_admin'], ['Alice old', 'alice_cards'],
        ]);
        expect((await artistPhotos(artistId, 1)).map((p: any) => p.cardName)).toEqual(['Alice new']);
        expect(await artistPhotos('not-an-id')).toEqual([]);

        await setProfile(admin, false);
        expect((await artistPhotos()).map((p: any) => p.username)).toEqual(['alice_cards', 'alice_cards']);
    });
});

describe('publicPhotoCount on event attendees', () => {
    const ATTENDEES = `query($e: ID!) { eventAttendees(eventId: $e) { attendees { username publicPhotoCount } } }`;
    let eventId: string;
    const end = new Date(Date.now() + 10 * 86_400_000).toUTCString();

    beforeEach(async () => {
        eventId = String((await SigningEvent.create({ name: 'Test Con', city: 'Reno', startDate: end, endDate: end }))._id);
        await User.updateMany({ _id: { $in: [alice, bob, admin] } }, { $set: { attendingEvents: [eventId], sharedEvents: [eventId] } });
    });

    it('counts approved photos for public collections in one grouped query, and is null for the rest', async () => {
        await photo(alice);
        await photo(alice, { kind: 'altered' });
        await photo(alice, { status: 'pending' });
        await photo(alice, { status: 'private' });
        await photo(bob);   // collection off
        await setProfile(alice, true);
        await setProfile(admin, true);   // public, no photos

        const aggregate = jest.spyOn(CollectionPhoto, 'aggregate');
        const { attendees } = (await run(ATTENDEES, { e: eventId }, bob)).eventAttendees;
        expect(aggregate).toHaveBeenCalledTimes(1);
        aggregate.mockRestore();
        expect(attendees).toEqual([
            { username: 'alice_cards', publicPhotoCount: 2 },
            { username: 'bob_cards', publicPhotoCount: null },
            { username: 'the_admin', publicPhotoCount: 0 },
        ]);

        await setProfile(alice, false);
        expect((await run(ATTENDEES, { e: eventId }, bob)).eventAttendees.attendees[0]).toEqual({ username: 'alice_cards', publicPhotoCount: null });
    });
});

describe('reportCollection', () => {
    beforeEach(() => setProfile(alice, true));

    it('needs sign-in', async () => {
        await expect(report(signedOut, 'alice_cards')).rejects.toThrow('Authentication required');
    });

    it('takes the whole page or one photo, once each while open', async () => {
        const id = await photo(alice);
        await setProfile(alice, true);
        expect(await report(bob, 'alice_cards')).toEqual({ success: true, message: 'Thanks. An admin will look at this.' });
        expect(await report(bob, 'alice_cards', id)).toMatchObject({ success: true });
        await expect(report(bob, 'alice_cards')).rejects.toThrow("You've already reported this collection. An admin will look at it.");
        await expect(report(bob, 'alice_cards', id)).rejects.toThrow("You've already reported this photo. An admin will look at it.");
        // Someone else can report the same thing.
        expect(await report(carol, 'alice_cards', id)).toMatchObject({ success: true });

        const stored = await CollectionReport.find({ reporterId: bob }).sort({ createdAt: 1 }).lean();
        expect(stored.map((r) => [String(r.ownerId), r.photoId && String(r.photoId)])).toEqual([[alice, null], [alice, id]]);
    });

    it('can be sent again once an admin resolves it', async () => {
        await report(bob, 'alice_cards');
        const [open] = (await run(REPORTS, {}, admin, 'admin')).collectionReports;
        expect((await run(`mutation($id: ID!) { resolveCollectionReport(id: $id) { success } }`, { id: open.id }, admin, 'admin')).resolveCollectionReport.success).toBe(true);
        expect(await report(bob, 'alice_cards')).toMatchObject({ success: true });
    });

    it("only reports public collections and their approved photos, and not your own", async () => {
        const hidden = await photo(alice, { status: 'pending' });
        const priv = await photo(alice, { status: 'private' });
        await expect(report(bob, 'nobody_here')).rejects.toThrow(NOT_FOUND);
        await expect(report(alice, 'bob_cards')).rejects.toThrow(NOT_FOUND);   // Bob's is off
        for (const id of [hidden, priv, new Types.ObjectId().toString(), 'junk']) {
            await expect(report(bob, 'alice_cards', id)).rejects.toThrow('Photo not found.');
        }
        await expect(report(alice, 'alice_cards')).rejects.toThrow("You can't report your own collection.");
        await expect(report(bob, 'alice_cards', undefined, 'bad')).rejects.toThrow("Tell us what's wrong in a sentence or two.");
        await expect(report(bob, 'alice_cards', undefined, 'x'.repeat(1001))).rejects.toThrow('Reports are limited to 1000 characters.');
        expect(await CollectionReport.countDocuments()).toBe(0);
    });
});

describe('collectionReports and resolveCollectionReport', () => {
    it('are admin only', async () => {
        await expect(run(REPORTS, {}, bob)).rejects.toThrow('Admin privileges required');
        await expect(run(REPORTS, {}, signedOut)).rejects.toThrow();
        await expect(run(`mutation { resolveCollectionReport(id: "${new Types.ObjectId()}") { success } }`, {}, bob)).rejects.toThrow('Admin privileges required');
    });

    it('lists open reports oldest first, and resolves them', async () => {
        const id = await photo(alice, { cardName: 'Reported' });
        await setProfile(alice, true);
        await report(bob, 'alice_cards', id, 'This photo shows an address.');
        await report(carol, 'alice_cards', undefined, 'The whole page is spam.');

        const reports = (await run(REPORTS, {}, admin, 'admin')).collectionReports;
        expect(reports).toEqual([
            expect.objectContaining({ username: 'alice_cards', photoId: id, reason: 'This photo shows an address.', reporterUsername: 'bob_cards', photo: { cardName: 'Reported', status: 'approved' }, resolvedAt: null }),
            expect.objectContaining({ username: 'alice_cards', photoId: null, reason: 'The whole page is spam.', reporterUsername: null, photo: null }),
        ]);

        const resolve = async (reportId: string) =>
            (await run(`mutation($id: ID!) { resolveCollectionReport(id: $id) { success message } }`, { id: reportId }, admin, 'admin')).resolveCollectionReport;
        expect(await resolve(reports[0].id)).toEqual({ success: true, message: null });
        expect(await resolve(reports[0].id)).toEqual({ success: false, message: 'Report not found, or already resolved.' });
        expect(await resolve('junk')).toMatchObject({ success: false });
        const after = await CollectionReport.findById(reports[0].id).lean();
        expect(after).toMatchObject({ open: false });
        expect(String(after!.resolvedBy)).toBe(admin);
        expect((await run(REPORTS, {}, admin, 'admin')).collectionReports.map((r: any) => r.id)).toEqual([reports[1].id]);
    });
});
