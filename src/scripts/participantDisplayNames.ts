import 'dotenv/config';
import mongoose, { Types } from 'mongoose';
import GroupOrderParticipant from '../models/GroupOrderParticipant';
import User from '../models/User';

// One-off: group order participants who joined before real names were dropped still have
// their account name saved as displayName, which organizers see. This replaces it with
// their username, or their Discord name if they have no username. Guests (no account) keep
// the name their organizer typed. Anyone with neither a username nor a Discord name is left
// as is and counted, so you can decide what to do with them.
//
// Dry run (changes nothing):   npm run participant-names
// Write the changes:           npm run participant-names -- --apply
// Uses MONGODB_URI from .env: check the host it prints before using --apply.

export interface Rename {
    participantId: string;
    from: string;
    to: string;
}

export interface RenamePlan {
    renames: Rename[];
    alreadyRight: number;
    noReplacement: string[];   // participant ids with neither a username nor a Discord name
}

export async function planParticipantRenames(): Promise<RenamePlan> {
    const participants = await GroupOrderParticipant.find({ userId: { $ne: null } })
        .select('userId displayName discordName')
        .lean<{ _id: Types.ObjectId; userId: Types.ObjectId; displayName: string; discordName?: string }[]>();
    const users = await User.find({ _id: { $in: [...new Set(participants.map((p) => String(p.userId)))] } })
        .select('username discordName')
        .lean<{ _id: Types.ObjectId; username?: string; discordName?: string }[]>();
    const byId = new Map(users.map((u) => [String(u._id), u]));

    const plan: RenamePlan = { renames: [], alreadyRight: 0, noReplacement: [] };
    for (const p of participants) {
        const user = byId.get(String(p.userId));
        const to = (user?.username || p.discordName || user?.discordName || '').trim();
        if (!to) plan.noReplacement.push(String(p._id));
        else if (to === p.displayName) plan.alreadyRight++;
        else plan.renames.push({ participantId: String(p._id), from: p.displayName, to });
    }
    return plan;
}

/** Writes the renames. Each only applies if the name is still what was read. Returns how many changed. */
export async function applyParticipantRenames(renames: Rename[]): Promise<number> {
    let changed = 0;
    for (const r of renames) {
        const result = await GroupOrderParticipant.updateOne({ _id: r.participantId, displayName: r.from }, { $set: { displayName: r.to } });
        changed += result.modifiedCount;
    }
    return changed;
}

async function main() {
    const uri = process.env.MONGODB_URI;
    if (!uri) throw new Error('MONGODB_URI is not set.');
    const apply = process.argv.includes('--apply');
    await mongoose.connect(uri);
    console.log(`Connected to ${mongoose.connection.host}/${mongoose.connection.name}${apply ? '' : ' (dry run: nothing will change)'}`);

    const plan = await planParticipantRenames();
    // Only ids and new names are printed, never the old (real) names.
    for (const r of plan.renames) console.log(`  ${r.participantId} -> ${r.to}`);
    console.log(`${plan.renames.length} to rename, ${plan.alreadyRight} already use their username or Discord name.`);
    if (plan.noReplacement.length) {
        console.log(`${plan.noReplacement.length} have no username or Discord name and were left as is: ${plan.noReplacement.join(', ')}`);
    }

    if (apply) console.log(`Renamed ${await applyParticipantRenames(plan.renames)}.`);
    else if (plan.renames.length) console.log('Run again with --apply to make these changes.');
    await mongoose.disconnect();
}

if (require.main === module) {
    main().catch(async (err) => {
        console.error(err);
        await mongoose.disconnect();
        process.exit(1);
    });
}
