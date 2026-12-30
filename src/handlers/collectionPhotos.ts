import { GraphQLFieldConfigMap, GraphQLID, GraphQLList, GraphQLNonNull, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import Artist from "../models/Artist";
import CollectionPhoto, { ICollectionPhoto } from "../models/CollectionPhoto";
import PhotoUpload from "../models/PhotoUpload";
import User from "../models/User";
import { requireAuth } from "../middleware/auth";
import { MutationResponseType } from "../schema/schema";
import { CollectionPhotoType, PhotoInput } from "../schema/collectionPhotoSchema";
import {
    cleanPhotoInput,
    DAILY_PHOTO_UPLOAD_LIMIT,
    detailsChanged,
    MAX_PHOTOS_PER_USER,
    nextPhotoStatus,
    PhotoDetails,
    PhotoInput as PhotoInputValues,
    photoCapMessage,
    uploadLimitMessage,
} from "../services/collectionPhotos";
import { PHOTO_ORDER } from "../services/photoFolders";
import { processPhoto } from "../services/photoImages";
import { getPhotoStorage, PhotoStorage } from "../services/photoStorage";
import { recordActivity } from "../services/activityLog";
import { deletePhotoEngagement } from "../services/collectionSocial";

// The member side of collection photos (SOCIAL_FEATURES.md, Part 2): adding, editing,
// deleting and listing your own photos. Every lookup by id also matches the caller's
// userId, so nobody can read or change another person's photo. Admin review is separate.

const NOT_FOUND = "Photo not found.";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Runs a storage cleanup; failures are logged with the key so the file can be removed by hand. */
export async function cleanUp(what: string, key: string, remove: (storage: PhotoStorage) => Promise<void>) {
    try {
        await remove(getPhotoStorage());
    } catch (err) {
        console.error(`Collection photo cleanup needed: couldn't delete ${what} "${key}"`, err);
    }
}

async function ownPhoto(id: string, userId: string) {
    if (!isValidObjectId(id)) return null;
    return CollectionPhoto.findOne({ _id: id, userId }).lean<ICollectionPhoto & { _id: Types.ObjectId }>();
}

async function checkCanShare(userId: string, isPublic: boolean) {
    if (!isPublic) return;
    const user = await User.findById(userId).select('username').lean();
    if (!user?.username) throw new Error("Choose a username before sharing a photo.");
}

export async function checkArtists(artistIds: string[]) {
    if (artistIds.length === 0) return;
    if (await Artist.countDocuments({ _id: { $in: artistIds } }) !== artistIds.length) {
        throw new Error("One of those artists couldn't be found.");
    }
}

/** Counts this upload toward the daily limit, or refuses it. Returns the record's id. */
async function recordUpload(userId: string) {
    const entry = await PhotoUpload.create({ userId });
    const today = await PhotoUpload.countDocuments({ userId, createdAt: { $gt: new Date(Date.now() - DAY_MS) } });
    if (today > DAILY_PHOTO_UPLOAD_LIMIT) {
        await PhotoUpload.deleteOne({ _id: entry._id });
        throw new Error(uploadLimitMessage());
    }
    return entry._id;
}

/** Validates and stores an uploaded image privately. Returns its key and size. */
async function storeImage(storage: PhotoStorage, userId: string, base64Data: string) {
    // Counted before the work so parallel uploads can't get past the limit; handed back
    // if the image is refused or can't be stored, so a bad file doesn't use up the day.
    const uploadId = await recordUpload(userId);
    try {
        const image = await processPhoto(base64Data);
        const privateKey = await storage.putPrivate(userId, image.buffer);
        return { privateKey, width: image.width, height: image.height };
    } catch (err) {
        await PhotoUpload.deleteOne({ _id: uploadId });
        throw err;
    }
}

const detailFields = (details: PhotoDetails) => ({
    ...details,
    artistIds: details.artistIds.map((id) => new Types.ObjectId(id)),
});

export const collectionPhotoQueries: GraphQLFieldConfigMap<any, any> = {
    myCollectionPhotos: {
        type: GraphQLList(GraphQLNonNull(CollectionPhotoType)),
        async resolve(_parent, _args, context) {
            requireAuth(context.isAuthenticated);
            return CollectionPhoto.find({ userId: context.userId })
                .sort(PHOTO_ORDER)
                .limit(MAX_PHOTOS_PER_USER)
                .lean();
        },
    },
};

export const collectionPhotoMutations: GraphQLFieldConfigMap<any, any> = {
    addCollectionPhoto: {
        type: CollectionPhotoType,
        args: {
            input: { type: GraphQLNonNull(PhotoInput) },
            base64Data: { type: GraphQLNonNull(GraphQLString) },
        },
        async resolve(_parent, { input, base64Data }: { input: PhotoInputValues; base64Data: string }, context) {
            requireAuth(context.isAuthenticated);
            const userId = String(context.userId);
            const storage = getPhotoStorage();
            const details = cleanPhotoInput(input);
            await checkCanShare(userId, input.isPublic);
            await checkArtists(details.artistIds);
            if (await CollectionPhoto.countDocuments({ userId }) >= MAX_PHOTOS_PER_USER) throw new Error(photoCapMessage());

            const image = await storeImage(storage, userId, base64Data);
            try {
                const photo = await CollectionPhoto.create({
                    userId,
                    ...detailFields(details),
                    status: nextPhotoStatus(null, { isPublic: input.isPublic, changed: true }),
                    ...image,
                });
                await recordActivity('photo_uploaded', details.kind);
                return photo.toObject();
            } catch (err) {
                await cleanUp('private photo', image.privateKey, (s) => s.deletePrivate(image.privateKey));
                throw err;
            }
        },
    },

    // Changes the details and, with base64Data, the image. Any change to a public photo
    // sends it back to review; an approved photo's public copy is removed until it's
    // approved again.
    updateCollectionPhoto: {
        type: CollectionPhotoType,
        args: {
            id: { type: GraphQLNonNull(GraphQLID) },
            input: { type: GraphQLNonNull(PhotoInput) },
            base64Data: { type: GraphQLString },
        },
        async resolve(_parent, { id, input, base64Data }: { id: string; input: PhotoInputValues; base64Data?: string | null }, context) {
            requireAuth(context.isAuthenticated);
            const userId = String(context.userId);
            const photo = await ownPhoto(id, userId);
            if (!photo) throw new Error(NOT_FOUND);
            const storage = getPhotoStorage();
            const details = cleanPhotoInput(input);
            await checkCanShare(userId, input.isPublic);
            await checkArtists(details.artistIds);

            const image = base64Data ? await storeImage(storage, userId, base64Data) : null;
            const changed = !!image || detailsChanged(photo, details);
            const status = nextPhotoStatus(photo.status, { isPublic: input.isPublic, changed });
            const leavesApproved = photo.status === 'approved' && status !== 'approved';

            const unset: Record<string, 1> = {};
            if (leavesApproved) unset.publicKey = 1;
            if (status !== 'rejected') unset.rejectionReason = 1;
            const update: Record<string, unknown> = {
                $set: { ...detailFields(details), status, ...(image ?? {}) },
                ...(changed && { $inc: { version: 1 } }),
                ...(Object.keys(unset).length > 0 && { $unset: unset }),
            };

            // Only matches the photo as read above, so an edit can't overwrite a review (or
            // another edit) that happened in between.
            const saved = await CollectionPhoto.findOneAndUpdate(
                { _id: photo._id, userId, version: photo.version, status: photo.status },
                update,
                { new: true },
            ).lean();
            if (!saved) {
                if (image) await cleanUp('private photo', image.privateKey, (s) => s.deletePrivate(image.privateKey));
                throw new Error("This photo was just changed somewhere else. Reload and try again.");
            }

            if (image) await cleanUp('replaced private photo', photo.privateKey, (s) => s.deletePrivate(photo.privateKey));
            if (leavesApproved && photo.publicKey) {
                await cleanUp('public photo', photo.publicKey, (s) => s.deletePublic(photo.publicKey!));
            }
            return saved;
        },
    },

    deleteCollectionPhoto: {
        type: MutationResponseType,
        args: { id: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { id }: { id: string }, context) {
            requireAuth(context.isAuthenticated);
            if (!isValidObjectId(id)) return { success: false, message: NOT_FOUND };
            const photo = await CollectionPhoto.findOneAndDelete({ _id: id, userId: context.userId }).lean();
            if (!photo) return { success: false, message: NOT_FOUND };

            await cleanUp('private photo', photo.privateKey, (s) => s.deletePrivate(photo.privateKey));
            if (photo.publicKey) await cleanUp('public photo', photo.publicKey, (s) => s.deletePublic(photo.publicKey!));
            await deletePhotoEngagement(photo._id);
            return { success: true };
        },
    },
};
