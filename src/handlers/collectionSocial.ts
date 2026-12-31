import { GraphQLBoolean, GraphQLFieldConfigMap, GraphQLID, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import CollectionComment, { ICollectionComment } from "../models/CollectionComment";
import CollectionLike from "../models/CollectionLike";
import CollectionPhoto from "../models/CollectionPhoto";
import User from "../models/User";
import { requireAuth } from "../middleware/auth";
import { isoDate, MutationResponseType } from "../schema/schema";
import { COLLECTION_NOT_FOUND, PUBLIC_PHOTO_FILTER } from "../services/publicCollections";
import {
    canDeleteComment, cleanComment, COMMENTS_PAGE_SIZE, DAILY_COMMENT_LIMIT, socialCounts, targetKey,
} from "../services/collectionSocial";
import { isDuplicateKey } from "./groupOrderAccess";
import { notifyComment, notifyLike, unnotifyComment, unnotifyLike } from "../services/notifications";
import { PublicPhotoType } from "../schema/publicCollectionSchema";
import { recordActivity } from "../services/activityLog";
import { publicOwner } from "./collections";

// Likes and comments on public collections and the photos in them. Like everything public,
// they go through publicOwner(): a collection that's off (or an unknown username) shows
// none, and takes none. A photo must be one of the owner's approved, public photos.

const PHOTO_NOT_FOUND = "Photo not found.";
const COMMENT_NOT_FOUND = "Comment not found.";
const DAY_MS = 24 * 60 * 60 * 1000;

type Comment = ICollectionComment & { _id: Types.ObjectId };
type Viewer = { userId?: string | null; isAdmin?: boolean };

const viewerOf = (context: any): Viewer => ({
    userId: context?.isAuthenticated && context.userId ? String(context.userId) : null,
    isAdmin: context?.isAuthenticated && context.userRole === 'admin',
});

/** The collection, and the photo in it when photoId is given. Throws the same not-found answers as the page. */
async function target(username: string, photoId?: string | null) {
    const owner = await publicOwner(username);
    if (!owner) throw new Error(COLLECTION_NOT_FOUND);
    if (!photoId) return { owner, photoId: null };
    const found = isValidObjectId(photoId)
        ? await CollectionPhoto.exists({ _id: photoId, userId: owner._id, ...PUBLIC_PHOTO_FILTER })
        : null;
    if (!found) throw new Error(PHOTO_NOT_FOUND);
    return { owner, photoId: found._id as Types.ObjectId };
}

/** Comments as anyone may see them: the author's username, never their account. */
async function present(comments: Comment[], viewer: Viewer) {
    const authors = await User.find({ _id: { $in: [...new Set(comments.map((c) => String(c.authorId)))] } }, { username: 1 }).lean();
    const usernames = new Map(authors.map((a) => [String(a._id), a.username ?? null]));
    return comments.map((c) => ({
        id: String(c._id),
        username: usernames.get(String(c.authorId)) ?? null,
        body: c.body,
        createdAt: c.createdAt,
        canDelete: canDeleteComment(c, viewer),
    }));
}

export const CollectionCommentType = new GraphQLObjectType({
    name: "CollectionCommentType",
    fields: () => ({
        id:        { type: GraphQLNonNull(GraphQLID) },
        // Null if the author no longer has a username.
        username:  { type: GraphQLString },
        body:      { type: GraphQLNonNull(GraphQLString) },
        createdAt: isoDate('createdAt'),
        // Whether the person asking may remove it: its author, the collection's owner or an admin.
        canDelete: { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

const CollectionCommentListType = new GraphQLObjectType({
    name: "CollectionCommentListType",
    fields: () => ({
        // Oldest first.
        comments: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(CollectionCommentType))) },
        hasMore:  { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

const LikeResultType = new GraphQLObjectType({
    name: "CollectionLikeResultType",
    fields: () => ({
        likeCount: { type: GraphQLNonNull(GraphQLInt) },
        likedByMe: { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

const targetArgs = {
    username: { type: GraphQLNonNull(GraphQLString) },
    // Leave out for the collection itself.
    photoId: { type: GraphQLID },
};

export const collectionSocialQueries: GraphQLFieldConfigMap<any, any> = {
    // One photo of a public collection, with its likes and comments: for links straight to a
    // photo (from a notification) that isn't on the page's first load. Works signed out.
    publicCollectionPhoto: {
        type: GraphQLNonNull(PublicPhotoType),
        args: { username: { type: GraphQLNonNull(GraphQLString) }, photoId: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { username, photoId }: { username: string; photoId: string }, context) {
            const t = await target(username, photoId);
            const photo = await CollectionPhoto.findById(t.photoId).lean();
            if (!photo) throw new Error(PHOTO_NOT_FOUND);
            const counts = await socialCounts(t.owner._id, [photo._id as Types.ObjectId], viewerOf(context).userId);
            return { ...photo, ...counts.get(targetKey(photo._id as Types.ObjectId))! };
        },
    },

    // Works signed out.
    collectionComments: {
        type: GraphQLNonNull(CollectionCommentListType),
        args: { ...targetArgs, offset: { type: GraphQLInt } },
        async resolve(_parent, { username, photoId, offset }: { username: string; photoId?: string | null; offset?: number | null }, context) {
            const t = await target(username, photoId);
            const skip = Math.min(Math.max(Math.trunc(offset ?? 0), 0), 10_000);
            const page = await CollectionComment.find({ ownerId: t.owner._id, photoId: t.photoId })
                .sort({ createdAt: 1, _id: 1 })
                .skip(skip)
                .limit(COMMENTS_PAGE_SIZE + 1)
                .lean<Comment[]>();
            return {
                comments: await present(page.slice(0, COMMENTS_PAGE_SIZE), viewerOf(context)),
                hasMore: page.length > COMMENTS_PAGE_SIZE,
            };
        },
    },
};

export const collectionSocialMutations: GraphQLFieldConfigMap<any, any> = {
    // liked true likes it (again is fine); false takes the like back.
    likeCollection: {
        type: GraphQLNonNull(LikeResultType),
        args: { ...targetArgs, liked: { type: GraphQLNonNull(GraphQLBoolean) } },
        async resolve(_parent, { username, photoId, liked }: { username: string; photoId?: string | null; liked: boolean }, context) {
            requireAuth(context.isAuthenticated);
            const t = await target(username, photoId);
            const key = { userId: new Types.ObjectId(String(context.userId)), ownerId: t.owner._id, photoId: t.photoId };
            if (liked) {
                try {
                    const result = await CollectionLike.updateOne(key, { $setOnInsert: key }, { upsert: true });
                    // Only a new like is news.
                    if (result.upsertedCount) {
                        await notifyLike(t.owner._id, key.userId, t.photoId);
                        await recordActivity('collection_liked', t.photoId ? 'photo' : 'page');
                    }
                } catch (err) {
                    if (!isDuplicateKey(err)) throw err;
                }
            } else {
                const result = await CollectionLike.deleteOne(key);
                if (result.deletedCount) await unnotifyLike(t.owner._id, key.userId, t.photoId);
            }
            const counts = await socialCounts(t.owner._id, t.photoId ? [t.photoId] : [], String(context.userId));
            const { likeCount, likedByMe } = counts.get(targetKey(t.photoId))!;
            return { likeCount, likedByMe };
        },
    },

    addCollectionComment: {
        type: GraphQLNonNull(CollectionCommentType),
        args: { ...targetArgs, body: { type: GraphQLNonNull(GraphQLString) } },
        async resolve(_parent, { username, photoId, body: raw }: { username: string; photoId?: string | null; body: string }, context) {
            requireAuth(context.isAuthenticated);
            const body = cleanComment(raw);
            const t = await target(username, photoId);
            const author = await User.findById(context.userId).select('username').lean();
            if (!author?.username) throw new Error("Choose a username before commenting. Comments show your username.");
            const today = await CollectionComment.countDocuments({ authorId: author._id, createdAt: { $gt: new Date(Date.now() - DAY_MS) } });
            if (today >= DAILY_COMMENT_LIMIT) throw new Error(`You can post up to ${DAILY_COMMENT_LIMIT} comments a day. Try again tomorrow.`);

            const comment = await CollectionComment.create({ authorId: author._id, ownerId: t.owner._id, photoId: t.photoId, body });
            await notifyComment(t.owner._id, author._id, t.photoId, comment._id);
            await recordActivity('collection_commented', t.photoId ? 'photo' : 'page');
            const [shown] = await present([comment.toObject() as Comment], viewerOf(context));
            return shown;
        },
    },

    // By its author, the collection's owner or an admin, even if the collection has since gone private.
    deleteCollectionComment: {
        type: MutationResponseType,
        args: { id: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { id }: { id: string }, context) {
            requireAuth(context.isAuthenticated);
            const comment = isValidObjectId(id) ? await CollectionComment.findById(id).lean<Comment>() : null;
            if (!comment) return { success: false, message: COMMENT_NOT_FOUND };
            if (!canDeleteComment(comment, viewerOf(context))) return { success: false, message: "You can't remove that comment." };
            await CollectionComment.deleteOne({ _id: comment._id });
            await unnotifyComment(comment._id);
            const by = String(comment.authorId) === String(context.userId) ? 'author' : String(comment.ownerId) === String(context.userId) ? 'owner' : 'admin';
            await recordActivity('comment_removed', by);
            return { success: true, message: null };
        },
    },
};
