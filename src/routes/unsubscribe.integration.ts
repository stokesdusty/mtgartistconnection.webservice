import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';
import ActivityEvent from '../models/ActivityEvent';
import GroupOrderParticipant from '../models/GroupOrderParticipant';
import SigningBatch from '../models/SigningBatch';
import User from '../models/User';
import unsubscribeRouter from './unsubscribe';
import { unsubscribeToken } from '../services/unsubscribe';
import { createOrder, join, setStatus, users, useTestDatabase } from '../handlers/groupOrderTestHarness';

// /unsubscribe against a real MongoDB, over HTTP: the confirm page, the button and one-click.

// Setting up an order sends join-request emails; never for real.
jest.mock('../services/emailService', () => ({ sendEmail: jest.fn().mockResolvedValue(undefined), sendWelcomeEmail: jest.fn() }));

useTestDatabase();
let server: Server;
let base: string;

beforeAll(async () => {
    const app = express();
    app.use(express.urlencoded({ extended: true }));
    app.use('/unsubscribe', unsubscribeRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/unsubscribe`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

const prefs = { siteUpdates: true, artistUpdates: true, allArtistUpdates: true, localSigningEvents: true, newArtistNotifications: true, collectionActivity: true };
beforeEach(async () => {
    await User.updateOne({ _id: users.alice }, { $set: { emailPreferences: prefs } });
    await ActivityEvent.deleteMany({});
});
const unsubscribes = async () => (await ActivityEvent.find({ type: 'unsubscribed' }).lean()).map((e: any) => e.detail);
const NO_UPDATES = { siteUpdates: false, artistUpdates: false, allArtistUpdates: false, localSigningEvents: false, newArtistNotifications: false, collectionActivity: false };
const alicePrefs = async () => (await User.findById(users.alice).lean())!.emailPreferences;

const linkFor = (token: string) => `${base}?t=${encodeURIComponent(token)}`;
const post = (url: string, body: string) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body });

describe('/unsubscribe', () => {
    it('only shows a confirm page when the link is opened', async () => {
        const res = await fetch(linkFor(unsubscribeToken('local_events', users.alice)));
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const html = await res.text();
        expect(html).toContain('You&#39;ll stop getting signing events for your area in your daily email.');
        expect(html).toContain('<form method="post"');
        expect(await alicePrefs()).toEqual(prefs);
    });

    it('unsubscribes from the button, from that kind of email only', async () => {
        const res = await post(linkFor(unsubscribeToken('artist_updates', users.alice)), '');
        expect(res.status).toBe(200);
        expect(await res.text()).toContain('You won&#39;t get artist updates in your daily email any more.');
        expect(await alicePrefs()).toEqual({ ...prefs, artistUpdates: false, allArtistUpdates: false });
    });

    it('turns off every section of the daily email with one link', async () => {
        await post(linkFor(unsubscribeToken('all_updates', users.alice)), 'List-Unsubscribe=One-Click');
        // Site updates aren't part of the daily email.
        expect(await alicePrefs()).toEqual({ ...NO_UPDATES, siteUpdates: true });
    });

    it('turns off likes and comments on their own', async () => {
        await post(linkFor(unsubscribeToken('collection_activity', users.alice)), '');
        expect(await alicePrefs()).toEqual({ ...prefs, collectionActivity: false });
    });

    it("takes mail apps' one-click unsubscribes, and twice is fine", async () => {
        const url = linkFor(unsubscribeToken('new_artists', users.alice));
        for (let i = 0; i < 2; i++) {
            const res = await post(url, 'List-Unsubscribe=One-Click');
            expect(res.status).toBe(200);
            expect(await res.text()).toBe('Unsubscribed.');
        }
        expect(await alicePrefs()).toEqual({ ...prefs, newArtistNotifications: false });
        // Counted for the analytics page once: the second time changed nothing.
        expect(await unsubscribes()).toEqual(['new_artists']);
    });

    it('refuses bad links without changing anything', async () => {
        const good = unsubscribeToken('local_events', users.alice);
        for (const url of [`${base}`, linkFor(`${good}x`), linkFor('nonsense')]) {
            expect((await fetch(url)).status).toBe(400);
            expect((await post(url, '')).status).toBe(400);
            const oneClick = await post(url, 'List-Unsubscribe=One-Click');
            expect(oneClick.status).toBe(400);
        }
        expect(await alicePrefs()).toEqual(prefs);
    });

    it("turns off one group order's emails, for a participant or the organizer", async () => {
        const order = await createOrder();
        await setStatus(order.id, 'open');
        await join(order.inviteToken, users.bob, 'bob.builds');
        const participant = (await GroupOrderParticipant.findOne({ orderId: order.id, userId: users.bob }).lean())!;

        await post(linkFor(unsubscribeToken('group_order', String(participant._id))), '');
        expect((await GroupOrderParticipant.findById(participant._id).lean())!.emailOptOut).toBe(true);

        await post(linkFor(unsubscribeToken('group_order_organizer', order.id)), 'List-Unsubscribe=One-Click');
        expect((await SigningBatch.findById(order.id).lean())!.groupOrder!.organizerEmailOptOut).toBe(true);
    });
});
