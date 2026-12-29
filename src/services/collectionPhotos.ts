import { isValidObjectId } from "mongoose";
import { containsContactDetails } from "./signingReports";

// Rules for collection photos (SOCIAL_FEATURES.md, Part 2): what a photo's details may
// contain, how many can be uploaded, and how edits move a photo between statuses.

export const PHOTO_KINDS = ['signed', 'altered', 'painted_ap'] as const;
export const PHOTO_STATUSES = ['private', 'pending', 'approved', 'rejected'] as const;
export type PhotoKind = typeof PHOTO_KINDS[number];
export type PhotoStatus = typeof PHOTO_STATUSES[number];

export const DAILY_PHOTO_UPLOAD_LIMIT = 20;
export const MAX_PHOTOS_PER_USER = 300;
export const MAX_ARTISTS_PER_PHOTO = 4;

export const MAX_NOTE_LENGTH = 140;
export const MAX_CREDIT_NAME_LENGTH = 80;
export const MAX_SIGNED_AT_LENGTH = 80;
const MAX_CARD_NAME_LENGTH = 150;
const MAX_ARTIST_NAME_LENGTH = 150;
const MAX_SET_LENGTH = 10;
const MAX_COLLECTOR_NUMBER_LENGTH = 16;
const SCRYFALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PhotoInput {
    kind: string;
    scryfallId?: string | null;
    cardName: string;
    artistName?: string | null;
    artistIds?: string[] | null;
    set?: string | null;
    collectorNumber?: string | null;
    creditName?: string | null;
    signedAt?: string | null;
    note?: string | null;
    isPublic: boolean;
}

/** The stored details. Blank optional text is '' so edits compare cleanly. */
export interface PhotoDetails {
    kind: PhotoKind;
    scryfallId: string;
    cardName: string;
    artistName: string;
    artistIds: string[];
    set: string;
    collectorNumber: string;
    creditName: string;
    signedAt: string;
    note: string;
}

export const DETAIL_FIELDS: (keyof PhotoDetails)[] = [
    'kind', 'scryfallId', 'cardName', 'artistName', 'artistIds', 'set', 'collectorNumber', 'creditName', 'signedAt', 'note',
];

const clean = (raw: string | null | undefined) => (raw ?? '').replace(/\s+/g, ' ').trim();

function limited(raw: string | null | undefined, max: number, label: string): string {
    const text = clean(raw);
    if (text.length > max) throw new Error(`${label} must be ${max} characters or fewer.`);
    return text;
}

function noContact(text: string, label: string): string {
    if (text && containsContactDetails(text)) {
        throw new Error(`${label} can't include emails, phone numbers, addresses or links.`);
    }
    return text;
}

/** Trims, limits and checks a photo's details. Throws an Error with a user-facing message. */
export function cleanPhotoInput(input: PhotoInput): PhotoDetails {
    if (!PHOTO_KINDS.includes(input.kind as PhotoKind)) throw new Error('Choose signed, altered or painted artist proof.');

    const cardName = limited(input.cardName, MAX_CARD_NAME_LENGTH, 'Card name');
    if (!cardName) throw new Error('Choose the card in the photo.');

    const scryfallId = clean(input.scryfallId).toLowerCase();
    if (scryfallId && !SCRYFALL_ID.test(scryfallId)) throw new Error("That card couldn't be found. Choose it again.");
    const artistName = limited(input.artistName, MAX_ARTIST_NAME_LENGTH, 'Artist name');
    // Without a Scryfall card, the name and artist were typed in, and show on public pages.
    if (!scryfallId) {
        noContact(cardName, 'The name');
        noContact(artistName, 'Artist name');
    }

    const artistIds = [...new Set((input.artistIds ?? []).map((id) => clean(id)))];
    if (artistIds.length > MAX_ARTISTS_PER_PHOTO) throw new Error(`Choose up to ${MAX_ARTISTS_PER_PHOTO} artists.`);
    if (artistIds.some((id) => !isValidObjectId(id))) throw new Error("One of those artists couldn't be found.");

    return {
        kind: input.kind as PhotoKind,
        scryfallId,
        cardName,
        artistName,
        artistIds,
        set: limited(input.set, MAX_SET_LENGTH, 'Set code').toLowerCase(),
        collectorNumber: limited(input.collectorNumber, MAX_COLLECTOR_NUMBER_LENGTH, 'Collector number'),
        creditName: noContact(limited(input.creditName, MAX_CREDIT_NAME_LENGTH, 'Credit'), 'Credit'),
        signedAt: noContact(limited(input.signedAt, MAX_SIGNED_AT_LENGTH, 'Where it was signed'), 'Where it was signed'),
        note: noContact(limited(input.note, MAX_NOTE_LENGTH, 'Notes'), 'Notes'),
    };
}

/** True if any detail differs from what's stored. */
export function detailsChanged(stored: Partial<Record<keyof PhotoDetails, unknown>>, next: PhotoDetails): boolean {
    return DETAIL_FIELDS.some((field) => {
        const before = stored[field];
        const after = next[field];
        if (Array.isArray(after)) {
            const old = Array.isArray(before) ? before.map(String) : [];
            return old.length !== after.length || old.some((id, i) => id !== after[i]);
        }
        return (before ?? '') !== after;
    });
}

/**
 * The status after a save. Private stays private; making a photo public, or changing the
 * image or details of a public one, sends it (back) to review. An unchanged public photo
 * keeps its status, so re-saving doesn't undo an approval or a rejection.
 */
export function nextPhotoStatus(current: PhotoStatus | null, { isPublic, changed }: { isPublic: boolean; changed: boolean }): PhotoStatus {
    if (!isPublic) return 'private';
    if (current === null || current === 'private' || changed) return 'pending';
    return current;
}

export const MAX_REJECTION_REASON_LENGTH = 280;

/** The reason an owner sees for a rejection: required, trimmed, limited. */
export function cleanRejectionReason(raw: string | null | undefined): string {
    const reason = clean(raw);
    if (!reason) throw new Error('Give a reason for the rejection. The owner will see it.');
    if (reason.length > MAX_REJECTION_REASON_LENGTH) {
        throw new Error(`Rejection reasons must be ${MAX_REJECTION_REASON_LENGTH} characters or fewer.`);
    }
    return reason;
}

export const uploadLimitMessage = () =>
    `You can upload up to ${DAILY_PHOTO_UPLOAD_LIMIT} photos a day. Try again tomorrow.`;
export const photoCapMessage = () =>
    `You can keep up to ${MAX_PHOTOS_PER_USER} photos. Delete some to add more.`;
