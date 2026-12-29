import express from 'express';
import { AddressInfo } from 'net';
import { Server } from 'http';
import { countFields, graphqlRateLimiter, PUBLIC_COLLECTION_FIELDS } from './rateLimiter';

// The Part 3 limits on /graphql: public collection queries per visitor, reports per person,
// and each of those fields at most once per request. A stand-in handler replaces GraphQL.

let server: Server;
let base: string;

beforeAll(() => {
    const app = express();
    app.set('trust proxy', 1);  // as in app.ts
    app.use(express.json());
    // Stands in for authMiddleware, which runs before the limiter in app.ts.
    app.use((req, _res, next) => {
        const userId = req.headers['x-test-user'];
        if (userId) (req as any).userId = String(userId);
        next();
    });
    app.use('/graphql', graphqlRateLimiter, (_req, res) => { res.json({ data: {} }); });
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

const post = (query: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ query }) })
        .then(async (res) => ({ status: res.status, body: await res.json() }));

const PAGE = '{ publicCollection(username: "alice_cards") { username } }';
const REPORT = 'mutation { reportCollection(username: "alice_cards", reason: "Not theirs at all") { success } }';
// As CloudFront and then Railway forward it: the visitor, then the CloudFront edge.
const viaEdge = (visitor: string) => ({ 'x-amz-cf-id': 'test-request', 'x-forwarded-for': `${visitor}, 130.176.1.1` });

describe('countFields', () => {
    it('counts calls, including behind aliases and in fragments', () => {
        expect(countFields('{ a: publicCollection(username: "x") { username } b: publicCollection(username: "y") { username } }', PUBLIC_COLLECTION_FIELDS)).toBe(2);
        expect(countFields('query { ...F } fragment F on RootQueryType { eventAttendees(eventId: "1") { total } }', PUBLIC_COLLECTION_FIELDS)).toBe(1);
        expect(countFields('{ me { id } }', PUBLIC_COLLECTION_FIELDS)).toBe(0);
        expect(countFields('not graphql', PUBLIC_COLLECTION_FIELDS)).toBe(0);
    });
});

describe('graphqlRateLimiter, Part 3', () => {
    it('refuses a request that calls a limited field more than once', async () => {
        const twice = '{ a: publicCollection(username: "x") { username } b: publicCollection(username: "y") { username } }';
        expect((await post(twice, viaEdge('203.0.113.50'))).status).toBe(400);
        const reports = `mutation { a: reportCollection(username: "x", reason: "Spam spam spam") { success } b: reportCollection(username: "y", reason: "Spam spam spam") { success } }`;
        expect((await post(reports, { 'x-test-user': 'u-twice' })).status).toBe(400);
        // Different limited fields in one request are fine, and each is counted.
        expect((await post('{ publicCollection(username: "x") { username } artistCollectionPhotos(artistId: "1") { id } }', viaEdge('203.0.113.51'))).status).toBe(200);
    });

    it('allows each visitor 120 public collection lookups a minute, on their own', async () => {
        for (let i = 0; i < 120; i++) expect((await post(PAGE, viaEdge('203.0.113.7'))).status).toBe(200);
        const blocked = await post(PAGE, viaEdge('203.0.113.7'));
        expect(blocked.status).toBe(429);
        expect(blocked.body.errors[0].message).toBe('Too many requests. Please try again later.');
        // Artist photos and attendee lists share the same allowance.
        expect((await post('{ artistCollectionPhotos(artistId: "1") { id } }', viaEdge('203.0.113.7'))).status).toBe(429);
        expect((await post('{ eventAttendees(eventId: "1") { total } }', viaEdge('203.0.113.7'))).status).toBe(429);
        // Someone else behind the same CloudFront edge isn't affected, and other queries never are.
        expect((await post(PAGE, viaEdge('198.51.100.20'))).status).toBe(200);
        expect((await post('{ me { id } }', viaEdge('203.0.113.7'))).status).toBe(200);
    });

    it('allows each person 10 reports a day, wherever they send them from', async () => {
        for (let i = 0; i < 10; i++) {
            expect((await post(REPORT, { 'x-test-user': 'reporter-1', ...viaEdge(`192.0.2.${i + 1}`) })).status).toBe(200);
        }
        const blocked = await post(REPORT, { 'x-test-user': 'reporter-1', ...viaEdge('192.0.2.99') });
        expect(blocked.status).toBe(429);
        expect(blocked.body.errors[0].message).toBe("You've sent a lot of reports today. Try again tomorrow.");
        expect((await post(REPORT, { 'x-test-user': 'reporter-2', ...viaEdge('192.0.2.1') })).status).toBe(200);
    });

    it('allows each person 10 username attempts an hour, wherever they send them from', async () => {
        const SET = 'mutation { setUsername(username: "maybe_taken") { username } }';
        for (let i = 0; i < 10; i++) {
            expect((await post(SET, { 'x-test-user': 'namer-1', ...viaEdge(`192.0.2.${i + 20}`) })).status).toBe(200);
        }
        const blocked = await post(SET, { 'x-test-user': 'namer-1', ...viaEdge('192.0.2.98') });
        expect(blocked.status).toBe(429);
        expect(blocked.body.errors[0].message).toBe("You've tried a lot of usernames. Try again in an hour.");
        expect((await post(SET, { 'x-test-user': 'namer-2' })).status).toBe(200);
        // Other mutations aren't affected.
        expect((await post('mutation { setEventAttendance(eventId: "1", attending: true) { id } }', { 'x-test-user': 'namer-1' })).status).toBe(200);
    });
});
