import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import CollectionPhoto from '../models/CollectionPhoto';
import User from '../models/User';
import { MAX_PHOTO_FOLDERS } from '../services/photoFolders';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// Folders and photo order, against a real MongoDB: the owner's side, and how they show on
// the public page.

useTestDatabase();
let alice: string;
let bob: string;
let dir: string;
let storage: LocalPhotoStorage;
let jpeg: Buffer;

/** A photo straight into the database, `age` days old. */
const photo = async (userId: string, { status = 'approved', kind = 'signed', cardName = 'Sol Ring', age = 1 } = {}) => {
    const privateKey = await storage.putPrivate(userId, jpeg);
    const doc = await CollectionPhoto.create({ userId, kind, cardName, status, privateKey, width: 80, height: 60 });
    await CollectionPhoto.collection.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(Date.now() - age * 86_400_000) } });
    return String(doc._id);
};

const FOLDER = `id name`;
const folders = async (userId: string) => (await run(`{ myPhotoFolders { ${FOLDER} } }`, {}, userId)).myPhotoFolders;
const create = async (userId: string, name: string) =>
    (await run(`mutation($n: String!) { createPhotoFolder(name: $n) { ${FOLDER} } }`, { n: name }, userId)).createPhotoFolder;
const rename = async (userId: string, id: string, name: string) =>
    (await run(`mutation($id: ID!, $n: String!) { renamePhotoFolder(id: $id, name: $n) { ${FOLDER} } }`, { id, n: name }, userId)).renamePhotoFolder;
const removeFolder = async (userId: string, id: string) =>
    (await run(`mutation($id: ID!) { deletePhotoFolder(id: $id) { success message } }`, { id }, userId)).deletePhotoFolder;
const move = async (userId: string, ids: string[], folderId: string | null) =>
    (await run(`mutation($ids: [ID!]!, $f: ID) { movePhotosToFolder(ids: $ids, folderId: $f) { success message } }`, { ids, f: folderId }, userId)).movePhotosToFolder;
const reorder = async (userId: string, ids: string[]) =>
    (await run(`mutation($ids: [ID!]!) { reorderCollectionPhotos(ids: $ids) { success message } }`, { ids }, userId)).reorderCollectionPhotos;
const mine = async (userId: string) =>
    (await run(`{ myCollectionPhotos { id cardName folderId status version } }`, {}, userId)).myCollectionPhotos;
const names = (list: { cardName: string }[]) => list.map((p) => p.cardName);

const PAGE = `query($u: String!, $k: String, $f: ID, $o: Int, $l: Int) { publicCollection(username: $u, kind: $k, folder: $f, offset: $o, limit: $l) {
    total counts { signed altered painted_ap } folders { id name count } hasMore photos { id cardName } } }`;
const page = async (args: { kind?: string; folder?: string; offset?: number; limit?: number } = {}) =>
    (await run(PAGE, { u: 'alice_cards', k: args.kind ?? null, f: args.folder ?? null, o: args.offset ?? null, l: args.limit ?? null })).publicCollection;
const goPublic = () => run(`mutation { setCollectionProfile(isPublic: true, showChecklist: false) { id } }`, {}, alice);

beforeAll(async () => {
    ({ alice, bob } = users);
    jpeg = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 90, g: 120, b: 60 } } }).jpeg().toBuffer();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'photo-folders-'));
    storage = new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret');
    setPhotoStorageForTests(storage);
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
});

beforeEach(async () => {
    await CollectionPhoto.deleteMany({});
    await User.updateMany({}, { $unset: { username: 1 }, $set: { photoFolders: [], collectionPublic: false } });
    await User.updateOne({ _id: alice }, { $set: { username: 'alice_cards' } });
});

describe('folders', () => {
    it('are created, listed in order, renamed and deleted', async () => {
        const alters = await create(alice, '  Rebecca   Guay alters ');
        const proofs = await create(alice, 'Proofs');
        expect(alters.name).toBe('Rebecca Guay alters');
        expect(await folders(alice)).toEqual([alters, proofs]);
        expect(await folders(bob)).toEqual([]);

        expect(await rename(alice, alters.id, 'Alters')).toEqual({ id: alters.id, name: 'Alters' });
        // Changing only the case of its own name is fine.
        expect((await rename(alice, alters.id, 'ALTERS')).name).toBe('ALTERS');

        expect(await removeFolder(alice, proofs.id)).toEqual({ success: true, message: null });
        expect(await folders(alice)).toEqual([{ id: alters.id, name: 'ALTERS' }]);
        expect(await removeFolder(alice, proofs.id)).toEqual({ success: false, message: 'Folder not found.' });
    });

    it('need sign-in, a unique name without contact details, and stop at the cap', async () => {
        await expect(create(undefined as any, 'Alters')).rejects.toThrow('Authentication required');
        const first = await create(alice, 'Alters');
        await expect(create(alice, 'alters')).rejects.toThrow('You already have a folder called "alters".');
        const second = await create(alice, 'Proofs');
        await expect(rename(alice, second.id, 'ALTERS')).rejects.toThrow('You already have a folder called "ALTERS".');
        await expect(create(alice, 'see www.example.com')).rejects.toThrow("Folder names can't include emails, phone numbers, addresses or links.");
        await expect(create(alice, ' ')).rejects.toThrow('Give the folder a name.');

        for (let i = 2; i < MAX_PHOTO_FOLDERS; i++) await create(alice, `Folder ${i}`);
        await expect(create(alice, 'One more')).rejects.toThrow(`You can have up to ${MAX_PHOTO_FOLDERS} folders.`);
        expect(await folders(alice)).toHaveLength(MAX_PHOTO_FOLDERS);
        expect((await folders(alice))[0]).toEqual(first);
    });

    it("can't be renamed or deleted by anyone else", async () => {
        const folder = await create(alice, 'Alters');
        await expect(rename(bob, folder.id, 'Mine now')).rejects.toThrow('Folder not found.');
        expect(await removeFolder(bob, folder.id)).toEqual({ success: false, message: 'Folder not found.' });
        expect(await removeFolder(bob, 'junk')).toEqual({ success: false, message: 'Folder not found.' });
        expect(await folders(alice)).toEqual([folder]);
    });
});

describe('movePhotosToFolder', () => {
    it('moves your photos in and out of a folder without sending them back to review', async () => {
        const folder = await create(alice, 'Alters');
        const a = await photo(alice, { cardName: 'A' });
        const b = await photo(alice, { cardName: 'B', status: 'pending' });
        const before = await mine(alice);

        expect(await move(alice, [a, b], folder.id)).toEqual({ success: true, message: null });
        const after = await mine(alice);
        expect(after.map((p: any) => p.folderId)).toEqual([folder.id, folder.id]);
        expect(after.map((p: any) => [p.status, p.version])).toEqual(before.map((p: any) => [p.status, p.version]));

        await move(alice, [a], null);
        expect((await mine(alice)).find((p: any) => p.id === a).folderId).toBeNull();
    });

    it("leaves other people's photos alone and refuses someone else's folder", async () => {
        const folder = await create(alice, 'Alters');
        const bobs = await photo(bob);
        await move(alice, [bobs], folder.id);
        expect((await CollectionPhoto.findById(bobs).lean())!.folderId).toBeUndefined();

        const mineToo = await photo(bob);
        await expect(move(bob, [mineToo], folder.id)).rejects.toThrow('Folder not found.');
        await expect(move(alice, ['junk'], null)).rejects.toThrow("Those photos couldn't be found. Reload and try again.");
        await expect(move(alice, [mineToo, mineToo], null)).rejects.toThrow("Those photos couldn't be found. Reload and try again.");
    });

    it('takes photos out of a folder when it is deleted', async () => {
        const folder = await create(alice, 'Alters');
        const a = await photo(alice);
        await move(alice, [a], folder.id);
        await removeFolder(alice, folder.id);
        expect((await mine(alice))[0].folderId).toBeNull();
    });
});

describe('reorderCollectionPhotos', () => {
    it('sets the order; photos added afterwards come first, newest first', async () => {
        const a = await photo(alice, { cardName: 'A', age: 3 });
        const b = await photo(alice, { cardName: 'B', age: 2 });
        const c = await photo(alice, { cardName: 'C', age: 1 });
        expect(names(await mine(alice))).toEqual(['C', 'B', 'A']);

        expect(await reorder(alice, [a, c, b])).toEqual({ success: true, message: null });
        expect(names(await mine(alice))).toEqual(['A', 'C', 'B']);

        await photo(alice, { cardName: 'Older new', age: 0.5 });
        await photo(alice, { cardName: 'Newest', age: 0 });
        expect(names(await mine(alice))).toEqual(['Newest', 'Older new', 'A', 'C', 'B']);
    });

    it("doesn't send photos back to review or touch anyone else's", async () => {
        const a = await photo(alice, { cardName: 'A', age: 2 });
        const b = await photo(alice, { cardName: 'B', age: 1, status: 'pending' });
        const bobs = await photo(bob);
        const before = await mine(alice);

        await reorder(alice, [b, a, bobs]);
        expect((await mine(alice)).map((p: any) => [p.cardName, p.status, p.version]))
            .toEqual([['B', 'pending', 1], ['A', 'approved', 1]]);
        expect(before.map((p: any) => p.version)).toEqual([1, 1]);
        expect((await CollectionPhoto.findById(bobs).lean())!.position).toBeUndefined();
    });

    it('needs sign-in and a clean list', async () => {
        await expect(reorder(undefined as any, [])).rejects.toThrow('Authentication required');
        const a = await photo(alice);
        await expect(reorder(alice, [a, a])).rejects.toThrow("Those photos couldn't be found. Reload and try again.");
        await expect(reorder(alice, ['nope'])).rejects.toThrow("Those photos couldn't be found. Reload and try again.");
        expect(await reorder(alice, [])).toEqual({ success: true, message: null });
    });
});

describe('the public page', () => {
    it("shows photos in the owner's order, paged", async () => {
        const ids: string[] = [];
        for (let i = 0; i < 26; i++) ids.push(await photo(alice, { cardName: `Card ${i}`, age: 30 - i }));
        await reorder(alice, ids);
        await goPublic();

        const first = await page({ limit: 24 });
        expect(names(first.photos)).toEqual(Array.from({ length: 24 }, (_, i) => `Card ${i}`));
        expect(names((await page({ offset: 24 })).photos)).toEqual(['Card 24', 'Card 25']);
    });

    it('lists folders with public photos, filters by folder, and counts within it', async () => {
        const alters = await create(alice, 'Alters');
        const proofs = await create(alice, 'Proofs');
        const empty = await create(alice, 'Only private');
        const inAlters = [
            await photo(alice, { cardName: 'Alter 1', kind: 'altered', age: 3 }),
            await photo(alice, { cardName: 'Alter 2', kind: 'altered', age: 2 }),
            await photo(alice, { cardName: 'Signed in alters', age: 1 }),
        ];
        const proof = await photo(alice, { cardName: 'Proof', kind: 'painted_ap' });
        const hidden = await photo(alice, { cardName: 'Hidden', status: 'private' });
        await photo(alice, { cardName: 'Loose', age: 4 });
        await move(alice, inAlters, alters.id);
        await move(alice, [proof], proofs.id);
        await move(alice, [hidden], empty.id);
        await goPublic();

        const all = await page();
        expect(all.folders).toEqual([{ id: alters.id, name: 'Alters', count: 3 }, { id: proofs.id, name: 'Proofs', count: 1 }]);
        expect(all.total).toBe(5);
        expect(all.counts).toEqual({ signed: 2, altered: 2, painted_ap: 1 });

        const folder = await page({ folder: alters.id });
        expect(names(folder.photos)).toEqual(['Signed in alters', 'Alter 2', 'Alter 1']);
        expect(folder.counts).toEqual({ signed: 1, altered: 2, painted_ap: 0 });
        expect(folder.total).toBe(5);
        expect(names((await page({ folder: alters.id, kind: 'altered' })).photos)).toEqual(['Alter 2', 'Alter 1']);

        expect((await page({ folder: empty.id })).photos).toEqual([]);
        // A folder that's gone, or isn't hers, shows everything.
        await removeFolder(alice, proofs.id);
        for (const gone of [proofs.id, 'junk', String(bob)]) {
            expect((await page({ folder: gone })).photos).toHaveLength(5);
        }
    });
});
