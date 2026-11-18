import { createHmac } from 'crypto';

const PACIFIC_TZ = 'America/Los_Angeles';

/** "2026-11" for the Pacific calendar month containing `date`, matching the dashboard's buckets. */
export function pacificMonthKey(date: Date = new Date()): string {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: PACIFIC_TZ, year: 'numeric', month: '2-digit' }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return `${get('year')}-${get('month')}`;
}

/**
 * A cookieless, anonymous visitor id for counting unique visitors per month. It is an HMAC of
 * the visitor's IP and user agent keyed by a server secret plus the Pacific month, so:
 *  - the same browser on the same network gets the same id all month (one unique visitor);
 *  - ids change every month, so visitors can't be followed from one month to the next;
 *  - the IP itself is never stored and the id can't be reversed without the secret.
 * Nothing is stored on the visitor's device, so it doesn't depend on cookie consent.
 */
export function monthlyVisitorHash(ip: string, userAgent: string, date: Date = new Date()): string | null {
    const secret = process.env.VISITOR_HASH_SECRET || process.env.JWT_SECRET;
    if (!secret || !ip) return null;
    return createHmac('sha256', `visitor:${secret}`)
        .update(`${pacificMonthKey(date)}|${ip}|${userAgent}`)
        .digest('hex')
        .slice(0, 32);
}
