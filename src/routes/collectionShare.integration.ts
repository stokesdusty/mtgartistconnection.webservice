import express from 'express';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { AddressInfo } from 'net';
import { Server } from 'http';
import CollectionPhoto from '../models/CollectionPhoto';
import User from '../models/User';
import { LocalPhotoStorage, setPhotoStorageForTests } from '../services/photoStorage';
import { syncPublicCopies } from '../handlers/collectionPublishing';
import collectionShareRouter from './collectionShare';
import { run, users, useTestDatabase } from '../handlers/groupOrderTestHarness';

// The Discord preview for a public collection, served over real HTTP against a real MongoDB.

useTestDatabase();

let server: Server;
let base: string;
let dir: string;
let storage: LocalPhotoStorage;
let jpeg: Buffer;
let alice: string;
let bob: string;

beforeAll(async () => {
    ({ alice, bob } = users);
    process.env.FRONTEND_URL = 'http://site.test';
    jpeg = await sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 200, g: 60, b: 90 } } }).jpeg().toBuffer();
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'collection-share-'));
    storage = new LocalPhotoStorage(dir, 'http://photos.test', 'test-secret');
    setPhotoStorageForTests(storage);
    const app = express();
    app.set('trust proxy', 1);  // as in app.ts
    app.use('/share/collection', collectionShareRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
    setPhotoStorageForTests(null);
    await fs.rm(dir, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
});

beforeEach(async () => {
    await CollectionPhoto.deleteMany({});
    await User.updateMany({}, { $unset: { username: 1 }, $set: { bio: '', collectionPublic: false } });
    await User.updateOne({ _id: alice }, { $set: { username: 'alice_cards' } });
    await User.updateOne({ _id: bob }, { $set: { username: 'bob_cards' } });
});

const get = async (username: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}/share/collection/${username}`, { redirect: 'manual', headers });
    return { status: res.status, html: await res.text(), type: res.headers.get('content-type'), cache: res.headers.get('cache-control') };
};

const photo = async (userId: string, status: string, cardName: string, ageDays: number, kind = 'signed') => {
    const privateKey = await storage.putPrivate(userId, jpeg);
    const doc = await CollectionPhoto.create({ userId, kind, cardName, status, privateKey, width: 80, height: 60 });
    await CollectionPhoto.collection.updateOne({ _id: doc._id }, { $set: { createdAt: new Date(Date.now() - ageDays * 86_400_000) } });
    return doc._id;
};

const makePublic = async (userId: string, bio = '', isPublic = true) => {
    await run(`mutation($b: String, $p: Boolean!) { setCollectionProfile(bio: $b, isPublic: $p, showChecklist: false) { collectionPublic } }`, { b: bio, p: isPublic }, userId);
};

const metaContent = (html: string, property: string) =>
    html.match(new RegExp(`<meta (?:property|name)="${property}" content="([^"]*)">`))?.[1];

describe('collection preview', () => {
    it('previews the username, photo counts and newest approved photo, and forwards to /u/<username>', async () => {
        await photo(alice, 'approved', 'Sol Ring', 5);
        await photo(alice, 'approved', 'Llanowar Elves', 2, 'altered');
        await photo(alice, 'approved', 'Time Walk', 3);
        await makePublic(alice, 'Old-border cards');
        const newest = (await CollectionPhoto.findOne({ cardName: 'Llanowar Elves' }).lean())!;

        const { status, html, type, cache } = await get('alice_cards');
        expect(status).toBe(200);
        expect(type).toMatch(/text\/html/);
        expect(cache).toBe('public, max-age=60');
        expect(metaContent(html, 'og:title')).toBe("alice_cards&#39;s collection · MTG Artist Connection");
        expect(metaContent(html, 'og:description')).toBe('Old-border cards · 2 signed cards · 1 altered card');
        expect(metaContent(html, 'og:image')).toBe(`http://photos.test/local-photos/public/${newest.publicKey}`);
        expect(metaContent(html, 'og:image:alt')).toBe("Llanowar Elves, from alice_cards&#39;s collection");
        expect(metaContent(html, 'twitter:card')).toBe('summary_large_image');
        expect(metaContent(html, 'og:url')).toBe('http://site.test/c/alice_cards');
        expect(html).toContain('<meta http-equiv="refresh" content="0; url=http://site.test/u/alice_cards">');
        // Never forwards back through the /c rewrite (og:url is only the link people share).
        expect(html).not.toMatch(/url=[^"]*\/c\//);
        expect(html).toContain('<a href="http://site.test/u/alice_cards">');
    });

    it('works with the username in any case', async () => {
        await makePublic(alice);
        const { status, html } = await get('Alice_Cards');
        expect(status).toBe(200);
        expect(html).toContain('url=http://site.test/u/alice_cards');
        expect(metaContent(html, 'og:description')).toBe('No photos yet');
        expect(metaContent(html, 'og:image')).toBe('https://www.mtgartistconnection.com/logo.png');
    });

    it('never shows pending, rejected or private photos', async () => {
        await photo(alice, 'approved', 'Approved', 10);
        const leaks = [];
        for (const status of ['pending', 'rejected', 'private']) leaks.push(await photo(alice, status, `Secret ${status}`, 0));
        await makePublic(alice);

        const { html } = await get('alice_cards');
        expect(metaContent(html, 'og:description')).toBe('1 signed card');
        expect(html).toContain('Approved, from');
        expect(html).not.toContain('Secret');
        for (const id of leaks) {
            const p = (await CollectionPhoto.findById(id).lean())!;
            expect(p.publicKey).toBeUndefined();
            expect(html).not.toContain(p.privateKey);
        }
    });

    it('escapes HTML in the bio', async () => {
        await photo(alice, 'approved', 'Sol Ring', 1);
        await makePublic(alice, '"><script>alert(1)</script><img src=x onerror=alert(2)> & more');
        const { html } = await get('alice_cards');
        expect(html).not.toContain('<script>');
        expect(html).not.toContain('<img');
        expect(html).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;img src=x onerror=alert(2)&gt; &amp; more');
    });

    it('serves the same neutral page for an unknown username and a collection that is off', async () => {
        await photo(bob, 'approved', 'Hidden card', 1);
        await makePublic(bob, 'Secret bio');
        await makePublic(bob, 'Secret bio', false);   // turned off again

        const off = await get('bob_cards');
        const unknown = await get('nobody_xx');   // same length, so only the name differs
        expect(off.status).toBe(404);
        expect(unknown.status).toBe(404);
        expect(off.html.replace(/bob_cards/g, 'NAME')).toBe(unknown.html.replace(/nobody_xx/g, 'NAME'));
        expect(off.html).not.toMatch(/Secret bio|Hidden card|photos\.test/);
        expect(metaContent(off.html, 'og:title')).toBe('Collection · MTG Artist Connection');
        // Still forwards, so the site can say so.
        expect(off.html).toContain('url=http://site.test/u/bob_cards');
    });

    it('stops previewing a collection as soon as it is turned off', async () => {
        await photo(alice, 'approved', 'Sol Ring', 1);
        await makePublic(alice, 'Public for now');
        expect((await get('alice_cards')).status).toBe(200);

        await makePublic(alice, 'Public for now', false);
        const { status, html } = await get('alice_cards');
        expect(status).toBe(404);
        expect(html).not.toMatch(/Public for now|Sol Ring|photos\.test/);
    });

    it('escapes and encodes junk in the link', async () => {
        const { status, html } = await get(encodeURIComponent('"><script>x</script>'));
        expect(status).toBe(404);
        expect(html).not.toContain('<script>');
        expect(html).toContain('url=http://site.test/u/%22%3E%3Cscript%3Ex%3C%2Fscript%3E');
    });

    it('sends links with the username cut off to the site', async () => {
        const res = await fetch(`${base}/share/collection/`, { redirect: 'manual' });
        expect(res.status).toBe(302);
        expect(res.headers.get('location')).toBe('http://site.test');
    });

    it("doesn't break if public copies are out of step", async () => {
        // Approved with no public copy (as if publishing failed): counted nowhere, previewed nowhere.
        await makePublic(alice);
        await photo(alice, 'approved', 'Not copied', 1);
        const { html } = await get('alice_cards');
        expect(metaContent(html, 'og:description')).toBe('No photos yet');
        await syncPublicCopies(alice);
        expect(metaContent((await get('alice_cards')).html, 'og:description')).toBe('1 signed card');
    });
});

describe('rate limits through the www /c rewrite', () => {
    const viaEdge = (visitor: string) =>
        fetch(`${base}/share/collection/nobody_here`, {
            redirect: 'manual',
            headers: { 'x-amz-cf-id': 'test-request', 'x-forwarded-for': `${visitor}, 130.176.1.1` },
        }).then((res) => res.status);

    it('limits each visitor on their own, not everyone behind the same edge together', async () => {
        for (let i = 0; i < 60; i++) expect(await viaEdge('203.0.113.7')).toBe(404);
        expect(await viaEdge('203.0.113.7')).toBe(429);
        expect(await viaEdge('198.51.100.20')).toBe(404);
    });
});
