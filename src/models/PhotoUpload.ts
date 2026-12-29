import { Schema, Types, model } from "mongoose";

// One entry per image a user uploads (new photo or replaced image), for the daily limit.
// Counted from this log rather than from photos so deleting or replacing doesn't reset it.
// MongoDB removes entries after two days.

export interface IPhotoUpload {
    userId: Types.ObjectId;
    createdAt: Date;
}

const photoUploadSchema = new Schema<IPhotoUpload>({
    userId:    { type: Schema.Types.ObjectId, ref: "User", required: true },
    createdAt: { type: Date, default: Date.now, expires: 2 * 24 * 60 * 60 },
});

photoUploadSchema.index({ userId: 1, createdAt: -1 });

export default model<IPhotoUpload>("PhotoUpload", photoUploadSchema);
