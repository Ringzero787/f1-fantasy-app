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

test('the warm-up returns after the auth check and one capped warmFirestore read, before any parse, write or log', () => {
  const ops = fs.readFileSync(path.join(__dirname, '..', 'src', 'teams', 'teamOperations.ts'), 'utf8');
  const squash = (t) => t.replace(/\s+/g, ' ').trim();
  const start = ops.indexOf('export const applyLineupSecure');
  const body = ops.slice(start, ops.indexOf('\n});', start));
  const branch = /if \(isWarmup\(data\)\)\s*\{\s*await warmFirestore\(\);\s*return \{ ok: true, warmup: true \};\s*\}/.exec(body);
  assert.ok(branch, 'warm-up branch present');
  assert.ok(body.indexOf('context.auth') < branch.index, 'auth check first');
  const before = body.slice(0, branch.index);
  const after = body.slice(branch.index + branch[0].length);
  for (const t of ['parsePlan(', 'getSeasonClock(', 'liveLockState(', 'applyLineupTx(', 'logger']) {
    assert.ok(after.includes(t), `${t} still runs for a save (guards against a vacuous pass)`);
    assert.ok(!before.includes(t), `${t} is not before the warm-up branch`);
  }
  for (const t of ['await ', '.set(', '.update(', '.add(', '.delete(', '.runTransaction(']) {
    assert.ok(!before.includes(t), `${t} is not before the warm-up branch`);
  }
  // warmFirestore, pinned exactly: one read of config/lockState, capped, every error swallowed. Any
  // added call (a write, a log) changes this text and fails here.
  const h = ops.indexOf('const WARM_READ_CAP_MS');
  assert.ok(h > 0 && h < start, 'warmFirestore defined before the callable');
  const helper = ops.slice(h, ops.indexOf('\n}\n', h) + 2);
  assert.equal(squash(helper), squash(`const WARM_READ_CAP_MS = 3000;
async function warmFirestore(): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    // Capped, so a stalled read never holds the warm instance for the function's whole timeout.
    await Promise.race([liveLockState(db), new Promise<void>((done) => { timer = setTimeout(done, WARM_READ_CAP_MS); })]);
  } catch { /* the save will open the connection itself */ } finally {
    if (timer) clearTimeout(timer);
  }
}`));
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
