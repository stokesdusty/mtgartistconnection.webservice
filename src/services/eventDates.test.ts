import { eventHasEnded, eventOverAt } from './eventDates';

// The admin form stores Day.js toString(): local midnight of the picked day, as a UTC string.
const END = 'Sat, 23 Jan 2027 08:00:00 GMT';   // Jan 23 picked in California

describe('eventOverAt', () => {
    it('is 00:00 UTC two days after the UTC date of endDate', () => {
        expect(eventOverAt(END)?.toISOString()).toBe('2027-01-25T00:00:00.000Z');
    });

    it('uses the UTC date, whatever the time of day', () => {
        expect(eventOverAt('Sat, 23 Jan 2027 00:00:00 GMT')?.toISOString()).toBe('2027-01-25T00:00:00.000Z');
        expect(eventOverAt('Sat, 23 Jan 2027 23:59:59 GMT')?.toISOString()).toBe('2027-01-25T00:00:00.000Z');
    });

    it('rolls over months and years', () => {
        expect(eventOverAt('Thu, 30 Dec 2027 12:00:00 GMT')?.toISOString()).toBe('2028-01-01T00:00:00.000Z');
    });

    it('is null for an unreadable date', () => {
        expect(eventOverAt('not a date')).toBeNull();
        expect(eventOverAt(undefined)).toBeNull();
    });
});

describe('eventHasEnded', () => {
    it('is false during the last day, even at its end in UTC-12', () => {
        expect(eventHasEnded(END, new Date('2027-01-23T20:00:00Z'))).toBe(false);
        // 23:59 on Jan 23 in UTC-12 (Baker Island).
        expect(eventHasEnded(END, new Date('2027-01-24T11:59:00Z'))).toBe(false);
    });

    it('turns true at the cut-off, not before', () => {
        expect(eventHasEnded(END, new Date('2027-01-24T23:59:59Z'))).toBe(false);
        expect(eventHasEnded(END, new Date('2027-01-25T00:00:00Z'))).toBe(true);
    });

    it('treats an unreadable end date as ended', () => {
        expect(eventHasEnded('garbage', new Date('2000-01-01T00:00:00Z'))).toBe(true);
    });
});
