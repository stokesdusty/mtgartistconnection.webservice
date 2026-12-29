import { randomUUID } from 'crypto';
import { hashSync } from 'bcryptjs';
import { Types } from 'mongoose';
import sharp from 'sharp';
import Artist from '../models/Artist';
import CollectionPhoto from '../models/CollectionPhoto';
import GroupOrderParticipant from '../models/GroupOrderParticipant';
import MapArtistToEvent from '../models/MapArtistToEvent';
import SigningBatch from '../models/SigningBatch';
import SigningEvent from '../models/SigningEvent';
import User from '../models/User';
import UserCardCollection from '../models/UserCardCollection';
import { getPhotoStorage } from '../services/photoStorage';

// Test data for `npm run dev:local`. Only ever runs against the throwaway local database.

export const LOCAL_PASSWORD = 'password123';
export const LOCAL_INVITE_TOKEN = 'local-test-invite';

// Local Test Con attendees: Runner and Alice share their usernames, Casey is going without
// sharing, Bob is going but has no username yet, and Admin isn't going.
export const LOCAL_ACCOUNTS = [
    { name: 'Runner', email: 'runner@test.local', discordName: 'card.runner', username: 'card_runner', role: 'user', attending: 'shared', note: 'organizes both sample orders; going to Local Test Con, name shared' },
    { name: 'Alice', email: 'alice@test.local', discordName: 'alice.collects', username: 'alice_collects', role: 'user', attending: 'shared', note: 'in both orders: cards, a payment to confirm, an item request; going to Local Test Con, name shared; public collection at /u/alice_collects (3 approved photos, bio, checklist), plus pending, rejected and private photos' },
    { name: 'Bob', email: 'bob@test.local', discordName: '', username: undefined, role: 'user', attending: 'hidden', note: 'asked to join the open order, no Discord name; going to Local Test Con, no username' },
    { name: 'Casey', email: 'casey@test.local', discordName: 'casey.signs', username: 'casey_signs', role: 'user', attending: 'hidden', note: 'in the event-day order, package checked in with a miscount; going to Local Test Con, name hidden; collection off: one pending photo, one approved but not public' },
    { name: 'Admin', email: 'admin@test.local', discordName: '', username: 'local_reviewer', role: 'admin', attending: null, note: 'admin: /admin/group-orders, 2 photos to review; not going to Local Test Con' },
];

const ARTISTS = ['Rebecca Guay', 'Kaja Foglio', 'Seb McKinnon', 'Mark Tedin', 'Christopher Rush', 'Terese Nielsen'];

// Events store dates the way the admin form does (Day.js toString(), a UTC date string).
const daysFromNow = (days: number) => {
    const d = new Date();
    d.setDate(d.getDate() + days);
    d.setHours(12, 0, 0, 0);
    return d.toUTCString();
};

const card = (participantId: Types.ObjectId, owner: string, artist: string, signatureTypeId: string, quantity: number, cardName: string, extra: Record<string, unknown> = {}) => ({
    rowId: randomUUID(), cardName, quantity, artist, signatureTypeId, participantId, owner, status: 'collecting', signingMethod: 'event', ...extra,
});

// Stand-in photos: a coloured card shape with simple marks, generated here. Never real card art.
async function samplePhoto(background: string, accent: string, mark: 'circle' | 'squiggle' | 'stripes' | 'diamond') {
    const width = 630, height = 880;
    const marks = {
        circle: `<circle cx="315" cy="330" r="150" fill="${accent}"/>`,
        squiggle: `<path d="M120 640 C220 560 300 720 400 620 S520 600 540 660" stroke="${accent}" stroke-width="18" fill="none" stroke-linecap="round"/>`,
        stripes: [0, 1, 2, 3].map((i) => `<rect x="90" y="${180 + i * 110}" width="450" height="50" fill="${accent}"/>`).join(''),
        diamond: `<polygon points="315,160 480,400 315,640 150,400" fill="${accent}"/>`,
    };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
        <rect width="${width}" height="${height}" rx="36" fill="#1b1b1f"/>
        <rect x="30" y="30" width="${width - 60}" height="${height - 60}" rx="20" fill="${background}"/>
        ${marks[mark]}</svg>`;
    const buffer = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
    return { buffer, width, height };
}

const SIGNATURE_TYPES = [{ id: 'sig', label: 'Signature' }, { id: 'doodle', label: 'Sig + doodle' }, { id: 'sketch', label: 'Sketch' }];

/** Seeds an empty database. Returns false (and changes nothing) if there are already users. */
export async function seedLocalData(): Promise<boolean> {
    if (await User.estimatedDocumentCount()) return false;

    const password = hashSync(LOCAL_PASSWORD);
    await Artist.insertMany(ARTISTS.map((name) => ({ name })));

    const [con, show] = await SigningEvent.insertMany([
        { name: 'Local Test Con', city: 'Sacramento', state: 'CA', startDate: daysFromNow(21), endDate: daysFromNow(23), url: 'https://example.com' },
        { name: 'Second Test Show', city: 'Reno', state: 'NV', startDate: daysFromNow(0), endDate: daysFromNow(1), url: null },
    ]);
    const conId = String(con._id);
    const [runner, alice, bob, casey] = await User.insertMany(LOCAL_ACCOUNTS.map(({ email, discordName, username, role, attending }) => ({
        // No real name: accounts don't have one any more (`name` above is just a label here).
        email, discordName, role, password,
        ...(username && { username }),
        attendingEvents: attending ? [conId] : [],
        sharedEvents: attending === 'shared' ? [conId] : [],
    })));
    await MapArtistToEvent.insertMany(ARTISTS.slice(0, 4).map((artistName) => ({ artistName, eventId: conId })));

    // 1. An open order: Alice is in with cards, a payment to confirm and an item request; Bob is waiting for approval.
    const open = await SigningBatch.create({
        userId: runner._id,
        batchId: `group-${randomUUID()}`,
        name: 'Local Test Con signing run',
        createdAt: new Date().toISOString(),
        groupOrder: {
            status: 'open',
            eventId: con._id,
            signatureTypes: SIGNATURE_TYPES,
            artists: [
                { name: 'Rebecca Guay', cap: 10, prices: [{ signatureTypeId: 'sig', price: 5 }, { signatureTypeId: 'doodle', price: 15 }, { signatureTypeId: 'sketch', price: null }] },
                { name: 'Kaja Foglio', cap: null, prices: [{ signatureTypeId: 'sig', price: 3 }, { signatureTypeId: 'sketch', price: 40 }] },
                { name: 'Seb McKinnon', cap: 4, prices: [{ signatureTypeId: 'sig', price: 10 }] },
            ],
            participantFee: 2,
            returnOptions: [{ id: 'pwe', label: 'Plain envelope', price: 1 }, { id: 'bmwt', label: 'Bubble mailer with tracking', price: 5 }],
            cutoff: new Date(Date.now() + 14 * 86_400_000),
            maxCardsPerParticipant: 20,
            paymentTiming: 'upfront',
            inviteToken: LOCAL_INVITE_TOKEN,
            publicTerms: 'Cards back within 3 weeks of the show. If an artist cancels, those cards come back unsigned and are refunded.',
            privateInstructions: 'Ship to: Runner, 123 Test Street, Sacramento CA 95814.\nPay: Venmo @card-runner (friends & family).',
            organizerDiscordName: 'card.runner',
        },
    });
    const [aliceOpen] = await GroupOrderParticipant.insertMany([
        {
            orderId: open._id, userId: alice._id, displayName: 'alice_collects', discordName: 'alice.collects', status: 'approved', termsAcceptedAt: new Date(),
            notesToOrganizer: 'Could you grab a Guay artist proof of Gaea\'s Liege if she has them?',
            payments: [{ id: randomUUID(), amount: 20, note: 'Venmo, ends 4417', source: 'participant', recordedBy: alice._id, createdAt: new Date(), confirmedAt: null }],
            customItems: [{ id: randomUUID(), label: "Gaea's Liege AP", artistName: 'Rebecca Guay', quantity: 1, price: null, status: 'requested', note: '' }],
        },
        // Bob asked before usernames existed, so his request still carries the name he had then.
        { orderId: open._id, userId: bob._id, displayName: 'Bob', discordName: '', status: 'requested', termsAcceptedAt: new Date() },
    ]);
    await SigningBatch.updateOne({ _id: open._id }, {
        $push: { rows: { $each: [
            card(aliceOpen._id, 'alice.collects', 'Rebecca Guay', 'sig', 2, "Gaea's Liege"),
            card(aliceOpen._id, 'alice.collects', 'Kaja Foglio', 'sketch', 1, 'Mana Vault'),
        ] } },
        $set: { 'groupOrder.rowsVersion': 1 },
    });

    // 2. An order at the event today, for the by-artist view: some cards signed, one not, one to buy.
    const atEvent = await SigningBatch.create({
        userId: runner._id,
        batchId: `group-${randomUUID()}`,
        name: 'Second Test Show run',
        createdAt: new Date().toISOString(),
        groupOrder: {
            status: 'at-event',
            eventId: show._id,
            signatureTypes: SIGNATURE_TYPES.slice(0, 2),
            artists: [
                { name: 'Mark Tedin', cap: null, prices: [{ signatureTypeId: 'sig', price: 4 }, { signatureTypeId: 'doodle', price: 12 }] },
                { name: 'Christopher Rush', cap: 6, prices: [{ signatureTypeId: 'sig', price: 6 }] },
            ],
            participantFee: 0,
            returnOptions: [{ id: 'pwe', label: 'Plain envelope', price: 1 }],
            cutoff: new Date(Date.now() - 7 * 86_400_000),
            maxCardsPerParticipant: null,
            paymentTiming: 'after-signing',
            inviteToken: 'local-event-invite',
            publicTerms: 'Pay after signing, before I ship back.',
            privateInstructions: 'Ship to: Runner, 123 Test Street, Sacramento CA 95814.',
            organizerDiscordName: 'card.runner',
        },
    });
    const received = new Date(Date.now() - 3 * 86_400_000);
    const [aliceEvent, caseyEvent] = await GroupOrderParticipant.insertMany([
        { orderId: atEvent._id, userId: alice._id, displayName: 'alice_collects', discordName: 'alice.collects', status: 'approved', termsAcceptedAt: new Date(), readyToShipAt: received, receivedAt: received },
        {
            orderId: atEvent._id, userId: casey._id, displayName: 'casey_signs', discordName: 'casey.signs', status: 'approved', termsAcceptedAt: new Date(),
            readyToShipAt: received, receivedAt: received, returnOptionId: 'pwe',
            customItems: [{ id: randomUUID(), label: 'Lightning Bolt AP', artistName: 'Christopher Rush', quantity: 2, price: 15, status: 'requested', note: '' }],
        },
    ]);
    await SigningBatch.updateOne({ _id: atEvent._id }, {
        $push: { rows: { $each: [
            card(aliceEvent._id, 'alice.collects', 'Mark Tedin', 'sig', 3, 'Sol Ring', { status: 'signed', receivedQuantity: 3 }),
            card(aliceEvent._id, 'alice.collects', 'Christopher Rush', 'sig', 1, 'Lightning Bolt', { receivedQuantity: 1 }),
            card(caseyEvent._id, 'casey.signs', 'Mark Tedin', 'doodle', 1, 'Time Walk', { receivedQuantity: 1 }),
            // Casey listed 2 but only 1 arrived.
            card(caseyEvent._id, 'casey.signs', 'Christopher Rush', 'sig', 2, 'Ancestral Recall', { receivedQuantity: 1 }),
            card(caseyEvent._id, 'casey.signs', 'Mark Tedin', 'sig', 1, 'Mox Sapphire', { status: 'not-signed', notSignedReason: 'Artist limit reached', receivedQuantity: 1 }),
        ] } },
        $set: { 'groupOrder.rowsVersion': 1 },
    });

    await seedCollectionPhotos(alice._id, casey._id, (await User.findOne({ role: 'admin' }).lean())!._id);
    return true;
}

// 3. Collection photos: two waiting for review (Casey's is older, so it's first in the queue),
// one rejected with a reason, and one Alice keeps private. Alice's collection is public, so
// her three approved photos have public copies; Casey's is off, so her approved photo doesn't.
export const SAMPLE_BIO = 'Old-border cards signed at West Coast shows. Always looking for Rebecca Guay artist proofs.';

async function seedCollectionPhotos(alice: Types.ObjectId, casey: Types.ObjectId, admin: Types.ObjectId) {
    const storage = getPhotoStorage();
    const artistId = async (name: string) => (await Artist.findOne({ name }).lean())!._id;
    const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
    const samples = [
        { userId: casey, kind: 'signed', cardName: 'Sol Ring', artist: 'Mark Tedin', status: 'pending', note: 'Signed at Second Test Show', age: 3, look: ['#3f6fb5', '#f2d16b', 'circle'] },
        { userId: alice, kind: 'altered', cardName: 'Mana Vault', artist: 'Kaja Foglio', status: 'pending', note: 'Extended border alter', age: 1, look: ['#7a4fa0', '#f5f0e6', 'squiggle'] },
        { userId: alice, kind: 'signed', cardName: "Gaea's Liege", artist: 'Rebecca Guay', status: 'approved', note: 'Silver sharpie', age: 10, look: ['#3e8a5a', '#e9e2c8', 'diamond'] },
        { userId: alice, kind: 'altered', cardName: 'Llanowar Elves', artist: 'Kaja Foglio', status: 'approved', note: 'Full-art forest alter', age: 8, look: ['#5c7d2e', '#f7e9b0', 'squiggle'],
            creditName: 'Kaja Foglio' },
        { userId: alice, kind: 'painted_ap', cardName: 'Swords to Plowshares', artist: 'Terese Nielsen', status: 'approved', note: '', age: 4, look: ['#d9d2c0', '#3a5f8f', 'stripes'],
            creditName: 'Terese Nielsen' },
        { userId: casey, kind: 'signed', cardName: 'Mox Sapphire', artist: 'Mark Tedin', status: 'approved', note: 'Not public: her collection is off', age: 5, look: ['#2f5d8a', '#c9d6e3', 'diamond'] },
        { userId: alice, kind: 'painted_ap', cardName: 'Lightning Bolt', artist: 'Christopher Rush', status: 'rejected', note: '', age: 6, look: ['#b5473f', '#2a2a2a', 'stripes'],
            rejectionReason: 'Too blurry to read the signature. Try again in brighter light.' },
        { userId: alice, kind: 'signed', cardName: 'Time Walk', artist: 'Mark Tedin', status: 'private', note: 'Just for me', age: 2, look: ['#c08a2e', '#ffffff', 'circle'] },
    ] as const;

    await User.updateOne({ _id: alice }, { $set: { collectionPublic: true, checklistPublic: true, bio: SAMPLE_BIO } });
    await UserCardCollection.insertMany([
        // Real Scryfall printings: Your collection looks them up on Scryfall.
        { userId: alice, scryfallId: '1c63ea60-4ce0-4dc7-bda6-7f623b0f9e2a', cardName: 'Elvish Lyrist', artistName: 'Rebecca Guay', set: 'usg', collectorNumber: '248', signedNonfoil: true, artistProof: true },
        { userId: alice, scryfallId: 'c4300d24-1cae-4dd5-be7e-38cc677cf5bd', cardName: 'Sol Ring', artistName: 'Mark Tedin', set: 'lea', collectorNumber: '269', signedNonfoil: true },
        { userId: alice, scryfallId: '70e7ddf2-5604-41e7-bb9d-ddd03d3e9d0b', cardName: 'Ancestral Recall', artistName: 'Mark Poole', set: 'lea', collectorNumber: '47', wishlistSigned: true },
    ]);

    for (const s of samples) {
        const [background, accent, mark] = s.look;
        const image = await samplePhoto(background, accent, mark);
        const privateKey = await storage.putPrivate(String(s.userId), image.buffer);
        const reviewed = s.status === 'approved' || s.status === 'rejected';
        const published = s.status === 'approved' && s.userId === alice;
        const photo = await CollectionPhoto.create({
            userId: s.userId, kind: s.kind, cardName: s.cardName, artistName: s.artist, artistIds: [await artistId(s.artist)],
            note: s.note, status: s.status, privateKey, width: image.width, height: image.height,
            ...(published && { publicKey: (await storage.copyToPublic(privateKey)).key }),
            ...('rejectionReason' in s && { rejectionReason: s.rejectionReason }),
            ...('creditName' in s && { creditName: s.creditName }),
            ...(reviewed && { reviewedBy: admin, reviewedAt: daysAgo(s.age - 1) }),
        });
        // Through the driver: Mongoose treats createdAt as immutable and would drop this.
        await CollectionPhoto.collection.updateOne({ _id: photo._id }, { $set: { createdAt: daysAgo(s.age) } });
    }
}
