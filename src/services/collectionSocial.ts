import { Types } from "mongoose";
import CollectionComment from "../models/CollectionComment";
import CollectionLike from "../models/CollectionLike";
import { containsContactDetails } from "./signingReports";
import { deletePhotoNotifications } from "./notifications";

// Likes and comments on public collections and their photos: the rules, and the counts the
// public page shows.

export const MAX_COMMENT_LENGTH = 500;
export const DAILY_COMMENT_LIMIT = 50;
export const COMMENTS_PAGE_SIZE = 50;

/** Trims and checks a comment. Throws an Error with a user-facing message. */
export function cleanComment(raw: string | null | undefined): string {
    const body = (raw ?? '').replace(/[\t ]+/g, ' ').replace(/\s*\n\s*\n\s*/g, '\n\n').trim();
    if (!body) throw new Error("Write a comment first.");
    if (body.length > MAX_COMMENT_LENGTH) throw new Error(`Keep comments to ${MAX_COMMENT_LENGTH} characters.`);
    if (containsContactDetails(body)) throw new Error("Comments can't include emails, phone numbers, addresses or links.");
    return body;
}

/** Who may remove a comment: whoever wrote it, the collection's owner, or an admin. */
export function canDeleteComment(
    comment: { authorId: Types.ObjectId | string; ownerId: Types.ObjectId | string },
    viewer: { userId?: string | null; isAdmin?: boolean },
): boolean {
    if (!viewer.userId) return false;
    return viewer.isAdmin === true || String(comment.authorId) === viewer.userId || String(comment.ownerId) === viewer.userId;
}

export interface Engagement {
    likeCount: number;
    commentCount: number;
    likedByMe: boolean;
}

/** The key for a target in socialCounts' result: the photo's id, or "collection". */
export const targetKey = (photoId: Types.ObjectId | string | null | undefined) => (photoId ? String(photoId) : 'collection');

/**
 * Likes, comments and the viewer's likes for a collection and some of its photos, in three
 * queries whatever the number of photos.
 */
export async function socialCounts(
    ownerId: Types.ObjectId,
    photoIds: Types.ObjectId[],
    viewerId?: string | null,
): Promise<Map<string, Engagement>> {
    const targets = [null, ...photoIds];
    const match = { ownerId, photoId: { $in: targets } };
    const group = { $group: { _id: '$photoId', count: { $sum: 1 } } };
    const [likes, comments, mine] = await Promise.all([
        CollectionLike.aggregate<{ _id: Types.ObjectId | null; count: number }>([{ $match: match }, group]),
        CollectionComment.aggregate<{ _id: Types.ObjectId | null; count: number }>([{ $match: match }, group]),
        viewerId && Types.ObjectId.isValid(viewerId)
            ? CollectionLike.find({ ...match, userId: new Types.ObjectId(viewerId) }, { photoId: 1 }).lean()
            : Promise.resolve([] as { photoId: Types.ObjectId | null }[]),
    ]);
    const result = new Map<string, Engagement>(targets.map((t) => [targetKey(t), { likeCount: 0, commentCount: 0, likedByMe: false }]));
    for (const row of likes) result.get(targetKey(row._id))!.likeCount = row.count;
    for (const row of comments) result.get(targetKey(row._id))!.commentCount = row.count;
    for (const like of mine) result.get(targetKey(like.photoId))!.likedByMe = true;
    return result;
}

/** Removes a photo's likes and comments, when the photo itself is deleted. */
export async function deletePhotoEngagement(photoId: Types.ObjectId | string) {
    await Promise.all([CollectionLike.deleteMany({ photoId }), CollectionComment.deleteMany({ photoId }), deletePhotoNotifications(photoId)]);
}
