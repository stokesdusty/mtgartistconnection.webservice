import { Schema, Types, model } from "mongoose";

// A comment on a public collection (photoId null) or on one photo in it. Removed by its
// author, the collection's owner or an admin; shown only while the collection is public.

export interface ICollectionComment {
    authorId: Types.ObjectId;
    // The collection's owner.
    ownerId: Types.ObjectId;
    photoId: Types.ObjectId | null;
    body: string;
    createdAt: Date;
    updatedAt: Date;
}

const collectionCommentSchema = new Schema<ICollectionComment>({
    authorId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    ownerId:  { type: Schema.Types.ObjectId, ref: "User", required: true },
    photoId:  { type: Schema.Types.ObjectId, ref: "CollectionPhoto", default: null },
    body:     { type: String, required: true },
}, { timestamps: true });

// A thread, oldest first.
collectionCommentSchema.index({ ownerId: 1, photoId: 1, createdAt: 1 });
// The daily limit.
collectionCommentSchema.index({ authorId: 1, createdAt: -1 });

export default model<ICollectionComment>("CollectionComment", collectionCommentSchema);
