import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import ActivityEvent from '../models/ActivityEvent';
import CollectionComment from '../models/CollectionComment';
import CollectionLike from '../models/CollectionLike';
import Notification from '../models/Notification';
import CollectionPhoto from '../models/CollectionPhoto';
import CollectionReport from '../models/CollectionReport';
import PageView from '../models/PageView';
import PhotoUpload from '../models/PhotoUpload';
import SigningEvent from '../models/SigningEvent';
import User from '../models/User';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// The social feature counters on the admin analytics page: each action is counted once,
// only when it really happens, and socialStats adds them up. Run with `npm run test:integration`.

useTestDatabase();
let alice: string;
let bob: string;
let admin: string;
let dir: string;

const STATS = `query($r: String) { socialStats(range: $r) { key count } }`;
const stats = async (range = 'all') => {
    const rows: { key: string; count: number }[] = (await run(STATS, { r: range }, admin, 'admin')).socialStats;
    return Object.fromEntries(rows.map((r) => [r.key, r.count]));
};
const events = async (type: string) =>
    (await ActivityEvent.find({ type }).lean()).map((e: any) => e.detail ?? null).sort();

const setUsername = (userId: string, username: string) =>
    run(`mutation($u: String!) { setUsername(username: $u) { username } }`, { u: username }, userId);
const setProfile = (userId: string, isPublic: boolean) =>
    run(`mutation($p: Boolean!) { setCollectionProfile(isPublic: $p, showChecklist: false) { collectionPublic } }`, { p: isPublic }, userId);
const png = async () =>
    (await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: 200, g: 200, b: 0 } } }).png().toBuffer()).toString('base64');
const addPhoto = async (userId: string, kind: string, isPublic: boolean) =>
    (await run(`mutation($i: PhotoInput!, $b: String!) { addCollectionPhoto(input: $i, base64Data: $b) { id version } }`, {
        i: { kind, cardName: 'Sol Ring', artistName: 'Mark Tedin', set: 'lea', collectorNumber: '1', isPublic },
        b: await png(),
    }, userId)).addCollectionPhoto;
const review = async (id: string, version: number, status: string, rejectionReason?: string) =>
    (await run(`mutation($id: ID!, $v: Int!, $s: String!, $r: String) { reviewCollectionPhoto(id: $id, version: $v, status: $s, rejectionReason: $r) { success message } }`,
        { id, v: version, s: status, r: rejectionReason }, admin, 'admin')).reviewCollectionPhoto;

beforeAll(async () => {
    ({ alice, bob, organizer: admin } = users);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'social-stats-'));
    setPhotoStorageForTests(new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret'));
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await Promise.all([
        ActivityEvent.deleteMany({}), CollectionPhoto.deleteMany({}), CollectionReport.deleteMany({}),
        PageView.deleteMany({}), PhotoUpload.deleteMany({}), SigningEvent.deleteMany({}),
        CollectionLike.deleteMany({}), CollectionComment.deleteMany({}), Notification.deleteMany({}),
    ]);
    await User.updateMany({}, {
        $unset: { username: 1, usernameChangedAt: 1 },
        $set: { collectionPublic: false, attendingEvents: [], sharedEvents: [], photoFolders: [] },
    });
});

it('is for admins only', async () => {
    await expect(run(STATS, {}, alice)).rejects.toThrow();
    await expect(run(STATS, {})).rejects.toThrow();
});

it('counts a first username and a change, but not saving the same name again', async () => {
    await setUsername(alice, 'quiet_owl');
    await setUsername(alice, 'quiet_owl');
    await User.updateOne({ _id: alice }, { $set: { usernameChangedAt: new Date(0) } });
    await setUsername(alice, 'loud_owl');
    expect(await events('username_chosen')).toEqual(['changed', 'first']);
    expect(await stats()).toMatchObject({ username_chosen: 2, total_usernames: 1 });
});

it('counts sharing a name on a going list once, however often it is repeated', async () => {
    const end = new Date(Date.now() + 10 * 86_400_000).toUTCString();
    const eventId = String((await SigningEvent.create({ name: 'Test Con', city: 'Reno', startDate: end, endDate: end }))._id);
    await setUsername(alice, 'quiet_owl');
    await run(`mutation($e: ID!) { setEventAttendance(eventId: $e, attending: true) { attendingEvents } }`, { e: eventId }, alice);
    const share = (sharing: boolean) =>
        run(`mutation($e: ID!, $s: Boolean!) { setEventNameSharing(eventId: $e, sharing: $s) { sharedEvents } }`, { e: eventId, s: sharing }, alice);
    const shared = await share(true);
    expect(shared.setEventNameSharing.sharedEvents).toEqual([eventId]);
    await share(true);
    await share(false);
    expect(await stats()).toMatchObject({ attendee_name_shared: 1 });
});

it('counts the public page turning on and off, not saves that leave it as it was', async () => {
    await setUsername(alice, 'quiet_owl');
    await setProfile(alice, true);
    await setProfile(alice, true);
    await setProfile(alice, false);
    await setProfile(alice, false);
    await setProfile(alice, true);
    expect(await stats()).toMatchObject({ collection_made_public: 2, collection_made_private: 1, total_public_collections: 1 });
});

it('counts uploads by type, and reviews by outcome', async () => {
    await setUsername(alice, 'quiet_owl');
    const first = await addPhoto(alice, 'signed', true);
    const second = await addPhoto(alice, 'altered', true);
    await addPhoto(alice, 'signed', false);
    expect(await events('photo_uploaded')).toEqual(['altered', 'signed', 'signed']);

    expect((await review(first.id, first.version, 'approved')).success).toBe(true);
    // A review that doesn't go through (already approved) isn't counted.
    expect((await review(first.id, first.version, 'approved')).success).toBe(false);
    expect((await review(second.id, second.version, 'rejected', 'Too blurry to read.')).success).toBe(true);
    expect((await review(first.id, first.version, 'rejected', 'Not a signed card.')).success).toBe(true);

    expect(await stats()).toMatchObject({
        photo_uploaded: 3, photo_approved: 1, photo_declined: 1, photo_taken_down: 1, total_photos_waiting: 0,
    });
});

it('counts reports, page loads of public collections, and what is public right now', async () => {
    await setUsername(alice, 'quiet_owl');
    await setProfile(alice, true);
    const photo = await addPhoto(alice, 'signed', true);
    await review(photo.id, photo.version, 'approved');
    await addPhoto(alice, 'painted_ap', true);

    await run(`mutation($u: String!, $r: String!) { reportCollection(username: $u, reason: $r) { success } }`,
        { u: 'quiet_owl', r: 'This is not their collection.' }, bob);
    await run(`mutation($u: String!, $p: ID, $r: String!) { reportCollection(username: $u, photoId: $p, reason: $r) { success } }`,
        { u: 'quiet_owl', p: photo.id, r: 'This photo is from a store listing.' }, bob);
    expect(await events('collection_reported')).toEqual(['page', 'photo']);

    await PageView.create([
        { path: '/u/quiet_owl' }, { path: '/u/quiet_owl' }, { path: '/u/quiet_owl', bot: true },
        { path: '/yourcards' }, { path: '/u/quiet_owl/extra' },
    ]);
    await PageView.create({ path: '/u/quiet_owl', timestamp: new Date('2020-01-01') });

    expect(await stats('7d')).toMatchObject({
        collection_reported: 2, public_collection_view: 2,
        total_public_photos: 1, total_photos_waiting: 1, total_open_reports: 2, total_public_collections: 1,
    });
    expect((await stats('all')).public_collection_view).toBe(3);
});

it('counts likes, comments, removed comments, folders, reordering and notifications read', async () => {
    await setUsername(alice, 'quiet_owl');
    await setProfile(alice, true);
    const photo = await addPhoto(alice, 'signed', true);
    await review(photo.id, photo.version, 'approved');

    await setUsername(bob, 'bright_fox');
    const like = (p: string | null, liked = true) => run(
        `mutation($p: ID, $l: Boolean!) { likeCollection(username: "quiet_owl", photoId: $p, liked: $l) { likeCount } }`, { p, l: liked }, bob);
    await like(null);
    await like(null); // already liked: not counted again
    await like(photo.id);
    await like(photo.id, false);
    expect(await events('collection_liked')).toEqual(['page', 'photo']);

    const comment = async (userId: string, p: string | null) => (await run(
        `mutation($p: ID) { addCollectionComment(username: "quiet_owl", photoId: $p, body: "Lovely") { id } }`, { p }, userId)).addCollectionComment.id;
    const remove = (id: string, userId: string, role?: string) =>
        run(`mutation($id: ID!) { deleteCollectionComment(id: $id) { success } }`, { id }, userId, role as any);
    const c1 = await comment(bob, null);
    const c2 = await comment(bob, photo.id);
    const c3 = await comment(bob, photo.id);
    await remove(c1, bob);
    await remove(c2, alice);
    await remove(c3, admin, 'admin');
    expect(await events('collection_commented')).toEqual(['page', 'photo', 'photo']);
    expect(await events('comment_removed')).toEqual(['admin', 'author', 'owner']);

    await run(`mutation { createPhotoFolder(name: "Signed") { id } }`, {}, alice);
    await run(`mutation($ids: [ID!]!) { reorderCollectionPhotos(ids: $ids) { success } }`, { ids: [photo.id] }, alice);

    // Marking read counts only when something was unread.
    const READ = `mutation { markNotificationsRead }`;
    await run(READ, {}, alice);
    await run(READ, {}, alice);
    await run(READ, {}, bob);
    expect(await events('notifications_read')).toEqual([null]);

    expect(await stats()).toMatchObject({
        like_page: 1, like_photo: 1, comment_page: 1, comment_photo: 2,
        comment_removed_author: 1, comment_removed_owner: 1, comment_removed_admin: 1,
        photo_folder_created: 1, photos_reordered: 1, notifications_read: 1,
        total_likes: 1, total_comments: 0,
    });
});

it('counts loads of the collections directory', async () => {
    await PageView.create([{ path: '/collections' }, { path: '/collections' }, { path: '/collections', bot: true }]);
    expect((await stats()).collections_directory_view).toBe(2);
});

describe('emailStats', () => {
    const EMAIL = `query($r: String) { emailStats(range: $r) { key count } }`;
    const email = async (range = 'all') => {
        const rows: { key: string; count: number }[] = (await run(EMAIL, { r: range }, admin, 'admin')).emailStats;
        return Object.fromEntries(rows.map((r) => [r.key, r.count]));
    };

    it('is for admins only', async () => {
        await expect(run(EMAIL, {}, alice)).rejects.toThrow();
    });

    it('adds up daily emails, their sections, unsubscribes and who has each setting on', async () => {
        await ActivityEvent.create([
            { type: 'daily_email_sent' }, { type: 'daily_email_sent' },
            { type: 'daily_email_section', detail: 'activity' }, { type: 'daily_email_section', detail: 'events' },
            { type: 'daily_email_section', detail: 'events' },
            { type: 'unsubscribed', detail: 'all_updates' },
            { type: 'daily_email_sent', timestamp: new Date('2020-01-01') },
        ]);
        await User.updateMany({}, { $set: { 'emailPreferences.collectionActivity': false, 'emailPreferences.localSigningEvents': false } });
        await User.updateOne({ _id: alice }, { $set: { 'emailPreferences.collectionActivity': true, 'emailPreferences.localSigningEvents': true } });
        await User.updateOne({ _id: bob }, { $set: { 'emailPreferences.localSigningEvents': true } });

        expect(await email('7d')).toMatchObject({
            daily_email_sent: 2, 'section:activity': 1, 'section:events': 2, 'unsubscribed:all_updates': 1,
            'subscribers:collectionActivity': 1, 'subscribers:localSigningEvents': 2,
        });
        expect((await email('all')).daily_email_sent).toBe(3);
    });
});
