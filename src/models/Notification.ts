import { Schema, Types, model } from "mongoose";

// In-app notifications for a collection's owner: likes and comments on their public collection
// (photoId null) or one of its photos. While unread, activity on the same thing is grouped
// into one notification ("bob_cards and 2 others liked your photo"); once read, new activity
// starts a new one. Kept 90 days.

export const NOTIFICATION_TYPES = ['collection_like', 'collection_comment'] as const;
export type NotificationType = typeof NOTIFICATION_TYPES[number];

export interface INotification {
    // Who it's for: the collection's owner.
    userId: Types.ObjectId;
    type: NotificationType;
    photoId: Types.ObjectId | null;
    // Who did it, most recent last. Never the owner.
    actorIds: Types.ObjectId[];
    // The comments it's about, so removing one updates it.
    commentIds: Types.ObjectId[];
    readAt: Date | null;
    // "type:target" while unread, for grouping; removed once read.
    openKey?: string | null;
    // When it was last in a daily email; activity after that goes in the next one.
    emailedAt?: Date | null;
    createdAt: Date;
    updatedAt: Date;
}

const notificationSchema = new Schema<INotification>({
    userId:     { type: Schema.Types.ObjectId, ref: "User", required: true },
    type:       { type: String, enum: NOTIFICATION_TYPES, required: true },
    photoId:    { type: Schema.Types.ObjectId, ref: "CollectionPhoto", default: null },
    actorIds:   { type: [{ type: Schema.Types.ObjectId, ref: "User" }], default: [] },
    commentIds: { type: [{ type: Schema.Types.ObjectId, ref: "CollectionComment" }], default: [] },
    readAt:     { type: Date, default: null },
    openKey:    { type: String },
    emailedAt:  { type: Date, default: null },
}, { timestamps: true });

// The list, newest activity first.
notificationSchema.index({ userId: 1, updatedAt: -1 });
// The unread notification to group new activity into, one per thing at a time.
notificationSchema.index({ userId: 1, openKey: 1 }, { unique: true, partialFilterExpression: { openKey: { $type: 'string' } } });
notificationSchema.index({ commentIds: 1 });
// Unread ones for the daily email.
notificationSchema.index({ readAt: 1, updatedAt: 1 });
notificationSchema.index({ photoId: 1 });
notificationSchema.index({ updatedAt: 1 }, { expireAfterSeconds: 90 * 24 * 60 * 60 });

export default model<INotification>("Notification", notificationSchema);
