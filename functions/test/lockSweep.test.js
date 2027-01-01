// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-184. The per-team half of autoLockTeams, with Firestore replaced by an in-memory store so the
// failure paths can be driven: a fill that throws, a batch that will not commit, a team deleted
// mid-sweep, and a rerun after a run that was cut short.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sweepRaceTeams, LockSweepIncompleteError, isNotFoundError } = require('../lib/locks/lockSweep.js');

const ACE = { 'lockStatus.aceFreezeFrom': 'F', 'lockStatus.aceLockTime': 'L', 'lockStatus.aceLockUntil': 'U' };
const NEXT = 'race+24h';
const silent = { log() {}, warn() {}, error() {} };

const full = () => ({ drivers: [1, 2, 3, 4, 5].map((n) => ({ driverId: `d${n}` })), constructor: { constructorId: 'c' } });
const empty = () => ({ drivers: [], constructor: null, scoredRaces: ['r1'] });

function makeStore(teams) {
  const docs = new Map(Object.entries(teams).map(([id, t]) => [id, JSON.parse(JSON.stringify(t))]));
  const applyUpdate = (id, data) => {
    if (!docs.has(id)) { const e = new Error('5 NOT_FOUND: No document to update'); e.code = 5; throw e; }
    const doc = docs.get(id);
    for (const [k, v] of Object.entries(data)) {
      const parts = k.split('.');
      let o = doc;
      for (const p of parts.slice(0, -1)) o = (o[p] ??= {});
      o[parts.at(-1)] = v;
    }
  };
  return {
    docs,
    // Read once, like a query snapshot: later writes and deletes do not change it.
    snapshot: () => [...docs.keys()].map((id) => { const d = JSON.stringify(docs.get(id)); return { id, ref: id, data: () => JSON.parse(d) }; }),
    applyUpdate,
  };
}

function makeDeps(store, opts = {}) {
  const calls = { fills: [], commits: 0, batchesFailed: 0, ctxLoads: 0, maxInFlight: 0 };
  let inFlight = 0;
  const deps = {
    log: silent,
    concurrency: opts.concurrency,
    chunkSize: opts.chunkSize,
    getFillContext: async () => {
      calls.ctxLoads++;
      if (opts.ctxFails) throw new Error('market read failed');
      return { ctx: true };
    },
    autoFill: async (ref, ctx, raceId) => {
      calls.fills.push(ref);
      inFlight++;
      calls.maxInFlight = Math.max(calls.maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      if (opts.fillFails?.includes(ref)) throw new Error('corrupt roster');
      const team = store.docs.get(ref);
      // What autoFillTeamTx does: re-read, skip locked/complete, fill the empty seats.
      if (!team || team.isLocked || (team.drivers.length >= 5 && team.constructor)) return null;
      Object.assign(team, full(), { lastAutoFill: { raceId } });
      return { filledDriverIds: ['d1'], filledConstructorId: 'c', cost: 10 };
    },
    batch: () => {
      const ops = [];
      return {
        update: (ref, data) => ops.push([ref, data]),
        commit: async () => {
          const fail = opts.commitFails?.(ops);
          if (fail) { calls.batchesFailed++; throw fail; }
          // A real batch is atomic: check every doc exists before applying any write.
          for (const [ref] of ops) if (!store.docs.has(ref)) { const e = new Error('5 NOT_FOUND'); e.code = 5; calls.batchesFailed++; throw e; }
          for (const [ref, data] of ops) store.applyUpdate(ref, data);
          calls.commits++;
        },
      };
    },
  };
  return { deps, calls };
}

const input = (store, leagueSettings = new Map()) => ({
  raceId: 'abu_dhabi_2026',
  raceName: 'Abu Dhabi',
  lockReason: 'Locked for Abu Dhabi Qualifying',
  aceWindow: ACE,
  nextUnlockTime: NEXT,
  teams: store.snapshot(),
  leagueSettings,
});

test('locks and stamps qualifying teams, fills only unlocked incomplete ones, stamps race-deadline leagues without locking', async () => {
  const store = makeStore({
    a: { ...empty(), leagueId: 'L1', isLocked: false },
    b: { ...full(), leagueId: 'L1', isLocked: false },
    c: { ...empty(), leagueId: 'L1', isLocked: true, lockStatus: { lockReason: 'season lock' } },
    d: { ...empty(), leagueId: 'RACE', isLocked: false },
    e: { ...empty(), leagueId: 'GONE', isLocked: false },
  });
  const { deps, calls } = makeDeps(store);
  const res = await sweepRaceTeams(input(store, new Map([['L1', 'qualifying'], ['RACE', 'race']])), deps);

  assert.deepEqual(calls.fills.sort(), ['a', 'e']);
  assert.deepEqual(res, { lockedCount: 3, stampedCount: 5, filledCount: 2, chunksCommitted: 1, missingCount: 0 });
  for (const id of ['a', 'b', 'e']) {
    const t = store.docs.get(id);
    assert.equal(t.isLocked, true, id);
    assert.equal(t.lockStatus.canModify, false);
    assert.equal(t.lockStatus.lockReason, 'Locked for Abu Dhabi Qualifying');
    assert.equal(t.lockStatus.nextUnlockTime, NEXT);
    assert.equal(t.lockStatus.aceLockTime, 'L');
  }
  // Already locked: ace window + failsafe only, reason untouched, never filled.
  const c = store.docs.get('c');
  assert.equal(c.lockStatus.lockReason, 'season lock');
  assert.equal(c.lockStatus.nextUnlockTime, NEXT);
  assert.equal(c.lockStatus.aceFreezeFrom, 'F');
  assert.equal(c.drivers.length, 0);
  // `race` deadline league: stamped, not locked, not filled.
  const d = store.docs.get('d');
  assert.equal(d.isLocked, false);
  assert.equal(d.lockStatus.aceLockUntil, 'U');
  assert.equal(d.lockStatus.nextUnlockTime, NEXT);
  assert.equal(d.lockStatus.canModify, undefined);
  assert.equal(d.drivers.length, 0);
});

test('a fill that throws still locks that team as-is, and the others are filled', async () => {
  const store = makeStore({ a: empty(), b: empty(), c: empty() });
  const { deps } = makeDeps(store, { fillFails: ['b'] });
  const res = await sweepRaceTeams(input(store), deps);
  assert.equal(res.filledCount, 2);
  assert.equal(res.lockedCount, 3);
  assert.equal(store.docs.get('b').isLocked, true);
  assert.equal(store.docs.get('b').drivers.length, 0);
  assert.equal(store.docs.get('a').drivers.length, 5);
});

test('a fill context that fails to load is tried once and every team still locks', async () => {
  const store = makeStore({ a: empty(), b: empty(), c: empty() });
  const { deps, calls } = makeDeps(store, { ctxFails: true, chunkSize: 1 });
  const res = await sweepRaceTeams(input(store), deps);
  assert.equal(calls.ctxLoads, 1);
  assert.equal(calls.fills.length, 0);
  assert.equal(res.lockedCount, 3);
});

test('no fill context is loaded when no team needs a fill', async () => {
  const store = makeStore({ a: full(), b: { ...empty(), isLocked: true } });
  const { deps, calls } = makeDeps(store);
  await sweepRaceTeams(input(store), deps);
  assert.equal(calls.ctxLoads, 0);
});

test('fills run with bounded concurrency and chunks commit as they go', async () => {
  const teams = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`t${i}`, empty()]));
  const store = makeStore(teams);
  const { deps, calls } = makeDeps(store, { concurrency: 4, chunkSize: 10 });
  const res = await sweepRaceTeams(input(store), deps);
  assert.ok(calls.maxInFlight <= 4 && calls.maxInFlight > 1, `in flight ${calls.maxInFlight}`);
  assert.equal(res.chunksCommitted, 3);
  assert.equal(res.filledCount, 25);
  assert.equal(res.lockedCount, 25);
});

test('a failed batch is retried team by team: a deleted team is skipped, a failing one makes the sweep throw after the rest are written', async () => {
  const store = makeStore({ a: empty(), b: empty(), gone: empty(), bad: empty(), z: empty() });
  const teams = store.snapshot();
  store.docs.delete('gone'); // deleted after the sweep read it
  const { deps } = makeDeps(store, {
    commitFails: (ops) => (ops.some(([ref]) => ref === 'bad') ? new Error('INTERNAL') : null),
  });
  await assert.rejects(
    sweepRaceTeams({ ...input(store), teams }, deps),
    (err) => {
      assert.ok(err instanceof LockSweepIncompleteError);
      assert.deepEqual(err.failedTeamIds, ['bad']);
      assert.equal(err.result.missingCount, 1);
      assert.equal(err.result.lockedCount, 3);
      return true;
    },
  );
  for (const id of ['a', 'b', 'z']) assert.equal(store.docs.get(id).isLocked, true, id);
  assert.notEqual(store.docs.get('bad').isLocked, true);
});

test('a deleted team alone does not make the sweep throw', async () => {
  const store = makeStore({ a: full(), gone: full() });
  const teams = store.snapshot();
  store.docs.delete('gone');
  const { deps } = makeDeps(store);
  const res = await sweepRaceTeams({ ...input(store), teams }, deps);
  assert.equal(res.missingCount, 1);
  assert.equal(res.lockedCount, 1);
});

test('a rerun after a cut-short run fills nobody twice and locks everyone', async () => {
  const teams = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`t${i}`, { ...empty(), isLocked: false }]));
  const store = makeStore(teams);
  // First run: chunks of 2; every write for the last chunk (t4, t5) fails, as a run killed
  // after its fills but before the lock commit would leave it.
  const first = makeDeps(store, { chunkSize: 2, commitFails: (ops) => (ops.some(([r]) => r === 't4' || r === 't5') ? new Error('DEADLINE_EXCEEDED') : null) });
  await assert.rejects(sweepRaceTeams(input(store), first.deps), LockSweepIncompleteError);
  assert.equal(first.calls.fills.length, 6);
  assert.equal(store.docs.get('t4').isLocked, false);
  assert.equal(store.docs.get('t4').drivers.length, 5);

  const second = makeDeps(store, { chunkSize: 2 });
  const res = await sweepRaceTeams(input(store), second.deps);
  assert.deepEqual(second.calls.fills, [], 'already-filled teams are complete and must not be filled again');
  assert.equal(res.filledCount, 0);
  assert.equal(res.lockedCount, 2);
  assert.equal(res.stampedCount, 6);
  for (const t of store.docs.values()) assert.equal(t.isLocked, true);
});

test('isNotFoundError recognises the Admin SDK shapes only', () => {
  assert.equal(isNotFoundError({ code: 5 }), true);
  assert.equal(isNotFoundError({ code: 'not-found' }), true);
  assert.equal(isNotFoundError(new Error('5 NOT_FOUND: No document to update: x')), true);
  assert.equal(isNotFoundError({ code: 13, message: 'INTERNAL' }), false);
  assert.equal(isNotFoundError(null), false);
});

// autoLockTeams itself needs Firestore, so this pins the wiring by source order, as
// lineupSteps.test.js does: the sweep is awaited with nothing to catch its LockSweepIncompleteError,
// and config/lockState and the in_progress flip come after it, so a sweep that throws publishes
// neither and the race stays `upcoming` for the next run.
test('autoLockTeams publishes lockState and flips the race only after a sweep that did not throw', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'locks', 'teamLocks.ts'), 'utf8');
  const fnStart = src.indexOf('export const autoLockTeams');
  const fnEnd = src.indexOf('\nexport ', fnStart + 1);
  const fn = src.slice(fnStart, fnEnd === -1 ? undefined : fnEnd);
  const sweep = fn.indexOf('await sweepRaceTeams(');
  const publish = fn.indexOf("await db.doc('config/lockState').set(");
  const flip = fn.indexOf("await raceDoc.ref.update({ status: 'in_progress' })");
  assert.ok(sweep > 0, 'sweep is awaited');
  assert.ok(publish > sweep, 'lockState is written after the sweep');
  assert.ok(flip > publish, 'the race flips after lockState');
  assert.equal((fn.match(/sweepRaceTeams\(/g) || []).length, 1);
  assert.equal((fn.match(/config\/lockState/g) || []).length, 1);
  // Nothing between the start of autoLockTeams and the flip may catch the sweep's error.
  const code = fn.slice(0, flip).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(code, /\btry\s*\{|\.catch\(/);
});

// ── F-219: the automatic Ace ──
test('the automatic Ace runs after the fill and before the lock, for unlocked qualifying teams only', async () => {
  const store = makeStore({ a: empty(), b: full(), c: { ...full(), isLocked: true }, d: { ...full(), leagueId: 'RACE' } });
  const { deps } = makeDeps(store);
  const seen = [];
  deps.autoAce = async (ref) => { const t = store.docs.get(ref); seen.push([ref, t.drivers.length, !!t.isLocked]); return ref === 'a'; };
  const res = await sweepRaceTeams(input(store, new Map([['RACE', 'race']])), deps);
  assert.deepEqual(seen.sort(), [['a', 5, false], ['b', 5, false]]);
  assert.equal(res.autoAceCount, 1);
  assert.equal(res.lockedCount, 2);
});

test('an automatic Ace that throws still locks that team', async () => {
  const store = makeStore({ a: full(), b: full() });
  const { deps } = makeDeps(store);
  deps.autoAce = async (ref) => { if (ref === 'a') throw new Error('contention'); return true; };
  const res = await sweepRaceTeams(input(store), deps);
  assert.equal(res.autoAceCount, 1);
  for (const id of ['a', 'b']) assert.equal(store.docs.get(id).isLocked, true);
});
