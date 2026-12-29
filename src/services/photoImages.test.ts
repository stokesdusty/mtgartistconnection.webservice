import sharp from 'sharp';
import { MAX_PHOTO_EDGE, processPhoto } from './photoImages';

const solid = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } });
const b64 = (buffer: Buffer) => buffer.toString('base64');

// A JPEG with GPS coordinates, a camera model and "rotate 90°" in its EXIF.
const jpegWithLocation = () =>
    solid(300, 200)
        .withMetadata({ orientation: 6 })
        .withExifMerge({
            IFD0: { Make: 'PhoneCo', Model: 'Pocket 9' },
            IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '47/1 18/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '122/1 20/1 0/1' },
        })
        .jpeg()
        .toBuffer();

describe('processPhoto', () => {
    it('removes location and every other piece of metadata', async () => {
        const input = await jpegWithLocation();
        // The fixture really carries it.
        expect((await sharp(input).metadata())).toMatchObject({ orientation: 6, exif: expect.any(Buffer) });
        expect(input.includes(Buffer.from('PhoneCo'))).toBe(true);

        const { buffer } = await processPhoto(b64(input));
        const meta = await sharp(buffer).metadata();
        expect(meta.format).toBe('jpeg');
        expect(meta.exif).toBeUndefined();
        expect(meta.xmp).toBeUndefined();
        expect(meta.iptc).toBeUndefined();
        expect(meta.icc).toBeUndefined();
        expect(meta.orientation).toBeUndefined();
        expect(buffer.includes(Buffer.from('PhoneCo'))).toBe(false);
    });

    it('applies the EXIF rotation before dropping it', async () => {
        const { width, height } = await processPhoto(b64(await jpegWithLocation()));
        expect({ width, height }).toEqual({ width: 200, height: 300 });
    });

    it(`shrinks the long side to ${MAX_PHOTO_EDGE}px and never enlarges`, async () => {
        expect(await processPhoto(b64(await solid(2800, 1400).png().toBuffer()))).toMatchObject({ width: MAX_PHOTO_EDGE, height: 700 });
        expect(await processPhoto(b64(await solid(1000, 3000).webp().toBuffer()))).toMatchObject({ width: 467, height: MAX_PHOTO_EDGE });
        expect(await processPhoto(b64(await solid(640, 480).jpeg().toBuffer()))).toMatchObject({ width: 640, height: 480 });
    });

    it('accepts a data: URL prefix and turns PNG and WebP into JPEG', async () => {
        const png = await processPhoto(`data:image/png;base64,${b64(await solid(50, 50).png().toBuffer())}`);
        expect((await sharp(png.buffer).metadata()).format).toBe('jpeg');
    });

    it('refuses a file that only claims to be an image', async () => {
        const html = Buffer.from('<html><script>alert(1)</script></html>');
        await expect(processPhoto(`data:image/png;base64,${b64(html)}`)).rejects.toThrow("That file isn't a PNG, JPEG or WebP image.");
        await expect(processPhoto(b64(Buffer.from('%PDF-1.4 not a photo')))).rejects.toThrow("isn't a PNG, JPEG or WebP");
    });

    it('refuses real images in other formats', async () => {
        await expect(processPhoto(b64(await solid(20, 20).gif().toBuffer()))).rejects.toThrow("isn't a PNG, JPEG or WebP");
        await expect(processPhoto(b64(await solid(20, 20).tiff().toBuffer()))).rejects.toThrow("isn't a PNG, JPEG or WebP");
        const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
        await expect(processPhoto(b64(svg))).rejects.toThrow("isn't a PNG, JPEG or WebP");
    });

    it('refuses images with too many pixels, before decoding them', async () => {
        const png = await solid(200, 200).png().toBuffer();
        await expect(processPhoto(b64(png), { maxPixels: 30_000 })).rejects.toThrow('too large');
        await expect(processPhoto(b64(png), { maxPixels: 40_000 })).resolves.toMatchObject({ width: 200 });
    });

    it('refuses images that are too small or too long and thin', async () => {
        await expect(processPhoto(b64(await solid(49, 300).png().toBuffer()))).rejects.toThrow('too small');
        await expect(processPhoto(b64(await solid(3000, 30).png().toBuffer()))).rejects.toThrow('too small');
        await expect(processPhoto(b64(await solid(3000, 500).png().toBuffer()))).rejects.toThrow('long and thin');
        await expect(processPhoto(b64(await solid(50, 250).png().toBuffer()))).resolves.toMatchObject({ width: 50, height: 250 });
    });

    it('refuses empty and oversized uploads', async () => {
        await expect(processPhoto('')).rejects.toThrow('Choose a photo');
        const jpeg = await solid(400, 400).jpeg().toBuffer();
        await expect(processPhoto(b64(jpeg), { maxBytes: 100 })).rejects.toThrow('or smaller');
    });

    it('refuses a truncated image', async () => {
        const jpeg = await solid(400, 400).jpeg().toBuffer();
        await expect(processPhoto(b64(jpeg.subarray(0, Math.floor(jpeg.length / 2))))).rejects.toThrow();
    });
});
