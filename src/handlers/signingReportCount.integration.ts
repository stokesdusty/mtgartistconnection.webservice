import SigningReport, { SIGNING_METHODS } from '../models/SigningReport';
import { run, users, useTestDatabase } from './groupOrderTestHarness';

// The admin menu's count of signing price reports waiting for review.

useTestDatabase();

const COUNT = `{ pendingSigningReportCount }`;
const report = (status: string) => SigningReport.create({
    artistName: 'Mark Tedin', userId: users.alice, signedOn: new Date('2026-06-01'), method: SIGNING_METHODS[0], pricePerSig: 5, status,
});

afterEach(() => SigningReport.deleteMany({}));

it('counts pending reports only, for admins', async () => {
    await Promise.all([report('pending'), report('pending'), report('approved'), report('rejected')]);
    expect((await run(COUNT, {}, users.organizer, 'admin')).pendingSigningReportCount).toBe(2);
});

it('is admin only', async () => {
    await expect(run(COUNT, {}, users.alice)).rejects.toThrow();
    await expect(run(COUNT)).rejects.toThrow();
});
