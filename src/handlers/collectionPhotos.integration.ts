import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import Artist from '../models/Artist';
import CollectionPhoto from '../models/CollectionPhoto';
import PhotoUpload from '../models/PhotoUpload';
import User from '../models/User';
import { DAILY_PHOTO_UPLOAD_LIMIT, MAX_PHOTOS_PER_USER } from '../services/collectionPhotos';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Collection photos, member side (SOCIAL_FEATURES.md, Part 2): the real schema and resolvers
// against a real MongoDB, with photos stored in a temporary folder standing in for S3.

useTestDatabase();
let alice: string;
let bob: string;
let dir: string;
let storage: LocalPhotoStorage;

const PHOTO = `id version kind cardName note creditName signedAt status isPublic rejectionReason imageUrl width height artistIds`;

const listFiles = async (sub: 'private' | 'public'): Promise<string[]> => {
    const root = path.join(dir, sub);
    try {
        const entries = await fs.readdir(root, { recursive: true }) as string[];
        const files: string[] = [];
        for (const entry of entries) {
            if ((await fs.stat(path.join(root, entry))).isFile()) files.push(entry.replace(/\\/g, '/'));
        }
        return files.sort();
    } catch {
        return [];
    }
};

// A phone photo: GPS coordinates and a camera model in the EXIF, rotated 90°.
const phonePhoto = async () => (await sharp({ create: { width: 600, height: 400, channels: 3, background: { r: 30, g: 90, b: 160 } } })
    .withMetadata({ orientation: 6 })
    .withExifMerge({
        IFD0: { Make: 'PhoneCo', Model: 'Pocket 9' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '47/1 18/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '122/1 20/1 0/1' },
    })
    .jpeg()
    .toBuffer()).toString('base64');
const plainPng = async (color = 200) =>
    (await sharp({ create: { width: 120, height: 80, channels: 3, background: { r: color, g: color, b: 0 } } }).png().toBuffer()).toString('base64');

const input = (overrides: Record<string, unknown> = {}) => ({
    kind: 'signed', cardName: "Gaea's Liege", artistName: 'Rebecca Guay', set: 'lea', collectorNumber: '1',
    creditName: 'Rebecca Guay', signedAt: 'MagicCon', note: 'Silver sharpie', isPublic: false, ...overrides,
});

const add = async (userId: string, overrides: Record<string, unknown> = {}, base64Data?: string) =>
    (await run(`mutation($i: PhotoInput!, $b: String!) { addCollectionPhoto(input: $i, base64Data: $b) { ${PHOTO} } }`,
        { i: input(overrides), b: base64Data ?? await plainPng() }, userId)).addCollectionPhoto;
const update = async (userId: string, id: string, overrides: Record<string, unknown> = {}, base64Data: string | null = null) =>
    (await run(`mutation($id: ID!, $i: PhotoInput!, $b: String) { updateCollectionPhoto(id: $id, input: $i, base64Data: $b) { ${PHOTO} } }`,
        { id, i: input(overrides), b: base64Data }, userId)).updateCollectionPhoto;
const remove = async (userId: string, id: string) =>
    (await run(`mutation($id: ID!) { deleteCollectionPhoto(id: $id) { success message } }`, { id }, userId)).deleteCollectionPhoto;
const mine = async (userId: string) => (await run(`{ myCollectionPhotos { ${PHOTO} } }`, {}, userId)).myCollectionPhotos;
const stored = (id: string) => CollectionPhoto.findById(id).lean();

/** What the admin review (next prompt) will do on approval: copy to public, mark approved. */
async function approve(id: string) {
    const photo = (await stored(id))!;
    const copy = await storage.copyToPublic(photo.privateKey);
    await CollectionPhoto.updateOne({ _id: id }, { $set: { status: 'approved', publicKey: copy.key } });
    return copy;
}

beforeAll(async () => {
    ({ alice, bob } = users);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-photos-'));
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
    await User.updateMany({}, { $unset: { username: 1 } });
    await User.updateOne({ _id: alice }, { $set: { username: 'quiet_owl' } });
});

afterEach(() => jest.restoreAllMocks());

describe('adding a photo', () => {
    it('stores it privately with no location data, rotated upright', async () => {
        const photo = await add(alice, {}, await phonePhoto());
        expect(photo).toMatchObject({ status: 'private', isPublic: false, version: 1, width: 400, height: 600, rejectionReason: null });

        const { privateKey } = (await stored(photo.id))!;
        expect(await listFiles('private')).toEqual([privateKey]);
        expect(privateKey.startsWith(`${alice}/`)).toBe(true);
        expect(await listFiles('public')).toEqual([]);

        const bytes = await fs.readFile(storage.privatePath(privateKey));
        const meta = await sharp(bytes).metadata();
        expect(meta).toMatchObject({ format: 'jpeg', width: 400, height: 600 });
        expect(meta.exif).toBeUndefined();
        expect(meta.orientation).toBeUndefined();
        expect(bytes.includes(Buffer.from('PhoneCo'))).toBe(false);
    });

    it('cleans up the details and saves public photos for review', async () => {
        const photo = await add(alice, { isPublic: true, note: '  Signed   in silver  ', cardName: ' Sol Ring ' });
        expect(photo).toMatchObject({ status: 'pending', isPublic: true, note: 'Signed in silver', cardName: 'Sol Ring' });
    });

    it('refuses a file that claims to be an image but is not', async () => {
        const html = Buffer.from('<html><script>alert(1)</script></html>').toString('base64');
        await expect(add(alice, {}, `data:image/png;base64,${html}`)).rejects.toThrow("That file isn't a PNG, JPEG or WebP image.");
        expect(await CollectionPhoto.countDocuments()).toBe(0);
        expect(await listFiles('private')).toEqual([]);
        // A refused file doesn't use up one of the day's uploads.
        expect(await PhotoUpload.countDocuments({ userId: alice })).toBe(0);
    });

    it('refuses a strip too thin to be a card photo, without counting it', async () => {
        const strip = (await sharp({ create: { width: 3000, height: 30, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer()).toString('base64');
        await expect(add(alice, {}, strip)).rejects.toThrow('That photo is too small.');
        expect(await PhotoUpload.countDocuments({ userId: alice })).toBe(0);
    });

    it('needs a username to share, and sign-in for everything', async () => {
        await expect(add(bob, { isPublic: true })).rejects.toThrow('Choose a username before sharing a photo.');
        expect(await add(bob, { isPublic: false })).toMatchObject({ status: 'private' });
        await expect(run(`{ myCollectionPhotos { id } }`)).rejects.toThrow('Authentication required');
    });

    it('rejects contact details and over-long text', async () => {
        await expect(add(alice, { note: 'DM me: seller@example.com' })).rejects.toThrow("can't include emails");
        await expect(add(alice, { creditName: 'x'.repeat(81) })).rejects.toThrow('80 characters or fewer');
        expect(await listFiles('private')).toEqual([]);
    });

    it('links artists only when they exist', async () => {
        const artist = await Artist.create({ name: 'Rebecca Guay' });
        expect((await add(alice, { artistIds: [String(artist._id)] })).artistIds).toEqual([String(artist._id)]);
        await expect(add(alice, { artistIds: ['64b000000000000000000099'] })).rejects.toThrow("artists couldn't be found");
    });

    it('deletes the uploaded file if saving the record fails', async () => {
        jest.spyOn(CollectionPhoto, 'create').mockRejectedValueOnce(new Error('database down') as never);
        await expect(add(alice)).rejects.toThrow('database down');
        expect(await listFiles('private')).toEqual([]);
    });
});

describe('limits', () => {
    it(`allows ${DAILY_PHOTO_UPLOAD_LIMIT} uploads a day, counting deleted photos`, async () => {
        await PhotoUpload.insertMany(Array.from({ length: DAILY_PHOTO_UPLOAD_LIMIT - 1 }, () => ({ userId: alice })));
        const last = await add(alice);
        await remove(alice, last.id);
        await expect(add(alice)).rejects.toThrow(`up to ${DAILY_PHOTO_UPLOAD_LIMIT} photos a day`);
        // Uploads from more than a day ago don't count.
        await PhotoUpload.updateMany({ userId: alice }, { $set: { createdAt: new Date(Date.now() - 25 * 3600 * 1000) } });
        expect(await add(alice)).toMatchObject({ status: 'private' });
    });

    it('counts a replaced image as an upload', async () => {
        const photo = await add(alice);
        await PhotoUpload.insertMany(Array.from({ length: DAILY_PHOTO_UPLOAD_LIMIT - 1 }, () => ({ userId: alice })));
        await expect(update(alice, photo.id, {}, await plainPng(10))).rejects.toThrow('photos a day');
        // Editing details alone isn't an upload.
        expect(await update(alice, photo.id, { note: 'Gold sharpie' })).toMatchObject({ note: 'Gold sharpie' });
    });

    it(`keeps at most ${MAX_PHOTOS_PER_USER} photos per person`, async () => {
        await CollectionPhoto.insertMany(Array.from({ length: MAX_PHOTOS_PER_USER }, (_, i) => ({
            userId: alice, kind: 'signed', cardName: `Card ${i}`, status: 'private', privateKey: `${alice}/x${i}.jpg`, width: 1, height: 1,
        })));
        await expect(add(alice)).rejects.toThrow(`up to ${MAX_PHOTOS_PER_USER} photos`);
        expect(await add(bob)).toMatchObject({ status: 'private' });
    });
});

describe("other people's photos", () => {
    it("can't be read, edited or deleted", async () => {
        const photo = await add(alice, { isPublic: true });

        expect(await mine(bob)).toEqual([]);
        expect((await mine(alice)).map((p: any) => p.id)).toEqual([photo.id]);
        await expect(update(bob, photo.id, { note: 'mine now' })).rejects.toThrow('Photo not found.');
        await expect(update(bob, photo.id, {}, await plainPng(5))).rejects.toThrow('Photo not found.');
        expect(await remove(bob, photo.id)).toEqual({ success: false, message: 'Photo not found.' });

        const after = (await stored(photo.id))!;
        expect(after).toMatchObject({ note: 'Silver sharpie', version: 1, status: 'pending' });
        expect(await listFiles('private')).toEqual([after.privateKey]);
        // Bob's refused image upload left nothing behind.
        expect(await PhotoUpload.countDocuments({ userId: bob })).toBe(0);
    });

    it('treats malformed ids as not found', async () => {
        await expect(update(alice, 'not-an-id')).rejects.toThrow('Photo not found.');
        expect(await remove(alice, 'not-an-id')).toEqual({ success: false, message: 'Photo not found.' });
    });
});

describe('editing', () => {
    it('sends an edited approved photo back to review and removes the public copy', async () => {
        const photo = await add(alice, { isPublic: true });
        const copy = await approve(photo.id);
        expect(await listFiles('public')).toEqual([copy.key]);

        const edited = await update(alice, photo.id, { isPublic: true, note: 'Gold sharpie' });
        expect(edited).toMatchObject({ status: 'pending', version: 2, note: 'Gold sharpie' });
        expect((await stored(photo.id))!.publicKey).toBeUndefined();
        expect(await listFiles('public')).toEqual([]);
    });

    it('does the same when only the image changes, and deletes the old image', async () => {
        const photo = await add(alice, { isPublic: true });
        const oldKey = (await stored(photo.id))!.privateKey;
        await approve(photo.id);

        const edited = await update(alice, photo.id, { isPublic: true }, await plainPng(30));
        expect(edited).toMatchObject({ status: 'pending', version: 2 });
        const newKey = (await stored(photo.id))!.privateKey;
        expect(newKey).not.toBe(oldKey);
        expect(await listFiles('private')).toEqual([newKey]);
        expect(await listFiles('public')).toEqual([]);
    });

    it('removes the public copy when an approved photo is made private', async () => {
        const photo = await add(alice, { isPublic: true });
        await approve(photo.id);
        expect(await update(alice, photo.id, { isPublic: false })).toMatchObject({ status: 'private', version: 1 });
        expect(await listFiles('public')).toEqual([]);
    });

    it('keeps an approval when nothing changed', async () => {
        const photo = await add(alice, { isPublic: true });
        const copy = await approve(photo.id);
        expect(await update(alice, photo.id, { isPublic: true, note: '  Silver   sharpie ' })).toMatchObject({ status: 'approved', version: 1 });
        expect(await listFiles('public')).toEqual([copy.key]);
    });

    it('makes a private photo pending when shared, without a new version', async () => {
        const photo = await add(alice);
        expect(await update(alice, photo.id, { isPublic: true })).toMatchObject({ status: 'pending', version: 1 });
    });

    it('resubmits a rejected photo when it changes, clearing the reason', async () => {
        const photo = await add(alice, { isPublic: true });
        await CollectionPhoto.updateOne({ _id: photo.id }, { $set: { status: 'rejected', rejectionReason: 'Blurry' } });
        expect(await update(alice, photo.id, { isPublic: true })).toMatchObject({ status: 'rejected', rejectionReason: 'Blurry' });
        expect(await update(alice, photo.id, { isPublic: true }, await plainPng(60))).toMatchObject({ status: 'pending', rejectionReason: null, version: 2 });
    });

    it("won't overwrite a review that happened since the photo was read", async () => {
        const photo = await add(alice, { isPublic: true });
        const realFindOne = CollectionPhoto.findOne.bind(CollectionPhoto);
        // An admin approves between this edit's read and its write.
        jest.spyOn(CollectionPhoto, 'findOne').mockImplementationOnce(((filter: any) => {
            const query = realFindOne(filter);
            return { lean: async () => { const read = await query.lean(); await approve(photo.id); return read; } };
        }) as any);

        await expect(update(alice, photo.id, { isPublic: true, note: 'Edited' }, await plainPng(90)))
            .rejects.toThrow('just changed somewhere else');
        const after = (await stored(photo.id))!;
        expect(after).toMatchObject({ status: 'approved', note: 'Silver sharpie' });
        // The new upload was removed; the original and its public copy remain.
        expect(await listFiles('private')).toEqual([after.privateKey]);
        expect(await listFiles('public')).toEqual([after.publicKey]);
    });
});

describe('deleting', () => {
    it('removes the record, the private image and any public copy', async () => {
        const photo = await add(alice, { isPublic: true });
        await approve(photo.id);
        expect(await remove(alice, photo.id)).toEqual({ success: true, message: null });
        expect(await stored(photo.id)).toBeNull();
        expect(await listFiles('private')).toEqual([]);
        expect(await listFiles('public')).toEqual([]);
    });

    it('logs a file it could not delete, so it can be cleaned up', async () => {
        const photo = await add(alice);
        const { privateKey } = (await stored(photo.id))!;
        jest.spyOn(storage, 'deletePrivate').mockRejectedValueOnce(new Error('S3 unavailable'));
        const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);

        expect(await remove(alice, photo.id)).toEqual({ success: true, message: null });
        expect(log).toHaveBeenCalledWith(`Collection photo cleanup needed: couldn't delete private photo "${privateKey}"`, expect.any(Error));
    });
});

describe('links', () => {
    it('only ever gives signed links to the private copy, never a public one', async () => {
        const priv = await add(alice);
        const pending = await add(alice, { isPublic: true });
        const approved = await add(alice, { isPublic: true });
        const copy = await approve(approved.id);

        const photos = await mine(alice);
        expect(photos).toHaveLength(3);
        for (const p of photos) {
            const { privateKey } = (await stored(p.id))!;
            const url = new URL(p.imageUrl);
            expect(url.pathname).toBe(`/local-photos/private/${privateKey}`);
            expect(url.searchParams.get('sig')).toMatch(/^[0-9a-f]{64}$/);
            const expires = Number(url.searchParams.get('expires')) * 1000 - Date.now();
            expect(expires).toBeGreaterThan(9 * 60 * 1000);
            expect(expires).toBeLessThanOrEqual(10 * 60 * 1000);
        }
        const body = JSON.stringify(photos);
        expect(body).not.toContain('/public/');
        expect(body).not.toContain(copy.key);
        expect([priv.status, pending.status]).toEqual(['private', 'pending']);
    });

    it('never exposes storage keys in the API', async () => {
        await expect(run(`{ myCollectionPhotos { privateKey } }`, {}, alice)).rejects.toThrow('Cannot query field "privateKey"');
        await expect(run(`{ myCollectionPhotos { publicKey } }`, {}, alice)).rejects.toThrow('Cannot query field "publicKey"');
    });
});

describe('without photo storage', () => {
    const saved = { ...process.env };
    afterEach(() => {
        process.env = { ...saved };
        setPhotoStorageForTests(storage);
    });

    it('refuses uploads when S3_PRIVATE_BUCKET is missing, and never uses the public bucket', async () => {
        setPhotoStorageForTests(null);
        delete process.env.S3_PRIVATE_BUCKET;
        delete process.env.PHOTO_STORAGE;
        await expect(add(alice)).rejects.toThrow('S3_PRIVATE_BUCKET setting is missing');

        process.env.S3_PRIVATE_BUCKET = 'mtgartistconnection';
        await expect(add(alice)).rejects.toThrow('must not be the public bucket');
        expect(await CollectionPhoto.countDocuments()).toBe(0);
    });

    it('refuses local storage outside npm run dev:local', async () => {
        setPhotoStorageForTests(null);
        Object.assign(process.env, { PHOTO_STORAGE: 'local', LOCAL_PHOTO_DIR: dir, LOCAL_PHOTO_BASE_URL: 'http://x', JWT_SECRET: 's', NODE_ENV: 'production' });
        await expect(add(alice)).rejects.toThrow('PHOTO_STORAGE=local only works with npm run dev:local.');
        process.env.NODE_ENV = 'development';
        process.env.RAILWAY_ENVIRONMENT = 'production';
        await expect(add(alice)).rejects.toThrow('only works with npm run dev:local');
    });
});

describe('artists for the photo form', () => {
    it("lists each artist's id and Scryfall names, so a printing's artist can be matched", async () => {
        const renamed = await Artist.create({ name: 'Old Display Name', scryfall_name: 'New Scryfall Name', alternate_names: 'ODN' });
        const { artistNames } = await run(`{ artistNames { id name scryfall_name alternate_names } }`, {});
        expect(artistNames).toContainEqual({ id: String(renamed._id), name: 'Old Display Name', scryfall_name: 'New Scryfall Name', alternate_names: 'ODN' });
        // What the photo form sends back as artistIds is accepted.
        const photo = await add(alice, { artistIds: [String(renamed._id)] });
        expect(photo.artistIds).toEqual([String(renamed._id)]);
    });
});
