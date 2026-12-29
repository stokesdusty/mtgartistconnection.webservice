import { GraphQLBoolean, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";

// What other people can see about a user. Deliberately separate from UserType, which
// carries the account's name, email, Discord name and id: nothing here may expose them.

export const EventAttendeeType = new GraphQLObjectType({
    name: "EventAttendeeType",
    fields: () => ({
        username: { type: GraphQLNonNull(GraphQLString) },
        isMe: { type: GraphQLNonNull(GraphQLBoolean) },
        // Their approved photos, or null unless their collection is public.
        publicPhotoCount: { type: GraphQLInt },
    }),
});

export const EventAttendeesType = new GraphQLObjectType({
    name: "EventAttendeesType",
    fields: () => ({
        // Everyone marked "I'm going", sharing or not.
        total: { type: GraphQLNonNull(GraphQLInt) },
        // How many of them are listed below.
        sharedCount: { type: GraphQLNonNull(GraphQLInt) },
        attendees: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(EventAttendeeType))) },
    }),
});
