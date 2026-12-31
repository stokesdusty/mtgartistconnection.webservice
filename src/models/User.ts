import { Schema, Types, model } from "mongoose";

export interface IUser {
    // No longer collected. Older accounts may still have one; nothing shows it to anyone.
    name?: string;
    email: string;
    password: string;
    role: 'user' | 'admin';
    emailPreferences: {
        siteUpdates: boolean;
        artistUpdates: boolean;
        localSigningEvents: boolean;
        newArtistNotifications: boolean;
        // Artist digest covers every artist's changes, not just followed ones
        allArtistUpdates: boolean;
        // Likes and comments on your public collection, in the daily email
        collectionActivity: boolean;
    };
    followedArtists: string[];
    monitoredStates: string[];
    attendingEvents: string[];
    tokenVersion: number;
    isVerifiedArtist: boolean;
    artistId?: Types.ObjectId;
    discordName: string;
    username?: string;
    usernameChangedAt?: Date;
    sharedEvents: string[];
    shareNameWhenGoing?: boolean;
    bio: string;
    collectionPublic: boolean;
    // The card checklist on the public page; only shown while collectionPublic is on.
    checklistPublic: boolean;
    // Folders for collection photos, in the order the owner sees them.
    photoFolders: { _id: Types.ObjectId; name: string }[];
}

const userSchema = new Schema<IUser>({
    name: {
        type: String,
    },
    email: {
        type: String,
        required: true,
        unique: true,
    },
    password: {
        type: String,
        required: true,
        minLength: 6,
    },
    role: {
        type: String,
        enum: ['user', 'admin'],
        default: 'user',
        required: true,
    },
    // Incremented to revoke all outstanding refresh tokens for this user
    tokenVersion: {
        type: Number,
        default: 0,
    },
    // New accounts get every email and turn off what they don't want (Settings, or the
    // unsubscribe links). allArtistUpdates widens artist updates to every artist, so it stays off.
    emailPreferences: {
        siteUpdates: {
            type: Boolean,
            default: true,
        },
        artistUpdates: {
            type: Boolean,
            default: true,
        },
        localSigningEvents: {
            type: Boolean,
            default: true,
        },
        newArtistNotifications: {
            type: Boolean,
            default: true,
        },
        allArtistUpdates: {
            type: Boolean,
            default: false,
        },
        collectionActivity: {
            type: Boolean,
            default: true,
        },
    },
    followedArtists: {
        type: [String],
        default: [],
        index: true,
    },
    monitoredStates: {
        type: [String],
        default: [],
        index: true,
    },
    // SigningEvent ids (as strings) the user plans to attend.
    attendingEvents: {
        type: [String],
        default: [],
        // Backs the public per-event "going" count.
        index: true,
    },
    // Set by hand in the database by an admin once they've confirmed the
    // account belongs to the artist. Access checks require both fields.
    isVerifiedArtist: {
        type: Boolean,
        default: false,
    },
    // _id of the Artist document this account manages. Must be stored as an
    // ObjectId (not a string) so the unique index below applies.
    artistId: {
        type: Schema.Types.ObjectId,
        ref: "Artist",
    },
    // Unverified; used to match people up in group orders, which are coordinated on Discord.
    discordName: {
        type: String,
        default: '',
    },
    // Public handle (see services/usernames.ts). Unset until the user picks one: no
    // default, so accounts without one stay out of the partial unique index below.
    username: {
        type: String,
        trim: true,
        lowercase: true,
    },
    // When the username was last changed (not first picked), for the 30-day limit.
    usernameChangedAt: {
        type: Date,
    },
    // Events (a subset of attendingEvents) where the user lets other attendees see
    // their username. Removed whenever they unmark the event.
    sharedEvents: {
        type: [String],
        default: [],
    },
    // Show the username to other people going, from the moment an event is marked going.
    // On unless turned off in Settings; each event can still be hidden on its own.
    shareNameWhenGoing: {
        type: Boolean,
        default: true,
    },
    bio: {
        type: String,
        default: '',
    },
    collectionPublic: {
        type: Boolean,
        default: false,
    },
    checklistPublic: {
        type: Boolean,
        default: false,
    },
    photoFolders: {
        type: [{ name: { type: String, required: true } }],
        default: [],
    },
});

// One account per artist. Partial so the many users without an artistId
// don't collide on a missing value.
userSchema.index(
    { artistId: 1 },
    { unique: true, partialFilterExpression: { artistId: { $type: "objectId" } } }
);

// Usernames are unique. Partial so the accounts that haven't picked one don't collide
// on a missing value. Stored lowercase, so this also rules out case variants.
userSchema.index(
    { username: 1 },
    { unique: true, partialFilterExpression: { username: { $type: "string" } } }
);

export default model<IUser>("User", userSchema);
