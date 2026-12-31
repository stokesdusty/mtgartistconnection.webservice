import { GraphQLID, GraphQLObjectType, GraphQLString, GraphQLNonNull, GraphQLScalarType, GraphQLInt, GraphQLFloat, GraphQLBoolean, GraphQLList } from "graphql";
import User from "../models/User";
import { CDN_BASE_URL } from "../services/s3UploadService";
import { listSignatureExamples } from "../services/signatureExamples";
import { usernameChangeableAt } from "../services/usernames";

export const SignatureExampleType = new GraphQLObjectType({
    name: "SignatureExampleType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        imageUrl: { type: GraphQLNonNull(GraphQLString) },
        label: { type: GraphQLNonNull(GraphQLString) },
    }),
});

export const ArtistType = new GraphQLObjectType({
    name: "ArtistType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        name: { type: GraphQLNonNull(GraphQLString) },
        email: { type: GraphQLString },
        artistProofs: { type: GraphQLString,  default: false },
        facebook: { type: GraphQLString },
        haveSignature: { type: GraphQLString, default: false },
        instagram: { type: GraphQLString },
        patreon: { type: GraphQLString }, 
        signing: { type: GraphQLString, default: false },
        signingComment: { type: GraphQLString },
        twitter: { type: GraphQLString },
        url: { type: GraphQLString },
        youtube: { type: GraphQLString },
        mountainmage: { type: GraphQLString, default: "false" },
        markssignatureservice: { type: GraphQLString, default: false },
        filename: { type: GraphQLString },
        artstation: { type: GraphQLString },
        location: { type: GraphQLString },
        bluesky: { type: GraphQLString },
        omalink: { type: GraphQLString },
        inprnt: { type: GraphQLString },
        alternate_names: { type: GraphQLString },
        scryfall_name: { type: GraphQLString },
        artistNote: { type: GraphQLString },
        artistNoteUpdatedAt: isoDate('artistNoteUpdatedAt'),
        // In display order; falls back to the legacy haveSignature image.
        signatureExamples: {
            type: GraphQLNonNull(GraphQLList(GraphQLNonNull(SignatureExampleType))),
            resolve: (artist: any) => listSignatureExamples(artist, CDN_BASE_URL),
        },
        // One lookup per artist, so only select it on single-artist queries.
        isVerified: {
            type: GraphQLBoolean,
            resolve: async (artist: any) => !!(await User.exists({ artistId: artist._id, isVerifiedArtist: true })),
        },
    }),
});

export const EmailPreferencesType = new GraphQLObjectType({
    name: "EmailPreferencesType",
    fields: () => ({
        siteUpdates: { type: GraphQLBoolean },
        artistUpdates: { type: GraphQLBoolean },
        localSigningEvents: { type: GraphQLBoolean },
        newArtistNotifications: { type: GraphQLBoolean },
        allArtistUpdates: { type: GraphQLBoolean },
        collectionActivity: { type: GraphQLBoolean },
    }),
});

export const UserType = new GraphQLObjectType({
    name: "UserType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        // Still answered so older copies of the site keep working; new accounts have none.
        name: { type: GraphQLString, deprecationReason: "Real names are no longer collected. Use username." },
        email: { type: GraphQLNonNull(GraphQLString) },
        role: { type: GraphQLNonNull(GraphQLString) },
        emailPreferences: { type: EmailPreferencesType },
        followedArtists: { type: GraphQLList(GraphQLString) },
        monitoredStates: { type: GraphQLList(GraphQLString) },
        attendingEvents: { type: GraphQLList(GraphQLString) },
        // Missing on accounts from before the setting existed: those are on too.
        shareNameWhenGoing: {
            type: GraphQLBoolean,
            resolve: (parent: any) => parent.shareNameWhenGoing !== false,
        },
        isVerifiedArtist: { type: GraphQLBoolean },
        artistId: { type: GraphQLID, resolve: (parent) => parent.artistId ? String(parent.artistId) : null },
        discordName: { type: GraphQLString },
        // Only ever returned to the user themselves (me, auth responses); other people
        // see a username through EventAttendeeType, never through UserType.
        username: { type: GraphQLString },
        // ISO time from which the username can be changed again; null if it can be now.
        usernameChangeableAt: {
            type: GraphQLString,
            resolve: (parent: any) => usernameChangeableAt(parent.usernameChangedAt)?.toISOString() ?? null,
        },
        bio: { type: GraphQLString },
        collectionPublic: { type: GraphQLBoolean },
        checklistPublic: { type: GraphQLBoolean },
        sharedEvents: { type: GraphQLList(GraphQLString) },
    }),
});

export const AuthResponseType = new GraphQLObjectType({
    name: "AuthResponseType",
    fields: () => ({
        token: { type: GraphQLNonNull(GraphQLString) },
        refreshToken: { type: GraphQLNonNull(GraphQLString) },
        user: { type: GraphQLNonNull(UserType) },
    }),
});

export const RefreshTokenResponseType = new GraphQLObjectType({
    name: "RefreshTokenResponseType",
    fields: () => ({
        token: { type: GraphQLNonNull(GraphQLString) },
    }),
});

// Password changes revoke existing refresh tokens, so the caller's session
// gets fresh tokens back to stay logged in.
export const PasswordUpdateResponseType = new GraphQLObjectType({
    name: "PasswordUpdateResponseType",
    fields: () => ({
        success: { type: GraphQLNonNull(GraphQLBoolean) },
        message: { type: GraphQLString },
        token: { type: GraphQLString },
        refreshToken: { type: GraphQLString },
    }),
});

export const SigningEventType = new GraphQLObjectType({
    name: "SigningEventType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        name: { type: GraphQLNonNull(GraphQLString) },
        city: { type: GraphQLNonNull(GraphQLString) },
        state: { type: GraphQLString },
        startDate: { type: GraphQLNonNull(GraphQLString) },
        endDate: { type: GraphQLNonNull(GraphQLString) },
        url: { type: GraphQLString },
    }),
});

export const ArtistFlagsType = new GraphQLObjectType({
    name: "ArtistFlagsType",
    fields: () => ({
        name:            { type: GraphQLNonNull(GraphQLString) },
        flags:           { type: GraphQLNonNull(GraphQLInt) },
        location:        { type: GraphQLString },
        alternate_names: { type: GraphQLString },
        filename:        { type: GraphQLString },
        // Epoch ms the artist was added (from the ObjectId timestamp). Float because ms exceeds Int32.
        addedAt:         { type: GraphQLFloat },
    }),
});

export const ImageMatchType = new GraphQLObjectType({
    name: "ImageMatchType",
    fields: () => ({
        imageUrl:    { type: GraphQLNonNull(GraphQLString) },
        matchedText: { type: GraphQLNonNull(GraphQLString) },
    }),
});

export const ArtistMatchType = new GraphQLObjectType({
    name: "ArtistMatchType",
    fields: () => ({
        artistId:     { type: GraphQLNonNull(GraphQLID) },
        name:         { type: GraphQLNonNull(GraphQLString) },
        matchedAlias: { type: GraphQLNonNull(GraphQLString) },
        snippets:     { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(GraphQLString))) },
        imageMatches: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(ImageMatchType))) },
        occurrences:  { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const ScanUrlResultType = new GraphQLObjectType({
    name: "ScanUrlResultType",
    fields: () => ({
        matches:           { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(ArtistMatchType))) },
        scannedTextLength: { type: GraphQLNonNull(GraphQLInt) },
        scannedUrl:        { type: GraphQLNonNull(GraphQLString) },
    }),
});

export const ArtistPageType = new GraphQLObjectType({
    name: "ArtistPageType",
    fields: () => ({
        artists: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(ArtistType))) },
        total:   { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const MapArtistToEventType = new GraphQLObjectType({
    name: "MapArtistToEventType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        artistName: { type: GraphQLNonNull(GraphQLString) },
        eventId: { type: GraphQLNonNull(GraphQLString) },
    }),
});

export const CardPriceType = new GraphQLObjectType({
    name: "CardPriceType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        name: { type: GraphQLNonNull(GraphQLString) },
        set_code: { type: GraphQLNonNull(GraphQLString) },
        number: { type: GraphQLString },
        scryfall_id: { type: GraphQLString },
        price_cents: { type: GraphQLInt },
        price_cents_lp_plus: { type: GraphQLInt },
        price_cents_nm: { type: GraphQLInt },
        price_cents_foil: { type: GraphQLInt },
        url: { type: GraphQLString },
    }),
});

// TCGplayer's naming for a product, as Mass Entry expects it.
export const TcgplayerProductType = new GraphQLObjectType({
    name: "TcgplayerProductType",
    fields: () => ({
        productId: { type: GraphQLNonNull(GraphQLInt) },
        name: { type: GraphQLNonNull(GraphQLString) },
        setCode: { type: GraphQLNonNull(GraphQLString) },
        number: { type: GraphQLString },
    }),
});

export const CardKingdomPriceType = new GraphQLObjectType({
    name: "CardKingdomPriceType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        name: { type: GraphQLNonNull(GraphQLString) },
        edition: { type: GraphQLString },
        condition: { type: GraphQLString },
        language: { type: GraphQLString },
        foil: { type: GraphQLBoolean },
        signed: { type: GraphQLBoolean },
        artistProof: { type: GraphQLBoolean },
        alteredArt: { type: GraphQLBoolean },
        misprint: { type: GraphQLBoolean },
        promo: { type: GraphQLBoolean },
        textless: { type: GraphQLBoolean },
        printingId: { type: GraphQLInt },
        scryfallId: { type: GraphQLString },
        price: { type: GraphQLInt },
        url: { type: GraphQLString },
    }),
});

export const MutationResponseType = new GraphQLObjectType({
    name: "MutationResponseType",
    fields: () => ({
        success: { type: GraphQLNonNull(GraphQLBoolean) },
        message: { type: GraphQLString },
    }),
});

export const ArtistChangeType = new GraphQLObjectType({
    name: "ArtistChangeType",
    fields: () => ({
        id: { type: GraphQLID },
        artistName: { type: GraphQLString },
        changeType: { type: GraphQLString },
        timestamp: { type: GraphQLString },
        fieldsChanged: { type: new GraphQLList(GraphQLString) },
        eventId: { type: GraphQLString },
        eventName: { type: GraphQLString },
        eventStartDate: { type: GraphQLString },
        eventEndDate: { type: GraphQLString },
        eventLocation: { type: GraphQLString },
        processed: { type: GraphQLBoolean },
        processedAt: { type: GraphQLString },
    }),
});

export const ArtistPostType = new GraphQLObjectType({
    name: "ArtistPostType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        artistId: { type: GraphQLNonNull(GraphQLID) },
        artistName: { type: GraphQLNonNull(GraphQLString) },
        platform: { type: GraphQLNonNull(GraphQLString) },
        externalPostId: { type: GraphQLNonNull(GraphQLString) },
        content: { type: GraphQLString },
        postUrl: { type: GraphQLNonNull(GraphQLString) },
        postDate: { type: GraphQLString },
        fetchedAt: { type: GraphQLString },
        isReviewed: { type: GraphQLBoolean },
    }),
});

export const UserCardCollectionItemType = new GraphQLObjectType({
    name: "UserCardCollectionItemType",
    fields: () => ({
        id:              { type: GraphQLNonNull(GraphQLID) },
        scryfallId:      { type: GraphQLNonNull(GraphQLString) },
        cardName:        { type: GraphQLNonNull(GraphQLString) },
        artistName:      { type: GraphQLString },
        set:             { type: GraphQLNonNull(GraphQLString) },
        collectorNumber: { type: GraphQLNonNull(GraphQLString) },
        signedNonfoil:   { type: GraphQLBoolean },
        signedFoil:      { type: GraphQLBoolean },
        wishlistSigned:  { type: GraphQLBoolean },
        artistProof:     { type: GraphQLBoolean },
        artistProofFoil: { type: GraphQLBoolean },
    }),
});

export const SigningCardRowType = new GraphQLObjectType({
    name: "SigningCardRowType",
    fields: () => ({
        rowId:             { type: GraphQLNonNull(GraphQLString) },
        cardName:          { type: GraphQLString },
        quantity:          { type: GraphQLInt },
        set:               { type: GraphQLString },
        foil:              { type: GraphQLString },
        owner:             { type: GraphQLString },
        artist:            { type: GraphQLString },
        signatureType:     { type: GraphQLString },
        sigNotes:          { type: GraphQLString },
        pricePerSig:       { type: GraphQLFloat },
        paymentStatus:     { type: GraphQLString },
        status:            { type: GraphQLString },
        signingMethod:     { type: GraphQLString },
        signingMethodLabel:{ type: GraphQLString },
        outboundTracking:  { type: GraphQLString },
        inboundTracking:   { type: GraphQLString },
        // Group orders only.
        participantId:     { type: GraphQLID, resolve: (row: any) => row.participantId ? String(row.participantId) : null },
        signatureTypeId:   { type: GraphQLString },
        notSignedReason:   { type: GraphQLString },
        receivedQuantity:  { type: GraphQLInt },
    }),
});

export const SigningBatchType = new GraphQLObjectType({
    name: "SigningBatchType",
    fields: () => ({
        id:        { type: GraphQLNonNull(GraphQLID) },
        batchId:   { type: GraphQLNonNull(GraphQLString) },
        name:      { type: GraphQLNonNull(GraphQLString) },
        createdAt: { type: GraphQLNonNull(GraphQLString) },
        archived:  { type: GraphQLBoolean },
        expanded:  { type: GraphQLBoolean },
        sortOrder: { type: GraphQLInt },
        rows:      { type: GraphQLList(SigningCardRowType) },
    }),
});

export const PresignedUrlType = new GraphQLObjectType({
    name: "PresignedUrlType",
    fields: () => ({
        uploadUrl: { type: GraphQLNonNull(GraphQLString) },
        imageUrl: { type: GraphQLNonNull(GraphQLString) },
        key: { type: GraphQLNonNull(GraphQLString) },
    }),
});

export const ClickStatType = new GraphQLObjectType({
    name: "ClickStatType",
    fields: () => ({
        key:   { type: GraphQLNonNull(GraphQLString) },
        count: { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const TopArtistClickType = new GraphQLObjectType({
    name: "TopArtistClickType",
    fields: () => ({
        artistName: { type: GraphQLNonNull(GraphQLString) },
        artistId:   { type: GraphQLID },
        count:      { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const TimeseriesPointType = new GraphQLObjectType({
    name: "TimeseriesPointType",
    fields: () => ({
        date:  { type: GraphQLNonNull(GraphQLString) },
        count: { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const MonthlyVisitorsType = new GraphQLObjectType({
    name: "MonthlyVisitorsType",
    fields: () => ({
        month:          { type: GraphQLNonNull(GraphQLString) },
        uniqueVisitors: { type: GraphQLNonNull(GraphQLInt) },
        pageViews:      { type: GraphQLNonNull(GraphQLInt) },
    }),
});

export const NewsReviewType = new GraphQLObjectType({
    name: "NewsReviewType",
    fields: () => ({
        id: { type: GraphQLNonNull(GraphQLID) },
        artistPostId: { type: GraphQLNonNull(GraphQLID) },
        // Legacy single artist fields (for backwards compatibility)
        artistId: {
            type: GraphQLID,
            resolve: (parent) => {
                // Return legacy field or first from array
                if (parent.artistId) return parent.artistId;
                if (parent.artistIds && parent.artistIds.length > 0) return parent.artistIds[0];
                return null;
            }
        },
        artistName: {
            type: GraphQLString,
            resolve: (parent) => {
                // Return legacy field or first from array
                if (parent.artistName) return parent.artistName;
                if (parent.artistNames && parent.artistNames.length > 0) return parent.artistNames[0];
                return null;
            }
        },
        // New multi-artist fields
        artistIds: { type: GraphQLList(GraphQLID) },
        artistNames: { type: GraphQLList(GraphQLString) },
        title: { type: GraphQLNonNull(GraphQLString) },
        content: { type: GraphQLNonNull(GraphQLString) },
        summary: { type: GraphQLNonNull(GraphQLString) },
        sourcePostUrl: { type: GraphQLString },
        imageUrl: { type: GraphQLString },
        generatedAt: {
            type: GraphQLString,
            resolve: (parent) => parent.generatedAt ? new Date(parent.generatedAt).toISOString() : null
        },
        isReviewed: { type: GraphQLBoolean },
        isPublished: { type: GraphQLBoolean },
        publishedAt: {
            type: GraphQLString,
            resolve: (parent) => parent.publishedAt ? new Date(parent.publishedAt).toISOString() : null
        },
    }),
});
export const SigningReportExtraType = new GraphQLObjectType({
    name: "SigningReportExtraType",
    fields: () => ({
        kind:  { type: GraphQLNonNull(GraphQLString) },
        price: { type: GraphQLNonNull(GraphQLFloat) },
    }),
});

export const isoDate = (field: string) => ({
    type: GraphQLString,
    resolve: (parent: any) => parent[field] ? new Date(parent[field]).toISOString() : null,
});

// Public queries return plain objects without userId; status, review and submitter
// fields are only filled in for the report's owner or an admin.
export const SigningReportType = new GraphQLObjectType({
    name: "SigningReportType",
    fields: () => ({
        id:              { type: GraphQLNonNull(GraphQLID), resolve: (parent) => String(parent._id ?? parent.id) },
        artistName:      { type: GraphQLNonNull(GraphQLString) },
        signedOn:        isoDate('signedOn'),
        method:          { type: GraphQLNonNull(GraphQLString) },
        pricePerSig:     { type: GraphQLNonNull(GraphQLFloat) },
        priceSingleColor: { type: GraphQLFloat },
        priceShadow:     { type: GraphQLFloat },
        priceFancy:      { type: GraphQLFloat },
        freeCount:       { type: GraphQLInt },
        perPersonLimit:  { type: GraphQLInt },
        extras:          { type: GraphQLList(SigningReportExtraType) },
        turnaroundWeeks: { type: GraphQLInt },
        eventId:         { type: GraphQLID },
        serviceName:     { type: GraphQLString },
        note:            { type: GraphQLString },
        status:          { type: GraphQLString },
        rejectionReason: { type: GraphQLString },
        createdAt:       isoDate('createdAt'),
        submitterUsername:      { type: GraphQLString },
        submitterApprovedCount: { type: GraphQLInt },
        artistMedianPrice:      { type: GraphQLFloat },
    }),
});

export const SigningMethodStatType = new GraphQLObjectType({
    name: "SigningMethodStatType",
    fields: () => ({
        method:      { type: GraphQLNonNull(GraphQLString) },
        count:       { type: GraphQLNonNull(GraphQLInt) },
        medianPrice: { type: GraphQLFloat },
    }),
});

export const SigningReportSummaryType = new GraphQLObjectType({
    name: "SigningReportSummaryType",
    fields: () => ({
        count:          { type: GraphQLNonNull(GraphQLInt) },
        medianPrice:    { type: GraphQLFloat },
        minPrice:       { type: GraphQLFloat },
        maxPrice:       { type: GraphQLFloat },
        latestSignedOn: { type: GraphQLString },
        byMethod:       { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(SigningMethodStatType))) },
    }),
});

export const ArtistEditChangeType = new GraphQLObjectType({
    name: "ArtistEditChangeType",
    fields: () => ({
        field:  { type: GraphQLNonNull(GraphQLString) },
        before: { type: GraphQLString },
        after:  { type: GraphQLString },
    }),
});

export const ArtistEditLogType = new GraphQLObjectType({
    name: "ArtistEditLogType",
    fields: () => ({
        id:        { type: GraphQLNonNull(GraphQLID), resolve: (parent) => String(parent._id ?? parent.id) },
        byAdmin:   { type: GraphQLBoolean },
        changes:   { type: GraphQLList(ArtistEditChangeType) },
        createdAt: isoDate('createdAt'),
    }),
});
