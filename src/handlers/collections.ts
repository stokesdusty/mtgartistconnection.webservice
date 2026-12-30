import { GraphQLBoolean, GraphQLFieldConfigMap, GraphQLID, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import CollectionPhoto, { ICollectionPhoto } from "../models/CollectionPhoto";
import CollectionReport from "../models/CollectionReport";
import User from "../models/User";
import UserCardCollection from "../models/UserCardCollection";
import { requireAdmin, requireAuth } from "../middleware/auth";
import { MutationResponseType, UserType } from "../schema/schema";
import { CollectionReportType, PublicArtistPhotoType, PublicCollectionListType, PublicCollectionType } from "../schema/publicCollectionSchema";
import { PHOTO_KINDS, PhotoKind } from "../services/collectionPhotos";
import {
    cleanBio, cleanReportReason, COLLECTION_NOT_FOUND, COLLECTION_PAGE_SIZE, DEFAULT_ARTIST_PHOTOS, lookupUsername,
    MAX_ARTIST_PHOTOS, PUBLIC_PHOTO_FILTER,
} from "../services/publicCollections";
import { PHOTO_ORDER } from "../services/photoFolders";
import { socialCounts, targetKey } from "../services/collectionSocial";
import { syncPublicCopiesQuietly } from "./collectionPublishing";
import { isDuplicateKey } from "./groupOrderAccess";
import { recordActivity } from "../services/activityLog";

// Public collections (SOCIAL_FEATURES.md, Part 3): the owner's settings, the public page,
// photos on artist pages, and reports. Everything public goes through publicOwner() and
// PUBLIC_PHOTO_FILTER, so pending, rejected and private photos, and collections that are
// off, never appear.

type Photo = ICollectionPhoto & { _id: Types.ObjectId };
type PublicOwner = {
    _id: Types.ObjectId; username: string; bio?: string; checklistPublic?: boolean;
    photoFolders?: { _id: Types.ObjectId; name: string }[];
};
export type PhotoCounts = Record<PhotoKind, number>;

const MAX_OFFSET = 10_000;
const DIRECTORY_PAGE_SIZE = 48;
const MAX_REPORTS_LISTED = 200;
const PHOTO_NOT_FOUND = "Photo not found.";

/** The owner of a public collection, or null for an unknown username or a collection that's off. */
export async function publicOwner(rawUsername: string | null | undefined): Promise<PublicOwner | null> {
    const username = lookupUsername(rawUsername);
    if (!username) return null;
    return User.findOne({ username, collectionPublic: true })
        .select('username bio checklistPublic photoFolders')
        .lean<PublicOwner>();
}

/** Approved photos of each kind in a public collection, or in one of its folders. */
export async function publicPhotoCounts(ownerId: Types.ObjectId, folderId?: Types.ObjectId | null): Promise<PhotoCounts> {
    const rows = await CollectionPhoto.aggregate<{ _id: PhotoKind; count: number }>([
        { $match: { userId: ownerId, ...PUBLIC_PHOTO_FILTER, ...(folderId && { folderId }) } },
        { $group: { _id: '$kind', count: { $sum: 1 } } },
    ]);
    const counts: PhotoCounts = { signed: 0, altered: 0, painted_ap: 0 };
    for (const row of rows) if (row._id in counts) counts[row._id] = row.count;
    return counts;
}

/** Approved photos in the owner's order (PHOTO_ORDER), optionally of one kind and in one folder. */
export function publicPhotos(
    ownerId: Types.ObjectId,
    { kind, folderId, offset = 0, limit }: { kind?: PhotoKind | null; folderId?: Types.ObjectId | null; offset?: number; limit: number },
) {
    return CollectionPhoto.find({ userId: ownerId, ...PUBLIC_PHOTO_FILTER, ...(kind && { kind }), ...(folderId && { folderId }) })
        .sort(PHOTO_ORDER)
        .skip(offset)
        .limit(limit)
        .lean<Photo[]>();
}

/**
 * The owner's folders that have approved photos in them, in the owner's order, with how
 * many. Empty folders, and photos in none, aren't listed.
 */
async function publicFolders(owner: PublicOwner) {
    const folders = owner.photoFolders ?? [];
    if (!folders.length) return [];
    const rows = await CollectionPhoto.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { userId: owner._id, ...PUBLIC_PHOTO_FILTER, folderId: { $in: folders.map((f) => f._id) } } },
        { $group: { _id: '$folderId', count: { $sum: 1 } } },
    ]);
    const counts = new Map(rows.map((r) => [String(r._id), r.count]));
    return folders
        .filter((f) => counts.has(String(f._id)))
        .map((f) => ({ id: String(f._id), name: f.name, count: counts.get(String(f._id))! }));
}

/** Approved photo counts for the people in ownerIds whose collections are public, in one query. */
export async function publicPhotoCountsByOwner(ownerIds: Types.ObjectId[]): Promise<Map<string, number>> {
    if (!ownerIds.length) return new Map();
    const rows = await CollectionPhoto.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { userId: { $in: ownerIds }, ...PUBLIC_PHOTO_FILTER } },
        { $group: { _id: '$userId', count: { $sum: 1 } } },
    ]);
    return new Map(rows.map((r) => [String(r._id), r.count]));
}

async function checklist(ownerId: Types.ObjectId) {
    const cards = await UserCardCollection.find(
        {
            userId: ownerId,
            $or: [{ signedNonfoil: true }, { signedFoil: true }, { artistProof: true }, { artistProofFoil: true }, { wishlistSigned: true }],
        },
        { _id: 0, scryfallId: 1, cardName: 1, artistName: 1, set: 1, collectorNumber: 1, signedNonfoil: 1, signedFoil: 1, artistProof: 1, artistProofFoil: 1, wishlistSigned: 1 },
    )
        .sort({ cardName: 1, set: 1, collectorNumber: 1 })
        .lean();
    const card = (c: any) => ({ scryfallId: c.scryfallId, cardName: c.cardName, artistName: c.artistName, set: c.set, collectorNumber: c.collectorNumber });
    return {
        owned: cards
            .filter((c) => c.signedNonfoil || c.signedFoil || c.artistProof || c.artistProofFoil)
            .map((c) => ({
                ...card(c),
                signedNonfoil: Boolean(c.signedNonfoil),
                signedFoil: Boolean(c.signedFoil),
                artistProof: Boolean(c.artistProof),
                artistProofFoil: Boolean(c.artistProofFoil),
            })),
        wishlist: cards.filter((c) => c.wishlistSigned).map(card),
    };
}

const clampInt = (value: number | null | undefined, fallback: number, min: number, max: number) =>
    Math.min(Math.max(Math.trunc(value ?? fallback), min), max);

/** How many approved photos each owner has, and their first one in the owner's order, in one query. */
async function photoSummaries(ownerIds: Types.ObjectId[]) {
    if (!ownerIds.length) return new Map<string, { count: number; coverKey: string; coverWidth: number; coverHeight: number }>();
    const rows = await CollectionPhoto.aggregate<{ _id: Types.ObjectId; count: number; coverKey: string; coverWidth: number; coverHeight: number }>([
        { $match: { userId: { $in: ownerIds }, ...PUBLIC_PHOTO_FILTER } },
        { $sort: PHOTO_ORDER },
        {
            $group: {
                _id: '$userId',
                count: { $sum: 1 },
                coverKey: { $first: '$publicKey' },
                coverWidth: { $first: '$width' },
                coverHeight: { $first: '$height' },
            },
        },
    ]);
    return new Map(rows.map(({ _id, ...rest }) => [String(_id), rest]));
}

export const collectionQueries: GraphQLFieldConfigMap<any, any> = {
    // Every public collection, by username. Works signed out.
    publicCollections: {
        type: GraphQLNonNull(PublicCollectionListType),
        args: {
            offset: { type: GraphQLInt },
            limit: { type: GraphQLInt },
        },
        async resolve(_parent, { offset, limit }: { offset?: number | null; limit?: number | null }) {
            const pageSize = clampInt(limit, DIRECTORY_PAGE_SIZE, 1, DIRECTORY_PAGE_SIZE);
            const owners = await User.find({ collectionPublic: true, username: { $type: 'string' } })
                .select('username bio')
                .sort({ username: 1 })
                .skip(clampInt(offset, 0, 0, MAX_OFFSET))
                .limit(pageSize + 1)
                .lean<PublicOwner[]>();
            const page = owners.slice(0, pageSize);
            const photos = await photoSummaries(page.map((o) => o._id));
            return {
                collections: page.map((o) => {
                    const summary = photos.get(String(o._id));
                    return {
                        username: o.username,
                        bio: o.bio ?? '',
                        photoCount: summary?.count ?? 0,
                        coverKey: summary?.coverKey ?? null,
                        coverWidth: summary?.coverWidth ?? null,
                        coverHeight: summary?.coverHeight ?? null,
                    };
                }),
                hasMore: owners.length > pageSize,
            };
        },
    },

    // Works signed out. An unknown username and a collection that's off get the same answer.
    publicCollection: {
        type: PublicCollectionType,
        args: {
            username: { type: GraphQLNonNull(GraphQLString) },
            kind: { type: GraphQLString },
            folder: { type: GraphQLID },
            offset: { type: GraphQLInt },
            limit: { type: GraphQLInt },
        },
        async resolve(_parent, { username, kind, folder, offset, limit }: { username: string; kind?: string | null; folder?: string | null; offset?: number | null; limit?: number | null }, context) {
            if (kind && !(PHOTO_KINDS as readonly string[]).includes(kind)) throw new Error("Unknown photo kind.");
            const owner = await publicOwner(username);
            if (!owner) throw new Error(COLLECTION_NOT_FOUND);

            const skip = clampInt(offset, 0, 0, MAX_OFFSET);
            const pageSize = clampInt(limit, COLLECTION_PAGE_SIZE, 1, COLLECTION_PAGE_SIZE);
            // A folder that's gone (an old link) shows the whole collection, as the page does.
            const folderId = (owner.photoFolders ?? []).find((f) => String(f._id) === folder)?._id ?? null;
            const [page, counts, total, folders, list] = await Promise.all([
                publicPhotos(owner._id, { kind: kind as PhotoKind | null, folderId, offset: skip, limit: pageSize + 1 }),
                publicPhotoCounts(owner._id, folderId),
                folderId ? CollectionPhoto.countDocuments({ userId: owner._id, ...PUBLIC_PHOTO_FILTER }) : null,
                publicFolders(owner),
                owner.checklistPublic ? checklist(owner._id) : null,
            ]);
            const photos = page.slice(0, pageSize);
            const viewerId = context?.isAuthenticated ? String(context.userId) : null;
            const engagement = await socialCounts(owner._id, photos.map((p) => p._id), viewerId);
            return {
                username: owner.username,
                bio: owner.bio ?? '',
                counts,
                total: total ?? Object.values(counts).reduce((a, b) => a + b, 0),
                folders,
                ...engagement.get('collection')!,
                photos: photos.map((p) => ({ ...p, ...engagement.get(targetKey(p._id))! })),
                hasMore: page.length > pageSize,
                checklist: list,
            };
        },
    },

    // Approved photos of one artist's cards, only from collections that are public. Works signed out.
    artistCollectionPhotos: {
        type: GraphQLList(GraphQLNonNull(PublicArtistPhotoType)),
        args: {
            artistId: { type: GraphQLNonNull(GraphQLID) },
            limit: { type: GraphQLInt },
        },
        async resolve(_parent, { artistId, limit }: { artistId: string; limit?: number | null }) {
            if (!isValidObjectId(artistId)) return [];
            return CollectionPhoto.aggregate([
                { $match: { artistIds: new Types.ObjectId(artistId), ...PUBLIC_PHOTO_FILTER } },
                { $sort: { createdAt: -1, _id: -1 } },
                {
                    $lookup: {
                        from: User.collection.name,
                        let: { ownerId: '$userId' },
                        pipeline: [
                            { $match: { $expr: { $eq: ['$_id', '$$ownerId'] }, collectionPublic: true, username: { $type: 'string' } } },
                            { $project: { _id: 0, username: 1 } },
                        ],
                        as: 'owner',
                    },
                },
                { $unwind: '$owner' },
                { $limit: clampInt(limit, DEFAULT_ARTIST_PHOTOS, 1, MAX_ARTIST_PHOTOS) },
                { $addFields: { username: '$owner.username' } },
            ]);
        },
    },

    // Admin: open reports, oldest first.
    collectionReports: {
        type: GraphQLList(GraphQLNonNull(CollectionReportType)),
        async resolve(_parent, _args, context) {
            requireAdmin(context.isAuthenticated, context.userRole);
            const reports = await CollectionReport.find({ open: true }).sort({ createdAt: 1 }).limit(MAX_REPORTS_LISTED).lean();
            const userIds = [...new Set(reports.flatMap((r) => [String(r.ownerId), String(r.reporterId)]))];
            const photoIds = reports.map((r) => r.photoId).filter(Boolean);
            const [people, photos] = await Promise.all([
                User.find({ _id: { $in: userIds } }, { username: 1 }).lean(),
                CollectionPhoto.find({ _id: { $in: photoIds } }).lean<Photo[]>(),
            ]);
            const usernames = new Map(people.map((u) => [String(u._id), u.username ?? null]));
            const photosById = new Map(photos.map((p) => [String(p._id), p]));
            return reports.map((r) => ({
                ...r,
                username: usernames.get(String(r.ownerId)) ?? null,
                reporterUsername: usernames.get(String(r.reporterId)) ?? null,
                photo: r.photoId ? photosById.get(String(r.photoId)) ?? null : null,
            }));
        },
    },
};

export const collectionMutations: GraphQLFieldConfigMap<any, any> = {
    // Saves the bio (left as it is when not given) and turns the public page and its
    // checklist on or off. Turning the page on needs a username.
    setCollectionProfile: {
        type: UserType,
        args: {
            bio: { type: GraphQLString },
            isPublic: { type: GraphQLNonNull(GraphQLBoolean) },
            showChecklist: { type: GraphQLNonNull(GraphQLBoolean) },
        },
        async resolve(_parent, { bio, isPublic, showChecklist }: { bio?: string | null; isPublic: boolean; showChecklist: boolean }, context) {
            requireAuth(context.isAuthenticated);
            const update: Record<string, unknown> = { collectionPublic: isPublic, checklistPublic: showChecklist };
            if (bio !== undefined && bio !== null) update.bio = cleanBio(bio);

            // The username check is part of the update, so it can't be skipped by a race.
            const filter = isPublic ? { _id: context.userId, username: { $type: 'string' } } : { _id: context.userId };
            // The old value says whether the page actually turned on or off.
            const before = await User.findOneAndUpdate(filter, { $set: update }).select('collectionPublic').lean();
            if (!before) {
                if (isPublic && (await User.exists({ _id: context.userId }))) {
                    throw new Error("Choose a username before making your collection public.");
                }
                throw new Error("User not found");
            }
            if (!!before.collectionPublic !== isPublic) {
                await recordActivity('collection_visibility', isPublic ? 'public' : 'private');
            }
            await syncPublicCopiesQuietly(context.userId);
            return User.findById(context.userId);
        },
    },

    // Report a public collection, or one photo in it, to the admins. One open report per
    // person per target.
    reportCollection: {
        type: MutationResponseType,
        args: {
            username: { type: GraphQLNonNull(GraphQLString) },
            photoId: { type: GraphQLID },
            reason: { type: GraphQLNonNull(GraphQLString) },
        },
        async resolve(_parent, { username, photoId, reason }: { username: string; photoId?: string | null; reason: string }, context) {
            requireAuth(context.isAuthenticated);
            const clean = cleanReportReason(reason);
            const owner = await publicOwner(username);
            if (!owner) throw new Error(COLLECTION_NOT_FOUND);
            if (String(owner._id) === String(context.userId)) throw new Error("You can't report your own collection.");

            let photo: Types.ObjectId | null = null;
            if (photoId) {
                const found = isValidObjectId(photoId)
                    ? await CollectionPhoto.exists({ _id: photoId, userId: owner._id, ...PUBLIC_PHOTO_FILTER })
                    : null;
                if (!found) throw new Error(PHOTO_NOT_FOUND);
                photo = found._id as Types.ObjectId;
            }

            try {
                await CollectionReport.create({ ownerId: owner._id, photoId: photo, reporterId: context.userId, reason: clean });
            } catch (err) {
                if (isDuplicateKey(err)) {
                    throw new Error(`You've already reported this ${photo ? 'photo' : 'collection'}. An admin will look at it.`);
                }
                throw err;
            }
            await recordActivity('collection_reported', photo ? 'photo' : 'page');
            return { success: true, message: 'Thanks. An admin will look at this.' };
        },
    },

    // Admin: marks a report as dealt with. Any take-down is done separately, with reviewCollectionPhoto.
    resolveCollectionReport: {
        type: MutationResponseType,
        args: { id: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { id }: { id: string }, context) {
            requireAdmin(context.isAuthenticated, context.userRole);
            const result = isValidObjectId(id)
                ? await CollectionReport.updateOne(
                    { _id: id, open: true },
                    { $set: { open: false, resolvedAt: new Date(), resolvedBy: context.userId } },
                )
                : null;
            if (!result?.modifiedCount) return { success: false, message: "Report not found, or already resolved." };
            return { success: true, message: null };
        },
    },
};
