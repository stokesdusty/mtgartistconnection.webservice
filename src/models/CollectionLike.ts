import { Schema, Types, model } from "mongoose";

// A like on a public collection (photoId null) or on one photo in it. One per person per target.

export interface ICollectionLike {
    userId: Types.ObjectId;
    // The collection's owner.
    ownerId: Types.ObjectId;
    photoId: Types.ObjectId | null;
    createdAt: Date;
}

const collectionLikeSchema = new Schema<ICollectionLike>({
    userId:  { type: Schema.Types.ObjectId, ref: "User", required: true },
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    photoId: { type: Schema.Types.ObjectId, ref: "CollectionPhoto", default: null },
}, { timestamps: { createdAt: true, updatedAt: false } });

collectionLikeSchema.index({ userId: 1, ownerId: 1, photoId: 1 }, { unique: true });
// Counting a collection's likes and its photos'.
collectionLikeSchema.index({ ownerId: 1, photoId: 1 });

export default model<ICollectionLike>("CollectionLike", collectionLikeSchema);
