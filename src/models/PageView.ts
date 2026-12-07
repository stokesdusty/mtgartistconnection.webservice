import { Schema, model } from "mongoose";

const pageViewSchema: Schema = new Schema({
    path:      { type: String, required: true },
    timestamp: { type: Date, default: Date.now },
    // Anonymous id that rotates monthly (see services/visitorHash). Absent on views logged
    // before unique-visitor tracking was added.
    visitorHash: { type: String },
    // Set when the user agent looks automated (see services/botDetection). Absent on views
    // logged before bot detection was added, which are counted as human.
    bot: { type: Boolean },
});

pageViewSchema.index({ timestamp: 1, visitorHash: 1 });

export default model("PageView", pageViewSchema);
