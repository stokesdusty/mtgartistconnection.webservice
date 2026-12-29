import rateLimit, { ipKeyGenerator, RateLimitRequestHandler } from 'express-rate-limit';
import { Request, Response, NextFunction } from 'express';
import { isIP } from 'net';
import { parse, visit, BREAK } from 'graphql';

/**
 * The visitor's address for requests that came through Amplify's CloudFront (the
 * www.mtgartistconnection.com/join/<token> rewrite). CloudFront adds the visitor's IP to
 * X-Forwarded-For, then Railway adds CloudFront's, so with one trusted hop req.ip is the
 * CloudFront edge that many visitors share. This takes the hop before it instead.
 * Anything unexpected falls back to req.ip.
 */
export function proxiedVisitorIp(req: Pick<Request, 'ip' | 'headers'>): string {
    const fallback = req.ip ?? '';
    // CloudFront sets this on every request it forwards.
    if (!req.headers['x-amz-cf-id']) return fallback;
    const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((hop) => hop.trim()).filter(Boolean);
    // The last hop is CloudFront itself (what Express already took as req.ip); the one before is the visitor.
    if (hops.length < 2 || hops[hops.length - 1] !== fallback) return fallback;
    const visitor = hops[hops.length - 2];
    return isIP(visitor) ? visitor : fallback;
}

const AUTH_FIELDS = new Set(['login', 'signup']);
// Group order invite links are the only thing guarding an order's public page, so
// lookups by token are throttled to make guessing tokens impractical.
const INVITE_FIELDS = new Set(['groupOrderByInvite', 'joinGroupOrder']);
// Public collection pages work signed out, so they're limited per visitor.
export const PUBLIC_COLLECTION_FIELDS = new Set(['publicCollection', 'artistCollectionPhotos', 'eventAttendees']);
export const REPORT_FIELDS = new Set(['reportCollection']);
// "That username is taken" tells you a username exists, so trying names is limited per person.
export const USERNAME_FIELDS = new Set(['setUsername']);
// Each of these may only be called once per request, so aliases can't turn one counted
// request into many lookups or reports.
const ONCE_PER_REQUEST_FIELDS = new Set([...PUBLIC_COLLECTION_FIELDS, ...REPORT_FIELDS]);

const tooMany = (_req: Request, res: Response) => {
    res.status(429).json({ errors: [{ message: 'Too many requests. Please try again later.' }] });
};

const authRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10, // limit each IP to 10 login/signup attempts per window
    standardHeaders: true,
    legacyHeaders: false,
    handler: tooMany,
});

const inviteRateLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60, // invite pages poll and get reopened, so this is looser than login
    standardHeaders: true,
    legacyHeaders: false,
    handler: tooMany,
});

// Per visitor, including anyone arriving through CloudFront, where req.ip is an edge many
// visitors share (see proxiedVisitorIp).
const publicCollectionRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => ipKeyGenerator(proxiedVisitorIp(req)),
    handler: tooMany,
});

// The visitor's address comes from headers a direct caller could fake, so whoever actually
// connects gets an overall cap too, as on the share pages.
const publicCollectionSourceRateLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 2400,
    standardHeaders: false,
    legacyHeaders: false,
    handler: tooMany,
});

// Per person (reporting needs sign-in; anyone else is refused by the resolver, and
// counted by address here).
const reportRateLimiter = rateLimit({
    windowMs: 24 * 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
        const userId = (req as Request & { userId?: string }).userId;
        return userId ? `user:${userId}` : ipKeyGenerator(proxiedVisitorIp(req));
    },
    handler: (_req: Request, res: Response) => {
        res.status(429).json({ errors: [{ message: "You've sent a lot of reports today. Try again tomorrow." }] });
    },
});

// Per person (setUsername needs sign-in; anyone else is refused by the resolver, and
// counted by address here). Plenty for picking a name, too slow for checking a list of them.
const usernameRateLimiter = rateLimit({
    windowMs: 60 * 60 * 1000,
    max: 10,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req: Request) => {
        const userId = (req as Request & { userId?: string }).userId;
        return userId ? `user:${userId}` : ipKeyGenerator(proxiedVisitorIp(req));
    },
    handler: (_req: Request, res: Response) => {
        res.status(429).json({ errors: [{ message: "You've tried a lot of usernames. Try again in an hour." }] });
    },
});

// Parses the query rather than pattern-matching its text, so comments,
// aliases, fragments or odd whitespace can't hide a call to one of `fields`.
export const usesField = (query: string, fields: Set<string>): boolean => {
    let found = false;
    try {
        visit(parse(query), {
            Field(node) {
                if (fields.has(node.name.value)) {
                    found = true;
                    return BREAK;
                }
            },
        });
    } catch {
        // Unparseable queries are rejected by graphqlHTTP before any resolver runs
        return false;
    }
    return found;
};

/** How many times the query calls any of `fields` (fragments counted where they're written). */
export const countFields = (query: string, fields: Set<string>): number => {
    let count = 0;
    try {
        visit(parse(query), {
            Field(node) {
                if (fields.has(node.name.value)) count++;
            },
        });
    } catch {
        return 0;
    }
    return count;
};

export const isAuthOperation = (query: string): boolean => usesField(query, AUTH_FIELDS);
export const isInviteOperation = (query: string): boolean => usesField(query, INVITE_FIELDS);

/** Runs each limiter in turn; the first to refuse ends the request. */
const runAll = (limiters: RateLimitRequestHandler[], req: Request, res: Response, next: NextFunction) => {
    const step = (i: number): void => {
        if (i === limiters.length) return next();
        limiters[i](req, res, (err?: unknown) => (err ? next(err) : step(i + 1)));
    };
    step(0);
};

// Only rate-limits GraphQL requests calling login/signup, looking up an invite token,
// reading public collections, reporting one or changing a username, so other queries
// are unaffected. A request calling several kinds is counted by each.
export const graphqlRateLimiter = (req: Request, res: Response, next: NextFunction) => {
    const query = typeof req.body?.query === 'string' ? req.body.query : '';
    if (!query) return next();

    if (hasRepeatedField(query)) {
        res.status(400).json({ errors: [{ message: 'Ask for one collection, artist, event or report per request.' }] });
        return;
    }

    const limiters: RateLimitRequestHandler[] = [];
    if (isAuthOperation(query)) limiters.push(authRateLimiter);
    if (isInviteOperation(query)) limiters.push(inviteRateLimiter);
    if (usesField(query, PUBLIC_COLLECTION_FIELDS)) limiters.push(publicCollectionSourceRateLimiter, publicCollectionRateLimiter);
    if (usesField(query, REPORT_FIELDS)) limiters.push(reportRateLimiter);
    if (usesField(query, USERNAME_FIELDS)) limiters.push(usernameRateLimiter);
    runAll(limiters, req, res, next);
};

/** Whether any once-per-request field is called more than once. */
function hasRepeatedField(query: string): boolean {
    return [...ONCE_PER_REQUEST_FIELDS].some((field) => countFields(query, new Set([field])) > 1);
}
