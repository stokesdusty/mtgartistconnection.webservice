import express from "express";
import { getLocalPhotoStorage, PUBLIC_PHOTO_CACHE_CONTROL } from "../services/photoStorage";

// Serves collection photos from the local folder for `npm run dev:local`, standing in for
// the private S3 bucket (signed links only) and CloudFront (public copies). Only mounted
// when PHOTO_STORAGE=local, and getLocalPhotoStorage() refuses to run in production.

const router = express.Router();

// The frontend runs on another port, so allow it to show these images (helmet's default
// Cross-Origin-Resource-Policy is same-origin).
const allowEmbedding = (res: express.Response) => res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

router.get('/private/:owner/:file', async (req, res) => {
    const storage = getLocalPhotoStorage();
    const key = `${req.params.owner}/${req.params.file}`;
    try {
        if (!storage.verify(key, String(req.query.expires ?? ''), String(req.query.sig ?? ''))) {
            res.status(403).type('text/plain').send('AccessDenied');
            return;
        }
        allowEmbedding(res);
        res.setHeader('Cache-Control', 'private, no-store');
        res.sendFile(storage.privatePath(key), (err) => { if (err && !res.headersSent) res.status(404).end(); });
    } catch {
        res.status(404).end();
    }
});

router.get('/public/:prefix/:file', (req, res) => {
    const storage = getLocalPhotoStorage();
    try {
        const file = storage.publicPath(`${req.params.prefix}/${req.params.file}`);
        allowEmbedding(res);
        res.setHeader('Cache-Control', PUBLIC_PHOTO_CACHE_CONTROL);
        res.sendFile(file, (err) => { if (err && !res.headersSent) res.status(404).end(); });
    } catch {
        res.status(404).end();
    }
});

export default router;
