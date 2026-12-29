import { Schema, Types, model } from "mongoose";

// A user's report about a public collection, or one photo in it, for admins to review.
// Modeled on GroupOrderReport. A person can have one open report per target; once an
// admin resolves it, they can report the same thing again.

export interface ICollectionReport {
    ownerId: Types.ObjectId;
    // null when the whole page is reported.
    photoId: Types.ObjectId | null;
    reporterId: Types.ObjectId;
    reason: string;
    open: boolean;
    createdAt: Date;
    resolvedAt: Date | null;
    resolvedBy: Types.ObjectId | null;
}

const collectionReportSchema = new Schema<ICollectionReport>({
    ownerId:    { type: Schema.Types.ObjectId, ref: "User", required: true },
    photoId:    { type: Schema.Types.ObjectId, ref: "CollectionPhoto", default: null },
    reporterId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    reason:     { type: String, required: true, maxLength: 1000 },
    open:       { type: Boolean, default: true },
    createdAt:  { type: Date, default: Date.now },
    resolvedAt: { type: Date, default: null },
    resolvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
});

// One open report per person per collection or photo.
collectionReportSchema.index(
    { ownerId: 1, photoId: 1, reporterId: 1 },
    { unique: true, partialFilterExpression: { open: true } },
);
collectionReportSchema.index({ open: -1, createdAt: 1 });

export default model<ICollectionReport>("CollectionReport", collectionReportSchema);
