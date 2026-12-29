import ActivityEvent from "../models/ActivityEvent";

export const ACTIVITY_TYPES = [
    'email_sent',            // an email delivered to anyone other than the site's own inbox
    'card_collected',        // a collection/wishlist field turned on (detail = field)
    'artist_followed',
    'event_attending',       // a user marked a signing event they plan to attend
    'signing_order_created', // detail = "personal" | "group"
    'artist_sheet_printed',  // reported by the browser; the sheet is built client-side
    // Social features (SOCIAL_FEATURES.md). Counts only, like the rest: no user ids.
    'username_chosen',       // setUsername; detail = "first" (an older account picking one) | "changed"
    'attendee_name_shared',  // someone showed their username on an event's going list
    'photo_uploaded',        // detail = kind: signed | altered | painted_ap
    'photo_reviewed',        // detail = approved | declined | taken_down
    'collection_visibility', // the public collection page turned on or off; detail = public | private
    'collection_reported',   // detail = photo | page
] as const;

export type ActivityType = typeof ACTIVITY_TYPES[number];

/** The social feature types, shown together on the admin analytics page (socialStats). */
export const SOCIAL_ACTIVITY_TYPES: readonly ActivityType[] = [
    'username_chosen', 'attendee_name_shared', 'photo_uploaded', 'photo_reviewed', 'collection_visibility', 'collection_reported',
];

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
