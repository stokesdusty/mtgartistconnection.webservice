import { Router, Request, Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { proxiedVisitorIp } from '../middleware/rateLimiter';
import { newestPublicPhotos, publicOwner, publicPhotoCounts } from '../handlers/collections';
import { getPhotoStorage } from '../services/photoStorage';
import { collectionSharePage, unavailableCollectionPage } from '../templates/collectionSharePage';
import { publicSiteUrl } from '../templates/siteUrl';

// GET /share/collection/:username — behind www.mtgartistconnection.com/c/<username>, the link
// people paste into Discord. It serves the preview (username, bio, photo counts, newest
// approved photo) and forwards visitors to the collection page at /u/<username>. It must not
// forward to /c/, which would come straight back here through the rewrite.

const router = Router();

const tooMany = (_req: Request, res: Response) => {
    res.status(429).type('text/plain').send('Too many requests. Please try again later.');
};

// Each visitor, including those arriving through the www /c rewrite, where req.ip is a
// CloudFront edge that many visitors share.
const shareRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => ipKeyGenerator(proxiedVisitorIp(req)),
    handler: tooMany,
});

// The visitor's address comes from headers a direct caller could fake, so whoever actually
// connects gets an overall cap too.
const shareSourceRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 1200,
    standardHeaders: false,
    legacyHeaders: false,
    handler: tooMany,
});

const MAX_NAME_IN_LINK = 64;

router.get('/', (_req: Request, res: Response) => {
    res.redirect(302, publicSiteUrl());
});

router.get('/:username', shareSourceRateLimiter, shareRateLimiter, async (req: Request, res: Response) => {
    const typed = String(req.params.username ?? '').trim().slice(0, MAX_NAME_IN_LINK);
    const site = publicSiteUrl();
    const inLink = encodeURIComponent(typed.toLowerCase());
    const forwardUrl = `${site}/u/${inLink}`;
    const shareUrl = `${site}/c/${inLink}`;
    // Short, so a collection that's turned off stops being previewed soon after.
    res.type('html').set('Cache-Control', 'public, max-age=60');

    try {
        const owner = await publicOwner(typed);
        if (!owner) return res.status(404).send(unavailableCollectionPage(shareUrl, forwardUrl));

        const [counts, [newest]] = await Promise.all([
            publicPhotoCounts(owner._id),
            newestPublicPhotos(owner._id, { limit: 1 }),
        ]);
        return res.send(collectionSharePage({
            username: owner.username,
            bio: owner.bio ?? '',
            counts,
            newestPhoto: newest?.publicKey
                ? { url: getPhotoStorage().publicUrl(newest.publicKey), width: newest.width, height: newest.height, cardName: newest.cardName }
                : null,
        }, shareUrl, forwardUrl));
    } catch (err) {
        console.error('Collection share page failed:', err);
        return res.status(500).send(unavailableCollectionPage(shareUrl, forwardUrl));
    }
});

export default router;
