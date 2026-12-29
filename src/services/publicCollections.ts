import { containsContactDetails } from "./signingReports";

// Public collections (SOCIAL_FEATURES.md, Part 3): what a bio may say, which photos are
// public, and the limits on reports.

export const MAX_BIO_LENGTH = 160;
export const COLLECTION_PAGE_SIZE = 24;
export const MAX_ARTIST_PHOTOS = 24;
export const DEFAULT_ARTIST_PHOTOS = 12;
export const MIN_REPORT_REASON = 10;
export const MAX_REPORT_REASON = 1000;

/** The one answer for an unknown username and a collection that's off, so neither can be told apart. */
export const COLLECTION_NOT_FOUND = "Collection not found.";

/**
 * Photos anyone may see: approved, with a public copy. The copy only exists while the
 * owner's collection is public (see handlers/collectionPublishing.ts), but public queries
 * also check the owner's setting rather than relying on that alone.
 */
export const PUBLIC_PHOTO_FILTER = { status: 'approved', publicKey: { $exists: true } } as const;

/** Trims and checks a bio. Throws an Error with a user-facing message. */
export function cleanBio(raw: string | null | undefined): string {
    const bio = (raw ?? '').replace(/[\t ]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
    if (bio.length > MAX_BIO_LENGTH) throw new Error(`Keep your bio to ${MAX_BIO_LENGTH} characters.`);
    if (bio && containsContactDetails(bio)) {
        throw new Error("Your bio can't include emails, phone numbers, addresses or links.");
    }
    return bio;
}

/** Trims and checks a report's reason. */
export function cleanReportReason(raw: string | null | undefined): string {
    const reason = (raw ?? '').trim();
    if (reason.length < MIN_REPORT_REASON) throw new Error("Tell us what's wrong in a sentence or two.");
    if (reason.length > MAX_REPORT_REASON) throw new Error(`Reports are limited to ${MAX_REPORT_REASON} characters.`);
    return reason;
}

/** A username as typed in a link, or null if it can't be one (so it's not looked up). */
export function lookupUsername(raw: string | null | undefined): string | null {
    const name = String(raw ?? '').trim().toLowerCase();
    return /^[a-z0-9_]{3,24}$/.test(name) ? name : null;
}
