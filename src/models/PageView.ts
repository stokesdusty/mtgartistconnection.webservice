import { Schema, model } from "mongoose";

const pageViewSchema: Schema = new Schema({
    path:      { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    // Anonymous id that rotates monthly (see services/visitorHash). Absent on views logged
    // before unique-visitor tracking was added.
    visitorHash: { type: String },
});

pageViewSchema.index({ timestamp: 1, visitorHash: 1 });

export default model("PageView", pageViewSchema);
