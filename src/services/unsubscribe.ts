import { createHmac, timingSafeEqual } from "crypto";
import { isValidObjectId } from "mongoose";
import GroupOrderParticipant from "../models/GroupOrderParticipant";
import SigningBatch from "../models/SigningBatch";
import User from "../models/User";

// Unsubscribe links that work without signing in, one per kind of email. A link is signed, so
// it only turns off what it names, for whom it names, and never expires (an old email's link
// should still work). Used for the footer link and for the List-Unsubscribe header that mail
// apps use for one-click unsubscribing (RFC 8058).

export const UNSUBSCRIBE_KINDS = {
    // Every section of the daily updates email: the footer link and one-click.
    all_updates: "daily update emails",
    // One section each: artists (followed, or every artist), local signing events, new artists.
    artist_updates: "artist updates in your daily email",
    local_events: "signing events for your area in your daily email",
    new_artists: "new artists in your daily email",
    // Likes and comments on your public collection.
    collection_activity: "likes and comments in your daily email",
    // A participant's emails about one group order (the id is the participant's).
    group_order: "emails about this group order",
    // An organizer's join-request emails for one order (the id is the order's).
    group_order_organizer: "join request emails for this group order",
} as const;
export type UnsubscribeKind = keyof typeof UNSUBSCRIBE_KINDS;

const DEFAULT_API_URL = "https://mtgartistconnectionwebservice-production.up.railway.app";

/** Where the API is reachable from an email: API_PUBLIC_URL, else production. */
export const apiPublicUrl = () => (process.env.API_PUBLIC_URL || DEFAULT_API_URL).trim().replace(/\/+$/, "");

function secret(): string {
    const value = process.env.UNSUBSCRIBE_SECRET || process.env.JWT_SECRET;
    if (!value) throw new Error("UNSUBSCRIBE_SECRET (or JWT_SECRET) must be set to send unsubscribe links.");
    return value;
}

const sign = (payload: string) => createHmac("sha256", secret()).update(`unsubscribe:${payload}`).digest("base64url");

/** A token for turning off one kind of email for one person (or participant, or order). */
export function unsubscribeToken(kind: UnsubscribeKind, id: string): string {
    const payload = `${kind}.${id}`;
    return `${Buffer.from(payload).toString("base64url")}.${sign(payload)}`;
}

/** The link for an email's footer and List-Unsubscribe header. */
export const unsubscribeUrl = (kind: UnsubscribeKind, id: unknown) =>
    `${apiPublicUrl()}/unsubscribe?t=${encodeURIComponent(unsubscribeToken(kind, String(id)))}`;

/** What a token says, or null if it's malformed or the signature doesn't match. */
export function readUnsubscribeToken(token: unknown): { kind: UnsubscribeKind; id: string } | null {
    if (typeof token !== "string" || token.length > 300) return null;
    const [encoded, signature, extra] = token.split(".");
    if (!encoded || !signature || extra !== undefined) return null;
    const payload = Buffer.from(encoded, "base64url").toString();
    const expected = Buffer.from(sign(payload));
    const given = Buffer.from(signature);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
    const dot = payload.indexOf(".");
    const kind = payload.slice(0, dot) as UnsubscribeKind;
    const id = payload.slice(dot + 1);
    if (dot < 1 || !(kind in UNSUBSCRIBE_KINDS) || !isValidObjectId(id)) return null;
    return { kind, id };
}

/** Turns the emails off. Doing it twice is fine. True only if it changed something (for counting). */
export async function applyUnsubscribe({ kind, id }: { kind: UnsubscribeKind; id: string }): Promise<boolean> {
    switch (kind) {
        case "all_updates":
            return (await User.updateOne({ _id: id }, { $set: {
                "emailPreferences.artistUpdates": false,
                "emailPreferences.allArtistUpdates": false,
                "emailPreferences.localSigningEvents": false,
                "emailPreferences.newArtistNotifications": false,
                "emailPreferences.collectionActivity": false,
            } })).modifiedCount > 0;
        case "collection_activity":
            return (await User.updateOne({ _id: id }, { $set: { "emailPreferences.collectionActivity": false } })).modifiedCount > 0;
        case "artist_updates":
            return (await User.updateOne({ _id: id }, { $set: { "emailPreferences.artistUpdates": false, "emailPreferences.allArtistUpdates": false } })).modifiedCount > 0;
        case "local_events":
            return (await User.updateOne({ _id: id }, { $set: { "emailPreferences.localSigningEvents": false } })).modifiedCount > 0;
        case "new_artists":
            return (await User.updateOne({ _id: id }, { $set: { "emailPreferences.newArtistNotifications": false } })).modifiedCount > 0;
        case "group_order":
            return (await GroupOrderParticipant.updateOne({ _id: id }, { $set: { emailOptOut: true } })).modifiedCount > 0;
        case "group_order_organizer":
            return (await SigningBatch.updateOne({ _id: id, groupOrder: { $ne: null } }, { $set: { "groupOrder.organizerEmailOptOut": true } })).modifiedCount > 0;
    }
}
