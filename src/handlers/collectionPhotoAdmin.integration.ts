import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import Artist from '../models/Artist';
import CollectionPhoto from '../models/CollectionPhoto';
import PhotoUpload from '../models/PhotoUpload';
import User from '../models/User';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Admin review of collection photos (SOCIAL_FEATURES.md, Part 2): the review queue, approval
// (which publishes a copy), rejection and take-downs, with photos in a temporary folder.

useTestDatabase();
let admin: string;
let alice: string;
let bob: string;
let dir: string;
let storage: LocalPhotoStorage;

const CHANGED = 'This photo changed. Reload and look again.';

const files = async (sub: 'private' | 'public'): Promise<string[]> => {
    const root = path.join(dir, sub);
    try {
        const entries = await fs.readdir(root, { recursive: true }) as string[];
        const out: string[] = [];
        for (const e of entries) if ((await fs.stat(path.join(root, e))).isFile()) out.push(e.replace(/\\/g, '/'));
        return out.sort();
    } catch {
        return [];
    }
};

const png = async (shade = 120) =>
    (await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: shade, g: 60, b: 200 } } }).png().toBuffer()).toString('base64');

const add = async (userId: string, isPublic = true, note = 'Silver sharpie') =>
    (await run(`mutation($i: PhotoInput!, $b: String!) { addCollectionPhoto(input: $i, base64Data: $b) { id version status } }`,
        { i: { kind: 'signed', cardName: "Gaea's Liege", note, isPublic }, b: await png() }, userId)).addCollectionPhoto;
const edit = async (userId: string, id: string, note: string, image?: string) =>
    (await run(`mutation($id: ID!, $i: PhotoInput!, $b: String) { updateCollectionPhoto(id: $id, input: $i, base64Data: $b) { id version status } }`,
        { id, i: { kind: 'signed', cardName: "Gaea's Liege", note, isPublic: true }, b: image ?? null }, userId)).updateCollectionPhoto;
const mine = async (userId: string) =>
    (await run(`{ myCollectionPhotos { id status rejectionReason artistIds } }`, {}, userId)).myCollectionPhotos;

const QUEUE = `query($l: Int) { pendingCollectionPhotos(limit: $l) { id version cardName status imageUrl submitterUsername submitterApprovedCount } }`;
const queue = async (limit?: number, userId = admin, role = 'admin') =>
    (await run(QUEUE, { l: limit ?? null }, userId, role)).pendingCollectionPhotos;
const count = async (userId = admin, role = 'admin') =>
    (await run(`{ pendingCollectionPhotoCount }`, {}, userId, role)).pendingCollectionPhotoCount;
const review = async (id: string, version: number, status: string, extra: { reason?: string | null; artistIds?: string[]; userId?: string; role?: string } = {}) =>
    (await run(
        `mutation($id: ID!, $v: Int!, $s: String!, $r: String, $a: [ID!]) { reviewCollectionPhoto(id: $id, version: $v, status: $s, rejectionReason: $r, artistIds: $a) { success message } }`,
        { id, v: version, s: status, r: extra.reason ?? null, a: extra.artistIds ?? null },
        extra.userId ?? admin, extra.role ?? 'admin',
    )).reviewCollectionPhoto;
const stored = (id: string) => CollectionPhoto.findById(id).lean();

beforeAll(async () => {
    ({ organizer: admin, alice, bob } = users);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-review-'));
    storage = new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret');
    setPhotoStorageForTests(storage);
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await Promise.all([CollectionPhoto.deleteMany({}), PhotoUpload.deleteMany({}), Artist.deleteMany({})]);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    // Approval only publishes a copy while the owner's collection is public (Part 3).
    await User.updateOne({ _id: alice }, { $set: { username: 'quiet_owl', collectionPublic: true } });
    await User.updateOne({ _id: bob }, { $set: { username: 'loud_owl' } });
});

afterEach(() => jest.restoreAllMocks());

describe('who can review', () => {
    it('refuses everyone but admins', async () => {
        const photo = await add(alice);
        for (const [userId, role] of [[alice, 'user'], [undefined, 'user']] as const) {
            await expect(queue(undefined, userId as string, role)).rejects.toThrow(/Authentication required|Admin privileges required/);
            await expect(count(userId as string, role)).rejects.toThrow(/Authentication required|Admin privileges required/);
            await expect(review(photo.id, 1, 'approved', { userId: userId as string, role })).rejects.toThrow(/Authentication required|Admin privileges required/);
        }
        // Not even your own photo.
        await expect(review(photo.id, 1, 'approved', { userId: alice, role: 'user' })).rejects.toThrow('Admin privileges required');
        expect((await stored(photo.id))!.status).toBe('pending');
        expect(await files('public')).toEqual([]);
    });
});

describe('the queue', () => {
    it('lists pending photos oldest first, with the submitter', async () => {
        const first = await add(alice, true, 'first');
        const second = await add(bob, true, 'second');
        const third = await add(alice, true, 'third');
        await review(third.id, 1, 'approved');
        await CollectionPhoto.updateOne({ _id: first.id }, { $set: { createdAt: new Date(Date.now() - 60_000) } });

        const pending = await queue();
        expect(pending.map((p: any) => p.id)).toEqual([first.id, second.id]);
        expect(pending[0]).toMatchObject({ status: 'pending', submitterUsername: 'quiet_owl', submitterApprovedCount: 1 });
        expect(pending[1]).toMatchObject({ submitterUsername: 'loud_owl', submitterApprovedCount: 0 });
        expect(pending[0].imageUrl).toContain('/local-photos/private/');
        expect(await count()).toBe(2);
        expect(await queue(1)).toHaveLength(1);
    });

    it('never shows private, approved or rejected photos', async () => {
        await add(alice, false);
        const approved = await add(alice);
        const rejected = await add(bob);
        await review(approved.id, 1, 'approved');
        await review(rejected.id, 1, 'rejected', { reason: 'Blurry' });
        expect(await queue()).toEqual([]);
        expect(await count()).toBe(0);
    });

    it("never shows the owner's name or email", async () => {
        await add(alice);
        const body = JSON.stringify(await queue());
        const owner = (await User.findById(alice).lean())!;
        expect(body).not.toContain(owner.email);
        expect(body).not.toContain(`"${owner.name}"`);
    });
});

describe('approving', () => {
    it('publishes a copy, then marks it approved and records the reviewer', async () => {
        const photo = await add(alice);
        expect(await review(photo.id, 1, 'approved')).toEqual({ success: true, message: null });

        const after = (await stored(photo.id))!;
        expect(after).toMatchObject({ status: 'approved', version: 1 });
        expect(String(after.reviewedBy)).toBe(admin);
        expect(Date.now() - after.reviewedAt!.getTime()).toBeLessThan(10_000);
        expect(await files('public')).toEqual([after.publicKey]);
        expect(await mine(alice)).toEqual([expect.objectContaining({ status: 'approved', rejectionReason: null })]);
    });

    it("approves without publishing while the owner's collection is off", async () => {
        await User.updateOne({ _id: alice }, { $set: { collectionPublic: false } });
        const photo = await add(alice);
        expect(await review(photo.id, 1, 'approved')).toEqual({ success: true, message: null });

        const after = (await stored(photo.id))!;
        expect(after.status).toBe('approved');
        expect(after.publicKey).toBeUndefined();
        expect(await files('public')).toEqual([]);
    });

    it('refuses a version the admin did not see, without publishing it', async () => {
        const photo = await add(alice);
        await edit(alice, photo.id, 'Swapped details');   // version 2
        expect(await review(photo.id, 1, 'approved')).toEqual({ success: false, message: CHANGED });
        expect((await stored(photo.id))!).toMatchObject({ status: 'pending', version: 2 });
        expect(await files('public')).toEqual([]);
        expect(await review(photo.id, 2, 'approved')).toMatchObject({ success: true });
    });

    it('deletes the copy if the image is swapped while it is being published', async () => {
        const photo = await add(alice);
        const realCopy = storage.copyToPublic.bind(storage);
        jest.spyOn(storage, 'copyToPublic').mockImplementationOnce(async (key) => {
            const copy = await realCopy(key);
            await edit(alice, photo.id, 'Swapped mid-review', await png(10));
            return copy;
        });

        expect(await review(photo.id, 1, 'approved')).toEqual({ success: false, message: CHANGED });
        expect((await stored(photo.id))!).toMatchObject({ status: 'pending', version: 2 });
        expect((await stored(photo.id))!.publicKey).toBeUndefined();
        expect(await files('public')).toEqual([]);
    });

    it('leaves the photo pending if the copy fails', async () => {
        const photo = await add(alice);
        jest.spyOn(storage, 'copyToPublic').mockRejectedValueOnce(new Error('S3 unavailable'));
        jest.spyOn(console, 'error').mockImplementation(() => undefined);

        const result = await review(photo.id, 1, 'approved');
        expect(result.success).toBe(false);
        expect(result.message).toMatch(/still waiting for review/);
        const after = (await stored(photo.id))!;
        expect(after.status).toBe('pending');
        expect(after.publicKey).toBeUndefined();
        expect(after.reviewedAt).toBeUndefined();
        expect(await files('public')).toEqual([]);
        expect((await queue()).map((p: any) => p.id)).toEqual([photo.id]);
    });

    it('can never approve a private photo', async () => {
        const photo = await add(alice, false);
        expect(await review(photo.id, 1, 'approved')).toEqual({ success: false, message: 'Photo not found.' });
        expect(await review(photo.id, 1, 'rejected', { reason: 'No' })).toEqual({ success: false, message: 'Photo not found.' });
        expect((await stored(photo.id))!.status).toBe('private');
        expect(await files('public')).toEqual([]);
    });

    it("won't approve twice or approve a rejected photo", async () => {
        const approved = await add(alice);
        await review(approved.id, 1, 'approved');
        expect(await review(approved.id, 1, 'approved')).toEqual({ success: false, message: "This photo isn't waiting for review." });
        expect(await files('public')).toHaveLength(1);

        const rejected = await add(alice);
        await review(rejected.id, 1, 'rejected', { reason: 'Blurry' });
        expect(await review(rejected.id, 1, 'approved')).toMatchObject({ success: false });
        expect((await stored(rejected.id))!.status).toBe('rejected');
    });

    it('can correct the linked artists while approving', async () => {
        const artist = await Artist.create({ name: 'Rebecca Guay' });
        const photo = await add(alice);
        expect(await review(photo.id, 1, 'approved', { artistIds: [String(artist._id)] })).toMatchObject({ success: true });
        expect((await mine(alice))[0].artistIds).toEqual([String(artist._id)]);
        expect(await review((await add(alice)).id, 1, 'approved', { artistIds: ['64b000000000000000000099'] }))
            .toEqual({ success: false, message: "One of those artists couldn't be found." });
    });

    it('checks the status and the id', async () => {
        const photo = await add(alice);
        expect(await review(photo.id, 1, 'maybe')).toEqual({ success: false, message: 'Status must be approved or rejected' });
        expect(await review('not-an-id', 1, 'approved')).toEqual({ success: false, message: 'Photo not found.' });
        expect(await review('64b000000000000000000099', 1, 'approved')).toEqual({ success: false, message: 'Photo not found.' });
    });
});

describe('rejecting', () => {
    it('needs a reason, which the owner sees', async () => {
        const photo = await add(alice);
        expect(await review(photo.id, 1, 'rejected')).toEqual({ success: false, message: 'Give a reason for the rejection. The owner will see it.' });
        expect(await review(photo.id, 1, 'rejected', { reason: '   ' })).toMatchObject({ success: false });
        expect(await review(photo.id, 1, 'rejected', { reason: 'x'.repeat(281) })).toMatchObject({ success: false, message: expect.stringContaining('280') });
        expect((await stored(photo.id))!.status).toBe('pending');

        expect(await review(photo.id, 1, 'rejected', { reason: '  Too blurry to   see the signature. ' })).toEqual({ success: true, message: null });
        expect(await mine(alice)).toEqual([expect.objectContaining({ status: 'rejected', rejectionReason: 'Too blurry to see the signature.' })]);
        const after = (await stored(photo.id))!;
        expect(String(after.reviewedBy)).toBe(admin);
        expect(after.reviewedAt).toBeInstanceOf(Date);
    });

    it("refuses a version the admin didn't see", async () => {
        const photo = await add(alice);
        await edit(alice, photo.id, 'Changed');
        expect(await review(photo.id, 1, 'rejected', { reason: 'Blurry' })).toEqual({ success: false, message: CHANGED });
        expect((await stored(photo.id))!.status).toBe('pending');
    });

    it('takes down an approved photo, removing the public copy', async () => {
        const photo = await add(alice);
        await review(photo.id, 1, 'approved');
        const { publicKey } = (await stored(photo.id))!;
        expect(await files('public')).toEqual([publicKey]);

        expect(await review(photo.id, 1, 'rejected', { reason: 'Shows a phone number on the card sleeve.' })).toMatchObject({ success: true });
        const after = (await stored(photo.id))!;
        expect(after).toMatchObject({ status: 'rejected', rejectionReason: 'Shows a phone number on the card sleeve.' });
        expect(after.publicKey).toBeUndefined();
        expect(await files('public')).toEqual([]);
        // The private original stays for the owner.
        expect(await files('private')).toEqual([after.privateKey]);
        expect(await mine(alice)).toEqual([expect.objectContaining({ status: 'rejected', rejectionReason: 'Shows a phone number on the card sleeve.' })]);
    });

    it('logs a public copy it could not remove on a take-down', async () => {
        const photo = await add(alice);
        await review(photo.id, 1, 'approved');
        const { publicKey } = (await stored(photo.id))!;
        jest.spyOn(storage, 'deletePublic').mockRejectedValueOnce(new Error('S3 unavailable'));
        const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        expect(await review(photo.id, 1, 'rejected', { reason: 'Take down' })).toMatchObject({ success: true });
        expect((await stored(photo.id))!.status).toBe('rejected');
        expect(log).toHaveBeenCalledWith(`Collection photo cleanup needed: couldn't delete public photo "${publicKey}"`, expect.any(Error));
    });

    it('lets the owner resubmit a rejected photo by changing it', async () => {
        const photo = await add(alice);
        await review(photo.id, 1, 'rejected', { reason: 'Blurry' });
        expect(await edit(alice, photo.id, 'Sharper', await png(200))).toMatchObject({ status: 'pending', version: 2 });
        expect((await queue()).map((p: any) => p.id)).toEqual([photo.id]);
        expect(await review(photo.id, 2, 'approved')).toMatchObject({ success: true });
        expect(await mine(alice)).toEqual([expect.objectContaining({ status: 'approved', rejectionReason: null })]);
    });
});
