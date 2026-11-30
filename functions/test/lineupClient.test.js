// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-183: applyLineupSecure's warm-up call and the client version tag on a save.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isWarmup, clientTag } = require('../lib/teams/lineupClient.js');

test('only the literal warmup: true is a warm-up', () => {
  assert.equal(isWarmup({ warmup: true }), true);
  for (const d of [undefined, null, {}, { warmup: 'true' }, { warmup: 1 }, { teamId: 't1', sellDrivers: ['ver'] }, 'warmup']) {
    assert.equal(isWarmup(d), false, JSON.stringify(d));
  }
});

test('the warm-up returns after the auth check and before any read, parse or log', () => {
  const ops = fs.readFileSync(path.join(__dirname, '..', 'src', 'teams', 'teamOperations.ts'), 'utf8');
  const start = ops.indexOf('export const applyLineupSecure');
  const body = ops.slice(start, ops.indexOf('\n});', start));
  const warm = body.indexOf('if (isWarmup(data)) return { ok: true, warmup: true };');
  assert.ok(warm > 0, 'warm-up branch present');
  assert.ok(body.indexOf('context.auth') < warm, 'auth check first');
  for (const later of ['parsePlan(', 'await ', 'getSeasonClock(', 'liveLockState(', 'applyLineupTx(', 'logger']) {
    assert.ok(body.indexOf(later) > warm, `${later} comes after the warm-up return`);
  }
});

test('the client tag keeps a short version and platform and drops anything else', () => {
  assert.deepEqual(clientTag({ client: { version: '2.10.1', platform: 'ios' } }), { version: '2.10.1', platform: 'ios' });
  assert.deepEqual(clientTag({ client: { version: '2.11.0-beta.1', platform: 'amazon' } }), { version: '2.11.0-beta.1', platform: 'amazon' });
  assert.deepEqual(clientTag({}), { version: null, platform: null });
  assert.deepEqual(clientTag(undefined), { version: null, platform: null });
  assert.deepEqual(clientTag({ client: 'ios' }), { version: null, platform: null });
  assert.deepEqual(clientTag({ client: { version: 2.1, platform: ['ios'] } }), { version: null, platform: null });
  assert.deepEqual(clientTag({ client: { version: 'x'.repeat(33), platform: 'i'.repeat(17) } }), { version: null, platform: null });
  assert.deepEqual(clientTag({ client: { version: '2.1 <script>', platform: 'iOS\n' } }), { version: null, platform: null });
  assert.deepEqual(clientTag({ client: { version: '', platform: '' } }), { version: null, platform: null });
});
