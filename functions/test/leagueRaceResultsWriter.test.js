// F-211: scoring does not write a deleted account, or a deleted league, back.
// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test/*.test.js`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { writeLeagueRaceResult, syncRaceWins, isLiveMember, RACE_WINS_PAGE } = require('../lib/scoring/leagueRaceResultsWriter.js');

/**
 * A small in-memory Firestore: documents by path, transactions that read and write them.
 * `beforeCommit` runs once, between a transaction's reads and its commit, and may change the
 * store; the transaction then runs again, as Firestore does when a document it read has changed.
 */
function fakeDb(docs, { beforeCommit } = {}) {
  const store = new Map(Object.entries(docs));
  // a snapshot is a copy taken at the read, as in Firestore
  const snap = (p) => { const exists = store.has(p); const data = store.get(p); return { id: p.split('/').pop(), ref: ref(p), exists, data: () => data }; };
  const ref = (p) => ({ path: p, id: p.split('/').pop(), get: async () => snap(p), collection: (c) => col(`${p}/${c}`) });
  const col = (p) => ({
    doc: (id) => ref(`${p}/${id}`),
    get: async () => ({ docs: [...store.keys()].filter((k) => k.startsWith(`${p}/`) && k.split('/').length === p.split('/').length + 1).map(snap) }),
  });
  const stats = { transactions: 0, attempts: 0, batches: 0 };
  let interfere = beforeCommit;
  return {
    store, stats, snap,
    collection: col,
    getAll: async (...refs) => refs.map((r) => snap(r.path)),
    batch: () => { stats.batches++; throw new Error('a batch cannot check that a member still exists'); },
    runTransaction: async (fn) => {
      stats.transactions++;
      for (;;) {
        stats.attempts++;
        const writes = [];
        const tx = {
          getAll: async (...refs) => refs.map((r) => snap(r.path)),
          set: (r, data, opts) => writes.push(['set', r.path, data, opts]),
          update: (r, data) => writes.push(['update', r.path, data]),
        };
        const out = await fn(tx);
        if (interfere) { const run = interfere; interfere = null; run(store); continue; }
        for (const [kind, p, data, opts] of writes) {
          if (kind === 'update' && !store.has(p)) throw new Error(`NOT_FOUND ${p}`);
          store.set(p, kind === 'update' || (opts && opts.merge) ? { ...(store.get(p) || {}), ...data } : data);
        }
        return out;
      }
    },
  };
}

const L = 'leagues/L1';
const base = () => ({
  // F-221: the table's names come from here, never from the member row
  'users/ada': { displayName: 'Ada Quill', profileName: 'Ada' },
  'users/bo': { profileName: 'Bo' },
  'users/cy': { profileName: 'Cy' },
  [L]: { name: 'Fixture league' },
  [`${L}/members/ada`]: { userId: 'ada', displayName: 'Ada', status: 'approved' },
  [`${L}/members/bo`]: { userId: 'bo', displayName: 'Bo', status: 'approved' },
  [`${L}/members/cy`]: { userId: 'cy', displayName: 'Cy', status: 'approved' },
  'fantasyTeams/ta': { userId: 'ada', name: 'Ada Racing' },
  'fantasyTeams/tb': { userId: 'bo', name: 'Bo Racing' },
  'fantasyTeams/tc': { userId: 'cy', name: 'Cy Racing' },
});
const RACE = { raceId: 'r1', season: 2027, round: 1, name: 'Opening round' };
const POINTS = new Map([['ada', 30], ['bo', 50], ['cy', 10]]);
/** What scoring holds when it calls the writer: the teams and members as it read them earlier. */
const asRead = (db) => ({
  teams: ['ta', 'tb', 'tc'].map((t) => db.snap(`fantasyTeams/${t}`)),
  members: ['ada', 'bo', 'cy'].map((m) => db.snap(`${L}/members/${m}`)),
});
const table = (db) => db.store.get(`${L}/raceResults/r1`);

test('writes the table and race wins for the members scoring read', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  const t = table(db);
  assert.deepEqual(t.entries.map((e) => [e.userId, e.displayName, e.teamName, e.points, e.rank]), [['bo', 'Bo', 'Bo Racing', 50, 1], ['ada', 'Ada', 'Ada Racing', 30, 2], ['cy', 'Cy', 'Cy Racing', 10, 3]]);
  assert.deepEqual(t.winners, ['bo']);
  assert.equal(t.season, '2027');
  assert.equal(t.raceName, 'Opening round');
  assert.equal(db.store.get(`${L}/members/bo`).raceWins, 1);
  assert.equal(db.store.get(`${L}/members/ada`).raceWins, 0);
  assert.equal(db.stats.batches, 0);
});

test('a member deleted after scoring read it gets no row, and is not brought back', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  db.store.delete(`${L}/members/bo`);
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  const t = table(db);
  assert.deepEqual(t.entries.map((e) => [e.userId, e.rank]), [['ada', 1], ['cy', 2]]);
  assert.deepEqual(t.winners, ['ada']);
  assert.ok(!JSON.stringify(t).includes('Bo'), 'neither the display name nor the team name is in the table');
  assert.ok(!db.store.has(`${L}/members/bo`), 'no member document is created for the deleted account');
  assert.equal(db.store.get(`${L}/members/ada`).raceWins, 1);
});

test('a member deleted while the table is being written: the write runs again without it', async () => {
  const db = fakeDb(base(), { beforeCommit: (store) => store.delete(`${L}/members/bo`) });
  const { teams, members } = asRead(db);
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  assert.deepEqual(table(db).entries.map((e) => e.userId), ['ada', 'cy']);
  assert.ok(!db.store.has(`${L}/members/bo`));
  assert.ok(db.stats.attempts > db.stats.transactions, 'the first attempt was thrown away');
});

test('the row carries the name the player has chosen now, not the one on the member row', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  db.store.set('users/ada', { displayName: 'Ada Quill', profileName: 'Ada L' });
  db.store.set(`${L}/members/ada`, { userId: 'ada', displayName: 'Ada Quill', status: 'approved' });
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  assert.equal(table(db).entries.find((e) => e.userId === 'ada').displayName, 'Ada L');
});

test('membership status is the one the member has now: approved since the read gets a row, pending since does not', async () => {
  const db = fakeDb({ ...base(), [`${L}/members/cy`]: { userId: 'cy', displayName: 'Cy', status: 'pending' } });
  const { teams, members } = asRead(db);
  db.store.set(`${L}/members/cy`, { userId: 'cy', displayName: 'Cy', status: 'approved' });
  db.store.set(`${L}/members/ada`, { userId: 'ada', displayName: 'Ada', status: 'pending' });
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  assert.deepEqual(table(db).entries.map((e) => e.userId), ['bo', 'cy']);
});

test('a transaction Firestore gave up on rejects, and leaves no table and no race wins', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  db.runTransaction = async () => { throw Object.assign(new Error('ABORTED: too much contention'), { code: 10 }); };
  await assert.rejects(writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS), /ABORTED/);
  assert.equal(table(db), undefined);
  assert.equal(db.store.get(`${L}/members/bo`).raceWins, undefined);
});

test('a member row that scoring itself brought back after the deletion is not a membership', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  // what a merge-set of season totals leaves when it lands just after the account was deleted
  db.store.set(`${L}/members/bo`, { totalPoints: 50, lastRacePoints: 50, lastRaceId: 'r1', moonshotPoints: 0, rank: 1 });
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  const t = table(db);
  assert.deepEqual(t.entries.map((e) => e.userId), ['ada', 'cy']);
  assert.ok(!JSON.stringify(t).includes('bo') && !JSON.stringify(t).includes('Bo Racing'));
  assert.equal(db.store.get(`${L}/members/bo`).raceWins, undefined, 'race wins are not written on the leftover row');
  assert.equal(isLiveMember({ id: 'bo', exists: true, data: () => ({ userId: 'someone-else' }) }), false);
  assert.equal(isLiveMember({ id: 'bo', exists: false, data: () => undefined }), false);
  assert.equal(isLiveMember({ id: 'bo', exists: true, data: () => ({ userId: 'bo' }) }), true);
});

test('a league deleted after scoring read it is not brought back', async () => {
  const db = fakeDb(base());
  const { teams, members } = asRead(db);
  for (const k of [...db.store.keys()]) if (k === L || k.startsWith(`${L}/`)) db.store.delete(k);
  await writeLeagueRaceResult(db, 'L1', RACE, teams, members, POINTS);
  assert.deepEqual([...db.store.keys()].filter((k) => k.startsWith('leagues/')), []);
});

test('a league with no members still gets its empty table', async () => {
  const db = fakeDb({ [L]: { name: 'Empty' } });
  await writeLeagueRaceResult(db, 'L1', RACE, [], [], new Map());
  assert.deepEqual(table(db).entries, []);
  assert.deepEqual(db.store.get(L).raceResultIds !== undefined, true);
});

test('race wins: a member gone since the read is skipped, the others are still written', async () => {
  const db = fakeDb({ ...base(), [`${L}/raceResults/r1`]: { season: '2027', winners: ['bo'], entries: [] } });
  const { members } = asRead(db);
  db.store.delete(`${L}/members/bo`);
  const n = await syncRaceWins(db, 'L1', '2027', members);
  assert.equal(n, 2);
  assert.ok(!db.store.has(`${L}/members/bo`));
  assert.equal(db.store.get(`${L}/members/ada`).raceWins, 0);
  assert.equal(db.store.get(`${L}/members/cy`).raceWins, 0);
});

test('race wins: nothing to change means no transaction; a large league is written in pages', async () => {
  const quiet = fakeDb({ [L]: {}, [`${L}/members/ada`]: { userId: 'ada', raceWins: 0 } });
  assert.equal(await syncRaceWins(quiet, 'L1', '2027', [quiet.snap(`${L}/members/ada`)]), 0);
  assert.equal(quiet.stats.transactions, 0);
  const many = {};
  const count = RACE_WINS_PAGE + 5;
  for (let i = 0; i < count; i++) many[`${L}/members/m${i}`] = { userId: `m${i}`, displayName: `M${i}` };
  const big = fakeDb({ [L]: {}, ...many });
  const members = Object.keys(many).map((p) => big.snap(p));
  assert.equal(await syncRaceWins(big, 'L1', '2027', members), count);
  assert.equal(big.stats.transactions, 2);
  assert.ok(RACE_WINS_PAGE < 500);
});

test('F-219: second-half points are set with race wins once round 13 has a result', async () => {
  const db = fakeDb({ ...base(), [`${L}/raceResults/r12`]: { season: '2027', round: 12, winners: ['ada'], entries: [{ userId: 'ada', points: 90, raceTotal: 90 }] } });
  await syncRaceWins(db, 'L1', '2027', asRead(db).members);
  assert.ok(!('secondHalfPoints' in db.store.get(`${L}/members/ada`)));
  db.store.set(`${L}/raceResults/r13`, { season: '2027', round: 13, winners: ['bo'], entries: [{ userId: 'bo', points: 50, raceTotal: 350 }, { userId: 'ada', points: 40, raceTotal: 40 }] });
  await syncRaceWins(db, 'L1', '2027', asRead(db).members);
  assert.deepEqual(['ada', 'bo', 'cy'].map((u) => db.store.get(`${L}/members/${u}`).secondHalfPoints), [40, 350, 0]);
  assert.deepEqual(['ada', 'bo', 'cy'].map((u) => db.store.get(`${L}/members/${u}`).raceWins), [1, 1, 0]);
});

test('F-219: race wins are still written when the settings cannot be read, and second-half points are left as they were', async () => {
  const db = fakeDb({ ...base(), [`${L}/raceResults/r13`]: { season: '2027', round: 13, winners: ['bo'], entries: [{ userId: 'bo', points: 50, raceTotal: 50 }] } });
  db.store.set(`${L}/members/bo`, { ...db.store.get(`${L}/members/bo`), secondHalfPoints: 7 });
  const { members } = asRead(db);
  const collection = db.collection;
  db.collection = (c) => (c === 'config' ? { doc: () => ({ get: async () => { throw new Error('unavailable'); } }) } : collection(c));
  await syncRaceWins(db, 'L1', '2027', members);
  assert.deepEqual([db.store.get(`${L}/members/bo`).raceWins, db.store.get(`${L}/members/bo`).secondHalfPoints], [1, 7]);
});
