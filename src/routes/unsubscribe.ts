import { Router, Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { applyUnsubscribe, readUnsubscribeToken, UNSUBSCRIBE_KINDS } from '../services/unsubscribe';
import { unsubscribePage } from '../templates/unsubscribePage';
import { recordActivity } from '../services/activityLog';
import { publicSiteUrl } from '../templates/siteUrl';

// /unsubscribe?t=<token>, from the link in an email's footer and its List-Unsubscribe header.
//
// GET only shows a page with a button: mail scanners open links in emails, and opening one
// mustn't unsubscribe anyone. POST does it, from that button or straight from a mail app's
// one-click unsubscribe (RFC 8058, which posts "List-Unsubscribe=One-Click").

const router = Router();

const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req: Request, res: Response) => { res.status(429).type('text/plain').send('Too many requests. Please try again later.'); },
});

const settingsUrl = () => `${publicSiteUrl()}/settings`;

const send = (res: Response, status: number, page: Parameters<typeof unsubscribePage>[0]) =>
    res.status(status).type('html').set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').send(unsubscribePage(page));

const INVALID = {
    heading: "This link doesn't work",
    text: "It may have been copied incompletely. You can change which emails you get in your settings.",
};

router.get('/', limiter, (req: Request, res: Response) => {
    const target = readUnsubscribeToken(req.query.t);
    if (!target) return send(res, 400, { ...INVALID, settingsUrl: settingsUrl() });
    send(res, 200, {
        heading: 'Unsubscribe?',
        text: `You'll stop getting ${UNSUBSCRIBE_KINDS[target.kind]}. You can turn them back on any time.`,
        token: String(req.query.t),
        settingsUrl: settingsUrl(),
    });
});

router.post('/', limiter, async (req: Request, res: Response) => {
    const target = readUnsubscribeToken(req.query.t ?? req.body?.t);
    const oneClick = req.body?.['List-Unsubscribe'] === 'One-Click';
    if (!target) {
        if (oneClick) return res.status(400).type('text/plain').send('Invalid unsubscribe link.');
        return send(res, 400, { ...INVALID, settingsUrl: settingsUrl() });
    }
    try {
        // Counted once: a second click (or a mail app retrying) changes nothing.
        if (await applyUnsubscribe(target)) await recordActivity('unsubscribed', target.kind);
    } catch (err) {
        console.error('Unsubscribe failed:', err);
        if (oneClick) return res.status(500).type('text/plain').send('Something went wrong. Please try again.');
        return send(res, 500, { heading: 'Something went wrong', text: 'Please try again in a moment, or change your emails in your settings.', settingsUrl: settingsUrl() });
    }
    if (oneClick) return res.status(200).type('text/plain').send('Unsubscribed.');
    // Whatever it named may be gone (a deleted account or order): there's nothing to send to either way.
    send(res, 200, {
        heading: "You're unsubscribed",
        text: `You won't get ${UNSUBSCRIBE_KINDS[target.kind]} any more.`,
        settingsUrl: settingsUrl(),
    });
});

export default router;
