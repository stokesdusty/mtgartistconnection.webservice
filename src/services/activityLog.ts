import ActivityEvent from "../models/ActivityEvent";

export const ACTIVITY_TYPES = [
    'email_sent',            // an email delivered to anyone other than the site's own inbox
    'card_collected',        // a collection/wishlist field turned on (detail = field)
    'artist_followed',
    'event_attending',       // a user marked a signing event they plan to attend
    'signing_order_created', // detail = "personal" | "group"
    'artist_sheet_printed',  // reported by the browser; the sheet is built client-side
] as const;

export type ActivityType = typeof ACTIVITY_TYPES[number];

/** Activity types the public `logActivity` mutation may record. Everything else is logged server-side. */
export const CLIENT_ACTIVITY_TYPES: readonly ActivityType[] = ['artist_sheet_printed'];

/** Emails to this address are the site emailing itself (admin reports) and aren't counted. */
export const SITE_INBOX = 'mtgartistconnection@gmail.com';

/** Records an activity event. Never throws: analytics must not break the action being counted. */
export const recordActivity = async (type: ActivityType, detail?: string): Promise<void> => {
    try {
        await ActivityEvent.create(detail ? { type, detail } : { type });
    } catch (err) {
        console.error(`Failed to record activity "${type}":`, err);
    }
};
