// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test/*.test.js`.
//
// F-159: the calendar reconcile. The planner (season/reconcile.ts) is pure; the script
// (scripts/reconcileCalendar.js) is run here against a small in-memory database, with the calendar
// handed in, so there is no network and no emulator.
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
if (admin.apps.length === 0) admin.initializeApp({ projectId: 'demo-f159' });
const { buildCalendar } = require('../lib/season/calendar.js');
const { planReconcile, protectedBecause, MAX_DROPS } = require('../lib/season/reconcile.js');
const { reconcile } = require('../scripts/reconcileCalendar.js');

const SEASON = '2027';
const NOW = Date.parse('2027-01-10T00:00:00Z');
const DAY = 24 * 3600 * 1000;
const ts = (iso) => admin.firestore.Timestamp.fromDate(new Date(iso));

// Five meetings, a fortnight apart from 14 March; `sprint` lists the circuits on the sprint format.
const ORDER = ['Melbourne', 'Shanghai', 'Suzuka', 'Miami', 'Montreal'];
function provider({ circuits = ORDER, sprint = ['Shanghai'], shift = {} } = {}) {
  const meetings = [], sessions = [];
  for (const c of circuits) {
    const key = 1000 + ORDER.indexOf(c);
    const race = Date.parse('2027-03-14T05:00:00Z') + ORDER.indexOf(c) * 14 * DAY + (shift[c] || 0);
    meetings.push({ meeting_key: key, meeting_name: `${c} Race`, circuit_short_name: c, year: 2027 });
    const names = sprint.includes(c)
      ? [['Practice 1', -52], ['Sprint Qualifying', -48], ['Sprint', -28], ['Qualifying', -24], ['Race', 0]]
      : [['Practice 1', -52], ['Practice 2', -48], ['Practice 3', -28], ['Qualifying', -24], ['Race', 0]];
    for (const [session_name, h] of names) sessions.push({ meeting_key: key, session_name, date_start: new Date(race + h * 3600 * 1000).toISOString() });
  }
  return buildCalendar(2027, meetings, sessions);
}
/** Race documents as the seeder stores them (Timestamps), from a calendar. */
const stored = (calendar) => calendar.map(({ id, ...r }) => ({ id, data: { ...r, schedule: Object.fromEntries(Object.entries(r.schedule).map(([k, v]) => [k, ts(v)])) } }));
const plan = (calendar, live, extra = {}) => planReconcile({ season: SEASON, calendar, live, liveLockRaceId: null, seasonDoc: null, nowMs: NOW, ...extra });
const kinds = (p) => p.changes.map((c) => `${c.kind}:${c.id}`).sort();
const opOf = (p, id) => p.ops.find((o) => o.path === `races/${id}`);

test('a seeded season that matches the provider needs nothing, and stored Timestamps compare equal to ISO strings', () => {
  const cal = provider();
  const p = plan(cal, stored(cal));
  assert.deepEqual([p.changes, p.notes, p.refusals, p.ops], [[], [], [], []]);
});

test('an added race is created and every later race is renumbered', () => {
  const before = provider({ circuits: ['Melbourne', 'Shanghai', 'Miami', 'Montreal'] });
  const p = plan(provider(), stored(before));
  assert.deepEqual(kinds(p), ['added:japan_2027', 'renumbered:canada_2027', 'renumbered:miami_2027']);
  assert.deepEqual(p.refusals, []);
  assert.equal(opOf(p, 'japan_2027').kind, 'create');
  assert.equal(opOf(p, 'japan_2027').data.round, 3);
  assert.equal(opOf(p, 'japan_2027').data.status, 'upcoming');
  assert.deepEqual(opOf(p, 'miami_2027'), { kind: 'update', path: 'races/miami_2027', data: { round: 4 } });
  assert.deepEqual(opOf(p, 'canada_2027').data, { round: 5 });
  assert.equal(opOf(p, 'australia_2027'), undefined, 'an unchanged race is not written');
});

test('a dropped race is cancelled, keeps its round, and every later race is renumbered', () => {
  const p = plan(provider({ circuits: ['Melbourne', 'Shanghai', 'Miami', 'Montreal'] }), stored(provider()));
  assert.deepEqual(kinds(p), ['dropped:japan_2027', 'renumbered:canada_2027', 'renumbered:miami_2027']);
  assert.deepEqual(opOf(p, 'japan_2027'), { kind: 'update', path: 'races/japan_2027', data: { status: 'cancelled' } });
  assert.deepEqual(opOf(p, 'miami_2027').data, { round: 3 });
  assert.deepEqual(opOf(p, 'canada_2027').data, { round: 4 });
  // and the next run sees the cancelled document as settled, not as something to drop again
  const live = stored(provider()).map((r) => (r.id === 'japan_2027' ? { ...r, data: { ...r.data, status: 'cancelled' } } : r.id === 'miami_2027' ? { ...r, data: { ...r.data, round: 3 } } : r.id === 'canada_2027' ? { ...r, data: { ...r.data, round: 4 } } : r));
  assert.deepEqual(plan(provider({ circuits: ['Melbourne', 'Shanghai', 'Miami', 'Montreal'] }), live).changes, []);
});

test('a move of more than 24 hours replaces the schedule and is called out; a small one is not', () => {
  const big = plan(provider({ shift: { Suzuka: 7 * DAY } }), stored(provider()));
  assert.deepEqual(kinds(big), ['moved:japan_2027']);
  assert.match(big.changes[0].detail, /race 2027-04-11T05:00Z → 2027-04-18T05:00Z/);
  assert.match(big.changes[0].detail, /more than 24 hours/);
  assert.equal(opOf(big, 'japan_2027').data.schedule.race, '2027-04-18T05:00:00.000Z');
  assert.deepEqual(Object.keys(opOf(big, 'japan_2027').data), ['schedule']);
  const small = plan(provider({ shift: { Suzuka: 3600 * 1000 } }), stored(provider()));
  assert.deepEqual(kinds(small), ['moved:japan_2027']);
  assert.doesNotMatch(small.changes[0].detail, /more than 24 hours/);
});

test('a move that reorders two races renumbers both', () => {
  // Suzuka moves to after Miami
  const p = plan(provider({ shift: { Suzuka: 21 * DAY } }), stored(provider()));
  assert.deepEqual(kinds(p), ['moved:japan_2027', 'renumbered:japan_2027', 'renumbered:miami_2027']);
  assert.deepEqual([opOf(p, 'japan_2027').data.round, opOf(p, 'miami_2027').data.round], [4, 3]);
  assert.deepEqual(p.refusals, []);
});

test('a sprint weekend change flips the flag and drops the sessions the format no longer runs', () => {
  const on = plan(provider({ sprint: ['Shanghai', 'Miami'] }), stored(provider()));
  assert.deepEqual(kinds(on), ['moved:miami_2027', 'sprint:miami_2027']);
  const data = opOf(on, 'miami_2027').data;
  assert.equal(data.hasSprint, true);
  assert.deepEqual(Object.keys(data.schedule).sort(), ['fp1', 'qualifying', 'race', 'sprint', 'sprintQualifying']);
  assert.match(on.changes.find((c) => c.kind === 'moved').detail, /fp3 .* → none/);
  const off = plan(provider({ sprint: [] }), stored(provider()));
  assert.equal(opOf(off, 'china_2027').data.hasSprint, false);
  assert.deepEqual(Object.keys(opOf(off, 'china_2027').data.schedule).sort(), ['fp1', 'fp2', 'fp3', 'qualifying', 'race']);
});

test('a renamed race and a changed circuit detail are written', () => {
  const cal = provider();
  const live = stored(cal).map((r) => (r.id === 'miami_2027' ? { ...r, data: { ...r.data, name: 'Old Name', city: 'Elsewhere' } } : r));
  const p = plan(cal, live);
  assert.deepEqual(kinds(p), ['details:miami_2027', 'renamed:miami_2027']);
  assert.deepEqual(opOf(p, 'miami_2027').data, { name: 'Miami Race', city: 'Miami' });
});

test('protected: completed, in progress, the locked weekend, and a weekend under way', () => {
  const [r] = stored(provider());
  const as = (status) => ({ ...r, data: { ...r.data, status } });
  assert.equal(protectedBecause(as('completed'), null, NOW), 'completed');
  assert.equal(protectedBecause(as('in_progress'), null, NOW), 'in progress');
  assert.equal(protectedBecause(r, r.id, NOW), 'the live locked weekend');
  assert.equal(protectedBecause(r, 'china_2027', NOW), null);
  assert.equal(protectedBecause(r, null, Date.parse('2027-03-12T02:00:00Z')), 'its first session has started');
  assert.equal(protectedBecause(r, null, Date.parse('2027-03-11T00:00:00Z')), null);
  assert.match(protectedBecause(as('postponed'), null, NOW), /status/);
  assert.match(protectedBecause(as(undefined), null, NOW), /status/);
});

test('a protected race is never written: its time difference is a note, its round or sprint difference refuses everything', () => {
  const done = (live, id) => live.map((r) => (r.id === id ? { ...r, data: { ...r.data, status: 'completed' } } : r));
  // times restated on a completed race: noted, nothing written
  const noted = plan(provider({ shift: { Melbourne: 3600 * 1000 } }), done(stored(provider()), 'australia_2027'));
  assert.deepEqual([noted.changes, noted.refusals, noted.ops], [[], [], []]);
  assert.match(noted.notes[0], /australia_2027 \(completed\) left alone/);
  // a race added before a completed one would renumber it: refused, and the creation with it
  const blocked = plan(provider(), done(stored(provider({ circuits: ['Melbourne', 'Suzuka', 'Miami', 'Montreal'] })), 'japan_2027'));
  assert.match(blocked.refusals.join('\n'), /japan_2027 \(completed\) is round 2 here and round 3/);
  assert.deepEqual(blocked.ops, [], 'any refusal writes nothing, the added race included');
  assert.ok(blocked.changes.some((c) => c.kind === 'added'), 'the diff is still printed');
  // sprint flag on the locked weekend
  const locked = plan(provider({ sprint: [] }), stored(provider()), { liveLockRaceId: 'china_2027' });
  assert.match(locked.refusals.join('\n'), /china_2027 \(the live locked weekend\) has hasSprint true here and false/);
  assert.deepEqual(locked.ops, []);
  // a completed race missing from the provider is not cancelled
  const gone = plan(provider({ circuits: ['Shanghai', 'Suzuka', 'Miami', 'Montreal'] }), done(stored(provider()), 'australia_2027'));
  assert.match(gone.refusals.join('\n'), /australia_2027 \(completed\) is not on the provider's calendar/);
  assert.deepEqual(gone.ops, []);
});

test('a cancelled race is never brought back, and one the provider also dropped is left as it is', () => {
  const cancel = (live, id) => live.map((r) => (r.id === id ? { ...r, data: { ...r.data, status: 'cancelled' } } : r));
  const back = plan(provider(), cancel(stored(provider()), 'japan_2027'));
  assert.match(back.refusals.join('\n'), /japan_2027 is cancelled here but is on the provider's calendar/);
  assert.deepEqual(back.ops, []);
});

test('a partial answer from the provider cancels nothing', () => {
  assert.equal(MAX_DROPS, 2);
  const p = plan(provider({ circuits: ['Melbourne', 'Shanghai'] }), stored(provider()));
  assert.match(p.refusals.join('\n'), /3 races would be cancelled .* partial answer/);
  assert.deepEqual(p.ops, []);
  assert.match(plan([], stored(provider())).refusals[0], /no races/);
  const two = plan(provider({ circuits: ['Melbourne', 'Shanghai', 'Suzuka'] }), stored(provider()));
  assert.deepEqual(two.refusals, []);
  assert.equal(two.ops.filter((o) => o.data.status === 'cancelled').length, 2);
});

test('the result is checked: two races on one round, or rounds out of date order, refuse', () => {
  const live = stored(provider());
  // a stray document of the season the provider does not know, cancelled, sharing a round: fine
  const stray = { id: 'saudi_2027', data: { ...live[1].data, status: 'cancelled' } };
  assert.deepEqual(plan(provider(), [...live, stray]).refusals, []);
  // a live race with a broken round that the calendar repairs is a plain renumber
  const broken = live.map((r) => (r.id === 'miami_2027' ? { ...r, data: { ...r.data, round: 2 } } : r));
  const fixed = plan(provider(), broken);
  assert.deepEqual([kinds(fixed), fixed.refusals], [['renumbered:miami_2027'], []]);
  // another season's document, or calendar, is refused outright
  assert.match(plan(provider(), [{ id: 'x_2026', data: { seasonId: '2026' } }]).refusals[0], /not a 2027 document/);
  assert.match(planReconcile({ season: '2026', calendar: provider(), live: [], liveLockRaceId: null, seasonDoc: null, nowMs: NOW }).refusals[0], /is a 2027 race, not 2026/);
  assert.match(planReconcile({ season: 'next', calendar: provider(), live: [], liveLockRaceId: null, seasonDoc: null, nowMs: NOW }).refusals[0], /four-digit/);
});

test('the season document follows the calendar it describes', () => {
  const cal = provider();
  const inStep = { totalRaces: 5, startDate: ts(cal[0].schedule.fp1), endDate: ts(cal[4].schedule.race) };
  assert.deepEqual(plan(cal, stored(cal), { seasonDoc: inStep }).changes, []);
  const p = plan(cal, stored(provider({ circuits: ['Melbourne', 'Shanghai', 'Suzuka', 'Miami'] })), { seasonDoc: { ...inStep, totalRaces: 4, endDate: ts('2027-04-25T05:00:00Z') } });
  const op = p.ops.find((o) => o.path === 'seasons/2027');
  assert.deepEqual(op, { kind: 'update', path: 'seasons/2027', data: { totalRaces: 5, endDate: cal[4].schedule.race } });
  assert.ok(p.changes.some((c) => c.kind === 'season' && /totalRaces 4 → 5/.test(c.detail)));
});

// ---- the script, against an in-memory database ----
function fakeDb(docs) {
  const store = new Map(Object.entries(docs));
  const writes = [];
  const doc = (p) => ({ path: p, get: async () => ({ exists: store.has(p), data: () => store.get(p) }) });
  return {
    store, writes,
    doc,
    collection: (name) => ({ where: (f, op, v) => ({ get: async () => ({ docs: [...store.entries()].filter(([k, d]) => k.startsWith(`${name}/`) && d[f] === v).map(([k, d]) => ({ id: k.split('/')[1], data: () => d })) }) }) }),
    batch: () => {
      const pending = [];
      return {
        create: (ref, data) => pending.push(['create', ref.path, data]),
        update: (ref, data) => pending.push(['update', ref.path, data]),
        commit: async () => {
          for (const [kind, p] of pending) if ((kind === 'create') === store.has(p)) throw new Error(`${kind} ${p}: precondition`);
          for (const [kind, p, data] of pending) { store.set(p, kind === 'create' ? data : { ...store.get(p), ...data }); writes.push(p); }
        },
      };
    },
  };
}
const seeded = (calendar, extra = {}) => fakeDb({
  'config/app': { currentSeason: SEASON },
  ...Object.fromEntries(stored(calendar).map((r) => [`races/${r.id}`, r.data])),
  ...extra,
});
const quiet = () => { const lines = []; return { lines, log: (l) => lines.push(String(l)) }; };

test('script: a dry run prints the diff, writes nothing and exits 1; in step exits 0', async () => {
  const db = seeded(provider({ circuits: ['Melbourne', 'Shanghai', 'Miami', 'Montreal'] }));
  const out = quiet();
  assert.equal(await reconcile(db, { apply: false }, { calendar: provider(), now: NOW, log: out.log }), 1);
  assert.deepEqual(db.writes, []);
  const text = out.lines.join('\n');
  assert.match(text, /ADDED \(1\)\n\s+japan_2027\s+round 3/);
  assert.match(text, /RENUMBERED \(2\)/);
  assert.match(text, /Dry run: 3 document\(s\) would be written/);
  const same = seeded(provider());
  assert.equal(await reconcile(same, { apply: false }, { calendar: provider(), now: NOW, log: quiet().log }), 0);
});

test('script: --apply writes the differences as Timestamps in one batch, and a second run finds nothing', async () => {
  const db = seeded(provider({ circuits: ['Melbourne', 'Shanghai', 'Miami', 'Montreal'] }), { 'seasons/2027': { totalRaces: 4 } });
  assert.equal(await reconcile(db, { apply: true }, { calendar: provider({ shift: { Montreal: 2 * DAY } }), now: NOW, log: quiet().log }), 0);
  assert.deepEqual(db.writes.slice().sort(), ['races/canada_2027', 'races/japan_2027', 'races/miami_2027', 'seasons/2027']);
  const japan = db.store.get('races/japan_2027');
  assert.equal(japan.round, 3);
  assert.equal(typeof japan.schedule.race.toMillis, 'function', 'a created race stores Timestamps');
  assert.equal(typeof db.store.get('races/canada_2027').schedule.race.toMillis, 'function', 'a moved race stores Timestamps');
  assert.equal(db.store.get('races/canada_2027').round, 5);
  assert.equal(db.store.get('seasons/2027').totalRaces, 5);
  assert.equal(typeof db.store.get('seasons/2027').endDate.toMillis, 'function');
  const again = quiet();
  assert.equal(await reconcile(db, { apply: true }, { calendar: provider({ shift: { Montreal: 2 * DAY } }), now: NOW, log: again.log }), 0);
  assert.equal(db.writes.length, 4, 'the second run wrote nothing');
  assert.match(again.lines.join('\n'), /In step/);
});

test('script: a refusal writes nothing even with --apply, and the locked weekend is read from config/lockState', async () => {
  const db = seeded(provider(), { 'config/lockState': { raceId: 'china_2027', aceLockUntil: ts('2027-03-29T00:00:00Z') } });
  const out = quiet();
  assert.equal(await reconcile(db, { apply: true }, { calendar: provider({ sprint: [], shift: { Suzuka: 7 * DAY } }), now: NOW, log: out.log }), 1);
  assert.deepEqual(db.writes, []);
  assert.match(out.lines.join('\n'), /REFUSED \(1\)\. Nothing was written, including the differences above/);
  // a lock state whose ceiling has passed protects nothing
  const stale = seeded(provider(), { 'config/lockState': { raceId: 'china_2027', aceLockUntil: ts('2026-12-01T00:00:00Z') } });
  assert.equal(await reconcile(stale, { apply: true }, { calendar: provider({ sprint: [] }), now: NOW, log: quiet().log }), 0);
  assert.equal(stale.store.get('races/china_2027').hasSprint, false);
});

test('script: no switched season, no run', async () => {
  const db = fakeDb({ 'config/app': {} });
  assert.equal(await reconcile(db, { apply: true }, { calendar: provider(), now: NOW, log: quiet().log }), 2);
  assert.deepEqual(db.writes, []);
});

// ---- checkRaceCalendar.js takes a season ----
test('the calendar check takes --season=YYYY or nothing, and has a pinned calendar for 2026 and 2027', () => {
  const { seasonArg, loadFixture } = require('../scripts/checkRaceCalendar.js');
  assert.deepEqual(seasonArg([]), { season: null });
  assert.deepEqual(seasonArg(['--season=2027']), { season: '2027' });
  for (const bad of [['--season=27'], ['--season='], ['--apply'], ['2027'], ['--season=2027', '--season=2026']]) assert.ok(seasonArg(bad).error, bad.join(' '));
  for (const season of ['2026', '2027']) {
    const races = loadFixture(season);
    assert.ok(races.length >= 20, `${season}: ${races.length} races`);
    const run = races.filter((r) => r.status !== 'cancelled');
    assert.equal(new Set(run.map((r) => r.round)).size, run.length, `${season}: one race a round`);
    assert.equal(new Set(races.map((r) => r.id)).size, races.length);
    for (const r of races) assert.equal(typeof r.hasSprint, 'boolean');
  }
  assert.deepEqual(loadFixture('2027').map((r) => r.round), Array.from({ length: loadFixture('2027').length }, (_, i) => i + 1));
  assert.throws(() => loadFixture('2031'), /no pinned calendar for 2031/);
});

test('the check script names no season of its own', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'scripts', 'checkRaceCalendar.js'), 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /['"`]20\d\d['"`]|races20\d\d/);
});
