import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import CollectionComment from '../models/CollectionComment';
import CollectionLike from '../models/CollectionLike';
import CollectionPhoto from '../models/CollectionPhoto';
import Notification from '../models/Notification';
import User from '../models/User';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Notifications for likes and comments on a public collection, against a real MongoDB.
// alice owns the collection; bob, carol, dave and the organizer like and comment.

useTestDatabase();
let alice: string;
let bob: string;
let organizer: string;
let carol: string;
let dave: string;
let dir: string;

const photo = async (userId: string, cardName = 'Sol Ring') => String((await CollectionPhoto.create({
    userId, kind: 'signed', cardName, artistIds: [], status: 'approved', privateKey: `p/${Math.random()}`,
    publicKey: `pub/${Math.random()}.jpg`, width: 80, height: 60,
}))._id);

const LIKE = `mutation($p: ID, $l: Boolean!) { likeCollection(username: "alice_cards", photoId: $p, liked: $l) { likeCount } }`;
const like = (userId: string, photoId: string | null = null, liked = true) => run(LIKE, { p: photoId, l: liked }, userId);
const ADD = `mutation($p: ID, $b: String!) { addCollectionComment(username: "alice_cards", photoId: $p, body: $b) { id } }`;
const comment = async (userId: string, photoId: string | null = null, body = 'Nice!') => (await run(ADD, { p: photoId, b: body }, userId)).addCollectionComment.id as string;
const DELETE = `mutation($id: ID!) { deleteCollectionComment(id: $id) { success } }`;

const LIST = `query($o: Int) { myNotifications(offset: $o) { username unreadCount hasMore notifications { id type photoId cardName actors actorCount read updatedAt } } }`;
const mine = async (userId = alice, offset?: number) => (await run(LIST, { o: offset ?? null }, userId)).myNotifications;
const short = (n: any) => [n.type, n.cardName, n.actors, n.actorCount, n.read];
const COUNT = `{ unreadNotificationCount }`;
const READ = `mutation($ids: [ID!]) { markNotificationsRead(ids: $ids) }`;

beforeAll(async () => {
    ({ alice, bob, organizer } = users);
    const make = async (name: string) => String((await User.create({ username: name, email: `${name}@n.test`, password: 'not-a-real-hash' }))._id);
    carol = await make('carol_cards');
    dave = await make('dave_cards');
    await Promise.all([CollectionLike.init(), CollectionComment.init(), Notification.init()]);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'notifications-'));
    setPhotoStorageForTests(new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret'));
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await Promise.all([CollectionPhoto.deleteMany({}), CollectionLike.deleteMany({}), CollectionComment.deleteMany({}), Notification.deleteMany({})]);
    await User.updateOne({ _id: alice }, { $set: { username: 'alice_cards', collectionPublic: true } });
    await User.updateOne({ _id: bob }, { $set: { username: 'bob_cards' } });
    await User.updateOne({ _id: organizer }, { $set: { username: 'the_admin' } });
});

describe('notifications', () => {
    it('tells the owner about likes and comments, grouped while unread, newest person first', async () => {
        const p = await photo(alice);
        await like(bob);
        await like(carol);
        await like(dave);
        await comment(bob, p, 'Crisp!');
        // Liking again is no news, and the owner's own activity never is.
        await like(bob);
        await like(alice);
        await comment(alice, p, 'Thanks');

        const list = await mine();
        expect(list.username).toBe('alice_cards');
        expect(list.unreadCount).toBe(2);
        expect(list.notifications.map(short)).toEqual([
            ['collection_comment', 'Sol Ring', ['bob_cards'], 1, false],
            ['collection_like', null, ['dave_cards', 'carol_cards'], 3, false],
        ]);
        expect(list.notifications[0].photoId).toBe(p);
        expect((await run(COUNT, {}, alice)).unreadNotificationCount).toBe(2);
        expect((await run(COUNT, {}, undefined)).unreadNotificationCount).toBe(0);
        // Nobody else sees them.
        expect((await mine(bob)).notifications).toEqual([]);
    });

    it('starts a new notification once the last one is read', async () => {
        await like(bob);
        expect((await run(READ, {}, alice)).markNotificationsRead).toBe(0);
        await like(carol);
        const list = await mine();
        expect(list.notifications.map(short)).toEqual([
            ['collection_like', null, ['carol_cards'], 1, false],
            ['collection_like', null, ['bob_cards'], 1, true],
        ]);
    });

    it('marks only the ones asked for, and only your own', async () => {
        const p = await photo(alice);
        await like(bob);
        await like(bob, p);
        const [first, second] = (await mine()).notifications;
        expect((await run(READ, { ids: [first.id] }, bob)).markNotificationsRead).toBe(0);
        expect((await mine()).unreadCount).toBe(2);
        expect((await run(READ, { ids: [first.id, 'junk'] }, alice)).markNotificationsRead).toBe(1);
        expect((await mine()).notifications.map((n: any) => [n.id, n.read])).toEqual([[first.id, true], [second.id, false]]);
    });

    it('takes back unread likes, and removed comments from any notification', async () => {
        await like(bob);
        await like(carol);
        await like(bob, null, false);
        expect((await mine()).notifications.map(short)).toEqual([['collection_like', null, ['carol_cards'], 1, false]]);
        await like(carol, null, false);
        expect((await mine()).notifications).toEqual([]);

        const c1 = await comment(bob, null, 'One');
        const c2 = await comment(carol, null, 'Two');
        await comment(bob, null, 'Three');
        await run(READ, {}, alice);
        // carol's only comment goes, and so does she; bob still has one left.
        await run(DELETE, { id: c2 }, alice);
        await run(DELETE, { id: c1 }, bob);
        expect((await mine()).notifications.map(short)).toEqual([['collection_comment', null, ['bob_cards'], 1, true]]);
    });

    it('drops a deleted photo’s notifications', async () => {
        const p = await photo(alice);
        await like(bob, p);
        await comment(bob, p);
        await like(bob);
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            await run(`mutation($id: ID!) { deleteCollectionPhoto(id: $id) { success } }`, { id: p }, alice);
        } finally {
            quiet.mockRestore();
        }
        expect((await mine()).notifications.map(short)).toEqual([['collection_like', null, ['bob_cards'], 1, false]]);
    });

    it('needs a sign-in', async () => {
        await expect(run(LIST, {}, undefined)).rejects.toThrow();
        await expect(run(READ, {}, undefined)).rejects.toThrow();
    });
});

describe('publicCollectionPhoto', () => {
    const ONE = `query($u: String!, $p: ID!) { publicCollectionPhoto(username: $u, photoId: $p) { id cardName likeCount commentCount likedByMe } }`;
    it('shows one public photo with its counts, and nothing for private collections', async () => {
        const p = await photo(alice, 'Mox Pearl');
        await like(bob, p);
        await comment(carol, p);
        expect((await run(ONE, { u: 'alice_cards', p }, bob)).publicCollectionPhoto)
            .toEqual({ id: p, cardName: 'Mox Pearl', likeCount: 1, commentCount: 1, likedByMe: true });
        expect((await run(ONE, { u: 'alice_cards', p }, undefined)).publicCollectionPhoto.likedByMe).toBe(false);
        await expect(run(ONE, { u: 'bob_cards', p }, undefined)).rejects.toThrow('Collection not found.');
        await User.updateOne({ _id: alice }, { $set: { collectionPublic: false } });
        await expect(run(ONE, { u: 'alice_cards', p }, undefined)).rejects.toThrow('Collection not found.');
    });
});
