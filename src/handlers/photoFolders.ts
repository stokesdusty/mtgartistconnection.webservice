import { GraphQLFieldConfigMap, GraphQLID, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import CollectionPhoto from "../models/CollectionPhoto";
import User from "../models/User";
import { requireAuth } from "../middleware/auth";
import { MutationResponseType } from "../schema/schema";
import { MAX_PHOTOS_PER_USER } from "../services/collectionPhotos";
import { cleanFolderName, MAX_PHOTO_FOLDERS, sameFolderName } from "../services/photoFolders";
import { recordActivity } from "../services/activityLog";

// Organizing your own collection photos: folders, and the order photos are shown in, on
// Your collection and on the public page. None of this changes a photo's details, so
// nothing here sends a photo back to review. Every update matches the caller's userId.

const FOLDER_NOT_FOUND = "Folder not found.";

export const PhotoFolderType = new GraphQLObjectType({
    name: "PhotoFolderType",
    fields: () => ({
        id:   { type: GraphQLNonNull(GraphQLID), resolve: (f: any) => String(f._id) },
        name: { type: GraphQLNonNull(GraphQLString) },
    }),
});

type Folder = { _id: Types.ObjectId; name: string };

async function foldersOf(userId: string): Promise<Folder[]> {
    const user = await User.findById(userId).select('photoFolders').lean();
    if (!user) throw new Error("User not found");
    return (user.photoFolders ?? []) as Folder[];
}

function checkNameFree(folders: Folder[], name: string, exceptId?: string) {
    if (folders.some((f) => String(f._id) !== exceptId && sameFolderName(f.name, name))) {
        throw new Error(`You already have a folder called "${name}".`);
    }
}

/** Ids from a client list: each a valid id, no repeats, at most `max`. */
function idList(ids: string[], max: number): Types.ObjectId[] {
    if (ids.length > max) throw new Error(`That's more than ${max} photos.`);
    if (new Set(ids).size !== ids.length || !ids.every((id) => isValidObjectId(id))) {
        throw new Error("Those photos couldn't be found. Reload and try again.");
    }
    return ids.map((id) => new Types.ObjectId(id));
}

export const photoFolderQueries: GraphQLFieldConfigMap<any, any> = {
    myPhotoFolders: {
        type: GraphQLNonNull(GraphQLList(GraphQLNonNull(PhotoFolderType))),
        async resolve(_parent, _args, context) {
            requireAuth(context.isAuthenticated);
            return foldersOf(String(context.userId));
        },
    },
};

export const photoFolderMutations: GraphQLFieldConfigMap<any, any> = {
    createPhotoFolder: {
        type: GraphQLNonNull(PhotoFolderType),
        args: { name: { type: GraphQLNonNull(GraphQLString) } },
        async resolve(_parent, { name: raw }: { name: string }, context) {
            requireAuth(context.isAuthenticated);
            const userId = String(context.userId);
            const name = cleanFolderName(raw);
            const folders = await foldersOf(userId);
            const full = `You can have up to ${MAX_PHOTO_FOLDERS} folders.`;
            if (folders.length >= MAX_PHOTO_FOLDERS) throw new Error(full);
            checkNameFree(folders, name);

            const folder = { _id: new Types.ObjectId(), name };
            // The cap is part of the update, so two creates at once can't pass it.
            const result = await User.updateOne(
                { _id: userId, [`photoFolders.${MAX_PHOTO_FOLDERS - 1}`]: { $exists: false } },
                { $push: { photoFolders: folder } },
            );
            if (!result.modifiedCount) throw new Error(full);
            await recordActivity('photo_folder_created');
            return folder;
        },
    },

    renamePhotoFolder: {
        type: GraphQLNonNull(PhotoFolderType),
        args: {
            id: { type: GraphQLNonNull(GraphQLID) },
            name: { type: GraphQLNonNull(GraphQLString) },
        },
        async resolve(_parent, { id, name: raw }: { id: string; name: string }, context) {
            requireAuth(context.isAuthenticated);
            const userId = String(context.userId);
            const name = cleanFolderName(raw);
            const folders = await foldersOf(userId);
            if (!folders.some((f) => String(f._id) === id)) throw new Error(FOLDER_NOT_FOUND);
            checkNameFree(folders, name, id);

            const result = await User.updateOne(
                { _id: userId, 'photoFolders._id': id },
                { $set: { 'photoFolders.$.name': name } },
            );
            if (!result.matchedCount) throw new Error(FOLDER_NOT_FOUND);
            return { _id: id, name };
        },
    },

    // The photos in it stay, without a folder.
    deletePhotoFolder: {
        type: MutationResponseType,
        args: { id: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { id }: { id: string }, context) {
            requireAuth(context.isAuthenticated);
            if (!isValidObjectId(id)) return { success: false, message: FOLDER_NOT_FOUND };
            const result = await User.updateOne(
                { _id: context.userId, 'photoFolders._id': id },
                { $pull: { photoFolders: { _id: new Types.ObjectId(id) } } },
            );
            if (!result.modifiedCount) return { success: false, message: FOLDER_NOT_FOUND };
            await CollectionPhoto.updateMany({ userId: context.userId, folderId: id }, { $unset: { folderId: 1 } });
            return { success: true, message: null };
        },
    },

    // Puts the photos in a folder, or takes them out of any folder when folderId is null.
    movePhotosToFolder: {
        type: MutationResponseType,
        args: {
            ids: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(GraphQLID))) },
            folderId: { type: GraphQLID },
        },
        async resolve(_parent, { ids, folderId }: { ids: string[]; folderId?: string | null }, context) {
            requireAuth(context.isAuthenticated);
            const userId = String(context.userId);
            const photoIds = idList(ids, MAX_PHOTOS_PER_USER);
            if (folderId && !(await foldersOf(userId)).some((f) => String(f._id) === folderId)) {
                throw new Error(FOLDER_NOT_FOUND);
            }
            await CollectionPhoto.updateMany(
                { _id: { $in: photoIds }, userId },
                folderId ? { $set: { folderId: new Types.ObjectId(folderId) } } : { $unset: { folderId: 1 } },
            );
            return { success: true, message: null };
        },
    },

    // ids is the new order, first to last. Photos left out keep their place; ones added
    // since the list was loaded have none yet, so they stay at the top.
    reorderCollectionPhotos: {
        type: MutationResponseType,
        args: { ids: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(GraphQLID))) } },
        async resolve(_parent, { ids }: { ids: string[] }, context) {
            requireAuth(context.isAuthenticated);
            const photoIds = idList(ids, MAX_PHOTOS_PER_USER);
            if (photoIds.length === 0) return { success: true, message: null };
            await CollectionPhoto.bulkWrite(
                photoIds.map((_id, position) => ({
                    updateOne: { filter: { _id, userId: context.userId }, update: { $set: { position } } },
                })),
                { ordered: false },
            );
            await recordActivity('photos_reordered');
            return { success: true, message: null };
        },
    },
};
