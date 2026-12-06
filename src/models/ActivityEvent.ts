import { Schema, model } from "mongoose";

// One row per user action we count on the admin analytics page (see services/activityLog).
// No user id is stored: these are aggregate counters, not an activity history.
const activityEventSchema: Schema = new Schema({
    type:      { type: String, required: true },
    // Optional sub-category, e.g. which collection field was set or "group" for group orders.
    detail:    { type: String },
    timestamp: { type: Date, default: Date.now },
});

activityEventSchema.index({ type: 1, timestamp: 1 });

export default model("ActivityEvent", activityEventSchema);
