import { Types } from 'mongoose';
import GroupOrderParticipant from '../models/GroupOrderParticipant';
import User from '../models/User';
import { useTestDatabase } from '../handlers/groupOrderTestHarness';
import { applyParticipantRenames, planParticipantRenames } from './participantDisplayNames';

// The one-off that replaces real names saved on group order participants. Run with
// `npm run test:integration`.

useTestDatabase();

const add = async (displayName: string, userId: Types.ObjectId | null, discordName = '') =>
    String((await GroupOrderParticipant.create({ orderId: new Types.ObjectId(), userId, displayName, discordName, status: 'approved' }))._id);

afterEach(() => GroupOrderParticipant.deleteMany({}));

it('uses the username, then the Discord name, and leaves guests and people with neither alone', async () => {
    const withUsername = await User.create({ email: 'u1@names.test', password: 'not-a-real-hash', username: 'quiet_owl', discordName: 'owl.discord' });
    const discordOnly = await User.create({ email: 'u2@names.test', password: 'not-a-real-hash', discordName: 'only.discord' });
    const neither = await User.create({ email: 'u3@names.test', password: 'not-a-real-hash' });
    const done = await User.create({ email: 'u4@names.test', password: 'not-a-real-hash', username: 'already_done' });

    const a = await add('Real Name One', withUsername._id as Types.ObjectId, 'owl.discord');
    const b = await add('Real Name Two', discordOnly._id as Types.ObjectId);           // Discord name only on the account
    const c = await add('Real Name Three', neither._id as Types.ObjectId, 'typed.at.join'); // Discord name only on the request
    const d = await add('Real Name Four', neither._id as Types.ObjectId);
    await add('already_done', done._id as Types.ObjectId);
    const guest = await add('Sam the Guest', null, 'sam.hands');

    const plan = await planParticipantRenames();
    expect(plan.renames.map(({ participantId, to }) => ({ participantId, to })).sort((x, y) => x.participantId.localeCompare(y.participantId)))
        .toEqual([{ participantId: a, to: 'quiet_owl' }, { participantId: b, to: 'only.discord' }, { participantId: c, to: 'typed.at.join' }]
            .sort((x, y) => x.participantId.localeCompare(y.participantId)));
    expect(plan.alreadyRight).toBe(1);
    expect(plan.noReplacement).toEqual([d]);

    // A name changed since the plan was made isn't overwritten.
    await GroupOrderParticipant.updateOne({ _id: c }, { $set: { displayName: 'Changed meanwhile' } });
    expect(await applyParticipantRenames(plan.renames)).toBe(2);

    const names = Object.fromEntries((await GroupOrderParticipant.find().lean()).map((p) => [String(p._id), p.displayName]));
    expect(names[a]).toBe('quiet_owl');
    expect(names[b]).toBe('only.discord');
    expect(names[c]).toBe('Changed meanwhile');
    expect(names[d]).toBe('Real Name Four');
    expect(names[guest]).toBe('Sam the Guest');

    await User.deleteMany({ email: /@names\.test$/ });
});
