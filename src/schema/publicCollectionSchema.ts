import { GraphQLBoolean, GraphQLID, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";
import { isoDate } from "./schema";
import { getPhotoStorage } from "../services/photoStorage";
import { CollectionPhotoType } from "./collectionPhotoSchema";

// What anyone, signed in or not, can see of a public collection (SOCIAL_FEATURES.md, Part 3).
// Deliberately separate from CollectionPhotoType and UserType: no user ids, status,
// version, review details, storage keys, names, emails or events. Only add a field here if
// the plan says the public page shows it.

const photoFields = {
    id:              { type: GraphQLNonNull(GraphQLID), resolve: (p: any) => String(p._id) },
    kind:            { type: GraphQLNonNull(GraphQLString) },
    scryfallId:      { type: GraphQLString },
    cardName:        { type: GraphQLNonNull(GraphQLString) },
    artistName:      { type: GraphQLString },
    artistIds:       { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(GraphQLID))), resolve: (p: any) => (p.artistIds ?? []).map(String) },
    set:             { type: GraphQLString },
    collectorNumber: { type: GraphQLString },
    creditName:      { type: GraphQLString },
    signedAt:        { type: GraphQLString },
    note:            { type: GraphQLString },
    // The public copy, through the CDN.
    imageUrl:        { type: GraphQLNonNull(GraphQLString), resolve: (p: any) => getPhotoStorage().publicUrl(p.publicKey) },
    width:           { type: GraphQLNonNull(GraphQLInt) },
    height:          { type: GraphQLNonNull(GraphQLInt) },
    createdAt:       isoDate('createdAt'),
};

// Likes and comments, and whether the person asking has liked it (false signed out).
const engagementFields = {
    likeCount:    { type: GraphQLNonNull(GraphQLInt), resolve: (x: any) => x.likeCount ?? 0 },
    commentCount: { type: GraphQLNonNull(GraphQLInt), resolve: (x: any) => x.commentCount ?? 0 },
    likedByMe:    { type: GraphQLNonNull(GraphQLBoolean), resolve: (x: any) => x.likedByMe ?? false },
};

/** A photo on a public collection page. */
export const PublicPhotoType = new GraphQLObjectType({
    name: "PublicPhotoType",
    fields: () => ({ ...photoFields, ...engagementFields }),
});

/** A photo on an artist's page, with whose collection it's from. */
export const PublicArtistPhotoType = new GraphQLObjectType({
    name: "PublicArtistPhotoType",
    fields: () => ({
        ...photoFields,
        // No likes or comments here; they're on the collection page.
        username: { type: GraphQLNonNull(GraphQLString) },
    }),
});

const PublicPhotoCountsType = new GraphQLObjectType({
    name: "PublicPhotoCountsType",
    fields: () => ({
        signed:     { type: GraphQLNonNull(GraphQLInt) },
        altered:    { type: GraphQLNonNull(GraphQLInt) },
        painted_ap: { type: GraphQLNonNull(GraphQLInt) },
    }),
});

const cardFields = {
    scryfallId:      { type: GraphQLNonNull(GraphQLString) },
    cardName:        { type: GraphQLNonNull(GraphQLString) },
    artistName:      { type: GraphQLString },
    set:             { type: GraphQLNonNull(GraphQLString) },
    collectorNumber: { type: GraphQLNonNull(GraphQLString) },
};

const ChecklistOwnedCardType = new GraphQLObjectType({
    name: "ChecklistOwnedCardType",
    fields: () => ({
        ...cardFields,
        signedNonfoil:   { type: GraphQLNonNull(GraphQLBoolean) },
        signedFoil:      { type: GraphQLNonNull(GraphQLBoolean) },
        artistProof:     { type: GraphQLNonNull(GraphQLBoolean) },
        artistProofFoil: { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

const ChecklistCardType = new GraphQLObjectType({
    name: "ChecklistCardType",
    fields: () => cardFields,
});

const PublicChecklistType = new GraphQLObjectType({
    name: "PublicChecklistType",
    fields: () => ({
        owned:    { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(ChecklistOwnedCardType))) },
        wishlist: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(ChecklistCardType))) },
    }),
});

const PublicFolderType = new GraphQLObjectType({
    name: "PublicFolderType",
    fields: () => ({
        id:    { type: GraphQLNonNull(GraphQLID) },
        name:  { type: GraphQLNonNull(GraphQLString) },
        // Approved photos in it.
        count: { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const PublicCollectionType = new GraphQLObjectType({
    name: "PublicCollectionType",
    fields: () => ({
        username:  { type: GraphQLNonNull(GraphQLString) },
        bio:       { type: GraphQLNonNull(GraphQLString) },
        // Approved photos of each kind in the chosen folder (or all of them), whatever the kind filter.
        counts:    { type: GraphQLNonNull(PublicPhotoCountsType) },
        // Approved photos in the whole collection, whatever the filters.
        total:     { type: GraphQLNonNull(GraphQLInt) },
        // The owner's folders that have approved photos, in the owner's order.
        folders:   { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(PublicFolderType))) },
        // In the owner's order: ones they haven't placed first, newest first, then the rest.
        photos:    { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(PublicPhotoType))) },
        hasMore:   { type: GraphQLNonNull(GraphQLBoolean) },
        // Null unless the owner chose to show it.
        checklist: { type: PublicChecklistType },
        // Likes and comments on the collection itself.
        ...engagementFields,
    }),
});

/** One public collection in the directory: its username, bio, how many photos and the first one. */
export const PublicCollectionSummaryType = new GraphQLObjectType({
    name: "PublicCollectionSummaryType",
    fields: () => ({
        username:    { type: GraphQLNonNull(GraphQLString) },
        bio:         { type: GraphQLNonNull(GraphQLString) },
        photoCount:  { type: GraphQLNonNull(GraphQLInt) },
        // The owner's first approved photo, in their order, through the CDN. Null with no photos.
        coverUrl:    { type: GraphQLString, resolve: (c: any) => (c.coverKey ? getPhotoStorage().publicUrl(c.coverKey) : null) },
        coverWidth:  { type: GraphQLInt },
        coverHeight: { type: GraphQLInt },
    }),
});

export const PublicCollectionListType = new GraphQLObjectType({
    name: "PublicCollectionListType",
    fields: () => ({
        // By username, A to Z.
        collections: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(PublicCollectionSummaryType))) },
        hasMore:     { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

/** A report, for admins only. The photo is the admin view (a short-lived private link), so it still shows after a take-down. */
export const CollectionReportType = new GraphQLObjectType({
    name: "CollectionReportType",
    fields: () => ({
        id:               { type: GraphQLNonNull(GraphQLID), resolve: (r: any) => String(r._id) },
        username:         { type: GraphQLString },
        // Null when the whole page was reported.
        photoId:          { type: GraphQLID, resolve: (r: any) => (r.photoId ? String(r.photoId) : null) },
        photo:            { type: CollectionPhotoType },
        reason:           { type: GraphQLNonNull(GraphQLString) },
        reporterUsername: { type: GraphQLString },
        createdAt:        isoDate('createdAt'),
        resolvedAt:       isoDate('resolvedAt'),
    }),
});
