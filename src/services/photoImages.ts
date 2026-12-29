import sharp from "sharp";

// Turns an uploaded collection photo into the one file we store: the real bytes are decoded
// (the claimed content type is ignored), only PNG, JPEG and WebP get through, the EXIF
// rotation is applied, and the result is a resized JPEG with no metadata at all, so GPS
// location and camera details never reach storage.

export const MAX_PHOTO_EDGE = 1400;
// Decoded upload size. Non-admin requests are already capped at 1MB by the body parser.
export const MAX_PHOTO_UPLOAD_BYTES = 10 * 1024 * 1024;
// Width × height of the input, so a small file can't decode into a huge image.
export const MAX_PHOTO_INPUT_PIXELS = 40_000_000;
// Each side at least this many pixels, and the long side at most MAX_PHOTO_ASPECT times the
// short one, so a thin strip can't turn into a 1400×1 "photo". Cards and slabs are far inside both.
export const MIN_PHOTO_EDGE = 50;
export const MAX_PHOTO_ASPECT = 5;
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'webp']);
const JPEG_QUALITY = 85;

export interface ProcessedPhoto {
    buffer: Buffer;
    width: number;
    height: number;
}

const NOT_AN_IMAGE = "That file isn't a PNG, JPEG or WebP image.";

/** Decodes a base64 upload (with or without a data: prefix). Throws a user-facing Error. */
export async function processPhoto(
    base64Data: string,
    { maxBytes = MAX_PHOTO_UPLOAD_BYTES, maxPixels = MAX_PHOTO_INPUT_PIXELS } = {},
): Promise<ProcessedPhoto> {
    const input = Buffer.from(base64Data.replace(/^data:[^;,]*;base64,/, ''), 'base64');
    if (input.length === 0) throw new Error('Choose a photo to upload.');
    if (input.length > maxBytes) throw new Error(`Photos must be ${Math.floor(maxBytes / (1024 * 1024))}MB or smaller.`);

    let format: string | undefined;
    let width = 0;
    let height = 0;
    try {
        const meta = await sharp(input, { limitInputPixels: false }).metadata();
        format = meta.format;
        width = meta.width ?? 0;
        height = meta.height ?? 0;
    } catch {
        throw new Error(NOT_AN_IMAGE);
    }
    if (!format || !ALLOWED_FORMATS.has(format)) throw new Error(NOT_AN_IMAGE);
    if (!width || !height) throw new Error(NOT_AN_IMAGE);
    if (width * height > maxPixels) throw new Error('That photo is too large. Try a smaller one.');
    if (Math.min(width, height) < MIN_PHOTO_EDGE) throw new Error(`That photo is too small. Each side needs to be at least ${MIN_PHOTO_EDGE} pixels.`);
    if (Math.max(width, height) > Math.min(width, height) * MAX_PHOTO_ASPECT) throw new Error("That photo is too long and thin. Crop it closer to the card.");

    try {
        const { data, info } = await sharp(input, { limitInputPixels: maxPixels, failOn: 'error' })
            .rotate()                       // apply the EXIF orientation before it's dropped
            .resize({ width: MAX_PHOTO_EDGE, height: MAX_PHOTO_EDGE, fit: 'inside', withoutEnlargement: true })
            .flatten({ background: '#ffffff' })   // transparent PNG/WebP areas become white, not black
            .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
            // No withMetadata()/keepExif(): sharp writes no EXIF, XMP, IPTC or ICC data.
            .toBuffer({ resolveWithObject: true });
        return { buffer: data, width: info.width, height: info.height };
    } catch {
        throw new Error("That photo couldn't be read. Try saving it again or choose another.");
    }
}
