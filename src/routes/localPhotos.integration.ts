import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { AddressInfo } from 'net';
import express from 'express';
import helmet from 'helmet';
import sharp from 'sharp';
import localPhotosRouter from './localPhotos';
import { getLocalPhotoStorage, LocalPhotoStorage } from '../services/photoStorage';

// The local stand-in for S3 and CloudFront used by `npm run dev:local`: private photos only
// open with a valid, unexpired signed link; public copies are served with a 1-hour cache.

let dir: string;
let base: string;
let server: ReturnType<express.Express['listen']>;
let storage: LocalPhotoStorage;
const OWNER = '64b0000000000000000000aa';

beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'local-photos-'));
    const app = express();
    app.use(helmet());
    app.use('/local-photos', localPhotosRouter);
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    Object.assign(process.env, { PHOTO_STORAGE: 'local', LOCAL_PHOTO_DIR: dir, LOCAL_PHOTO_BASE_URL: base, JWT_SECRET: 'local-test-secret' });
    storage = getLocalPhotoStorage();
});

afterAll(async () => {
    server.close();
    await fs.rm(dir, { recursive: true, force: true });
});

const jpeg = () => sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 1, g: 2, b: 3 } } }).jpeg().toBuffer();

describe('local photo storage', () => {
    it('serves a private photo only with a valid signed link', async () => {
        const key = await storage.putPrivate(OWNER, await jpeg());
        const signed = await storage.signedUrl(key);

        const ok = await fetch(signed);
        expect(ok.status).toBe(200);
        expect(ok.headers.get('content-type')).toBe('image/jpeg');
        expect(ok.headers.get('cache-control')).toBe('private, no-store');
        expect(ok.headers.get('cross-origin-resource-policy')).toBe('cross-origin');

        expect((await fetch(`${base}/local-photos/private/${key}`)).status).toBe(403);
        expect((await fetch(signed.replace(/sig=./, 'sig=0'))).status).toBe(403);
        const otherKey = await storage.putPrivate(OWNER, await jpeg());
        expect((await fetch(signed.replace(key, otherKey))).status).toBe(403);
    });

    it('refuses an expired link', async () => {
        const key = await storage.putPrivate(OWNER, await jpeg());
        const old = await storage.signedUrl(key, Date.now() - 11 * 60 * 1000);
        expect((await fetch(old)).status).toBe(403);
    });

    it('serves public copies with a one-hour cache, and 404s once removed', async () => {
        const key = await storage.putPrivate(OWNER, await jpeg());
        const copy = await storage.copyToPublic(key);
        expect(copy.url).toBe(`${base}/local-photos/public/${copy.key}`);

        const res = await fetch(copy.url);
        expect(res.status).toBe(200);
        expect(res.headers.get('cache-control')).toBe('public, max-age=3600');

        await storage.deletePublic(copy.key);
        expect((await fetch(copy.url)).status).toBe(404);
    });

    it("can't be used to read other files", async () => {
        await fs.writeFile(path.join(dir, 'secret.txt'), 'secret');
        expect((await fetch(`${base}/local-photos/public/..%2F..%2Fsecret.txt/x`)).status).toBe(404);
        expect((await fetch(`${base}/local-photos/public/collection-photos/..%2F..%2Fsecret.txt`)).status).toBe(404);
        await expect(storage.deletePublic('../secret.txt')).rejects.toThrow('Not a collection photo key');
        expect(() => storage.privatePath('../../secret.txt')).toThrow('Bad photo key');
    });
});
