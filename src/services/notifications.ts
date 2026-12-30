import { Types } from "mongoose";
import CollectionComment from "../models/CollectionComment";
import CollectionPhoto from "../models/CollectionPhoto";
import Notification, { INotification, NotificationType } from "../models/Notification";
import User from "../models/User";
import { isDuplicateKey } from "../handlers/groupOrderAccess";

// Writing in-app notifications. Each call is best-effort: a notification problem is logged
// and never fails the like or comment that caused it.

export const NOTIFICATIONS_PAGE_SIZE = 30;
/** How many people a notification names; the rest are "and N others". */
export const NAMED_ACTORS = 2;

type Id = Types.ObjectId | string;
const oid = (id: Id) => (typeof id === 'string' ? new Types.ObjectId(id) : id);
const openKey = (type: NotificationType, photoId: Id | null) => `${type}:${photoId ? String(photoId) : 'collection'}`;

async function safely(what: string, task: () => Promise<unknown>) {
    try {
        await task();
    } catch (err) {
        console.error(`Notification failed (${what}):`, err);
    }
}

/**
 * Adds someone's activity to the owner's unread notification for this thing, or starts one.
 * Nothing for the owner's own activity.
 */
async function record(ownerId: Id, actorId: Id, type: NotificationType, photoId: Id | null, commentId?: Id) {
    if (String(ownerId) === String(actorId)) return;
    const key = openKey(type, photoId);
    const filter = { userId: oid(ownerId), openKey: key };
    // Most recent last: take the actor out, then push them back on the end.
    const pull = { $pull: { actorIds: oid(actorId) } };
    const push = {
        $push: { actorIds: oid(actorId), ...(commentId && { commentIds: oid(commentId) }) },
        $setOnInsert: { type, photoId: photoId ? oid(photoId) : null, readAt: null },
    };
    const write = async () => {
        await Notification.updateOne(filter, pull);
        await Notification.updateOne(filter, push, { upsert: true });
    };
    try {
        await write();
    } catch (err) {
        // Two at once both tried to start it; the second joins the first.
        if (!isDuplicateKey(err)) throw err;
        await write();
    }
}

export const notifyLike = (ownerId: Id, actorId: Id, photoId: Id | null) =>
    safely('like', () => record(ownerId, actorId, 'collection_like', photoId));

export const notifyComment = (ownerId: Id, actorId: Id, photoId: Id | null, commentId: Id) =>
    safely('comment', () => record(ownerId, actorId, 'collection_comment', photoId, commentId));

/** A like taken back comes off an unread notification; one with nobody left goes. */
export const unnotifyLike = (ownerId: Id, actorId: Id, photoId: Id | null) =>
    safely('unlike', async () => {
        const filter = { userId: oid(ownerId), openKey: openKey('collection_like', photoId) };
        await Notification.updateOne(filter, { $pull: { actorIds: oid(actorId) } });
        await Notification.deleteOne({ ...filter, actorIds: { $size: 0 } });
    });

/** A removed comment comes off every notification about it, read or not. */
export const unnotifyComment = (commentId: Id) =>
    safely('comment removed', async () => {
        const affected = await Notification.find({ commentIds: oid(commentId) }).lean();
        for (const n of affected) {
            const commentIds = n.commentIds.filter((c) => String(c) !== String(commentId));
            if (!commentIds.length) {
                await Notification.deleteOne({ _id: n._id });
                continue;
            }
            // Whoever still has a comment on it, in the order they were named.
            const left = await CollectionComment.find({ _id: { $in: commentIds } }, { authorId: 1 }).lean();
            const authors = new Set(left.map((c) => String(c.authorId)));
            const actorIds = n.actorIds.filter((a) => authors.has(String(a)));
            await Notification.updateOne({ _id: n._id }, { $set: { commentIds, actorIds } }, { timestamps: false });
        }
    });

/** Removes notifications about a photo that's been deleted. */
export const deletePhotoNotifications = (photoId: Id) =>
    safely('photo deleted', () => Notification.deleteMany({ photoId: oid(photoId) }));

/** Marks some (or all) of someone's notifications read; later activity starts new ones. */
export async function markRead(userId: Id, ids?: string[] | null) {
    const filter: Record<string, unknown> = { userId: oid(userId), readAt: null };
    if (ids) filter._id = { $in: ids.filter((id) => Types.ObjectId.isValid(id)).map(oid) };
    const result = await Notification.updateMany(filter, { $set: { readAt: new Date() }, $unset: { openKey: 1 } }, { timestamps: false });
    return result.modifiedCount;
}

export type StoredNotification = INotification & { _id: Types.ObjectId };

export interface DescribedNotification {
    id: string;
    type: NotificationType;
    photoId: string | null;
    cardName: string | null;
    /** The most recent people, newest first, by username. */
    actors: string[];
    actorCount: number;
    read: boolean;
    updatedAt: Date;
}

/** Notifications as people see them: usernames and card names, never account ids. */
export async function describeNotifications(list: StoredNotification[]): Promise<DescribedNotification[]> {
    const named = list.map((n) => n.actorIds.slice(-NAMED_ACTORS).reverse());
    const [users, photos] = await Promise.all([
        User.find({ _id: { $in: [...new Set(named.flat().map(String))] } }, { username: 1 }).lean(),
        CollectionPhoto.find({ _id: { $in: list.map((n) => n.photoId).filter(Boolean) } }, { cardName: 1 }).lean(),
    ]);
    const usernames = new Map(users.map((u) => [String(u._id), u.username]));
    const cards = new Map(photos.map((p) => [String(p._id), p.cardName]));
    return list.map((n, i) => {
        const actors = named[i].map((a) => usernames.get(String(a))).filter((u): u is string => !!u);
        return {
            id: String(n._id),
            type: n.type,
            photoId: n.photoId ? String(n.photoId) : null,
            cardName: n.photoId ? cards.get(String(n.photoId)) ?? null : null,
            actors,
            // People without a username any more still count, unnamed.
            actorCount: Math.max(n.actorIds.length, actors.length),
            read: !!n.readAt,
            updatedAt: n.updatedAt,
        };
    });
}

/**
 * Unread notifications with activity the daily email hasn't covered yet, by owner. Ones
 * already read on the site are left out: the owner has seen them.
 */
export async function notificationsToEmail(): Promise<Map<string, StoredNotification[]>> {
    const pending = await Notification.find({
        readAt: null,
        actorIds: { $ne: [] },
        $or: [{ emailedAt: null }, { $expr: { $gt: ['$updatedAt', '$emailedAt'] } }],
    }).sort({ updatedAt: -1, _id: -1 }).lean<StoredNotification[]>();
    const byOwner = new Map<string, StoredNotification[]>();
    for (const n of pending) {
        const key = String(n.userId);
        if (!byOwner.has(key)) byOwner.set(key, []);
        byOwner.get(key)!.push(n);
    }
    return byOwner;
}

/** Records that these went out in a daily email (without touching their activity time). */
export const markEmailed = (ids: Types.ObjectId[], at = new Date()) =>
    Notification.updateMany({ _id: { $in: ids } }, { $set: { emailedAt: at } }, { timestamps: false });

export const unreadCount = (userId: Id) => Notification.countDocuments({ userId: oid(userId), readAt: null });
