import { createHmac, randomUUID, timingSafeEqual } from "crypto";
import fs from "fs/promises";
import path from "path";
import { CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { CDN_BASE_URL, S3_BUCKET, s3Client } from "./s3UploadService";

// Where collection photos live. Every photo is stored in a private bucket (S3_PRIVATE_BUCKET:
// all public access blocked, no CloudFront) and only shown through short-lived signed links.
// Approval copies it into the public bucket under a new random key; leaving the approved
// state or deleting the photo removes that copy. Public copies are cached for an hour, not
// the year used for other images, so a removed photo stops being served soon after.
//
// `npm run dev:local` has no AWS access, so it uses LocalPhotoStorage: a gitignored folder
// served by this API. It refuses to start anywhere that looks like production.

export const SIGNED_URL_SECONDS = 10 * 60;
export const PUBLIC_PHOTO_CACHE_CONTROL = 'public, max-age=3600';
export const PUBLIC_PHOTO_PREFIX = 'collection-photos';

export interface PhotoStorage {
    /** Stores a processed JPEG privately under `${ownerId}/<random>.jpg`; returns its key. */
    putPrivate(ownerId: string, jpeg: Buffer): Promise<string>;
    /** A link to a private photo that works for SIGNED_URL_SECONDS. */
    signedUrl(privateKey: string): Promise<string>;
    deletePrivate(privateKey: string): Promise<void>;
    /** Copies a private photo to the public bucket under a new random key. */
    copyToPublic(privateKey: string): Promise<{ key: string; url: string }>;
    deletePublic(publicKey: string): Promise<void>;
    publicUrl(publicKey: string): string;
}

const newPrivateKey = (ownerId: string) => `${ownerId}/${randomUUID()}.jpg`;
const newPublicKey = () => `${PUBLIC_PHOTO_PREFIX}/${randomUUID()}.jpg`;

// ─── S3 ──────────────────────────────────────────────────────────────────────

export class S3PhotoStorage implements PhotoStorage {
    constructor(private readonly privateBucket: string) {}

    async putPrivate(ownerId: string, jpeg: Buffer) {
        const key = newPrivateKey(ownerId);
        await s3Client.send(new PutObjectCommand({
            Bucket: this.privateBucket, Key: key, Body: jpeg, ContentType: 'image/jpeg', CacheControl: 'private, no-store',
        }));
        return key;
    }

    signedUrl(privateKey: string) {
        return getSignedUrl(s3Client, new GetObjectCommand({ Bucket: this.privateBucket, Key: privateKey }), { expiresIn: SIGNED_URL_SECONDS });
    }

    async deletePrivate(privateKey: string) {
        await s3Client.send(new DeleteObjectCommand({ Bucket: this.privateBucket, Key: privateKey }));
    }

    async copyToPublic(privateKey: string) {
        const key = newPublicKey();
        await s3Client.send(new CopyObjectCommand({
            Bucket: S3_BUCKET,
            Key: key,
            CopySource: `${this.privateBucket}/${encodeURI(privateKey)}`,
            MetadataDirective: 'REPLACE',
            ContentType: 'image/jpeg',
            CacheControl: PUBLIC_PHOTO_CACHE_CONTROL,
        }));
        return { key, url: this.publicUrl(key) };
    }

    async deletePublic(publicKey: string) {
        assertPublicKey(publicKey);
        await s3Client.send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: publicKey }));
    }

    publicUrl(publicKey: string) {
        return `${CDN_BASE_URL}/${publicKey}`;
    }
}

// Public deletes only ever touch collection photos, never other images in that bucket.
function assertPublicKey(key: string) {
    if (!PUBLIC_KEY_PATTERN.test(key)) throw new Error(`Not a collection photo key: ${key}`);
}

// ─── Local folder (npm run dev:local and tests) ─────────────────────────────

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const PRIVATE_KEY_PATTERN = new RegExp(`^[0-9a-f]{24}/${UUID}\\.jpg$`);
export const PUBLIC_KEY_PATTERN = new RegExp(`^${PUBLIC_PHOTO_PREFIX}/${UUID}\\.jpg$`);

export class LocalPhotoStorage implements PhotoStorage {
    constructor(private readonly dir: string, private readonly baseUrl: string, private readonly secret: string) {}

    privatePath(key: string) {
        if (!PRIVATE_KEY_PATTERN.test(key)) throw new Error('Bad photo key');
        return path.join(this.dir, 'private', key);
    }

    publicPath(key: string) {
        assertPublicKey(key);
        return path.join(this.dir, 'public', key);
    }

    async putPrivate(ownerId: string, jpeg: Buffer) {
        const key = newPrivateKey(ownerId);
        const file = this.privatePath(key);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, jpeg);
        return key;
    }

    /** Same shape as an S3 presigned link: an expiry and an HMAC over key and expiry. */
    async signedUrl(privateKey: string, now = Date.now()) {
        this.privatePath(privateKey);
        const expires = Math.floor(now / 1000) + SIGNED_URL_SECONDS;
        return `${this.baseUrl}/local-photos/private/${privateKey}?expires=${expires}&sig=${this.sign(privateKey, expires)}`;
    }

    /** True if a link made by signedUrl is genuine and unexpired. */
    verify(privateKey: string, expires: string, sig: string, now = Date.now()) {
        const exp = Number(expires);
        if (!Number.isInteger(exp) || exp * 1000 < now || typeof sig !== 'string') return false;
        const expected = Buffer.from(this.sign(privateKey, exp));
        const given = Buffer.from(sig);
        return expected.length === given.length && timingSafeEqual(expected, given);
    }

    private sign(key: string, expires: number) {
        return createHmac('sha256', this.secret).update(`${key}\n${expires}`).digest('hex');
    }

    async deletePrivate(privateKey: string) {
        await fs.rm(this.privatePath(privateKey));
    }

    async copyToPublic(privateKey: string) {
        const key = newPublicKey();
        const file = this.publicPath(key);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.copyFile(this.privatePath(privateKey), file);
        return { key, url: this.publicUrl(key) };
    }

    async deletePublic(publicKey: string) {
        await fs.rm(this.publicPath(publicKey));
    }

    publicUrl(publicKey: string) {
        return `${this.baseUrl}/local-photos/public/${publicKey}`;
    }
}

// ─── Choosing one ────────────────────────────────────────────────────────────

/** True where the local folder must never be used. */
const looksLikeProduction = () =>
    process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT || !!process.env.RAILWAY_PROJECT_ID;

let override: PhotoStorage | null = null;

/** Tests swap in their own storage; pass null to go back to the environment's choice. */
export function setPhotoStorageForTests(storage: PhotoStorage | null) {
    override = storage;
}

/**
 * The storage to use, from the environment. Throws a clear error when photos can't be
 * stored safely: there is never a fallback to the public bucket.
 */
export function getPhotoStorage(): PhotoStorage {
    if (override) return override;
    if (process.env.PHOTO_STORAGE === 'local') return getLocalPhotoStorage();
    const bucket = process.env.S3_PRIVATE_BUCKET?.trim();
    if (!bucket) throw new Error("Photo uploads aren't available right now. (The server's S3_PRIVATE_BUCKET setting is missing.)");
    if (bucket === S3_BUCKET) throw new Error("Photo uploads aren't available right now. (S3_PRIVATE_BUCKET must not be the public bucket.)");
    return new S3PhotoStorage(bucket);
}

let local: LocalPhotoStorage | null = null;

/** The local folder storage, only for npm run dev:local. */
export function getLocalPhotoStorage(): LocalPhotoStorage {
    if (looksLikeProduction()) throw new Error('PHOTO_STORAGE=local only works with npm run dev:local.');
    const dir = process.env.LOCAL_PHOTO_DIR;
    const baseUrl = process.env.LOCAL_PHOTO_BASE_URL;
    const secret = process.env.JWT_SECRET;
    if (!dir || !baseUrl || !secret) throw new Error('PHOTO_STORAGE=local needs LOCAL_PHOTO_DIR, LOCAL_PHOTO_BASE_URL and JWT_SECRET.');
    if (!local) local = new LocalPhotoStorage(dir, baseUrl, secret);
    return local;
}
