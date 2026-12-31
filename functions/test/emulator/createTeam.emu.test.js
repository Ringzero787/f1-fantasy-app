// F-215: createTeamSecure answers in one call what the app used to ask in three (a second team in the
// league, the name, the create), against the real Firestore emulator: each refusal, in the old
// order and with the old words, writes nothing.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f215-create';
if (!EMU) {
  test('createTeamSecure on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const fft = require('firebase-functions-test')({ projectId: PROJECT });
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { createTeamSecure } = require('../../lib/teams/teamOperations.js');
const db = admin.firestore();
const as = (uid) => ({ auth: { uid, token: {} } });
const create = (uid, name, leagueId = null) => createTeamSecure.run({ name, leagueId }, as(uid));
const teams = async () => (await db.collection('fantasyTeams').get()).docs.map((d) => d.data());
const refused = (p, code, re) => assert.rejects(p, (e) => { assert.equal(e.code, code, e.message); assert.match(e.message, re); return true; });

test.beforeEach(async () => {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  await db.doc('leagues/L1').set({ name: 'L1', ownerId: 'owner' });
  await db.doc('leagues/L1/members/u1').set({ userId: 'u1', status: 'approved' });
});
test.after(() => fft.cleanup());

test('creates the team, unlocked, with its name cleaned', async () => {
  const made = await create('u1', '  Apex   Predators ', 'L1');
  const saved = (await db.doc(`fantasyTeams/${made.teamId}`).get()).data();
  assert.equal(saved.name, 'Apex Predators');
  assert.equal(made.name, 'Apex Predators');
  assert.equal(saved.leagueId, 'L1');
  assert.equal(saved.isLocked, false);
  assert.equal(saved.budget, 1000);
});

test('a name another team holds is refused with the words the app used to show', async () => {
  await create('u2', 'Apex');
  await refused(create('u1', 'Apex'), 'already-exists', /^A team with this name already exists$/);
  assert.equal((await teams()).length, 1);
});

test('a second team in one league, a third team and a league the caller is not in are refused', async () => {
  await create('u1', 'One', 'L1');
  await refused(create('u1', 'Two', 'L1'), 'already-exists', /already have a team in this league/);
  await refused(create('u9', 'Nine', 'L1'), 'permission-denied', /Join that league/);
  await create('u1', 'Two');
  await refused(create('u1', 'Three'), 'failed-precondition', /Maximum 2 teams/);
  assert.equal((await teams()).length, 2);
});

test('names outside 2 to 30 characters are refused', async () => {
  for (const bad of ['A', '   ', 'x'.repeat(31), 7, undefined]) await refused(create('u1', bad), 'invalid-argument', /2–30 characters/);
  assert.equal((await teams()).length, 0);
});

test('a team made inside the lock window is locked', async () => {
  const T = (ms) => admin.firestore.Timestamp.fromMillis(Date.now() + ms);
  await db.doc('races/r1').set({ name: 'R1', status: 'upcoming', seasonId: '2027', round: 1, hasSprint: false, schedule: { qualifying: T(30 * 60e3), race: T(24 * 3600e3) } });
  assert.equal((await create('u1', 'Late')).isLocked, true);
});

test('the warm-up needs a sign-in and writes nothing', async () => {
  assert.deepEqual(await createTeamSecure.run({ warmup: true }, as('u1')), { ok: true, warmup: true });
  await refused(createTeamSecure.run({ warmup: true }, {}), 'unauthenticated', /authenticated/);
  assert.equal((await teams()).length, 0);
});
