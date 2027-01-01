// F-223: joining a league is one transaction: the member row and the team's league, or neither.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f223-join';
if (!EMU) {
  test('joinLeagueSecure on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const fft = require('firebase-functions-test')({ projectId: PROJECT });
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { joinLeagueSecure } = require('../../lib/leagues/joinLeague.js');
const db = admin.firestore();
const join = (uid, data = {}) => joinLeagueSecure.run({ code: 'ABC12345', displayName: uid, ...data }, { auth: { uid, token: {} } });
const get = async (p) => (await db.doc(p).get()).data();
const memberIds = async () => (await db.collection('leagues/L1/members').get()).docs.map((d) => d.id).sort();
const refused = (p, code, message) => assert.rejects(p, (e) => { assert.deepEqual([e.code, e.message], [code, message]); return true; });
const lineup = { drivers: [{ driverId: 'd1', pointsScored: 7 }], budget: 420, totalPoints: 33, isLocked: true };
const team = (id, userId, leagueId = null) => db.doc(`fantasyTeams/${id}`).set({ userId, leagueId, name: id, ...lineup });
const league = (extra = {}) => db.doc('leagues/L1').set({ name: 'Paddock Pals', ownerId: 'owner', inviteCode: 'ABC12345', maxMembers: 3, memberCount: 1, settings: {}, ...extra });
const longAgo = admin.firestore.Timestamp.fromMillis(Date.now() - 86400e3);

test.beforeEach(async () => {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  await league();
  await db.doc('leagues/L1/members/owner').set({ userId: 'owner', role: 'owner', totalPoints: 90 });
});
test.after(() => fft.cleanup());

test('joins and brings the team, whose lineup, points and lock stay as they were', async () => {
  await team('T', 'ann');
  assert.deepEqual(await join('ann', { code: ' abc12345 ', teamId: 'T' }), { leagueId: 'L1', status: 'approved', teamLinked: true });
  const { joinedAt, ...row } = await get('leagues/L1/members/ann');
  assert.ok(joinedAt);
  assert.deepEqual(row, { leagueId: 'L1', userId: 'ann', displayName: '', role: 'member', status: 'approved', totalPoints: 0, rank: 2 });
  const { updatedAt, ...t } = await get('fantasyTeams/T');
  assert.ok(updatedAt);
  assert.deepEqual(t, { userId: 'ann', leagueId: 'L1', name: 'T', ...lineup });
});

test('approval on, or a charter running: the player waits, the team is linked as before', async () => {
  await league({ settings: { requireApproval: true } });
  await team('T', 'ann');
  assert.deepEqual(await join('ann', { teamId: 'T' }), { leagueId: 'L1', status: 'pending', teamLinked: true });
  assert.deepEqual([(await get('leagues/L1/members/ann')).status, (await get('leagues/L1/members/ann')).rank], ['pending', 0]);
  await league({ charter: { expiresAt: Date.now() + 1e7 } });
  assert.equal((await join('ben')).status, 'pending');
});

test('asking again after a lost answer gives the same answer and changes nothing, with a team or without', async () => {
  await team('T', 'ann');
  const first = await join('ann', { teamId: 'T' });
  await db.doc('leagues/L1/members/ann').update({ totalPoints: 12 });
  assert.deepEqual(await join('ann', { teamId: 'T' }), first);
  assert.equal((await get('leagues/L1/members/ann')).totalPoints, 12);
  await join('ben'); await join('ben');
  assert.deepEqual(await memberIds(), ['ann', 'ben', 'owner']);
});

test('a member an older app left without a team gets the team; a long-standing member is told so', async () => {
  await team('T', 'ann');
  await db.doc('leagues/L1/members/ann').set({ userId: 'ann', status: 'approved', joinedAt: longAgo });
  assert.equal((await join('ann', { teamId: 'T' })).teamLinked, true);
  assert.equal((await get('fantasyTeams/T')).leagueId, 'L1');
  await refused(join('ann'), 'already-exists', 'Already a member of this league');
  await team('T2', 'ann', 'OTHER');
  await refused(join('ann', { teamId: 'T2' }), 'already-exists', 'Already a member of this league');
  assert.equal((await get('fantasyTeams/T2')).leagueId, 'OTHER');
});

test('a full league, a wrong code and somebody else\'s team are refused and leave nothing behind', async () => {
  await team('T', 'ann'); await team('B', 'ben');
  await refused(join('ann', { code: 'NOPE0000', teamId: 'T' }), 'not-found', 'Invalid invite code');
  await refused(join('ann', { teamId: 'B' }), 'not-found', 'Team not found');
  await league({ maxMembers: 1 });
  await refused(join('ann', { teamId: 'T' }), 'failed-precondition', 'League is full');
  assert.deepEqual(await memberIds(), ['owner']);
  assert.deepEqual([(await get('fantasyTeams/T')).leagueId, (await get('fantasyTeams/B')).leagueId], [null, null]);
  await assert.rejects(joinLeagueSecure.run({ code: 'ABC12345' }, {}), { code: 'unauthenticated' });
});

test('a charter covers 22 even when the league was made bigger; people waiting do not take a place', async () => {
  await league({ maxMembers: 50, chartered: true, charter: { expiresAt: Date.now() + 1e7 } });
  await Promise.all(Array.from({ length: 20 }, (_, i) => db.doc(`leagues/L1/members/m${i}`).set({ userId: `m${i}`, status: 'approved' })));
  await db.doc('leagues/L1/members/w').set({ userId: 'w', status: 'pending' });
  assert.equal((await join('ann')).status, 'pending');
  await db.doc('leagues/L1/members/m20').set({ userId: 'm20', status: 'approved' });
  await refused(join('ben'), 'failed-precondition', 'League is full');
});

test('the last place goes to one of two players asking at once', async () => {
  await league({ maxMembers: 2 });
  await team('A', 'ann'); await team('B', 'ben');
  const got = await Promise.allSettled([join('ann', { teamId: 'A' }), join('ben', { teamId: 'B' })]);
  assert.deepEqual(got.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(got.find((r) => r.status === 'rejected').reason.message, 'League is full');
  assert.equal((await memberIds()).length, 2);
  assert.equal([await get('fantasyTeams/A'), await get('fantasyTeams/B')].filter((t) => t.leagueId === 'L1').length, 1);
});

test('a second team of the player already in that league keeps its place', async () => {
  await team('T', 'ann'); await team('T2', 'ann', 'L1');
  assert.equal((await join('ann', { teamId: 'T' })).teamLinked, false);
  assert.equal((await get('fantasyTeams/T')).leagueId, null);
});

test('a team in a league its player is still in is not moved, waiting there or approved', async () => {
  await league({ settings: { requireApproval: true } });
  await db.doc('leagues/LA').set({ name: 'Apex Club', ownerId: 'zed' });
  await team('T', 'ann', 'LA');
  for (const status of ['approved', 'pending']) {
    await db.doc('leagues/LA/members/ann').set({ userId: 'ann', status });
    await refused(join('ann', { teamId: 'T' }), 'failed-precondition', 'Your team is in another league. Leave that league first.');
  }
  assert.equal((await get('fantasyTeams/T')).leagueId, 'LA');
  assert.deepEqual(await memberIds(), ['owner']);
});

test('a league id left over from a removal, a deleted league or a bad write does not hold the team', async () => {
  await league({ maxMembers: 10 });
  await db.doc('leagues/LA').set({ name: 'Apex Club' });                 // ann was removed from it
  await db.doc('leagues/GONE/members/ben').set({ userId: 'ben' });       // the league itself is deleted
  for (const [uid, from] of [['ann', 'LA'], ['ben', 'GONE'], ['cat', 'a/b'], ['dan', '__x__']]) {
    await team(`T-${uid}`, uid, from);
    assert.equal((await join(uid, { teamId: `T-${uid}` })).teamLinked, true, from);
    assert.equal((await get(`fantasyTeams/T-${uid}`)).leagueId, 'L1');
  }
});

test('a member with one team in the league is told so when asking with another, or with none, even just after joining', async () => {
  await team('T', 'ann'); await team('T2', 'ann');
  const first = await join('ann', { teamId: 'T' });
  await refused(join('ann', { teamId: 'T2' }), 'already-exists', 'Already a member of this league');
  await refused(join('ann'), 'already-exists', 'Already a member of this league');
  assert.equal((await get('fantasyTeams/T2')).leagueId, null);
  assert.deepEqual(await join('ann', { teamId: 'T' }), first); // the lost-answer repeat still works
});
