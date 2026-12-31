import { GraphQLBoolean, GraphQLFieldConfigMap, GraphQLID, GraphQLInt, GraphQLList, GraphQLNonNull, GraphQLObjectType, GraphQLString } from "graphql";
import { Types } from "mongoose";
import Notification from "../models/Notification";
import User from "../models/User";
import { requireAuth } from "../middleware/auth";
import { isoDate } from "../schema/schema";
import { recordActivity } from "../services/activityLog";
import { describeNotifications, markRead, NOTIFICATIONS_PAGE_SIZE, StoredNotification, unreadCount } from "../services/notifications";

// Your notifications: likes and comments on your public collection and its photos. Only ever
// your own; other people's usernames are all they show of anyone.


const NotificationType = new GraphQLObjectType({
    name: "NotificationType",
    fields: () => ({
        id:          { type: GraphQLNonNull(GraphQLID) },
        // collection_like or collection_comment
        type:        { type: GraphQLNonNull(GraphQLString) },
        // Null when it's about the collection itself.
        photoId:     { type: GraphQLID },
        // The photo's card, or null.
        cardName:    { type: GraphQLString },
        // The most recent people, newest first, by username.
        actors:      { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(GraphQLString))) },
        // Everyone, including the ones not named.
        actorCount:  { type: GraphQLNonNull(GraphQLInt) },
        read:        { type: GraphQLNonNull(GraphQLBoolean) },
        // The latest activity.
        updatedAt:   isoDate('updatedAt'),
    }),
});

const NotificationListType = new GraphQLObjectType({
    name: "NotificationListType",
    fields: () => ({
        notifications: { type: GraphQLNonNull(GraphQLList(GraphQLNonNull(NotificationType))) },
        hasMore:       { type: GraphQLNonNull(GraphQLBoolean) },
        unreadCount:   { type: GraphQLNonNull(GraphQLInt) },
        // Your username, for links to your page; null if you have none.
        username:      { type: GraphQLString },
    }),
});

export const notificationQueries: GraphQLFieldConfigMap<any, any> = {
    myNotifications: {
        type: GraphQLNonNull(NotificationListType),
        args: { offset: { type: GraphQLInt } },
        async resolve(_parent, { offset }: { offset?: number | null }, context) {
            requireAuth(context.isAuthenticated);
            const userId = new Types.ObjectId(String(context.userId));
            const skip = Math.min(Math.max(Math.trunc(offset ?? 0), 0), 10_000);
            const [page, unread, me] = await Promise.all([
                Notification.find({ userId, actorIds: { $ne: [] } })
                    .sort({ updatedAt: -1, _id: -1 })
                    .skip(skip)
                    .limit(NOTIFICATIONS_PAGE_SIZE + 1)
                    .lean<StoredNotification[]>(),
                unreadCount(userId),
                User.findById(userId).select('username').lean(),
            ]);
            return {
                notifications: await describeNotifications(page.slice(0, NOTIFICATIONS_PAGE_SIZE)),
                hasMore: page.length > NOTIFICATIONS_PAGE_SIZE,
                unreadCount: unread,
                username: me?.username ?? null,
            };
        },
    },

    // For the bell in the header. 0 signed out.
    unreadNotificationCount: {
        type: GraphQLNonNull(GraphQLInt),
        async resolve(_parent, _args, context) {
            if (!context.isAuthenticated || !context.userId) return 0;
            return unreadCount(String(context.userId));
        },
    },
};

export const notificationMutations: GraphQLFieldConfigMap<any, any> = {
    // Leave out ids for all of them. Returns how many are still unread.
    markNotificationsRead: {
        type: GraphQLNonNull(GraphQLInt),
        args: { ids: { type: GraphQLList(GraphQLNonNull(GraphQLID)) } },
        async resolve(_parent, { ids }: { ids?: string[] | null }, context) {
            requireAuth(context.isAuthenticated);
            if (await markRead(String(context.userId), ids ?? null)) await recordActivity('notifications_read');
            return unreadCount(String(context.userId));
        },
    },
};
