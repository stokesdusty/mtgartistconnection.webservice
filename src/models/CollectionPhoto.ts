import { Schema, Types, model } from "mongoose";
import { PHOTO_KINDS, PHOTO_STATUSES, PhotoKind, PhotoStatus } from "../services/collectionPhotos";

// A photo of a card someone owns: signed, altered or a painted artist proof. Separate from
// UserCardCollection because one person can have several photos of the same card.
// The image lives in the private bucket (privateKey); publicKey is only set while approved.

export interface ICollectionPhoto {
    userId: Types.ObjectId;
    kind: PhotoKind;
    scryfallId: string;
    cardName: string;
    artistName: string;
    artistIds: Types.ObjectId[];
    set: string;
    collectorNumber: string;
    creditName: string;
    signedAt: string;
    note: string;
    status: PhotoStatus;
    rejectionReason?: string;
    reviewedBy?: Types.ObjectId;
    reviewedAt?: Date;
    // Bumped on every change to the image or details, so a review can't approve a version
    // the reviewer didn't see.
    version: number;
    privateKey: string;
    publicKey?: string;
    width: number;
    height: number;
    // One of the owner's photoFolders, or none.
    folderId?: Types.ObjectId;
    // The owner's chosen order (PHOTO_ORDER in services/photoFolders.ts). Neither this nor
    // the folder is a detail: changing them doesn't send a photo back to review.
    position?: number;
    createdAt: Date;
    updatedAt: Date;
}

const collectionPhotoSchema = new Schema<ICollectionPhoto>({
    userId:          { type: Schema.Types.ObjectId, ref: "User", required: true },
    kind:            { type: String, enum: PHOTO_KINDS, required: true },
    scryfallId:      { type: String, default: '' },
    cardName:        { type: String, required: true },
    artistName:      { type: String, default: '' },
    artistIds:       { type: [Schema.Types.ObjectId], ref: "Artist", default: [] },
    set:             { type: String, default: '' },
    collectorNumber: { type: String, default: '' },
    creditName:      { type: String, default: '' },
    signedAt:        { type: String, default: '' },
    note:            { type: String, default: '' },
    status:          { type: String, enum: PHOTO_STATUSES, required: true },
    rejectionReason: { type: String },
    // The admin who last approved or rejected it, and when.
    reviewedBy:      { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt:      { type: Date },
    version:         { type: Number, default: 1, min: 1 },
    privateKey:      { type: String, required: true },
    publicKey:       { type: String },
    width:           { type: Number, required: true },
    height:          { type: Number, required: true },
    folderId:        { type: Schema.Types.ObjectId },
    position:        { type: Number },
}, { timestamps: true });

// The owner's list, in their order.
collectionPhotoSchema.index({ userId: 1, position: 1, createdAt: -1 });
// The review queue, oldest first.
collectionPhotoSchema.index({ status: 1, createdAt: 1 });
// Approved photos on a public collection, in the owner's order.
collectionPhotoSchema.index({ userId: 1, status: 1, position: 1, createdAt: -1 });
// Approved photos on an artist's page.
collectionPhotoSchema.index({ artistIds: 1, status: 1, createdAt: -1 });

export default model<ICollectionPhoto>("CollectionPhoto", collectionPhotoSchema);
