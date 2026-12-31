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
    'name_sharing_setting',  // the Settings switch for showing your name when going; detail = on | off
    'collection_liked',      // a new like (not liking again); detail = page | photo
    'collection_commented',  // detail = page | photo
    'comment_removed',       // detail = who removed it: author | owner | admin
    'photo_folder_created',
    'photos_reordered',      // a drag in Your photos saved a new order
    'notifications_read',    // the notifications page marked some read
    // Email. A daily updates email sent, and one per section in it
    // (detail = activity | artists | events | new_artists).
    'daily_email_sent',
    'daily_email_section',
    'unsubscribed',          // an unsubscribe link turned something off; detail = what (UNSUBSCRIBE_KINDS)
] as const;

export type ActivityType = typeof ACTIVITY_TYPES[number];

/** The social feature types, shown together on the admin analytics page (socialStats). */
export const SOCIAL_ACTIVITY_TYPES: readonly ActivityType[] = [
    'username_chosen', 'attendee_name_shared', 'photo_uploaded', 'photo_reviewed', 'collection_visibility', 'collection_reported',
    'name_sharing_setting', 'collection_liked', 'collection_commented', 'comment_removed', 'photo_folder_created', 'photos_reordered', 'notifications_read',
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
