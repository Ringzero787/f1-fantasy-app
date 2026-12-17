// F-209: the rows a deleted account used to leave behind.
// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deleteUserTraces, leagueIdsOf, deleteWhere, USER_ROWS, LEAGUE_ROWS, RANK_UPS_RECEIVED, PAGE } = require('../lib/users/deleteUserTraces.js');

/** A small in-memory Firestore: documents by full path, equality queries, limits, batches. */
function fakeDb(docs, { failOn } = {}) {
  const store = new Map(Object.entries(docs));
  const refOf = (p) => {
    const parts = p.split('/');
    return { path: p, id: parts[parts.length - 1], parent: { id: parts[parts.length - 2], parent: parts.length >= 4 ? { id: parts[parts.length - 3], path: parts.slice(0, -2).join('/'), parent: { id: parts[parts.length - 4] } } : null } };
  };
  const query = (match, label) => {
    const q = { field: null, value: null, n: Infinity };
    const api = {
      where: (f, op, v) => { assert.equal(op, '=='); q.field = f; q.value = v; return api; },
      limit: (n) => { q.n = n; return api; },
      get: async () => {
        if (failOn && failOn(label)) throw new Error('unavailable');
        const hits = [...store.entries()].filter(([p, d]) => match(p) && d[q.field] === q.value).slice(0, q.n);
        return { empty: hits.length === 0, size: hits.length, docs: hits.map(([p, d]) => ({ ref: refOf(p), data: () => d })) };
      },
    };
    return api;
  };
  const batches = [];
  return {
    store, batches,
    collection: (c) => query((p) => p.startsWith(`${c}/`) && p.split('/').length === c.split('/').length + 1, c),
    collectionGroup: (g) => query((p) => { const s = p.split('/'); return s.length % 2 === 0 && s[s.length - 2] === g; }, `group:${g}`),
    doc: (p) => ({ path: p, get: async () => ({ exists: store.has(p) }), delete: async () => { store.delete(p); } }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => store.delete(ref.path)),
        update: (ref, patch) => ops.push(() => store.set(ref.path, { ...store.get(ref.path), ...patch })),
        commit: async () => { batches.push(ops.length); ops.forEach((op) => op()); },
      };
    },
  };
}

const U = 'uid-gone';
const O = 'uid-stays';
const world = () => ({
  [`moonshots/m1`]: { userId: U, leagueId: 'L-left' },
  [`moonshots/m2`]: { userId: O, leagueId: 'L1' },
  [`moonshotQuotes/q1`]: { uid: U },
  [`moonshotQuotes/q2`]: { uid: O },
  [`moonshotTokens/t1_2027`]: { userId: U },
  [`moonshotTokens/t2_2027`]: { userId: O },
  [`pw_handoffs/h1`]: { uid: U },
  [`pw_handoffs/h2`]: { uid: O },
  [`pw_handoff_limits/uid_${U}`]: { n: 2 },
  [`pw_handoff_limits/uid_${O}`]: { n: 1 },
  [`errorLogs/e1`]: { userId: U },
  [`errorLogs/e2`]: { userId: 'unknown' },
  [`fantasyTeams/t1`]: { userId: U, leagueId: 'L-team' },
  [`fantasyTeams/t3`]: { userId: U, leagueId: null },
  [`leagues/L1/members/${U}`]: { userId: U },
  [`leagues/L1/members/${O}`]: { userId: O },
  [`tl_leagues/TL9/members/${U}`]: { userId: U },
  [`leagues/L1/activity/a1`]: { userId: U },
  [`leagues/L1/activity/a2`]: { userId: O },
  [`leagues/L1/rankUps/w1_${U}`]: { fromUid: U, toUid: O },
  [`leagues/L1/rankUps/w1_${O}`]: { fromUid: O, toUid: U },
  [`leagues/L1/rankUps/w1_x`]: { fromUid: 'x', toUid: O },
  [`leagues/L-left/activity/a3`]: { userId: U },
  [`leagues/L-team/activity/a4`]: { userId: U },
  [`leagues/L-other/activity/a5`]: { userId: O },
  [`tl_leagues/TL9/activity/a6`]: { userId: U },
});
const quiet = async (fn) => { const e = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = e; } };

test('the leagues are its memberships plus the ones its teams and calls name, and never a tl_ league', async () => {
  const ids = await leagueIdsOf(fakeDb(world()), U);
  assert.deepEqual(ids.sort(), ['L-left', 'L-team', 'L1']);
});

test('every listed row of the account goes, and nobody else\'s', async () => {
  const db = fakeDb(world());
  const before = [...db.store.keys()];
  const r = await deleteUserTraces(db, U, await leagueIdsOf(db, U));
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.deleted, { moonshots: 1, moonshotQuotes: 1, moonshotTokens: 1, pw_handoffs: 1, pw_handoff_limits: 1, 'leagues/*/activity': 3, 'leagues/*/rankUps': 1, 'leagues/*/rankUps received (cleared)': 1 });
  const gone = before.filter((p) => !db.store.has(p)).sort();
  assert.deepEqual(gone, ['leagues/L-left/activity/a3', 'leagues/L-team/activity/a4', 'leagues/L1/activity/a1', `leagues/L1/rankUps/w1_${U}`, 'moonshotQuotes/q1', 'moonshotTokens/t1_2027', 'moonshots/m1', 'pw_handoffs/h1', `pw_handoff_limits/uid_${U}`].sort());
  // error reports stay: the privacy policy says they are kept
  assert.ok(db.store.has('errorLogs/e1'));
  // what the trigger's other steps own, and Track Limits data, are not this module's to touch
  for (const kept of ['fantasyTeams/t1', `leagues/L1/members/${U}`, `tl_leagues/TL9/members/${U}`, 'tl_leagues/TL9/activity/a6', 'errorLogs/e2', `pw_handoff_limits/uid_${O}`]) assert.ok(db.store.has(kept), kept);
});

test('a Rank Up it received keeps its row, so the giver cannot give twice that week; only its id is cleared', async () => {
  const db = fakeDb(world());
  await deleteUserTraces(db, U, ['L1']);
  assert.deepEqual(db.store.get(`leagues/L1/rankUps/w1_${O}`), { fromUid: O, toUid: null });
  assert.deepEqual(db.store.get('leagues/L1/rankUps/w1_x'), { fromUid: 'x', toUid: O });
  assert.deepEqual(RANK_UPS_RECEIVED.cleared, { toUid: null });
});

test('a failed league lookup rejects, so the trigger can say the cleanup is incomplete', async () => {
  const db = fakeDb(world(), { failOn: (label) => label === 'group:members' });
  await assert.rejects(() => leagueIdsOf(db, U), /unavailable/);
});

test('a second run finds nothing: it is safe to repeat', async () => {
  const db = fakeDb(world());
  const leagues = await leagueIdsOf(db, U);
  await deleteUserTraces(db, U, leagues);
  assert.deepEqual(await deleteUserTraces(db, U, leagues), { deleted: {}, failed: [] });
});

test('one step failing is reported and the others still run', async () => {
  const db = fakeDb(world(), { failOn: (label) => label === 'moonshotQuotes' });
  const r = await quiet(() => deleteUserTraces(db, U, ['L1']));
  assert.deepEqual(r.failed, ['moonshotQuotes']);
  assert.ok(db.store.has('moonshotQuotes/q1'));
  assert.equal(db.store.has('moonshots/m1'), false);
  assert.equal(db.store.has('leagues/L1/activity/a1'), false);
});

test('an unusable account id or league id reads and deletes nothing', async () => {
  for (const bad of ['', 'a/b', undefined, null, 7]) {
    const db = fakeDb(world());
    assert.deepEqual(await leagueIdsOf(db, bad), []);
    assert.deepEqual(await deleteUserTraces(db, bad, ['L1']), { deleted: {}, failed: [] });
    assert.equal(db.batches.length, 0);
  }
  const db = fakeDb(world());
  const r = await deleteUserTraces(db, U, ['a/b', '..', '', null, 'L1/activity']);
  assert.equal(r.deleted['leagues/*/activity'], undefined);
  assert.ok(db.store.has('leagues/L1/activity/a1'));
});

test('more rows than one batch holds are all deleted, in pages', async () => {
  const many = {};
  for (let i = 0; i < PAGE * 2 + 7; i++) many[`moonshots/m${i}`] = { userId: U };
  const db = fakeDb(many);
  assert.equal(await deleteWhere(db, db.collection('moonshots').where('userId', '==', U)), PAGE * 2 + 7);
  assert.deepEqual(db.batches, [PAGE, PAGE, 7]);
  assert.equal(db.store.size, 0);
  assert.ok(PAGE < 500);
});

test('the fields match what the writers store', () => {
  const src = (rel) => fs.readFileSync(path.join(__dirname, '..', 'src', rel), 'utf8');
  const calls = src('moonshot/calls.ts');
  assert.match(calls, /id: ref\.id, seasonId: quote\.seasonId, leagueId: quote\.leagueId, teamId: quote\.teamId, userId: uid,/); // moonshots
  assert.match(calls, /tx\.set\(tokensRef, \{ teamId: quote\.teamId, userId: uid,/); // moonshotTokens
  assert.match(calls, /\n\s+uid, teamId, leagueId: team\.leagueId \?\? null, seasonId: season, raceId,/); // moonshotQuotes
  assert.match(src('pitwall/handoffCore.ts'), /return \{ uid, expiresAt:/); // pw_handoffs
  assert.match(src('moonshot/settlement.ts'), /activity\/\$\{snap\.id\}_settled`\), \{\s*type: `MOONSHOT_\$\{decision\.result\}`, moonshotId: snap\.id, userId: m\.userId,/); // activity
  assert.match(src('charter/memberStore.ts'), /tx\.create\(giftRef, \{ weekId: week, fromUid, toUid, at: now \}\)/); // rankUps
  assert.match(src('pitwall/index.ts'), /takeRateSlot\(db, `uid_\$\{uid\}`, now, CREATE_LIMIT\)/); // pw_handoff_limits
  assert.match(src('charter/memberStore.ts'), /const giftRef = leagueRef\.collection\('rankUps'\)\.doc\(`\$\{week\}_\$\{fromUid\}`\)/); // why a received Rank Up is kept
  assert.deepEqual(USER_ROWS.map((r) => r.join('.')), ['moonshots.userId', 'moonshotQuotes.uid', 'moonshotTokens.userId', 'pw_handoffs.uid']);
  assert.deepEqual(LEAGUE_ROWS.map((r) => r.join('.')), ['activity.userId', 'rankUps.fromUid']);
});

test('the trigger reads the leagues before it deletes anything, then runs the cleanup', () => {
  const trigger = fs.readFileSync(path.join(__dirname, '..', 'src', 'users', 'deleteUserData.ts'), 'utf8');
  const lookup = trigger.indexOf('await leagueIdsOf(db, userId)');
  assert.ok(lookup > 0 && lookup < trigger.indexOf('const deletions'));
  assert.match(trigger, /deleteUserTraces\(db, userId, leagueIds\)/);
  // not retried, so: the longest timeout, no step ends the run early, and a failure is said out loud
  assert.match(trigger, /functions\.runWith\(\{ timeoutSeconds: 540 \}\)\.auth\.user\(\)\.onDelete/);
  assert.match(trigger, /await Promise\.allSettled\(deletions\)/);
  assert.match(trigger, /if \(r\.failed\.length\) console\.error\(`account cleanup INCOMPLETE/);
});
