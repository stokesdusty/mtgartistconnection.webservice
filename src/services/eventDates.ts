// When a signing event counts as over, for features that stop once it has ended
// (attendee names). Events store dates as UTC date strings with no time zone, e.g.
// "Sat, 23 Jan 2027 08:00:00 GMT" from the admin form, so the event's last day is the
// UTC calendar date of endDate and we wait until that day has ended everywhere.

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The moment the event is over: 00:00 UTC two days after the UTC date of endDate.
 * That is after the end date in every time zone (the last place to finish a day is
 * UTC-12, at 12:00 UTC the next day). Null if endDate can't be read.
 */
export function eventOverAt(endDate: string | null | undefined): Date | null {
    const end = new Date(endDate ?? '');
    if (Number.isNaN(end.getTime())) return null;
    const endDay = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate());
    return new Date(endDay + 2 * DAY_MS);
}

/** True once the event is over. An unreadable endDate counts as over, so privacy wins. */
export function eventHasEnded(endDate: string | null | undefined, now: Date = new Date()): boolean {
    const overAt = eventOverAt(endDate);
    return !overAt || now.getTime() >= overAt.getTime();
}
