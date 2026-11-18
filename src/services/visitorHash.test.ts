process.env.VISITOR_HASH_SECRET = 'test-visitor-secret';

import { monthlyVisitorHash, pacificMonthKey } from './visitorHash';

describe('pacificMonthKey', () => {
    it('uses the Pacific month, not UTC', () => {
        // 2026-12-01 05:00 UTC is still Nov 30 in Los Angeles.
        expect(pacificMonthKey(new Date('2026-12-01T05:00:00Z'))).toBe('2026-11');
        expect(pacificMonthKey(new Date('2026-12-01T09:00:00Z'))).toBe('2026-12');
    });
});

describe('monthlyVisitorHash', () => {
    const nov = new Date('2026-11-10T12:00:00Z');
    const lateNov = new Date('2026-11-28T12:00:00Z');
    const dec = new Date('2026-12-10T12:00:00Z');

    it('is stable for the same visitor within a month', () => {
        expect(monthlyVisitorHash('1.2.3.4', 'UA', nov)).toBe(monthlyVisitorHash('1.2.3.4', 'UA', lateNov));
    });

    it('changes between months', () => {
        expect(monthlyVisitorHash('1.2.3.4', 'UA', nov)).not.toBe(monthlyVisitorHash('1.2.3.4', 'UA', dec));
    });

    it('differs by IP and by user agent', () => {
        const base = monthlyVisitorHash('1.2.3.4', 'UA', nov);
        expect(monthlyVisitorHash('1.2.3.5', 'UA', nov)).not.toBe(base);
        expect(monthlyVisitorHash('1.2.3.4', 'Other UA', nov)).not.toBe(base);
    });

    it('does not contain the IP', () => {
        expect(monthlyVisitorHash('1.2.3.4', 'UA', nov)).not.toContain('1.2.3.4');
    });

    it('returns null without an IP', () => {
        expect(monthlyVisitorHash('', 'UA', nov)).toBeNull();
    });
});
