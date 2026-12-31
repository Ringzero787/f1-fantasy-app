// F-215/F-217: a whole lineup save against the real Firestore emulator: one write, a swap at the
// held constructor's own price, a retry applied once, and every late save refused with its reason.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f217-lineup';
if (!EMU) {
  test('applyLineupSecure on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const fft = require('firebase-functions-test')({ projectId: PROJECT });
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { applyLineupSecure } = require('../../lib/teams/teamOperations.js');
const { playerCall } = require('../../lib/playerCall.js');
const db = admin.firestore();
const save = (data, uid = 'u1') => applyLineupSecure.run({ teamId: 't1', ...data }, { auth: { uid, token: {} } });
const team = async () => (await db.doc('fantasyTeams/t1').get()).data();
const refused = (p, reason) => assert.rejects(p, (e) => { assert.equal(e.code, 'failed-precondition', e.message); assert.equal(e.details?.reason, reason); return true; });
const ID = 'save-0001';

test.beforeEach(async () => {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  for (const [id, price] of [['nor', 300], ['pia', 280]]) await db.doc(`drivers/${id}`).set({ id, name: id, shortName: id, constructorId: 'mcl', price, isActive: true });
  for (const [id, price] of [['mcl', 200], ['fer', 180]]) await db.doc(`constructors/${id}`).set({ id, name: id, price, isActive: true });
  await db.doc('fantasyTeams/t1').set({ userId: 'u1', name: 'T', leagueId: null, budget: 1000, totalSpent: 0, totalPoints: 0, lockedPoints: 0, drivers: [], constructor: null, isLocked: false });
});
test.after(() => fft.cleanup());

test('a save without the new fields works as before', async () => {
  await save({ buyDrivers: [{ id: 'nor' }], buyConstructor: { id: 'mcl' } });
  const t = await team();
  assert.equal(t.budget, 500);
  assert.equal('lastSaveId' in t, false);
});

test('a swap refunds the held constructor at its market price', async () => {
  await save({ buyConstructor: { id: 'mcl' } });
  await db.doc('constructors/mcl').update({ price: 210 });
  const r = await save({ buyConstructor: { id: 'fer' } });
  assert.deepEqual(r.sales.map((s) => [s.id, s.saleReturn]), [['mcl', 210]]);
  assert.equal((await team()).budget, 1000 - 200 + 210 - 180);
  await save({ sellConstructor: true });
  assert.equal((await team()).constructor, null);
});

test('the same save sent twice is applied once, even after the lock; not for anyone else', async () => {
  const body = { buyDrivers: [{ id: 'nor' }], saveId: ID, expect: { roster: [], prices: { nor: 300 }, before: Date.now() + 60e3 } };
  await save(body);
  await db.doc('fantasyTeams/t1').update({ isLocked: true });
  const again = await save({ ...body, expect: { ...body.expect, before: 1 } });
  assert.equal(again.team.drivers.length, 1);
  assert.equal(again.newBudget, 700);
  assert.equal((await team()).budget, 700);
  await assert.rejects(save(body, 'u2'), (e) => e.code === 'permission-denied');
  await assert.rejects(save({ ...body, saveId: 'save-0002' }), (e) => /locked/i.test(e.message));
});

test('late, changed elsewhere, or repriced: refused with the reason and nothing written', async () => {
  const buy = { buyDrivers: [{ id: 'nor' }], saveId: ID };
  await refused(save({ ...buy, expect: { before: Date.now() - 1 } }), 'deadline');
  await refused(save({ ...buy, expect: { roster: ['pia'] } }), 'roster');
  await refused(save({ ...buy, expect: { prices: { nor: 290 } } }), 'prices');
  const t = await team();
  assert.equal(t.budget, 1000);
  assert.equal(t.drivers.length, 0);
  assert.equal('lastSaveId' in t, false);
});

test('through the shared function: the same save, the same refusal, the same owner check (F-218)', async () => {
  const via = (data, uid = 'u1') => playerCall.run({ data: { action: 'applyLineupSecure', data: { teamId: 't1', ...data } }, auth: { uid, token: {} }, rawRequest: {} });
  await via({ buyDrivers: [{ id: 'nor' }] });
  assert.equal((await team()).budget, 700);
  await refused(via({ buyDrivers: [{ id: 'pia' }], expect: { prices: { pia: 1 } } }), 'prices');
  await assert.rejects(via({ sellDrivers: ['nor'] }, 'u2'), (e) => e.code === 'permission-denied');
  assert.equal((await team()).drivers.length, 1);
});
