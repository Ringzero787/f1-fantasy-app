// F-209: the rows a deleted account used to leave behind.
// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deleteOwnedLeagues, deleteChatOf, CHAT_NOTICE, deleteAnnouncementReplies, QUOTE_OF_DELETED, QUOTE_PAGE, REPLY_PAGE, deleteUserTraces, leagueIdsOf, deleteWhere, anonymiseRaceResult, anonymiseLeagueRaceResults, anonymiseRaceTables, newDeletedId, DELETED_ID_PREFIX, USER_ROWS, LEAGUE_ROWS, RANK_UPS_RECEIVED, PAGE } = require('../lib/users/deleteUserTraces.js');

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
      where: (f, op, v) => { assert.ok(op === '==' || op === 'in'); if (op === 'in') assert.ok(Array.isArray(v) && v.length > 0 && v.length <= 30, 'an in filter takes 1 to 30 values'); q.field = f; q.value = v; q.op = op; return api; },
      limit: (n) => { q.n = n; return api; },
      get: async () => {
        if (failOn && failOn(label)) throw new Error('unavailable');
        const at = (d) => q.field.split('.').reduce((o, k) => (o == null ? undefined : o[k]), d);
        const hits = [...store.entries()].filter(([p, d]) => match(p) && (q.field === null || (q.op === 'in' ? q.value.includes(at(d)) : at(d) === q.value))).slice(0, q.n);
        return { empty: hits.length === 0, size: hits.length, docs: hits.map(([p, d]) => ({ id: p.split('/').pop(), ref: { ...refOf(p), delete: async () => { if (failOn && failOn(`delete:${p}`)) throw new Error('unavailable'); store.delete(p); } }, data: () => d })) };
      },
    };
    return api;
  };
  const batches = [];
  return {
    store, batches,
    collection: (c) => query((p) => p.startsWith(`${c}/`) && p.split('/').length === c.split('/').length + 1, c),
    collectionGroup: (g) => query((p) => { const s = p.split('/'); return s.length % 2 === 0 && s[s.length - 2] === g; }, `group:${g}`),
    // a transaction that sees the store as it is when it runs, like a real one that retried
    runTransaction: async (fn) => fn({ get: async (ref) => ({ exists: store.has(ref.path), data: () => store.get(ref.path) }), update: (ref, patch) => { store.set(ref.path, { ...store.get(ref.path), ...patch }); } }),
    doc: (p) => ({ path: p, get: async () => ({ exists: store.has(p), ref: { path: p }, data: () => store.get(p) }), delete: async () => { store.delete(p); } }),
    batch: () => {
      const ops = [];
      return {
        delete: (ref) => ops.push(() => store.delete(ref.path)),
        update: (ref, patch) => ops.push(() => { const cur = { ...store.get(ref.path) }; for (const [k, v] of Object.entries(patch)) cur[k] = v && typeof v.operand === 'number' ? (cur[k] || 0) + v.operand : v; store.set(ref.path, cur); }),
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
  [`profileNames/n1`]: { uid: U },
  [`profileNames/n2`]: { uid: O },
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
  [`leagues/L1/raceResults/r1`]: { raceId: 'r1', topPoints: 40, winners: [U], entries: [{ userId: U, displayName: 'Gone Person', teamName: 'Gone Racing', points: 40, rank: 1 }, { userId: O, displayName: 'Stays', teamName: 'Staying Power', points: 12, rank: 2 }] },
  [`leagues/L1/raceResults/r2`]: { raceId: 'r2', topPoints: 30, winners: [O], entries: [{ userId: O, displayName: 'Stays', teamName: 'Staying Power', points: 30, rank: 1 }, { userId: U, displayName: 'Gone Person', teamName: 'Gone Racing', points: 5, rank: 2 }] },
  [`leagues/L1/raceResults/r3`]: { raceId: 'r3', topPoints: 9, winners: [O], entries: [{ userId: O, displayName: 'Stays', teamName: 'Staying Power', points: 9, rank: 1 }] },
  [`leagues/L-other/raceResults/r1`]: { raceId: 'r1', winners: [U], entries: [{ userId: U, displayName: 'Gone Person', teamName: 'Gone Racing', points: 1, rank: 1 }] },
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
  assert.deepEqual(r.deleted, { moonshots: 1, moonshotQuotes: 1, moonshotTokens: 1, pw_handoffs: 1, profileNames: 1, pw_handoff_limits: 1, 'leagues/*/activity': 3, 'leagues/*/rankUps': 1, 'leagues/*/rankUps received (cleared)': 1 });
  // the race tables are a later step of their own (F-210), not this one's
  assert.equal(db.store.get('leagues/L1/raceResults/r1').winners[0], U);
  const gone = before.filter((p) => !db.store.has(p)).sort();
  assert.deepEqual(gone, ['leagues/L-left/activity/a3', 'leagues/L-team/activity/a4', 'leagues/L1/activity/a1', `leagues/L1/rankUps/w1_${U}`, 'moonshotQuotes/q1', 'moonshotTokens/t1_2027', 'moonshots/m1', 'pw_handoffs/h1', 'profileNames/n1', `pw_handoff_limits/uid_${U}`].sort());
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

test('F-210: its row in a race table keeps place and points and loses its id and names; a win stays a win', () => {
  const table = world()['leagues/L1/raceResults/r1'];
  const patch = anonymiseRaceResult(table, U, 'deleted-abc');
  assert.deepEqual(patch, { winners: ['deleted-abc'], entries: [{ userId: 'deleted-abc', displayName: 'Deleted player', teamName: null, points: 40, rank: 1 }, table.entries[1]] });
  assert.doesNotMatch(JSON.stringify(patch), new RegExp(`${U}|Gone`));
  // a table that does not name the account is left alone, as is a malformed one
  assert.equal(anonymiseRaceResult(world()['leagues/L1/raceResults/r3'], U, 'deleted-abc'), null);
  for (const odd of [undefined, {}, { entries: 'x', winners: null }, { entries: [null, 7, { userId: O }] }]) assert.equal(anonymiseRaceResult(odd, U, 'deleted-abc'), null);
  // named only as a winner still counts
  assert.deepEqual(anonymiseRaceResult({ winners: [O, U] }, U, 's'), { winners: [O, 's'] });
  // and a malformed field beside a good one is left as it was, not replaced with an empty list
  assert.deepEqual(anonymiseRaceResult({ entries: 'x', winners: [U] }, U, 's'), { winners: ['s'] });
  assert.deepEqual(anonymiseRaceResult({ entries: [{ userId: U }], winners: null }, U, 's'), { entries: [{ userId: 's', displayName: 'Deleted player', teamName: null }] });
});

test('F-210: every race table of its leagues is rewritten with one stand-in id, and nobody else is touched', async () => {
  const db = fakeDb(world());
  const before = JSON.stringify(db.store.get('leagues/L1/raceResults/r3'));
  assert.deepEqual(await anonymiseRaceTables(db, U, ['L1', 'L-left', 'a/b', null]), { changed: 2, failed: [] });
  const r1 = db.store.get('leagues/L1/raceResults/r1'); const r2 = db.store.get('leagues/L1/raceResults/r2');
  const standIn = r1.entries[0].userId;
  assert.match(standIn, /^deleted-[0-9a-f]{16}$/);
  // the same stand-in in both tables, so the round report still follows the row between races
  assert.equal(r2.entries[1].userId, standIn);
  assert.deepEqual(r1.winners, [standIn]);
  assert.equal(r1.topPoints, 40);
  assert.deepEqual(r2.entries[0], { userId: O, displayName: 'Stays', teamName: 'Staying Power', points: 30, rank: 1 });
  assert.equal(JSON.stringify(db.store.get('leagues/L1/raceResults/r3')), before);
  for (const p of ['leagues/L1/raceResults/r1', 'leagues/L1/raceResults/r2']) assert.doesNotMatch(JSON.stringify(db.store.get(p)), new RegExp(`${U}|Gone`));
  // a league that was not in the list is not read
  assert.equal(db.store.get('leagues/L-other/raceResults/r1').winners[0], U);
  // a second run changes nothing
  assert.equal(await anonymiseLeagueRaceResults(db, 'L1', U), 0);
});

test('F-210: stand-in ids are random, never the account id, and two deleted players stay two rows', async () => {
  const a = newDeletedId(); const b = newDeletedId();
  assert.notEqual(a, b);
  assert.ok(a.startsWith(DELETED_ID_PREFIX));
  const db = fakeDb({ 'leagues/L1/raceResults/r1': { winners: [], entries: [{ userId: U, points: 0, rank: 1 }, { userId: O, points: 0, rank: 1 }] } });
  await anonymiseLeagueRaceResults(db, 'L1', U);
  await anonymiseLeagueRaceResults(db, 'L1', O);
  const ids = db.store.get('leagues/L1/raceResults/r1').entries.map((e) => e.userId);
  assert.equal(new Set(ids).size, 2);
  assert.ok(ids.every((i) => /^deleted-/.test(i)));
});

test('F-210: a table scoring rewrote between the read and the write is anonymised from the fresh copy', async () => {
  const db = fakeDb(world());
  const real = db.runTransaction;
  db.runTransaction = async (fn) => {
    // scoring lands first: a corrected table, the account now on 41 points
    db.store.set('leagues/L1/raceResults/r1', { raceId: 'r1', topPoints: 41, winners: [U], entries: [{ userId: U, displayName: 'Gone Person', teamName: 'Gone Racing', points: 41, rank: 1 }] });
    db.runTransaction = real;
    return real(fn);
  };
  await anonymiseLeagueRaceResults(db, 'L1', U, 'deleted-x');
  assert.deepEqual(db.store.get('leagues/L1/raceResults/r1').entries, [{ userId: 'deleted-x', displayName: 'Deleted player', teamName: null, points: 41, rank: 1 }]);
});

test('F-210: one league failing is reported and the other leagues are still done; a bad account id does nothing', async () => {
  const db = fakeDb(world(), { failOn: (label) => label === 'leagues/L1/raceResults' });
  const r = await quiet(() => anonymiseRaceTables(db, U, ['L1', 'L-other']));
  assert.deepEqual(r, { changed: 1, failed: ['L1'] });
  assert.match(db.store.get('leagues/L-other/raceResults/r1').winners[0], /^deleted-/);
  assert.equal(db.store.get('leagues/L1/raceResults/r1').winners[0], U);
  for (const bad of ['', 'a/b', null, undefined]) assert.deepEqual(await anonymiseRaceTables(fakeDb(world()), bad, ['L1']), { changed: 0, failed: [] });
});

test('F-210: a transaction that is retried is counted once', async () => {
  const db = fakeDb({ 'leagues/L1/raceResults/r1': { winners: [U], entries: [{ userId: U, points: 3, rank: 1 }] } });
  const real = db.runTransaction;
  db.runTransaction = async (fn) => { await real(fn); db.store.set('leagues/L1/raceResults/r1', { winners: [U], entries: [{ userId: U, points: 3, rank: 1 }] }); return real(fn); };
  assert.equal(await anonymiseLeagueRaceResults(db, 'L1', U), 1);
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
  assert.deepEqual(USER_ROWS.map((r) => r.join('.')), ['moonshots.userId', 'moonshotQuotes.uid', 'moonshotTokens.userId', 'pw_handoffs.uid', 'profileNames.uid']);
  assert.deepEqual(LEAGUE_ROWS.map((r) => r.join('.')), ['activity.userId', 'rankUps.fromUid']);
  // F-212: chat messages, the copy a reply carries, announcement replies, and chat photo names
  const chat = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'services', 'chat.service.ts'), 'utf8');
  assert.match(chat, /senderId: message\.senderId,\s+senderName: message\.senderName,/);
  assert.match(chat, /replyTo\?: \{ messageId: string; senderName: string; text: string \}/);
  assert.match(chat, /const fileName = `\$\{userId\}_\$\{Date\.now\(\)\}\.\$\{extension\}`;\s+const path = `chat\/\$\{leagueId\}\/\$\{fileName\}`;/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'services', 'announcement.service.ts'), 'utf8'), /db, 'leagues', leagueId, 'announcements', announcementId, 'replies', userId\n/);
  // F-210: the race table's entry shape, and the name the season archives already use (F-150)
  assert.match(src('scoring/leagueRaceResults.ts'), /entries\.push\(\{ userId: e\.userId, displayName: e\.displayName \?\? null, teamName: e\.teamName \?\? null,/);
  assert.match(src('scoring/leagueRaceResults.ts'), /entries\.filter\(\(e\) => e\.points === topPoints\)\.map\(\(e\) => e\.userId\)/);
  assert.match(src('season/rollover.ts'), /export const DELETED_PLAYER = 'Deleted player';/);
});

test('the trigger reads the leagues before it deletes anything, then runs the cleanup', () => {
  const trigger = fs.readFileSync(path.join(__dirname, '..', 'src', 'users', 'deleteUserData.ts'), 'utf8');
  const lookup = trigger.indexOf('await leagueIdsOf(db, userId)');
  assert.ok(lookup > 0 && lookup < trigger.indexOf('const deletions'));
  // F-212: owned leagues go first and are awaited, and the per-league steps skip them
  const owned = trigger.indexOf('await deleteOwnedLeagues(db, userId)');
  assert.ok(owned > lookup && owned < trigger.indexOf('const deletions'));
  assert.match(trigger, /const leagueIds = knownLeagueIds\.filter\(\(id\) => !owned\.deleted\.includes\(id\)\);/);
  assert.match(trigger, /deleteFilesUnder\(bucket, `\$\{chatFilesPrefix\(leagueId\)\}\$\{userId\}_`\)\.catch\(\(err\) => console\.error\(`account cleanup INCOMPLETE/);
  assert.match(trigger, /deleteUserTraces\(db, userId, leagueIds\)/);
  // F-213: the app no longer deletes the profile, so the trigger's delete takes what is below it and reports a failure
  assert.match(trigger, /db\.recursiveDelete\(db\.collection\('users'\)\.doc\(userId\)\)\.catch\(\(err\) => console\.error\(`account cleanup INCOMPLETE/);
  assert.doesNotMatch(trigger, /logAndIgnore\('users'\)/);
  // not retried, so: the longest timeout, no step ends the run early, and a failure is said out loud
  assert.match(trigger, /functions\.runWith\(\{ timeoutSeconds: 540 \}\)\.auth\.user\(\)\.onDelete/);
  assert.match(trigger, /await Promise\.allSettled\(deletions\)/);
  assert.match(trigger, /if \(r\.failed\.length\) console\.error\(`account cleanup INCOMPLETE/);
  // F-210: the race tables go last, after the memberships and teams are gone
  assert.ok(trigger.indexOf('await anonymiseRaceTables(db, userId, leagueIds)') > trigger.indexOf('await Promise.allSettled(deletions)'));
  assert.match(trigger, /if \(tables\.failed\.length\) console\.error\(`account cleanup INCOMPLETE/);
});

// ─── F-212: chat, announcement replies, owned leagues ───

const chatWorld = () => ({
  'leagues/L1': { ownerId: O, name: 'Stays League' },
  'leagues/L1/messages/m1': { senderId: U, senderName: 'Gone Person', text: 'hello all' },
  'leagues/L1/messages/m2': { senderId: O, senderName: 'Stays', text: 'hi', replyTo: { messageId: 'm1', senderName: 'Gone Person', text: 'hello all' } },
  'leagues/L1/messages/m3': { senderId: O, senderName: 'Stays', text: 'to myself', replyTo: { messageId: 'm2', senderName: 'Stays', text: 'hi' } },
  'leagues/L1/messages/m4': { senderId: U, senderName: 'Gone Person', text: 'photo', imageUrl: 'https://example.invalid/p.jpg' },
  'leagues/L1/messages/m5': { senderId: O, senderName: 'Stays', text: 'plain' },
  'leagues/L2/messages/m1': { senderId: U, senderName: 'Gone Person', text: 'another league' },
  'tl_leagues/TL9/messages/m1': { senderId: U, senderName: 'Gone Person', text: 'other game' },
  'notifications/n1': { userId: O, type: 'chat_message', title: 'Stays League', body: 'Gone Person: hello all', data: { type: 'chat_message', leagueId: 'L1', messageId: 'm1' } },
  'notifications/n2': { userId: 'uid-third', type: 'chat_message', title: 'Stays League', body: 'Gone Person sent a photo', data: { type: 'chat_message', leagueId: 'L1', messageId: 'm4' } },
  'notifications/n3': { userId: U, type: 'chat_message', title: 'Stays League', body: 'Stays: hi', data: { type: 'chat_message', leagueId: 'L1', messageId: 'm2' } },
  'notifications/n4': { userId: O, type: 'chat_message', title: 'Elsewhere', body: 'Somebody: same id, other league', data: { type: 'chat_message', leagueId: 'L9', messageId: 'm1' } },
  'notifications/n5': { userId: O, type: 'announcement', title: 'Stays League', body: 'Draft night', data: { type: 'announcement', leagueId: 'L1', messageId: 'm1' } },
  'leagues/L1/announcements/a1': { title: 'Draft night', replyCount: 2 },
  [`leagues/L1/announcements/a1/replies/${U}`]: { userId: U, displayName: 'Gone Person', message: 'in' },
  [`leagues/L1/announcements/a1/replies/${O}`]: { userId: O, displayName: 'Stays', message: 'in too' },
  'leagues/L1/announcements/a2': { title: 'No reply from it', replyCount: 1 },
  [`leagues/L1/announcements/a2/replies/${O}`]: { userId: O, displayName: 'Stays', message: 'ok' },
  'leagues/L1/announcements/a3': { title: 'Count never set' },
  [`leagues/L1/announcements/a3/replies/${U}`]: { userId: U, displayName: 'Gone Person', message: 'late' },
});

test('F-212: its chat messages go; a reply to one keeps its own text and loses the quoted name and words', async () => {
  const db = fakeDb(chatWorld());
  assert.equal(await deleteChatOf(db, 'L1', U), 2);
  assert.deepEqual([...db.store.keys()].filter((k) => k.startsWith('leagues/L1/messages/')).sort(), ['leagues/L1/messages/m2', 'leagues/L1/messages/m3', 'leagues/L1/messages/m5']);
  const reply = db.store.get('leagues/L1/messages/m2');
  assert.equal(reply.text, 'hi');
  assert.equal(reply.senderName, 'Stays');
  assert.deepEqual(reply.replyTo, { ...QUOTE_OF_DELETED });
  assert.equal(QUOTE_OF_DELETED.senderName, 'Deleted player');
  assert.equal(CHAT_NOTICE, 'chat_message');
  // a quote of somebody else's message is not touched, and neither is another league
  assert.deepEqual(db.store.get('leagues/L1/messages/m3').replyTo, { messageId: 'm2', senderName: 'Stays', text: 'hi' });
  assert.ok(db.store.has('leagues/L2/messages/m1'));
  assert.ok(!JSON.stringify([...db.store.entries()].filter(([k]) => k.startsWith('leagues/L1/messages/'))).includes('Gone Person'));
  // the copies in other members' inboxes go with the messages; another league's notice with the
  // same message id, another kind of notice and a notice about somebody else's message stay
  assert.deepEqual([...db.store.keys()].filter((k) => k.startsWith('notifications/')).sort(), ['notifications/n3', 'notifications/n4', 'notifications/n5']);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'notifications', 'triggers.ts'), 'utf8'), /\{ type: 'chat_message', leagueId, messageId: event\.params\.messageId \},/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'notifications', 'sendPush.ts'), 'utf8'), /type: data\?\.type \|\| 'league_update',\s+title,\s+body,\s+data: data \|\| \{\},/);
  assert.equal(await deleteChatOf(db, 'L1', U), 0, 'a second run finds nothing');
});

test('F-212: more messages than one page, and more quotes than one in-filter holds, are all handled', async () => {
  const docs = {};
  const count = PAGE + 7;
  for (let i = 0; i < count; i++) docs[`leagues/L1/messages/g${i}`] = { senderId: U, text: `t${i}` };
  for (let i = 0; i < QUOTE_PAGE + 5; i++) docs[`leagues/L1/messages/q${i}`] = { senderId: O, text: 'r', replyTo: { messageId: `g${i}`, senderName: 'Gone Person', text: `t${i}` } };
  const db = fakeDb(docs);
  assert.equal(await deleteChatOf(db, 'L1', U), count);
  const left = [...db.store.entries()];
  assert.equal(left.length, QUOTE_PAGE + 5);
  assert.ok(left.every(([, d]) => d.replyTo.messageId === '' && d.replyTo.text === ''));
  assert.ok(db.batches.every((n) => n <= 500));
});

test('F-212: its reply to each announcement goes and the count follows; other replies stay', async () => {
  const db = fakeDb(chatWorld());
  assert.equal(await deleteAnnouncementReplies(db, 'L1', U), 2);
  assert.ok(!db.store.has(`leagues/L1/announcements/a1/replies/${U}`));
  assert.ok(db.store.has(`leagues/L1/announcements/a1/replies/${O}`));
  assert.equal(db.store.get('leagues/L1/announcements/a1').replyCount, 1);
  assert.equal(db.store.get('leagues/L1/announcements/a2').replyCount, 1);
  assert.equal(db.store.get('leagues/L1/announcements/a3').replyCount, undefined, 'a count that was never set is not invented');
  assert.equal(await deleteAnnouncementReplies(db, 'L1', U), 0);
  assert.ok(REPLY_PAGE * 2 <= 500);
});

test('F-212: the account cleanup runs both for every league it is given, and reports them', async () => {
  const db = fakeDb(chatWorld());
  const r = await deleteUserTraces(db, U, ['L1', 'L2', 'tl/x']);
  assert.equal(r.deleted['leagues/*/messages'], 3);
  assert.equal(r.deleted['leagues/*/announcements/*/replies'], 2);
  assert.deepEqual(r.failed, []);
  assert.ok(db.store.has('tl_leagues/TL9/messages/m1'), 'the other game is not touched');
});

test('F-212: the document of a league the account owns is deleted (the league trigger takes the rest); a league it only plays in is not', async () => {
  const db = fakeDb({
    'leagues/Mine': { ownerId: U, name: 'Gone League' },
    [`leagues/Mine/members/${U}`]: { userId: U },
    [`leagues/Mine/members/${O}`]: { userId: O },
    'leagues/Mine/messages/m1': { senderId: O, text: 'hi' },
    'leagues/Mine/announcements/a1/replies/x': { userId: O },
    'leagues/Mine2': { ownerId: U },
    'leagues/Theirs': { ownerId: O },
    [`leagues/Theirs/members/${U}`]: { userId: U },
    'tl_leagues/TL9': { ownerId: U },
    'fantasyTeams/t9': { userId: O, leagueId: 'Mine' },
  });
  const out = await deleteOwnedLeagues(db, U);
  assert.deepEqual(out.deleted.sort(), ['Mine', 'Mine2']);
  assert.deepEqual(out.failed, []);
  assert.ok(!db.store.has('leagues/Mine') && !db.store.has('leagues/Mine2'));
  assert.deepEqual([...db.store.keys()].filter((k) => !k.startsWith('leagues/Mine/')).sort(), ['fantasyTeams/t9', 'leagues/Theirs', `leagues/Theirs/members/${U}`, 'tl_leagues/TL9']);
  // what is below the document is the league trigger's job, on purpose: this trigger has one run
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'users', 'deleteUserTraces.ts'), 'utf8');
  assert.ok(!/recursiveDelete/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
  assert.deepEqual(await deleteOwnedLeagues(db, U), { deleted: [], failed: [] });
  assert.deepEqual(await deleteOwnedLeagues(db, 'a/b'), { deleted: [], failed: [] });
});

test('F-212: one owned league failing is reported and the next is still deleted; a failed lookup rejects', async () => {
  const docs = { 'leagues/A': { ownerId: U }, 'leagues/B': { ownerId: U } };
  const db = fakeDb(docs, { failOn: (label) => label === 'delete:leagues/A' });
  const out = await quiet(() => deleteOwnedLeagues(db, U));
  assert.deepEqual(out, { deleted: ['B'], failed: ['A'] });
  assert.ok(db.store.has('leagues/A') && !db.store.has('leagues/B'));
  await assert.rejects(() => deleteOwnedLeagues(fakeDb(docs, { failOn: (label) => label === 'leagues' }), U), /unavailable/);
});
