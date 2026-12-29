import {
    GraphQLBoolean, GraphQLID, GraphQLInputObjectType, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString,
} from "graphql";
import { isoDate } from "./schema";
import { getPhotoStorage } from "../services/photoStorage";

// Collection photos as their owner (and, with the review queue, an admin) sees them.
// imageUrl is always a short-lived signed link to the private copy, never a public link,
// and the storage keys themselves are never exposed.

export const PhotoInput = new GraphQLInputObjectType({
    name: "PhotoInput",
    fields: () => ({
        kind:            { type: GraphQLNonNull(GraphQLString) },
        scryfallId:      { type: GraphQLString },
        cardName:        { type: GraphQLNonNull(GraphQLString) },
        // Scryfall's artist text, shown as-is; artistIds is what links to artist pages.
        artistName:      { type: GraphQLString },
        artistIds:       { type: GraphQLList(GraphQLNonNull(GraphQLID)) },
        set:             { type: GraphQLString },
        collectorNumber: { type: GraphQLString },
        creditName:      { type: GraphQLString },
        signedAt:        { type: GraphQLString },
        note:            { type: GraphQLString },
        // true asks for review (pending); false keeps it private.
        isPublic:        { type: GraphQLNonNull(GraphQLBoolean) },
    }),
});

export const CollectionPhotoType = new GraphQLObjectType({
    name: "CollectionPhotoType",
    fields: () => ({
        id:              { type: GraphQLNonNull(GraphQLID), resolve: (p: any) => String(p._id ?? p.id) },
        version:         { type: GraphQLNonNull(GraphQLInt) },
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
        isPublic:        { type: GraphQLNonNull(GraphQLBoolean), resolve: (p: any) => p.status !== 'private' },
        status:          { type: GraphQLNonNull(GraphQLString) },
        rejectionReason: { type: GraphQLString, resolve: (p: any) => (p.status === 'rejected' ? p.rejectionReason ?? null : null) },
        // Works for 10 minutes. Null if photo storage isn't available on this server.
        imageUrl: {
            type: GraphQLString,
            resolve: async (p: any) => {
                try {
                    return await getPhotoStorage().signedUrl(p.privateKey);
                } catch (err) {
                    console.error('Could not sign a collection photo link:', err);
                    return null;
                }
            },
        },
        width:           { type: GraphQLNonNull(GraphQLInt) },
        height:          { type: GraphQLNonNull(GraphQLInt) },
        folderId:        { type: GraphQLID, resolve: (p: any) => (p.folderId ? String(p.folderId) : null) },
        createdAt:       isoDate('createdAt'),
        // Admin review queue only; null elsewhere. A username, never the account's name or email.
        submitterUsername:      { type: GraphQLString },
        submitterApprovedCount: { type: GraphQLInt },
    }),
});
