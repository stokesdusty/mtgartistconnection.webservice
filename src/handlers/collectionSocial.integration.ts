import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import CollectionComment from '../models/CollectionComment';
import CollectionLike from '../models/CollectionLike';
import CollectionPhoto from '../models/CollectionPhoto';
import User from '../models/User';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { DAILY_COMMENT_LIMIT } from '../services/collectionSocial';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Likes and comments on public collections and their photos, against a real MongoDB.
// alice owns the collection; bob likes and comments; organizer is the admin.

useTestDatabase();
let alice: string;
let bob: string;
let admin: string;
let dir: string;

const NOT_FOUND = 'Collection not found.';

/** A photo straight into the database; approved ones look published (they have a publicKey). */
const photo = async (userId: string, status = 'approved') => String((await CollectionPhoto.create({
    userId, kind: 'signed', cardName: 'Sol Ring', artistIds: [], status, privateKey: `p/${Math.random()}`,
    width: 80, height: 60, ...(status === 'approved' && { publicKey: `pub/${Math.random()}.jpg` }),
}))._id);

const LIKE = `mutation($u: String!, $p: ID, $l: Boolean!) { likeCollection(username: $u, photoId: $p, liked: $l) { likeCount likedByMe } }`;
const like = async (userId: string | undefined, photoId: string | null, liked = true, username = 'alice_cards') =>
    (await run(LIKE, { u: username, p: photoId, l: liked }, userId)).likeCollection;

const ADD = `mutation($u: String!, $p: ID, $b: String!) { addCollectionComment(username: $u, photoId: $p, body: $b) { id username body createdAt canDelete } }`;
const comment = async (userId: string | undefined, photoId: string | null, body = 'Lovely Tedin signature!', username = 'alice_cards') =>
    (await run(ADD, { u: username, p: photoId, b: body }, userId)).addCollectionComment;

const LIST = `query($u: String!, $p: ID, $o: Int) { collectionComments(username: $u, photoId: $p, offset: $o) { comments { id username body canDelete } hasMore } }`;
const comments = async (userId: string | undefined, photoId: string | null = null, { offset, role, username = 'alice_cards' }: { offset?: number; role?: string; username?: string } = {}) =>
    (await run(LIST, { u: username, p: photoId, o: offset ?? null }, userId, role)).collectionComments;

const DELETE = `mutation($id: ID!) { deleteCollectionComment(id: $id) { success message } }`;
const remove = async (userId: string, id: string, role = 'user') => (await run(DELETE, { id }, userId, role)).deleteCollectionComment;

const PAGE = `query($u: String!) { publicCollection(username: $u) { likeCount commentCount likedByMe photos { id likeCount commentCount likedByMe } } }`;
const page = async (userId?: string) => (await run(PAGE, { u: 'alice_cards' }, userId)).publicCollection;

beforeAll(async () => {
    ({ alice, bob, organizer: admin } = users);
    await Promise.all([CollectionLike.init(), CollectionComment.init()]);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-social-'));
    setPhotoStorageForTests(new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret'));
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await Promise.all([CollectionPhoto.deleteMany({}), CollectionLike.deleteMany({}), CollectionComment.deleteMany({})]);
    await User.updateMany({}, { $unset: { username: 1 }, $set: { collectionPublic: false } });
    await User.updateOne({ _id: alice }, { $set: { username: 'alice_cards', collectionPublic: true } });
    await User.updateOne({ _id: bob }, { $set: { username: 'bob_cards' } });
    await User.updateOne({ _id: admin }, { $set: { username: 'the_admin' } });
});

describe('likeCollection', () => {
    it('likes and unlikes the collection and a photo, once per person', async () => {
        const p = await photo(alice);
        expect(await like(bob, null)).toEqual({ likeCount: 1, likedByMe: true });
        expect(await like(bob, null)).toEqual({ likeCount: 1, likedByMe: true });
        expect(await like(admin, null)).toEqual({ likeCount: 2, likedByMe: true });
        expect(await like(bob, p)).toEqual({ likeCount: 1, likedByMe: true });
        expect(await like(bob, null, false)).toEqual({ likeCount: 1, likedByMe: false });
        // Taking back a like that isn't there is fine.
        expect(await like(bob, null, false)).toEqual({ likeCount: 1, likedByMe: false });
        expect(await CollectionLike.countDocuments()).toBe(2);
    });

    it('needs a sign-in, a public collection and a public photo of that collection', async () => {
        const p = await photo(alice);
        await expect(like(undefined, null)).rejects.toThrow();
        await expect(like(bob, null, true, 'bob_cards')).rejects.toThrow(NOT_FOUND);
        await expect(like(bob, null, true, 'nobody_here')).rejects.toThrow(NOT_FOUND);
        await expect(like(bob, await photo(alice, 'pending'))).rejects.toThrow('Photo not found.');
        await expect(like(bob, await photo(bob))).rejects.toThrow('Photo not found.');
        await expect(like(bob, 'not-an-id')).rejects.toThrow('Photo not found.');
        await User.updateOne({ _id: alice }, { $set: { collectionPublic: false } });
        await expect(like(bob, p)).rejects.toThrow(NOT_FOUND);
        expect(await CollectionLike.countDocuments()).toBe(0);
    });
});

describe('comments', () => {
    it('posts and lists comments oldest first, with the author username and no account ids', async () => {
        const first = await comment(bob, null, '  First!\n\n\n\nGreat   binder.  ');
        expect(first).toMatchObject({ username: 'bob_cards', body: 'First!\n\nGreat binder.', canDelete: true });
        expect(typeof first.createdAt).toBe('string');
        await comment(admin, null, 'Second');
        const p = await photo(alice);
        await comment(bob, p, 'On the photo');

        const signedOut = await comments(undefined);
        expect(signedOut.comments.map((c: any) => [c.username, c.body, c.canDelete]))
            .toEqual([['bob_cards', 'First!\n\nGreat binder.', false], ['the_admin', 'Second', false]]);
        expect(signedOut.hasMore).toBe(false);
        expect((await comments(undefined, p)).comments.map((c: any) => c.body)).toEqual(['On the photo']);
    });

    it('says who may remove each comment: its author, the owner and admins', async () => {
        await comment(bob, null, 'From bob');
        await comment(admin, null, 'From the admin');
        const canDelete = async (userId: string, role?: string) => (await comments(userId, null, { role })).comments.map((c: any) => c.canDelete);
        expect(await canDelete(bob)).toEqual([true, false]);
        expect(await canDelete(alice)).toEqual([true, true]);
        expect(await canDelete(admin, 'admin')).toEqual([true, true]);
    });

    it('lets the author, the owner or an admin remove a comment, and no one else', async () => {
        await User.updateOne({ _id: admin }, { $set: { collectionPublic: true } });
        const a = await comment(bob, null, 'One');
        const b = await comment(bob, null, 'Two');
        const c = await comment(bob, null, 'Three');
        // On someone else's collection, alice is just a visitor.
        const elsewhere = await comment(bob, null, 'Elsewhere', 'the_admin');
        expect(await remove(alice, elsewhere.id)).toEqual({ success: false, message: "You can't remove that comment." });
        expect(await remove(admin, a.id)).toEqual({ success: false, message: "You can't remove that comment." });

        expect(await remove(bob, a.id)).toEqual({ success: true, message: null });
        expect(await remove(alice, b.id)).toEqual({ success: true, message: null });
        // Removing still works after the collection goes private.
        await User.updateOne({ _id: alice }, { $set: { collectionPublic: false } });
        expect(await remove(admin, c.id, 'admin')).toEqual({ success: true, message: null });
        expect(await remove(bob, c.id)).toEqual({ success: false, message: 'Comment not found.' });
        expect(await remove(bob, 'nope')).toEqual({ success: false, message: 'Comment not found.' });
        expect(await CollectionComment.countDocuments()).toBe(1);
    });

    it('checks the comment, the author and the collection', async () => {
        await expect(comment(undefined, null)).rejects.toThrow();
        await expect(comment(bob, null, '   ')).rejects.toThrow('Write a comment first.');
        await expect(comment(bob, null, 'x'.repeat(501))).rejects.toThrow('Keep comments to 500 characters.');
        await expect(comment(bob, null, 'email me at bob@example.com')).rejects.toThrow("Comments can't include");
        await expect(comment(bob, null, 'Hi', 'bob_cards')).rejects.toThrow(NOT_FOUND);
        await expect(comment(bob, await photo(alice, 'rejected'))).rejects.toThrow('Photo not found.');
        await User.updateOne({ _id: bob }, { $unset: { username: 1 } });
        await expect(comment(bob, null)).rejects.toThrow('Choose a username before commenting.');
        await User.updateOne({ _id: alice }, { $set: { collectionPublic: false } });
        await expect(comments(undefined)).rejects.toThrow(NOT_FOUND);
        expect(await CollectionComment.countDocuments()).toBe(0);
    });

    it(`limits each person to ${DAILY_COMMENT_LIMIT} comments a day`, async () => {
        await CollectionComment.insertMany(Array.from({ length: DAILY_COMMENT_LIMIT }, () => ({ authorId: bob, ownerId: alice, photoId: null, body: 'Hi' })));
        await expect(comment(bob, null)).rejects.toThrow('comments a day');
        await CollectionComment.collection.updateMany({}, { $set: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
        expect((await comment(bob, null)).body).toBe('Lovely Tedin signature!');
    });

    it('pages long threads', async () => {
        const base = Date.now() - 86_400_000 * 3;
        await CollectionComment.insertMany(Array.from({ length: 55 }, (_, i) => ({
            authorId: bob, ownerId: alice, photoId: null, body: `#${i}`, createdAt: new Date(base + i * 1000),
        })), { timestamps: false } as any);
        const first = await comments(undefined);
        expect(first.comments).toHaveLength(50);
        expect(first.comments[0].body).toBe('#0');
        expect(first.hasMore).toBe(true);
        const rest = await comments(undefined, null, { offset: 50 });
        expect(rest.comments.map((c: any) => c.body)).toEqual(['#50', '#51', '#52', '#53', '#54']);
        expect(rest.hasMore).toBe(false);
    });
});

describe('counts on the public page', () => {
    it('shows likes, comments and the viewer’s own likes for the collection and each photo', async () => {
        const p1 = await photo(alice);
        const p2 = await photo(alice);
        await like(bob, null);
        await like(admin, null);
        await like(bob, p1);
        await comment(bob, null, 'Nice');
        await comment(admin, p1, 'Ooh');
        await comment(bob, p1, 'Agreed');

        const asBob = await page(bob);
        expect(asBob).toMatchObject({ likeCount: 2, commentCount: 1, likedByMe: true });
        const byId = (pg: any) => Object.fromEntries(pg.photos.map((x: any) => [x.id, [x.likeCount, x.commentCount, x.likedByMe]]));
        expect(byId(asBob)).toEqual({ [p1]: [1, 2, true], [p2]: [0, 0, false] });

        const anon = await page();
        expect(anon).toMatchObject({ likeCount: 2, commentCount: 1, likedByMe: false });
        expect(byId(anon)).toEqual({ [p1]: [1, 2, false], [p2]: [0, 0, false] });
    });

    it('removes a photo’s likes and comments when the photo is deleted', async () => {
        const p = await photo(alice);
        await like(bob, p);
        await like(bob, null);
        await comment(bob, p, 'Bye');
        const quiet = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            expect((await run(`mutation($id: ID!) { deleteCollectionPhoto(id: $id) { success } }`, { id: p }, alice)).deleteCollectionPhoto.success).toBe(true);
        } finally {
            quiet.mockRestore();
        }
        expect(await CollectionLike.countDocuments()).toBe(1);
        expect(await CollectionComment.countDocuments()).toBe(0);
    });
});
