import { GraphQLBoolean, GraphQLFieldConfigMap, GraphQLID, GraphQLNonNull, GraphQLString } from "graphql";
import { isValidObjectId, Types } from "mongoose";
import SigningEvent from "../models/SigningEvent";
import User from "../models/User";
import { requireAuth } from "../middleware/auth";
import { UserType } from "../schema/schema";
import { EventAttendeesType } from "../schema/socialSchema";
import { cleanUsername, usernameChangeableAt, usernameChangeCutoff, usernameCooldownMessage } from "../services/usernames";
import { eventHasEnded } from "../services/eventDates";
import { isDuplicateKey } from "./groupOrderAccess";
import { publicPhotoCountsByOwner } from "./collections";
import { recordActivity } from "../services/activityLog";

// Usernames and "who else is going" (SOCIAL_FEATURES.md, Part 1). Names are only ever
// shown to signed-in people going to the same event, and only for attendees sharing them
// for that event: on when an event is marked going, unless turned off in Settings or
// hidden for that event.

async function loadEventEnd(eventId: string): Promise<string> {
    const event = isValidObjectId(eventId)
        ? await SigningEvent.findById(eventId).select('endDate').lean<{ endDate: string }>()
        : null;
    if (!event) throw new Error("Event not found");
    return event.endDate;
}

export const socialQueries: GraphQLFieldConfigMap<any, any> = {
    // Who is going to an event, for people who are going themselves. After the event
    // is over only the count is returned.
    eventAttendees: {
        type: EventAttendeesType,
        args: { eventId: { type: GraphQLNonNull(GraphQLID) } },
        async resolve(_parent, { eventId }: { eventId: string }, context) {
            requireAuth(context.isAuthenticated);
            const endDate = await loadEventEnd(eventId);
            if (!(await User.exists({ _id: context.userId, attendingEvents: eventId }))) {
                throw new Error("Mark yourself as going to see who else is going.");
            }

            const total = await User.countDocuments({ attendingEvents: eventId });
            if (eventHasEnded(endDate)) return { total, sharedCount: 0, attendees: [] };

            // Both lists, so a stale sharedEvents entry can never list someone who isn't going.
            const sharing = await User.find(
                { attendingEvents: eventId, sharedEvents: eventId, username: { $type: 'string' } },
                { username: 1, collectionPublic: 1 },
            )
                .sort({ username: 1 })
                .lean<{ _id: Types.ObjectId; username: string; collectionPublic?: boolean }[]>();
            // One grouped query for everyone with a public collection; null for everyone else.
            const counts = await publicPhotoCountsByOwner(sharing.filter((u) => u.collectionPublic).map((u) => u._id));
            const attendees = sharing.map((u) => ({
                username: u.username,
                isMe: String(u._id) === String(context.userId),
                publicPhotoCount: u.collectionPublic ? counts.get(String(u._id)) ?? 0 : null,
            }));
            return { total, sharedCount: attendees.length, attendees };
        },
    },
};

export const socialMutations: GraphQLFieldConfigMap<any, any> = {
    // Pick or change your username. Uniqueness is left to the index, which also
    // settles two people racing for the same name. Picking a first username is free;
    // each change after that starts a 30-day wait.
    setUsername: {
        type: UserType,
        args: { username: { type: GraphQLNonNull(GraphQLString) } },
        async resolve(_parent, { username: raw }: { username: string }, context) {
            requireAuth(context.isAuthenticated);
            const username = cleanUsername(raw);
            const current = await User.findById(context.userId).select('username usernameChangedAt').lean();
            if (!current) throw new Error("User not found");
            if (current.username === username) return await User.findById(context.userId);

            const waitUntil = current.username ? usernameChangeableAt(current.usernameChangedAt) : null;
            if (waitUntil) throw new Error(usernameCooldownMessage(waitUntil));

            // Only matches the state checked above, so two changes at once can't both
            // get through the 30-day limit.
            const filter = current.username
                ? {
                    _id: context.userId,
                    username: current.username,
                    $or: [{ usernameChangedAt: { $exists: false } }, { usernameChangedAt: { $lte: usernameChangeCutoff() } }],
                }
                : { _id: context.userId, username: { $exists: false } };
            const update = current.username
                ? { $set: { username, usernameChangedAt: new Date() } }
                : { $set: { username } };
            try {
                const user = await User.findOneAndUpdate(filter, update, { new: true });
                if (!user) throw new Error("Your username was just changed. Reload and try again.");
                await recordActivity('username_chosen', current.username ? 'changed' : 'first');
                // A first username: the events they already marked going start showing it,
                // as they would have if they'd had one then (unless sharing is turned off).
                if (!current.username && user.shareNameWhenGoing !== false && user.attendingEvents?.length) {
                    return await User.findByIdAndUpdate(
                        context.userId,
                        { $addToSet: { sharedEvents: { $each: user.attendingEvents } } },
                        { new: true },
                    );
                }
                return user;
            } catch (err) {
                if (isDuplicateKey(err)) throw new Error("That username is taken.");
                throw err;
            }
        },
    },
    // The Settings switch: show your username to the other people going to your events.
    // Turning it on shows it for every event you're going to and each one you mark from
    // now on; off hides it everywhere and stops new ones. Single events can still differ.
    setShareNameWhenGoing: {
        type: UserType,
        args: { share: { type: GraphQLNonNull(GraphQLBoolean) } },
        async resolve(_parent, { share }: { share: boolean }, context) {
            requireAuth(context.isAuthenticated);
            const before = await User.findById(context.userId).select('shareNameWhenGoing username').lean();
            if (!before) throw new Error("User not found");
            // Copies attendingEvents in the same update, so it can't miss an event marked meanwhile.
            await User.updateOne({ _id: context.userId }, share
                ? [{ $set: { shareNameWhenGoing: true, sharedEvents: before.username ? '$attendingEvents' : [] } }]
                : { $set: { shareNameWhenGoing: false, sharedEvents: [] } });
            if ((before.shareNameWhenGoing !== false) !== share) await recordActivity('name_sharing_setting', share ? 'on' : 'off');
            return User.findById(context.userId);
        },
    },
    // Show (or hide) your username to the other people going to an event. Sharing
    // needs a username and an event you're going to that hasn't ended; hiding always works.
    setEventNameSharing: {
        type: UserType,
        args: {
            eventId: { type: GraphQLNonNull(GraphQLID) },
            sharing: { type: GraphQLNonNull(GraphQLBoolean) },
        },
        async resolve(_parent, { eventId, sharing }: { eventId: string; sharing: boolean }, context) {
            requireAuth(context.isAuthenticated);

            if (!sharing) {
                const user = await User.findByIdAndUpdate(context.userId, { $pull: { sharedEvents: eventId } }, { new: true });
                if (!user) throw new Error("User not found");
                return user;
            }

            if (eventHasEnded(await loadEventEnd(eventId))) throw new Error("This event has ended.");
            // One update that only matches while the user has a username and is going,
            // so unmarking the event at the same moment can't leave them sharing.
            const before = await User.findOneAndUpdate(
                { _id: context.userId, attendingEvents: eventId, username: { $type: 'string' } },
                { $addToSet: { sharedEvents: eventId } },
            ).select('sharedEvents').lean();
            if (before) {
                // Counted only when it changes, not on a repeat of the same choice.
                if (!(before.sharedEvents ?? []).some((id) => String(id) === String(eventId))) {
                    await recordActivity('attendee_name_shared');
                }
                return User.findById(context.userId);
            }

            const current = await User.findById(context.userId).select('username attendingEvents').lean();
            if (!current) throw new Error("User not found");
            if (!current.username) throw new Error("Choose a username before sharing your name.");
            throw new Error("Mark yourself as going to this event first.");
        },
    },
};
