// F-218: the shared function runs the named callable's own handler, as the caller, and adds nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: 'demo-f218' });
const { playerCall, PLAYER_ACTIONS } = require('../lib/playerCall.js');
const teams = require('../lib/teams/teamOperations.js');
const { HttpsError } = require('firebase-functions/v2/https');

const auth = { uid: 'u1', token: {} };
const call = (data, who = auth) => playerCall.run({ data, auth: who, app: undefined, rawRequest: {} });

test('one instance serves many calls, with a ceiling and no standing charge', () => {
  const e = playerCall.__endpoint;
  assert.equal(e.platform, 'gcfv2');
  assert.deepEqual([e.minInstances, e.maxInstances, e.concurrency, e.cpu, e.availableMemoryMb], [0, 10, 80, 1, 512]);
});

test('every action the app sends is served, and only those', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'services', f), 'utf8');
  const sent = [...(src('team.service.ts') + src('moonshot.service.ts') + src('auth.service.ts') + src('league.service.ts')).matchAll(/= playerCallable(?:<[^\n]*>)?\('(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual([...PLAYER_ACTIONS].sort(), sent.sort());
});

test('signed out, unknown and malformed requests are refused', async () => {
  await assert.rejects(call({ action: 'applyLineupSecure' }, null), (e) => e.code === 'unauthenticated');
  for (const d of [undefined, null, {}, { action: 7 }, { action: 'constructor' }, { action: '__proto__' }, { action: 'repairTeamScoring' }, { action: 'approveRaceResults' }]) {
    await assert.rejects(call(d), (e) => e.code === 'unimplemented', JSON.stringify(d));
  }
});

test('the handler gets the data and the caller; its answer and its refusal come back untouched', async (t) => {
  const seen = [];
  t.mock.method(teams.applyLineupSecure, 'run', async (data, ctx) => { seen.push([data, ctx.auth.uid]); return { success: true }; });
  assert.deepEqual(await call({ action: 'applyLineupSecure', data: { teamId: 't1' } }), { success: true });
  assert.deepEqual(seen, [[{ teamId: 't1' }, 'u1']]);
  t.mock.method(teams.quoteSaleSecure, 'run', async () => { throw new (require('firebase-functions').https.HttpsError)('failed-precondition', 'moved', { reason: 'prices' }); });
  await assert.rejects(call({ action: 'quoteSaleSecure' }), (e) => {
    assert.ok(e instanceof HttpsError, 'the second-generation wrapper would answer "internal" for any other class');
    assert.deepEqual([e.code, e.message, e.details], ['failed-precondition', 'moved', { reason: 'prices' }]);
    return true;
  });
});
