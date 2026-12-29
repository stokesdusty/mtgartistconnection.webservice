import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { LOCAL_ACCOUNTS, LOCAL_INVITE_TOKEN, SAMPLE_BIO, seedLocalData } from './localSeed';
import Artist from '../models/Artist';
import CollectionPhoto from '../models/CollectionPhoto';
import MapArtistToEvent from '../models/MapArtistToEvent';
import SigningEvent from '../models/SigningEvent';
import User from '../models/User';
import UserCardCollection from '../models/UserCardCollection';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { invite, run, useTestDatabase } from '../handlers/groupOrderTestHarness';

// The `npm run dev:local` seed loads cleanly and gives each test account what the README
// promises. Runs on its own temporary database, never the local one in .local-db/.

useTestDatabase();
let photoDir: string;

beforeAll(async () => {
    photoDir = await fs.mkdtemp(path.join(os.tmpdir(), 'seed-photos-'));
    setPhotoStorageForTests(new LocalPhotoStorage(photoDir, 'http://photos.test', 'test-secret'));
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(photoDir, { recursive: true, force: true });
});

const login = async (email: string) => String((await User.findOne({ email }).lean())!._id);

describe('local seed', () => {
    // The harness clears orders after each test and makes its own users; the seed only runs
    // on an empty database, so start each test from nothing.
    beforeEach(async () => {
        await Promise.all([User.deleteMany({}), CollectionPhoto.deleteMany({}), Artist.deleteMany({}), SigningEvent.deleteMany({}), MapArtistToEvent.deleteMany({}), UserCardCollection.deleteMany({})]);
        expect(await seedLocalData()).toBe(true);
    });

    it('creates every account, including an admin, and only seeds once', async () => {
        expect(await User.countDocuments()).toBe(LOCAL_ACCOUNTS.length);
        expect((await User.findOne({ email: 'admin@test.local' }).lean())?.role).toBe('admin');
        expect(await seedLocalData()).toBe(false);
    });

    it('has an open order behind the sample invite link', async () => {
        expect(await invite(LOCAL_INVITE_TOKEN)).toMatchObject({ name: 'Local Test Con signing run', status: 'open' });
    });

    it('gives the organizer a request, a payment to confirm, and an at-event order to work', async () => {
        const runner = await login('runner@test.local');
        const orders = (await run(`{ organizedGroupOrders { name status participants { discordName status mismatchCount
            payments { confirmedAt } customItems { status } balance { status } } } }`, {}, runner)).organizedGroupOrders;
        const open = orders.find((o: any) => o.status === 'open');
        const atEvent = orders.find((o: any) => o.status === 'at-event');

        expect(open.participants.map((p: any) => p.status).sort()).toEqual(['approved', 'requested']);
        const aliceOpen = open.participants.find((p: any) => p.discordName === 'alice.collects');
        expect(aliceOpen.payments).toEqual([{ confirmedAt: null }]);
        expect(aliceOpen.balance.status).toBe('pending');   // the AP has no price yet

        expect(atEvent.participants.find((p: any) => p.discordName === 'casey.signs')).toMatchObject({ mismatchCount: 1 });
    });

    it("shows Alice both orders she's in", async () => {
        const alice = await login('alice@test.local');
        const mine = (await run(`{ myGroupOrders { name me { status } } }`, {}, alice)).myGroupOrders;
        expect(mine.map((o: any) => o.name).sort()).toEqual(['Local Test Con signing run', 'Second Test Show run']);
    });

    it('has Local Test Con attendees who share, hide, or have no username', async () => {
        const con = String((await SigningEvent.findOne({ name: 'Local Test Con' }).lean())!._id);
        const query = `query($e: ID!) { eventAttendees(eventId: $e) { total sharedCount attendees { username isMe } } }`;
        expect((await run(query, { e: con }, await login('casey@test.local'))).eventAttendees).toEqual({
            total: 4,
            sharedCount: 2,
            attendees: [{ username: 'alice_collects', isMe: false }, { username: 'card_runner', isMe: false }],
        });
        expect((await User.findOne({ email: 'bob@test.local' }).lean())?.username).toBeUndefined();
        await expect(run(query, { e: con }, await login('admin@test.local'))).rejects.toThrow('Mark yourself as going');
    });

    it('gives the admin two photos to review and Alice one of each status', async () => {
        const admin = await login('admin@test.local');
        const queue = (await run(`{ pendingCollectionPhotoCount pendingCollectionPhotos { cardName submitterUsername imageUrl } }`, {}, admin, 'admin'));
        expect(queue.pendingCollectionPhotoCount).toBe(2);
        expect(queue.pendingCollectionPhotos.map((p: any) => [p.cardName, p.submitterUsername]))
            .toEqual([['Sol Ring', 'casey_signs'], ['Mana Vault', 'alice_collects']]);
        expect(queue.pendingCollectionPhotos[0].imageUrl).toContain('http://photos.test/local-photos/private/');

        const mine = (await run(`{ myCollectionPhotos { cardName status rejectionReason } }`, {}, await login('alice@test.local'))).myCollectionPhotos;
        expect(mine.map((p: any) => p.status).sort()).toEqual(['approved', 'approved', 'approved', 'pending', 'private', 'rejected']);
        expect(mine.find((p: any) => p.status === 'rejected').rejectionReason).toMatch(/blurry/);

        const approved = (await CollectionPhoto.findOne({ status: 'approved', cardName: "Gaea's Liege" }).lean())!;
        expect(String(approved.reviewedBy)).toBe(admin);
        await expect(fs.stat(path.join(photoDir, 'public', approved.publicKey!))).resolves.toBeTruthy();
        // Alice's three approved photos are public; Casey's approved photo isn't, as her collection is off.
        expect(await CollectionPhoto.countDocuments({ publicKey: { $exists: true } })).toBe(3);
    });

    it("has a public sample collection for Alice, readable signed out, and none for Casey", async () => {
        const page = (await run(
            `{ publicCollection(username: "alice_collects") { username bio counts { signed altered painted_ap } photos { cardName imageUrl } checklist { owned { cardName } wishlist { cardName } } } }`,
            {}, undefined,
        )).publicCollection;
        expect(page).toMatchObject({ username: 'alice_collects', bio: SAMPLE_BIO, counts: { signed: 1, altered: 1, painted_ap: 1 } });
        expect(page.photos.map((p: any) => p.cardName)).toEqual(['Swords to Plowshares', 'Llanowar Elves', "Gaea's Liege"]);
        expect(page.photos[0].imageUrl).toContain('http://photos.test/local-photos/public/collection-photos/');
        expect(page.checklist.owned.map((c: any) => c.cardName)).toEqual(['Elvish Lyrist', 'Sol Ring']);
        expect(page.checklist.wishlist.map((c: any) => c.cardName)).toEqual(['Ancestral Recall']);

        await expect(run(`{ publicCollection(username: "casey_signs") { username } }`, {}, undefined)).rejects.toThrow('Collection not found.');
    });
});
