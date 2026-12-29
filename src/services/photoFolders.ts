import { containsContactDetails } from "./signingReports";

// Folders and the owner's chosen order for collection photos. Folder names show on the
// public page, so they get the same contact-detail check as the bio.

export const MAX_PHOTO_FOLDERS = 30;
export const MAX_FOLDER_NAME_LENGTH = 40;

/**
 * The order photos are listed in, for the owner and on the public page. `position` is only
 * set once the owner drags photos into an order; photos without one (never ordered, or
 * added since) sort first, newest first, because MongoDB sorts a missing field before
 * any number.
 */
export const PHOTO_ORDER = { position: 1, createdAt: -1, _id: -1 } as const;

/** Trims and checks a folder name. Throws an Error with a user-facing message. */
export function cleanFolderName(raw: string | null | undefined): string {
    const name = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (!name) throw new Error("Give the folder a name.");
    if (name.length > MAX_FOLDER_NAME_LENGTH) throw new Error(`Keep folder names to ${MAX_FOLDER_NAME_LENGTH} characters.`);
    if (containsContactDetails(name)) {
        throw new Error("Folder names can't include emails, phone numbers, addresses or links.");
    }
    return name;
}

export const sameFolderName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
