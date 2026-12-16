// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test/*.test.js`.
//
// F-159: the calendar reconcile. The planner (season/reconcile.ts) is pure; the script
// (scripts/reconcileCalendar.js) is run here against a small in-memory database, with the calendar
// handed in, so there is no network and no emulator.
const test = require('node:test');
const assert = require('node:assert/strict');
const admin = require('firebase-admin');
if (admin.apps.length === 0) admin.initializeApp({ projectId: 'demo-f159' });
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildCalendar, cancelledRaceIds } = require('../lib/season/calendar.js');
const { planReconcile, protectedBecause, scheduleProblem, MAX_DROPS } = require('../lib/season/reconcile.js');
const { reconcile, parseArgs, planRecord } = require('../scripts/reconcileCalendar.js');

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
const plan = (calendar, live, extra = {}) => planReconcile({ season: SEASON, calendar, live, liveLockRaceId: null, cancelledIds: [], seasonDoc: null, nowMs: NOW, ...extra });
const kinds = (p) => p.changes.map((c) => `${c.kind}:${c.id}`).sort();
const opOf = (p, id) => p.ops.find((o) => o.path === `races/${id}`);
const withStatus = (live, id, status) => live.map((r) => (r.id === id ? { ...r, data: { ...r.data, status } } : r));
const FOUR = ['Melbourne', 'Shanghai', 'Miami', 'Montreal'];

test('a seeded season that matches the provider needs nothing, and stored Timestamps compare equal to ISO strings', () => {
  const cal = provider();
  const p = plan(cal, stored(cal));
  assert.deepEqual([p.changes, p.notes, p.refusals, p.ops], [[], [], [], []]);
});

test('before the season: an added race is created and every later race is renumbered', () => {
  const p = plan(provider(), stored(provider({ circuits: FOUR })));
  assert.deepEqual(kinds(p), ['added:japan_2027', 'renumbered:canada_2027', 'renumbered:miami_2027']);
  assert.deepEqual(p.refusals, []);
  assert.equal(opOf(p, 'japan_2027').kind, 'create');
  assert.equal(opOf(p, 'japan_2027').data.round, 3);
  assert.equal(opOf(p, 'japan_2027').data.status, 'upcoming');
  assert.deepEqual(opOf(p, 'miami_2027'), { kind: 'update', path: 'races/miami_2027', data: { round: 4 } });
  assert.deepEqual(opOf(p, 'canada_2027').data, { round: 5 });
  assert.equal(opOf(p, 'australia_2027'), undefined, 'an unchanged race is not written');
});

test('before the season: a race the provider marks cancelled is cancelled, keeps its round, and later races are renumbered', () => {
  const p = plan(provider({ circuits: FOUR }), stored(provider()), { cancelledIds: ['japan_2027'] });
  assert.deepEqual(kinds(p), ['dropped:japan_2027', 'renumbered:canada_2027', 'renumbered:miami_2027']);
  assert.deepEqual(opOf(p, 'japan_2027'), { kind: 'update', path: 'races/japan_2027', data: { status: 'cancelled' } });
  assert.deepEqual(opOf(p, 'miami_2027').data, { round: 3 });
  assert.deepEqual(opOf(p, 'canada_2027').data, { round: 4 });
  // the next run sees the cancelled document as settled: nothing to drop again, nothing to renumber
  const live = stored(provider()).map((r) => ({ ...r, data: { ...r.data, ...(r.id === 'japan_2027' ? { status: 'cancelled' } : r.id === 'miami_2027' ? { round: 3 } : r.id === 'canada_2027' ? { round: 4 } : {}) } }));
  const again = plan(provider({ circuits: FOUR }), live, { cancelledIds: ['japan_2027'] });
  assert.deepEqual([again.changes, again.refusals], [[], []]);
});

test('a race missing from the answer is not cancelled unless the provider says it is cancelled', () => {
  const p = plan(provider({ circuits: FOUR }), stored(provider()));
  assert.match(p.refusals.join('\n'), /japan_2027 \(round 3\) is missing from the provider's answer but is not marked cancelled there/);
  assert.deepEqual(p.ops, [], 'and the renumbering it would cause is not written either');
  // even on the provider's word, never more than MAX_DROPS at once
  assert.equal(MAX_DROPS, 2);
  const many = plan(provider({ circuits: ['Melbourne', 'Shanghai'] }), stored(provider()), { cancelledIds: ['japan_2027', 'miami_2027', 'canada_2027'] });
  assert.match(many.refusals.join('\n'), /3 races would be cancelled/);
  assert.deepEqual(many.ops, []);
  const two = plan(provider({ circuits: ['Melbourne', 'Shanghai', 'Suzuka'] }), stored(provider()), { cancelledIds: ['miami_2027', 'canada_2027'] });
  assert.deepEqual(two.refusals, []);
  assert.equal(two.ops.filter((o) => o.data.status === 'cancelled').length, 2);
  assert.match(plan([], stored(provider())).refusals[0], /no races/);
});

test('cancelledRaceIds: a cancelled meeting or a cancelled Race, never a test or another season', () => {
  const m = (key, name, circuit, extra = {}) => ({ meeting_key: key, meeting_name: name, circuit_short_name: circuit, year: 2027, ...extra });
  const meetings = [m(1, 'Pre-Season Testing', 'Sakhir', { is_cancelled: true }), m(2, 'Suzuka Race', 'Suzuka', { is_cancelled: true }), m(3, 'Miami Race', 'Miami'), m(4, 'Montreal Race', 'Montreal'), m(5, 'Old Race', 'Shanghai', { year: 2026, is_cancelled: true }), m(6, 'Somewhere Race', 'Nowhere', { is_cancelled: true })];
  const sessions = [{ meeting_key: 3, session_name: 'Race', is_cancelled: true }, { meeting_key: 4, session_name: 'Race' }, { meeting_key: 4, session_name: 'Practice 1', is_cancelled: true }];
  assert.deepEqual(cancelledRaceIds(2027, meetings, sessions), ['japan_2027', 'miami_2027']);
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

test('before the season: a move that reorders two races renumbers both', () => {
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
  const moved = on.changes.find((c) => c.kind === 'moved').detail;
  assert.match(moved, /fp3 .* → none/);
  assert.match(moved, /a session added or removed/);
  const off = plan(provider({ sprint: [] }), stored(provider()));
  assert.equal(opOf(off, 'china_2027').data.hasSprint, false);
  assert.deepEqual(Object.keys(opOf(off, 'china_2027').data.schedule).sort(), ['fp1', 'fp2', 'fp3', 'qualifying', 'race']);
});

test('a race is never left or created without the sessions the lock reads, or with one in the past', () => {
  const ok = { fp1: '2027-03-12T01:00:00Z', qualifying: '2027-03-13T05:00:00Z', race: '2027-03-14T05:00:00Z' };
  assert.equal(scheduleProblem(ok, false, NOW), null);
  assert.match(scheduleProblem({ fp1: ok.fp1, race: ok.race }, false, NOW), /no qualifying/);
  assert.match(scheduleProblem({ qualifying: ok.qualifying }, false, NOW), /no race/);
  assert.match(scheduleProblem(ok, true, NOW), /no sprintQualifying, sprint/);
  assert.match(scheduleProblem(ok, false, Date.parse('2027-03-13T00:00:00Z')), /its fp1 would already be in the past/);
  // the provider answers without Suzuka's qualifying: the schedule is not replaced, nothing is written
  const cal = provider().map((r) => (r.id === 'japan_2027' ? { ...r, schedule: Object.fromEntries(Object.entries(r.schedule).filter(([k]) => k !== 'qualifying')) } : r));
  const lost = plan(cal, stored(provider()));
  assert.match(lost.refusals.join('\n'), /japan_2027 would get a new schedule \(qualifying 2027-04-10T05:00Z → none\), but the provider's answer has no qualifying/);
  assert.deepEqual(lost.ops, []);
  // a sprint flag with no sprint sessions behind it
  const flag = plan(provider().map((r) => (r.id === 'miami_2027' ? { ...r, hasSprint: true } : r)), stored(provider()));
  assert.match(flag.refusals.join('\n'), /miami_2027 would get a new schedule \(format change\), but the provider's answer has no sprintQualifying, sprint/);
  // an added race the provider lists with a past session is not created as upcoming
  const late = plan(provider(), stored(provider({ circuits: FOUR })), { nowMs: Date.parse('2027-04-09T02:00:00Z') });
  assert.ok(late.refusals.length > 0);
  assert.deepEqual(late.ops, []);
  const past = plan(provider({ shift: { Melbourne: -80 * DAY } }), stored(provider({ circuits: ['Shanghai', 'Suzuka', 'Miami', 'Montreal'] })));
  assert.match(past.refusals.join('\n'), /australia_2027 would be created, but its .* would already be in the past/);
});

test('a renamed race and a changed circuit detail are written', () => {
  const cal = provider();
  const live = stored(cal).map((r) => (r.id === 'miami_2027' ? { ...r, data: { ...r.data, name: 'Old Name', city: 'Elsewhere', results: { kept: true } } } : r));
  const p = plan(cal, live);
  assert.deepEqual(kinds(p), ['details:miami_2027', 'renamed:miami_2027']);
  assert.deepEqual(opOf(p, 'miami_2027').data, { name: 'Miami Race', city: 'Miami' }, 'a field the seeder does not write is never touched');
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

test('a protected race is never written: whatever differs on it is a note', () => {
  // times restated on a completed race
  const noted = plan(provider({ shift: { Melbourne: 3600 * 1000 } }), withStatus(stored(provider()), 'australia_2027', 'completed'));
  assert.deepEqual([noted.changes, noted.refusals, noted.ops], [[], [], []]);
  assert.match(noted.notes[0], /australia_2027 \(completed\) left alone: .*race/);
  // the sprint flag of the locked weekend: noted, and a later race's move is still written
  const locked = plan(provider({ sprint: [], shift: { Montreal: 2 * DAY } }), stored(provider()), { liveLockRaceId: 'china_2027' });
  assert.match(locked.notes.join('\n'), /china_2027 \(the live locked weekend\) left alone: hasSprint true here, false there/);
  assert.deepEqual(locked.refusals, []);
  assert.deepEqual(locked.ops.map((o) => o.path), ['races/canada_2027']);
  // a completed race the provider no longer lists is not cancelled
  const gone = plan(provider({ circuits: ['Shanghai', 'Suzuka', 'Miami', 'Montreal'] }), withStatus(stored(provider()), 'australia_2027', 'completed'), { cancelledIds: ['australia_2027'] });
  assert.match(gone.notes.join('\n'), /australia_2027 \(completed\) left alone: it is not on the provider's calendar/);
  assert.equal(gone.ops.some((o) => o.path === 'races/australia_2027'), false);
});

test('once the season has started rounds are frozen: a difference is a note, an added race a refusal', () => {
  // round 1 is run; the monitor has cancelled Suzuka, so the provider's order numbers Miami 3 and Montreal 4
  let live = withStatus(withStatus(stored(provider()), 'australia_2027', 'completed'), 'japan_2027', 'cancelled');
  const p = plan(provider({ circuits: FOUR, shift: { Montreal: 2 * DAY } }), live, { cancelledIds: ['japan_2027'] });
  assert.deepEqual(p.refusals, []);
  assert.deepEqual(kinds(p), ['moved:canada_2027'], 'the date move is written');
  assert.deepEqual(Object.keys(opOf(p, 'canada_2027').data), ['schedule'], 'the round is not');
  assert.match(p.notes.join('\n'), /miami_2027 stays round 4 \(3 by the provider's order\): rounds are frozen/);
  // and that state is stable: the same run again changes nothing more than the move
  // a race added mid-season needs a person to place it
  live = withStatus(stored(provider({ circuits: FOUR })), 'australia_2027', 'completed');
  const added = plan(provider(), live);
  assert.match(added.refusals.join('\n'), /japan_2027 is on the provider's calendar .* the season has started and rounds are frozen: place it by hand/);
  assert.deepEqual(added.ops, []);
  // a weekend merely under way freezes them too
  const under = plan(provider({ shift: { Suzuka: 21 * DAY } }), stored(provider()), { nowMs: Date.parse('2027-03-12T02:00:00Z') });
  assert.equal(under.changes.some((c) => c.kind === 'renumbered'), false);
});

test('a cancelled race is never brought back', () => {
  const back = plan(provider(), withStatus(stored(provider()), 'japan_2027', 'cancelled'));
  assert.match(back.refusals.join('\n'), /japan_2027 is cancelled here but is on the provider's calendar/);
  assert.deepEqual(back.ops, []);
});

test('the result is checked: two races on one round, or rounds out of date order, refuse', () => {
  const live = stored(provider());
  // a cancelled document the provider does not list, sharing a round: fine, and left as it is
  const stray = { id: 'saudi_2027', data: { ...live[1].data, status: 'cancelled' } };
  const withStray = plan(provider(), [...live, stray]);
  assert.deepEqual([withStray.refusals, withStray.ops], [[], []]);
  // before the season a broken round is repaired by a plain renumber
  const broken = live.map((r) => (r.id === 'miami_2027' ? { ...r, data: { ...r.data, round: 2 } } : r));
  const fixed = plan(provider(), broken);
  assert.deepEqual([kinds(fixed), fixed.refusals], [['renumbered:miami_2027'], []]);
  // in season it is not written, and the standing fault is a refusal for a person
  const inSeason = plan(provider(), withStatus(broken, 'australia_2027', 'completed'));
  assert.match(inSeason.refusals.join('\n'), /china_2027 and miami_2027 would both be round 2/);
  // in season, a move that would put a later round before an earlier one refuses
  const order = plan(provider({ shift: { Suzuka: 21 * DAY } }), withStatus(live, 'australia_2027', 'completed'));
  assert.match(order.refusals.join('\n'), /round 4 \(miami_2027\) would not race after round 3 \(japan_2027\)/);
  assert.deepEqual(order.ops, []);
  // another season's document, or calendar, is refused outright
  assert.match(plan(provider(), [{ id: 'x_2026', data: { seasonId: '2026' } }]).refusals[0], /not a 2027 document/);
  assert.match(plan(provider(), [], { season: '2026' }).refusals[0], /is a 2027 race, not 2026/);
  assert.match(plan(provider(), [], { season: 'next' }).refusals[0], /four-digit/);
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
// `beforeCommit` runs once, after the first pass of the transaction body, to stand in for another
// writer; like Firestore, the body is then run again against what is there.
function fakeDb(docs, { beforeCommit } = {}) {
  const store = new Map(Object.entries(docs));
  const writes = [];
  let version = 0, interfere = beforeCommit;
  const snap = (p) => ({ exists: store.has(p), data: () => store.get(p) });
  const doc = (p) => ({ path: p, get: async () => snap(p) });
  const query = (name, f, v) => ({ get: async () => ({ docs: [...store.entries()].filter(([k, d]) => k.startsWith(`${name}/`) && d[f] === v).map(([k, d]) => ({ id: k.split('/')[1], data: () => d })) }) });
  return {
    store, writes, doc,
    collection: (name) => ({ where: (f, op, v) => query(name, f, v) }),
    runTransaction: async (fn) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const seen = version;
        const pending = [];
        const result = await fn({ get: (ref) => ref.get(), create: (ref, data) => pending.push(['create', ref.path, data]), update: (ref, data) => pending.push(['update', ref.path, data]) });
        if (interfere) { const go = interfere; interfere = null; go(store); version++; }
        if (seen !== version) continue;
        for (const [kind, p] of pending) if ((kind === 'create') === store.has(p)) throw new Error(`${kind} ${p}: precondition`);
        for (const [kind, p, data] of pending) { store.set(p, kind === 'create' ? data : { ...store.get(p), ...data }); writes.push(p); }
        return result;
      }
      throw new Error('too many attempts');
    },
  };
}
const seeded = (calendar, extra = {}, opts = {}) => fakeDb({
  'config/app': { currentSeason: SEASON },
  'seasons/2027': { totalRaces: calendar.length, startDate: ts(calendar[0].schedule.fp1), endDate: ts(calendar[calendar.length - 1].schedule.race) },
  ...Object.fromEntries(stored(calendar).map((r) => [`races/${r.id}`, r.data])),
  ...extra,
}, opts);
const quiet = () => { const lines = []; return { lines, log: (l) => lines.push(String(l)), text: () => lines.join('\n') }; };
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'f159-')), 'op', 'plan.json');
const dry = (db, prov, file, out = quiet()) => reconcile(db, { apply: false, planOut: file, planCheck: null }, { provider: prov, now: NOW, log: out.log });
const applyIt = (db, prov, file, out = quiet()) => reconcile(db, { apply: true, planOut: null, planCheck: file }, { provider: prov, now: NOW, log: out.log });
const prov = (opts, cancelledIds = []) => ({ calendar: provider(opts), cancelledIds });

test('script: arguments', () => {
  assert.deepEqual(parseArgs([]), { apply: false, planOut: null, planCheck: null });
  assert.deepEqual(parseArgs(['--plan-out=/x/plan.json']), { apply: false, planOut: '/x/plan.json', planCheck: null });
  assert.deepEqual(parseArgs(['--apply', '--plan-check=/x/plan.json']), { apply: true, planOut: null, planCheck: '/x/plan.json' });
  for (const bad of [['--apply'], ['--apply', '--plan-out=/x'], ['--plan-check=/x'], ['--apply=yes', '--plan-check=/x'], ['--plan-out'], ['--season=2026'], ['--apply', '--apply', '--plan-check=/x'], ['x']]) {
    assert.match(parseArgs(bad).error, /Nothing was written/, bad.join(' '));
  }
});

test('script: a dry run prints the diff, saves the plan and its document list, writes nothing and exits 0', async () => {
  const db = seeded(provider({ circuits: FOUR }));
  const out = quiet(), file = tmp();
  assert.equal(await dry(db, prov(), file, out), 0, 'a clean plan with differences is a successful dry run: the op can then be applied');
  assert.deepEqual(db.writes, []);
  assert.match(out.text(), /ADDED \(1\)\n\s+japan_2027\s+round 3/);
  assert.match(out.text(), /RENUMBERED \(2\)/);
  assert.match(out.text(), /Dry run: 4 document\(s\) would be written\. Plan saved to/);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.season, '2027');
  assert.deepEqual(saved.ops.map((o) => `${o.kind} ${o.path}`), ['update races/canada_2027', 'create races/japan_2027', 'update races/miami_2027', 'update seasons/2027']);
  assert.equal(saved.digest, planRecord('2027', saved.ops).digest);
  // the backup list names the race to be created, so the backup records it as absent and a rollback deletes it
  assert.deepEqual(fs.readFileSync(`${file}.paths`, 'utf8').trim().split('\n'), ['races/canada_2027', 'races/japan_2027', 'races/miami_2027', 'seasons/2027']);
  // sessions listed in another order are the same plan
  const shuffled = saved.ops.map((o) => (o.data.schedule ? { ...o, data: { ...o.data, schedule: Object.fromEntries(Object.entries(o.data.schedule).reverse()) } } : o));
  assert.equal(planRecord('2027', shuffled).digest, saved.digest);
  // a plan that does not write the season document does not list it for the rollback
  assert.deepEqual(planRecord('2027', [{ kind: 'update', path: 'races/x_2027', data: { round: 2 } }]).paths, ['races/x_2027']);
  // in step: exit 0, and the list still names the season document so the op's backup has something to take
  const same = seeded(provider()), f2 = tmp(), o2 = quiet();
  assert.equal(await dry(same, prov(), f2, o2), 0);
  assert.match(o2.text(), /In step/);
  assert.deepEqual(fs.readFileSync(`${f2}.paths`, 'utf8').trim().split('\n'), ['seasons/2027']);
  assert.equal(await applyIt(same, prov(), f2), 0);
  assert.deepEqual(same.writes, []);
});

test('script: the apply writes exactly the saved plan, as Timestamps, and a second op finds nothing', async () => {
  const db = seeded(provider({ circuits: FOUR })), file = tmp();
  const answer = prov({ shift: { Montreal: 2 * DAY } });
  assert.equal(await dry(db, answer, file), 0);
  assert.equal(await applyIt(db, answer, file), 0);
  assert.deepEqual(db.writes.slice().sort(), ['races/canada_2027', 'races/japan_2027', 'races/miami_2027', 'seasons/2027']);
  const japan = db.store.get('races/japan_2027');
  assert.equal(japan.round, 3);
  assert.equal(typeof japan.schedule.race.toMillis, 'function', 'a created race stores Timestamps');
  assert.equal(typeof db.store.get('races/canada_2027').schedule.race.toMillis, 'function', 'a moved race stores Timestamps');
  assert.equal(db.store.get('races/canada_2027').round, 5);
  assert.equal(db.store.get('seasons/2027').totalRaces, 5);
  assert.equal(typeof db.store.get('seasons/2027').endDate.toMillis, 'function');
  const again = quiet(), f2 = tmp();
  assert.equal(await dry(db, answer, f2, again), 0);
  assert.match(again.text(), /In step/);
  // the first op's plan is spent: applying it again is not the plan any more
  const stale = quiet();
  assert.equal(await applyIt(db, answer, file, stale), 1);
  assert.match(stale.text(), /NOT WRITTEN: this is not the plan the dry run saved/);
  assert.equal(db.writes.length, 4);
});

test('script: an apply whose provider answer differs from the dry run writes nothing', async () => {
  const db = seeded(provider({ circuits: FOUR })), file = tmp();
  assert.equal(await dry(db, prov(), file), 0);
  const out = quiet();
  assert.equal(await applyIt(db, prov({ shift: { Montreal: 2 * DAY } }), file, out), 1);
  assert.deepEqual(db.writes, []);
  assert.match(out.text(), /NOT WRITTEN/);
  // no plan, or another season's, cannot be applied
  assert.equal(await applyIt(db, prov(), path.join(path.dirname(file), 'missing.json')), 2);
  fs.writeFileSync(file, JSON.stringify({ season: '2026', digest: 'x', ops: [] }));
  assert.equal(await applyIt(db, prov(), file), 2);
  assert.deepEqual(db.writes, []);
});

test('script: a race that starts between the read and the commit is not written', async () => {
  const start = (store) => store.set('races/canada_2027', { ...store.get('races/canada_2027'), status: 'in_progress' });
  const file = tmp();
  assert.equal(await dry(seeded(provider()), prov({ shift: { Montreal: 2 * DAY } }), file), 0);
  const db = seeded(provider(), {}, { beforeCommit: start });
  const out = quiet();
  assert.equal(await applyIt(db, prov({ shift: { Montreal: 2 * DAY } }), file, out), 1, 'the body ran again, saw the race in progress, and the plan no longer matched');
  assert.deepEqual(db.writes, []);
  assert.equal(out.lines.filter((l) => /^CALENDAR RECONCILE/.test(l)).length, 1);
  assert.equal(out.lines.filter((l) => /NOT WRITTEN/.test(l)).length, 1, 'only the last attempt is printed');
  assert.doesNotMatch(out.text(), /Written:/, 'the attempt that did not stand never says it wrote');
  assert.equal(out.lines.filter((l) => /^provider:/.test(l)).length, 1);
});

test('script: a refusal exits 1 on the dry run, and the locked weekend is read from config/lockState', async () => {
  const db = seeded(provider(), { 'config/lockState': { raceId: 'china_2027', aceLockUntil: ts('2027-03-29T00:00:00Z') } });
  const out = quiet(), file = tmp();
  assert.equal(await dry(db, prov({ circuits: FOUR }), file, out), 1);
  assert.match(out.text(), /REFUSED \(1\)\. Nothing was written, including the differences above/);
  assert.match(out.text(), /locked weekend: china_2027/);
  assert.equal(fs.existsSync(file), false, 'a refused run saves no plan, so it cannot be applied');
  // the locked weekend is left alone while another race is corrected
  const f2 = tmp();
  assert.equal(await dry(db, prov({ sprint: [], shift: { Montreal: 2 * DAY } }), f2), 0);
  assert.equal(await applyIt(db, prov({ sprint: [], shift: { Montreal: 2 * DAY } }), f2), 0);
  assert.deepEqual(db.writes.slice().sort(), ['races/canada_2027', 'seasons/2027'], 'the last race moved, so the season\'s end date did too');
  assert.equal(db.store.get('races/china_2027').hasSprint, true);
  // a lock state whose ceiling has passed protects nothing
  const stale = seeded(provider(), { 'config/lockState': { raceId: 'china_2027', aceLockUntil: ts('2026-12-01T00:00:00Z') } }), f3 = tmp();
  assert.equal(await dry(stale, prov({ sprint: [] }), f3), 0);
  assert.equal(await applyIt(stale, prov({ sprint: [] }), f3), 0);
  assert.equal(stale.store.get('races/china_2027').hasSprint, false);
});

test('script: no switched season, no run', async () => {
  const db = fakeDb({ 'config/app': {} });
  assert.equal(await dry(db, prov(), tmp()), 2);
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

test('script: a commit that fails says nothing was written', async () => {
  const file = tmp();
  assert.equal(await dry(seeded(provider({ circuits: FOUR })), prov(), file), 0);
  const db = seeded(provider({ circuits: FOUR }));
  db.runTransaction = async (fn) => { await fn({ get: (ref) => ref.get(), create() {}, update() {} }); throw new Error('ALREADY_EXISTS'); };
  const out = quiet();
  await assert.rejects(applyIt(db, prov(), file, out), /ALREADY_EXISTS/);
  assert.doesNotMatch(out.text(), /Written:/);
});
