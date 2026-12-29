import { GraphQLFieldConfigMap, GraphQLID, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import CollectionPhoto, { ICollectionPhoto } from "../models/CollectionPhoto";
import User from "../models/User";
import { requireAdmin } from "../middleware/auth";
import { MutationResponseType } from "../schema/schema";
import { CollectionPhotoType } from "../schema/collectionPhotoSchema";
import { cleanRejectionReason, MAX_ARTISTS_PER_PHOTO } from "../services/collectionPhotos";
import { getPhotoStorage } from "../services/photoStorage";
import { checkArtists, cleanUp } from "./collectionPhotos";
import { isPublic, syncPublicCopiesQuietly } from "./collectionPublishing";
import { recordActivity } from "../services/activityLog";

// Admin review of collection photos (SOCIAL_FEATURES.md, Part 2). Unlike signing reports
// there are no trusted submitters: every photo other people could see is approved here
// first. Private photos are never shown to admins or approvable.
//
// A review only applies to the version the admin looked at, so an image swapped while it
// was on screen can't be approved. Approval copies the image to the public bucket before
// marking it approved, if the owner's collection is public; rejecting an approved photo (a
// take-down) removes that copy.

const NOT_FOUND = "Photo not found.";
const CHANGED = "This photo changed. Reload and look again.";
const DEFAULT_QUEUE = 50;
const MAX_QUEUE = 200;

type Photo = ICollectionPhoto & { _id: Types.ObjectId };

export const collectionPhotoAdminQueries: GraphQLFieldConfigMap<any, any> = {
    // Oldest first, with who sent each one and how many of theirs are already approved.
    pendingCollectionPhotos: {
        type: GraphQLList(GraphQLNonNull(CollectionPhotoType)),
        args: { limit: { type: GraphQLInt, defaultValue: DEFAULT_QUEUE } },
        async resolve(_parent, { limit }: { limit: number }, context) {
            requireAdmin(context.isAuthenticated, context.userRole);
            const photos = await CollectionPhoto.find({ status: 'pending' })
                .sort({ createdAt: 1 })
                .limit(Math.min(Math.max(limit ?? DEFAULT_QUEUE, 1), MAX_QUEUE))
                .lean<Photo[]>();
            const userIds = [...new Set(photos.map((p) => String(p.userId)))];
            const [owners, approvedCounts] = await Promise.all([
                User.find({ _id: { $in: userIds } }, { username: 1 }).lean(),
                CollectionPhoto.aggregate<{ _id: Types.ObjectId; count: number }>([
                    { $match: { userId: { $in: userIds.map((id) => new Types.ObjectId(id)) }, status: 'approved' } },
                    { $group: { _id: '$userId', count: { $sum: 1 } } },
                ]),
            ]);
            const usernameById = new Map(owners.map((u) => [String(u._id), u.username ?? null]));
            const approvedById = new Map(approvedCounts.map((c) => [String(c._id), c.count]));
            return photos.map((p) => ({
                ...p,
                submitterUsername: usernameById.get(String(p.userId)) ?? null,
                submitterApprovedCount: approvedById.get(String(p.userId)) ?? 0,
            }));
        },
    },

    pendingCollectionPhotoCount: {
        type: GraphQLInt,
        async resolve(_parent, _args, context) {
            requireAdmin(context.isAuthenticated, context.userRole);
            return CollectionPhoto.countDocuments({ status: 'pending' });
        },
    },
};

export const collectionPhotoAdminMutations: GraphQLFieldConfigMap<any, any> = {
    // approved: a pending photo goes public. rejected: a pending photo is turned down, or an
    // approved one is taken down; either way the owner sees the reason. artistIds, when
    // given, corrects which artists the photo is linked to.
    reviewCollectionPhoto: {
        type: MutationResponseType,
        args: {
            id: { type: GraphQLNonNull(GraphQLID) },
            version: { type: GraphQLNonNull(GraphQLInt) },
            status: { type: GraphQLNonNull(GraphQLString) },
            rejectionReason: { type: GraphQLString },
            artistIds: { type: GraphQLList(GraphQLNonNull(GraphQLID)) },
        },
        async resolve(
            _parent,
            { id, version, status, rejectionReason, artistIds }:
                { id: string; version: number; status: string; rejectionReason?: string | null; artistIds?: string[] | null },
            context,
        ) {
            requireAdmin(context.isAuthenticated, context.userRole);
            if (status !== 'approved' && status !== 'rejected') {
                return { success: false, message: "Status must be approved or rejected" };
            }
            try {
                const photo = isValidObjectId(id) ? await CollectionPhoto.findById(id).lean<Photo>() : null;
                // Private photos are the owner's alone: to an admin they don't exist.
                if (!photo || photo.status === 'private') return { success: false, message: NOT_FOUND };
                if (photo.version !== version) return { success: false, message: CHANGED };

                const correctedArtists = artistIds ? await cleanArtistIds(artistIds) : null;
                const reviewed = {
                    reviewedBy: new Types.ObjectId(String(context.userId)),
                    reviewedAt: new Date(),
                    ...(correctedArtists && { artistIds: correctedArtists }),
                };
                const result = status === 'approved'
                    ? await approve(photo, reviewed)
                    : await reject(photo, cleanRejectionReason(rejectionReason), reviewed);
                if (result.success) {
                    const outcome = status === 'approved' ? 'approved' : photo.status === 'approved' ? 'taken_down' : 'declined';
                    await recordActivity('photo_reviewed', outcome);
                }
                return result;
            } catch (err: any) {
                return { success: false, message: err.message || "Failed to review photo" };
            }
        },
    },
};

async function cleanArtistIds(raw: string[]) {
    const ids = [...new Set(raw.map((id) => id.trim()))];
    if (ids.length > MAX_ARTISTS_PER_PHOTO) throw new Error(`Choose up to ${MAX_ARTISTS_PER_PHOTO} artists.`);
    if (ids.some((id) => !isValidObjectId(id))) throw new Error("One of those artists couldn't be found.");
    await checkArtists(ids);
    return ids.map((id) => new Types.ObjectId(id));
}

/**
 * Marks a pending photo approved, if it's still the version reviewed. While the owner's
 * collection is public the image is published first, so an approved photo there always has
 * a public copy; otherwise the copy is made when they turn their collection on.
 */
async function approve(photo: Photo, reviewed: Record<string, unknown>) {
    if (photo.status !== 'pending') return { success: false, message: "This photo isn't waiting for review." };

    let copy: { key: string } | null = null;
    if (await isPublic(photo.userId)) {
        try {
            copy = await getPhotoStorage().copyToPublic(photo.privateKey);
        } catch (err) {
            console.error(`Couldn't publish collection photo ${photo._id}:`, err);
            return { success: false, message: "Couldn't publish the photo, so it's still waiting for review. Try again." };
        }
    }

    const approved = await CollectionPhoto.findOneAndUpdate(
        { _id: photo._id, version: photo.version, status: 'pending' },
        { $set: { status: 'approved', ...(copy && { publicKey: copy.key }), ...reviewed }, $unset: { rejectionReason: 1 } },
    );
    if (!approved) {
        // The owner changed or deleted it while it was being copied: the copy must not stay public.
        const key = copy?.key;
        if (key) await cleanUp('public photo', key, (s) => s.deletePublic(key));
        return { success: false, message: CHANGED };
    }
    // In case the owner turned their collection on or off while this was happening.
    await syncPublicCopiesQuietly(photo.userId);
    return { success: true };
}

/** Turns down a pending photo or takes down an approved one, removing any public copy. */
async function reject(photo: Photo, reason: string, reviewed: Record<string, unknown>) {
    if (photo.status !== 'pending' && photo.status !== 'approved') {
        return { success: false, message: "This photo isn't waiting for review or public." };
    }
    const before = await CollectionPhoto.findOneAndUpdate(
        { _id: photo._id, version: photo.version, status: photo.status },
        { $set: { status: 'rejected', rejectionReason: reason, ...reviewed }, $unset: { publicKey: 1 } },
    ).lean<Photo>();
    if (!before) return { success: false, message: CHANGED };
    if (before.publicKey) {
        await cleanUp('public photo', before.publicKey, (s) => s.deletePublic(before.publicKey!));
    }
    return { success: true };
}
