import { Types } from "mongoose";
import CollectionPhoto, { ICollectionPhoto } from "../models/CollectionPhoto";
import User from "../models/User";
import { getPhotoStorage } from "../services/photoStorage";
import { cleanUp } from "./collectionPhotos";

// Keeps the public copies of a person's approved photos in step with their collection
// setting (SOCIAL_FEATURES.md, Part 3): while the collection is public every approved photo
// has a copy in the public bucket; while it's off, none do. Approval, a take-down, an edit
// or a delete each handle their own photo; this settles the rest, and is safe to run again
// or alongside itself. Public queries also check the setting, so a copy that outlives a
// race is never listed anywhere.

type Photo = Pick<ICollectionPhoto, 'privateKey' | 'publicKey' | 'version'> & { _id: Types.ObjectId };

export async function syncPublicCopies(userId: string | Types.ObjectId): Promise<void> {
    if (await isPublic(userId)) {
        await publishApproved(userId);
        // Turned off while copies were being made: take them down again.
        if (!(await isPublic(userId))) await unpublishAll(userId);
    } else {
        await unpublishAll(userId);
    }
}

/** Runs syncPublicCopies, logging rather than failing: the change that triggered it already happened. */
export async function syncPublicCopiesQuietly(userId: string | Types.ObjectId): Promise<void> {
    try {
        await syncPublicCopies(userId);
    } catch (err) {
        console.error(`Couldn't update the public photos of user ${userId}:`, err);
    }
}

export async function isPublic(userId: string | Types.ObjectId): Promise<boolean> {
    return Boolean(await User.exists({ _id: userId, collectionPublic: true, username: { $type: 'string' } }));
}

async function publishApproved(userId: string | Types.ObjectId) {
    const photos = await CollectionPhoto.find({ userId, status: 'approved', publicKey: { $exists: false } })
        .select('privateKey version')
        .lean<Photo[]>();
    for (const photo of photos) {
        const copy = await getPhotoStorage().copyToPublic(photo.privateKey);
        const updated = await CollectionPhoto.updateOne(
            { _id: photo._id, version: photo.version, status: 'approved', publicKey: { $exists: false } },
            { $set: { publicKey: copy.key } },
        );
        if (!updated.modifiedCount) await cleanUp('public photo', copy.key, (s) => s.deletePublic(copy.key));
    }
}

async function unpublishAll(userId: string | Types.ObjectId) {
    const photos = await CollectionPhoto.find({ userId, publicKey: { $exists: true } })
        .select('_id')
        .lean<{ _id: Types.ObjectId }[]>();
    for (const { _id } of photos) {
        const before = await CollectionPhoto.findOneAndUpdate({ _id, publicKey: { $exists: true } }, { $unset: { publicKey: 1 } })
            .select('publicKey')
            .lean<Photo>();
        if (before?.publicKey) await cleanUp('public photo', before.publicKey, (s) => s.deletePublic(before.publicKey!));
    }
}
