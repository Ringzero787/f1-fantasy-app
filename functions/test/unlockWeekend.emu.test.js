// F-199: a whole race weekend with a lineup unlock in it, rehearsed against the Firestore EMULATOR.
//
// The unit tests and rules-tests/lineupUnlock.integration.test.js cover the unlock itself on
// hand-written team documents. Nothing had run the sweep's re-lock and auto-fill of a closed
// unlock, or scored a race AFTER an unlock was used (the spec's "Not tested"). This file walks one
// 2027 season through four weekends with the deployed code (functions/lib, through lib/index.js):
//
//   round 1  a normal weekend: lock, qualifying scored, unlock, a sale and a buy, the close, the
//            re-lock (and the auto-fill of a seat left empty), the race, the reopening
//   round 2  a sprint weekend: the same, with the sprint scored first and the ace pick sold
//   round 3  a third unlock, with a constructor swap
//   round 4  a fourth unlock is refused
//
// Three teams start with the same lineup: ONE uses the unlock and swaps a pick, CONTROL never
// unlocks, EMPTY sells a pick during the unlock and leaves the seat open for the sweep to fill.
// Rounds 1 and 2 are checked against totals worked out by hand from the fixture results (the
// arithmetic is in the comments beside each number).
// The three tests are one season, in order: a failure in an earlier round fails the later ones too.
//
// What is real: autoLockTeams (both the first lock and the F-199 re-lock), autoUnlockTeams,
// createTeamSecure, buildTeamSecure, unlockLineupSecure, applyLineupSecure, removeDriverSecure,
// addDriverSecure, removeConstructorSecure, setConstructorSecure, approveRaceResults,
// handleQualifyingScoring, handleSprintScoring and onRaceCompleted, each called through the
// function object the platform would call. What is staged, because the real path needs the timing
// feed or the platform: see STAGED below. The clock is a moved `Date`, never a rewritten schedule.
//
// Run with `npm run test:unlock-weekend` (scripts/ops/run-rules-tests.sh starts the pinned emulator
// jar on a loopback port and runs this file). Never against a real project: without
// FIRESTORE_EMULATOR_HOST it skips, so `node --test functions/test/*.test.js` needs no emulator; it
// refuses an emulator host that is not loopback and a project id that is not demo-.
const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('node:util');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-undercut-rehearsal';
if (!EMU) {
  test('lineup unlock: a whole weekend on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set: run `npm run test:unlock-weekend`' }, () => {});
  return;
}
// A check of the constant only; the guard that matters is on the initialised app, below.
if (!PROJECT.startsWith('demo-')) throw new Error(`refusing to run: project ${PROJECT} is not a demo- project`);
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: FIRESTORE_EMULATOR_HOST (${EMU}) is not a loopback address`);

// firebase-functions-test sets FIREBASE_CONFIG / GCLOUD_PROJECT, which lib/index.js's initializeApp reads.
const fft = require('firebase-functions-test')({ projectId: PROJECT, storageBucket: `${PROJECT}.appspot.com` });
const admin = require('firebase-admin');
const fns = require('../lib/index.js'); // the deployed entry point
const { handleQualifyingScoring, handleSprintScoring } = require('../lib/scoring/calculatePoints.js');
if (!String(admin.app().options.projectId).startsWith('demo-')) throw new Error(`refusing to run: the app is on project ${admin.app().options.projectId}`);

const db = admin.firestore();
const { Timestamp } = admin.firestore;

/*
 * STAGED: every document or field this file writes directly, because the real writer cannot run here.
 *   config/app.currentSeason, seasons/2027 (priceModel, priceBase)   the season rollover and wipe
 *   drivers/*, constructors/*                                        the market (invented ids)
 *   races/* (2026 history, the 2027 calendar)                        seedData and syncSchedule
 *   leagues/rehearsal-league and its three member documents          the league callables
 *   races/{id}.results.qualifyingResults, .qualifyingScored          checkQualifyingResults (timing feed)
 *   races/{id}.results.sprintResults, .sprintScored                  checkSprintResults (timing feed)
 *   pendingResults/{id}                                              checkOpenF1Results (timing feed)
 *   fantasyTeams/{id}.aceDriverId                                    the app's own direct write (rules)
 *   the onRaceCompleted event                                        delivered by hand: the race
 *     document read before and after approveRaceResults' own write, as the trigger receives it
 * Everything else on a team, the race status, config/lockState, raceScores, prices, snapshots and
 * league standings is written by the code under test.
 */

// ── the clock ──────────────────────────────────────────────────────────────────────────────────
// The code reads Date.now(), new Date() and Timestamp.now(). `Date` is replaced by a subclass with
// an offset, so the season's schedule stays put and time moves, forwards only.
const RealDate = Date;
let clockOffset = 0;
class RehearsalDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(RealDate.now() + clockOffset); else super(...args); }
  static now() { return RealDate.now() + clockOffset; }
  static [Symbol.hasInstance](v) { return Object.prototype.toString.call(v) === '[object Date]'; }
}
global.Date = RehearsalDate;
const ms = (iso) => RealDate.parse(iso);
function clockTo(iso) {
  const target = ms(iso);
  assert.ok(target >= Date.now() - 5000, `the rehearsal clock only moves forwards (${iso})`);
  clockOffset = target - RealDate.now();
}
const T = (iso) => Timestamp.fromMillis(ms(iso));
const HOUR = 3600 * 1000;

// ── the market: 22 invented drivers in 11 constructors (p01 and p02 drive for k01, and so on) ──
const pad = (n) => String(n).padStart(2, '0');
const DRIVERS = Array.from({ length: 22 }, (_, i) => `p${pad(i + 1)}`);
const ctorOf = (driverId) => `k${pad(Math.ceil(Number(driverId.slice(1)) / 2))}`;
const CTORS = Array.from({ length: 11 }, (_, i) => `k${pad(i + 1)}`);
const DRIVER_PRICE = [300, 280, 240, 220, 200, 180, 160, 150, 140, 130, 120, 110, 100, 90, 80, 70, 60, 50, 40, 30, 20, 10];
const CTOR_PRICE = [250, 230, 210, 190, 170, 150, 130, 110, 90, 70, 50];
const LAPS = 60;

// ── the 2027 calendar ──────────────────────────────────────────────────────────────────────────
const R1 = { id: 'harbour_2027', name: 'Harbour', round: 1, qualifying: '2027-03-13T05:00:00Z', race: '2027-03-14T04:00:00Z' };
const R2 = { id: 'ridge_2027', name: 'Ridge', round: 2, sprintQualifying: '2027-03-19T07:30:00Z', sprint: '2027-03-20T03:00:00Z', qualifying: '2027-03-20T07:00:00Z', race: '2027-03-21T07:00:00Z' };
const R3 = { id: 'delta_2027', name: 'Delta', round: 3, qualifying: '2027-03-27T06:00:00Z', race: '2027-03-28T05:00:00Z' };
const R4 = { id: 'mesa_2027', name: 'Mesa', round: 4, qualifying: '2027-04-03T06:00:00Z', race: '2027-04-04T05:00:00Z' };
const R5 = { id: 'canyon_2027', name: 'Canyon', round: 5, qualifying: '2027-05-01T06:00:00Z', race: '2027-05-02T05:00:00Z' };
const R6 = { id: 'summit_2027', name: 'Summit', round: 6, qualifying: '2027-05-15T06:00:00Z', race: '2027-05-16T05:00:00Z' };
const raceDoc = (r) => ({
  id: r.id, name: r.name, round: r.round, seasonId: '2027', status: 'upcoming', hasSprint: !!r.sprint,
  schedule: {
    qualifying: T(r.qualifying), race: T(r.race),
    ...(r.sprint ? { sprintQualifying: T(r.sprintQualifying), sprint: T(r.sprint) } : {}),
  },
});

// ── results, in the shapes the ingestion stores ────────────────────────────────────────────────
const qualiRows = (order) => order.map((driverId, i) => ({ position: i + 1, driverId, constructorId: ctorOf(driverId) }));
/** Finishers in order; `out` are retirements ({ id, laps }); the grid is the qualifying order. */
function raceRows(finishers, grid, { out = [], fastest = null } = {}) {
  const rows = finishers.map((driverId, i) => ({
    position: i + 1, driverId, constructorId: ctorOf(driverId), gridPosition: grid.indexOf(driverId) + 1,
    status: 'finished', fastestLap: driverId === fastest, laps: LAPS,
  }));
  for (const o of out) rows.push({ position: 0, driverId: o.id, constructorId: ctorOf(o.id), gridPosition: grid.indexOf(o.id) + 1, status: 'dnf', fastestLap: false, laps: o.laps });
  return rows;
}
const without = (ids, ...gone) => ids.filter((id) => !gone.includes(id));

// Round 1. Qualifying in number order. p02 passes p01 for the win; p08 retires on lap 30 of 60 and
// everyone behind him gains a place; p03 sets the fastest lap.
const Q1 = DRIVERS;
const RACE1 = raceRows(['p02', 'p01', ...without(DRIVERS, 'p01', 'p02', 'p08')], Q1, { out: [{ id: 'p08', laps: 30 }], fastest: 'p03' });

// Round 2 (sprint). Sprint: p05 p01 p03 p02 p20 p21 p06 p07 in the points, p08 retires.
const SPRINT2_TOP = ['p05', 'p01', 'p03', 'p02', 'p20', 'p21', 'p06', 'p07'];
const SPRINT2 = [
  ...[...SPRINT2_TOP, ...without(DRIVERS, ...SPRINT2_TOP, 'p08')].map((driverId, i) => ({ position: i + 1, driverId, status: 'finished' })),
  { position: 0, driverId: 'p08', status: 'dnf' },
];
// Qualifying: p03 on pole, p21 up in 14th, p20 16th (the last place that scores), p14 down in 17th.
const Q2 = ['p03', 'p01', 'p02', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11', 'p12', 'p13', 'p21', 'p15', 'p20', 'p14', 'p16', 'p17', 'p18', 'p19', 'p22'];
// Race: p01 takes the lead from p03, p15 passes p21, nobody retires, p01 has the fastest lap.
const RACE2 = raceRows(['p01', 'p03', 'p02', 'p04', 'p05', 'p06', 'p07', 'p08', 'p09', 'p10', 'p11', 'p12', 'p13', 'p15', 'p21', 'p20', 'p14', 'p16', 'p17', 'p18', 'p19', 'p22'], Q2, { fastest: 'p01' });

// Rounds 3 and 4: number order throughout.
const Q3 = DRIVERS;
const RACE3 = raceRows(DRIVERS, Q3, { fastest: 'p01' });
const Q4 = DRIVERS;

// A constructor's race points, restated from the rules guide (not imported from the code under
// test): for each of its cars that finished, the place points plus 23 minus the place.
const PLACE_POINTS = [45, 37, 33, 29, 26, 23, 20, 17, 14, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
const handConstructorRace = (rows, ctorId) => rows
  .filter((r) => r.constructorId === ctorId && r.status === 'finished')
  .reduce((s, r) => s + (PLACE_POINTS[r.position - 1] ?? 0) + (23 - r.position), 0);

// ── the people ─────────────────────────────────────────────────────────────────────────────────
const LEAGUE = 'rehearsal-league';
const UID = { one: 'uid-one', control: 'uid-control', empty: 'uid-empty' };
const TEAM = {}; // filled by createTeamSecure
const LINEUP = { drivers: ['p03', 'p08', 'p12', 'p15', 'p20'], ctor: 'k04' }; // $610 + $190 of $1000
const as = (uid) => ({ auth: { uid, token: {} } });

const { autoLockTeams, autoUnlockTeams, onRaceCompleted, approveRaceResults,
  createTeamSecure, buildTeamSecure, unlockLineupSecure, applyLineupSecure,
  removeDriverSecure, addDriverSecure, removeConstructorSecure, setConstructorSecure } = fns;

// ── what the code logs ─────────────────────────────────────────────────────────────────────────
// console.error is kept: the scorer reports a failed reconciliation, a failed auto-fill or a failed
// league write there and carries on, so an error line is a finding even when every number is right.
const errorLines = [];
const quiet = process.env.REHEARSAL_VERBOSE !== '1';
const realConsole = { log: console.log, info: console.info, warn: console.warn, error: console.error };
if (quiet) { console.log = () => {}; console.info = () => {}; console.warn = () => {}; }
console.error = (...args) => { errorLines.push(util.format(...args)); if (!quiet) realConsole.error(...args); };
function noErrorsLogged(where) {
  const seen = errorLines.splice(0);
  assert.deepEqual(seen, [], `the server logged errors during ${where}`);
}

// ── helpers ────────────────────────────────────────────────────────────────────────────────────
const data = async (path) => (await db.doc(path).get()).data();
const team = (who) => data(`fantasyTeams/${TEAM[who]}`);
const pick = (t, id) => (t.drivers || []).find((d) => d.driverId === id);
const ctor = (t) => (Object.prototype.hasOwnProperty.call(t, 'constructor') ? t.constructor : null);
const seasonTotal = (t) => (t.totalPoints || 0) + (t.lockedPoints || 0);
const heldPoints = (t) => (t.drivers || []).reduce((s, d) => s + (d.pointsScored || 0), 0) + (ctor(t)?.pointsScored || 0);
const driverPoints = (t) => Object.fromEntries((t.drivers || []).map((d) => [d.driverId, d.pointsScored]).sort());
const price = async (coll, id) => (await data(`${coll}/${id}`)).price;
const refuses = (promise, code, pattern) => assert.rejects(promise, (e) => {
  assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`);
  assert.match(e.message, pattern);
  return true;
});

const lockSweep = () => autoLockTeams.run({});
const unlockSweep = () => autoUnlockTeams.run({});
const unlock = (who, uid = UID[who]) => unlockLineupSecure.run({ teamId: TEAM[who] }, as(uid));

/** Stand-in for checkQualifyingResults: its two writes, then the scorer it calls. */
async function qualifyingScored(race, order) {
  const ref = db.doc(`races/${race.id}`);
  await ref.update({ 'results.qualifyingResults': qualiRows(order), qualifyingScored: true });
  await handleQualifyingScoring(race.id, (await ref.get()).data());
}
/** Stand-in for checkSprintResults: its two writes, then the scorer it calls. */
async function sprintScored(race, rows) {
  await db.doc(`races/${race.id}`).update({ 'results.sprintResults': rows, sprintScored: true });
  await handleSprintScoring(race.id, rows, { seasonId: '2027', round: race.round });
}
/**
 * Stand-in for checkOpenF1Results' fetch (the pendingResults document), then the real approval,
 * then the real scoring trigger with the race document as it stood before and after that write.
 */
async function raceApprovedAndScored(race, { raceResults, qualifying, sprint = null, fastest }) {
  const ref = db.doc(`races/${race.id}`);
  await db.doc(`pendingResults/${race.id}`).set({
    raceId: race.id, round: race.round, raceName: race.name, status: 'pending', warnings: [], totalLaps: LAPS,
    results: { raceResults, qualifyingResults: qualiRows(qualifying), ...(sprint ? { sprintResults: sprint } : {}), fastestLap: fastest },
  });
  const before = await ref.get();
  await approveRaceResults.run({ data: { raceId: race.id }, auth: { uid: 'rehearsal-admin', token: { admin: true } } });
  const after = await ref.get();
  assert.equal(before.data().status, 'in_progress');
  assert.equal(after.data().status, 'completed');
  await onRaceCompleted.run({ before, after }, { params: { raceId: race.id } });
  await new Promise((done) => setTimeout(done, 300)); // the market cache rebuild is not awaited by the scorer
  return { before, after };
}

async function seed() {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  if (!res.ok) throw new Error(`could not clear the emulator: ${res.status}`);
  const batch = db.batch();
  batch.set(db.doc('config/app'), { currentSeason: '2027' });
  batch.set(db.doc('seasons/2027'), { id: '2027', isActive: true, priceModel: 'expected', priceBase: { driverTotal: DRIVER_PRICE.reduce((s, p) => s + p, 0), round: 1 } });
  DRIVERS.forEach((id, i) => batch.set(db.doc(`drivers/${id}`), { id, name: `Pilot ${id.slice(1)}`, shortName: id.toUpperCase(), constructorId: ctorOf(id), price: DRIVER_PRICE[i], previousPrice: DRIVER_PRICE[i], fantasyPoints: 0, isActive: true }));
  CTORS.forEach((id, i) => batch.set(db.doc(`constructors/${id}`), { id, name: `Works ${id.slice(1)}`, shortName: id.toUpperCase(), price: CTOR_PRICE[i], previousPrice: CTOR_PRICE[i], fantasyPoints: 0, isActive: true }));
  // Five 2026 races, so the 2027 price board has the history it prices from (as it will in March).
  for (let j = 0; j < 5; j++) {
    const order = [...DRIVERS];
    [order[2 * j], order[2 * j + 1]] = [order[2 * j + 1], order[2 * j]];
    batch.set(db.doc(`races/past${j + 1}_2026`), {
      id: `past${j + 1}_2026`, name: `Past ${j + 1}`, round: 19 + j, seasonId: '2026', status: 'completed', hasSprint: false, totalLaps: LAPS,
      schedule: { qualifying: T(`2026-11-${pad(1 + 7 * j)}T05:00:00Z`), race: T(`2026-11-${pad(2 + 7 * j)}T05:00:00Z`) },
      qualifyingScored: true, pricesApplied: true,
      results: { raceResults: raceRows(order, DRIVERS), qualifyingResults: qualiRows(DRIVERS) },
    });
  }
  for (const r of [R1, R2, R3, R4, R5, R6]) batch.set(db.doc(`races/${r.id}`), raceDoc(r));
  batch.set(db.doc(`leagues/${LEAGUE}`), { name: 'Rehearsal League', ownerId: UID.one, settings: { lockDeadline: 'qualifying' } });
  for (const [who, uid] of Object.entries(UID)) batch.set(db.doc(`leagues/${LEAGUE}/members/${uid}`), { userId: uid, displayName: `Manager ${who}`, status: 'approved', totalPoints: 0 });
  await batch.commit();
}

async function newTeam(who) {
  const made = await createTeamSecure.run({ name: `Rehearsal ${who}`, leagueId: LEAGUE }, as(UID[who]));
  TEAM[who] = made.teamId;
  await buildTeamSecure.run({ teamId: made.teamId, driverIds: LINEUP.drivers, constructorId: LINEUP.ctor, contractLength: 6 }, as(UID[who]));
}

/** After the race: the weekend's markers are gone, the season's count is what it was. */
async function reopenedWith(who, used, raceIds) {
  const t = await team(who);
  assert.equal(t.isLocked, false, `${who} reopened`);
  assert.equal(t.lockStatus.canModify, true);
  assert.equal(t.lockStatus.unlockedRaceId, null, `${who}: the weekend's unlock marker is cleared`);
  assert.equal(t.lockStatus.unlockedUntil, null);
  assert.equal(t.lockStatus.aceLockTime, null);
  if (used === 0) assert.equal(t.lockStatus.unlocks, undefined, `${who} never unlocked`);
  else assert.deepEqual(t.lockStatus.unlocks, { season: '2027', used, raceIds }, `${who}: the season's count stays`);
}

test.before(seed);
test.after(async () => { global.Date = RealDate; Object.assign(console, realConsole); await fft.cleanup(); });

// ════════════════════════════════════════════════════════════════════════════════════════════
test('round 1, a normal weekend: lock, qualifying, unlock, a swap, the close, the re-lock, the race', async (t) => {
  // Friday night: three managers build the same lineup at the opening prices.
  clockTo('2027-03-13T02:00:00Z');
  for (const who of ['one', 'control', 'empty']) await newTeam(who);
  let one = await team('one');
  assert.equal(one.isLocked, false);
  assert.equal(one.budget, 200, '$1000 less 240 + 150 + 110 + 80 + 30 and the $190 constructor');
  assert.deepEqual(one.drivers.map((d) => d.contractLength), [6, 6, 6, 6, 6]);

  // 1. The lock. The sweep locks from one hour before qualifying, not earlier.
  clockTo('2027-03-13T03:59:00Z');
  await lockSweep();
  assert.equal((await team('one')).isLocked, false, '61 minutes before qualifying is too early');
  assert.equal((await data(`races/${R1.id}`)).status, 'upcoming');

  clockTo('2027-03-13T04:15:00Z');
  await lockSweep();
  for (const who of ['one', 'control', 'empty']) {
    const tm = await team(who);
    assert.equal(tm.isLocked, true, `${who} is locked at qualifying`);
    assert.equal(tm.lockStatus.canModify, false);
    assert.equal(tm.lockStatus.lockReason, 'Locked for Harbour qualifying');
    assert.equal(tm.lockStatus.aceLockTime.toMillis(), ms(R1.race));
    assert.equal(tm.lockStatus.nextUnlockTime.toMillis(), ms(R1.race) + 24 * HOUR, 'the failsafe ceiling');
    assert.equal(tm.lockStatus.aceQualiKey, `quali_${R1.id}`);
    assert.equal(tm.lockStatus.aceSprintKey, null);
  }
  assert.equal((await data(`races/${R1.id}`)).status, 'in_progress');
  assert.equal((await data('config/lockState')).raceId, R1.id);
  await refuses(applyLineupSecure.run({ teamId: TEAM.one, sellDrivers: ['p12'], buyDrivers: [{ id: 'p13' }] }, as(UID.one)), 'failed-precondition', /Team is locked/);

  // 3a. Qualifying has been run but not scored: no unlock yet.
  clockTo('2027-03-13T06:10:00Z');
  await refuses(unlock('one'), 'failed-precondition', /Unlocks open once qualifying has been scored/);
  assert.equal((await team('one')).isLocked, true);

  // 2. Qualifying is scored. Places 1 to 16 score floor((23 - place) / 4).
  clockTo('2027-03-13T06:20:00Z');
  await qualifyingScored(R1, Q1);
  for (const who of ['one', 'control', 'empty']) {
    const tm = await team(who);
    // p03 3rd = 5, p08 8th = 3, p12 12th = 2, p15 15th = 2, p20 20th = 0
    assert.deepEqual(driverPoints(tm), { p03: 5, p08: 3, p12: 2, p15: 2, p20: 0 }, who);
    assert.equal(ctor(tm).pointsScored, 7, 'k04: p07 7th = 4, p08 8th = 3');
    assert.equal(tm.totalPoints, 19, '12 from the drivers + 7 from the constructor');
    assert.deepEqual(tm.scoredRaces, [`quali_${R1.id}`]);
  }

  // 3b. The unlock: one of three, open until one hour before the race.
  clockTo('2027-03-13T06:30:00Z');
  await refuses(unlock('one', UID.control), 'permission-denied', /Not your team/);
  const opened = await unlock('one');
  assert.deepEqual(opened, { success: true, raceId: R1.id, used: 1, limit: 3, closesAt: ms(R1.race) - HOUR });
  one = await team('one');
  assert.equal(one.isLocked, false);
  assert.equal(one.lockStatus.canModify, true);
  assert.equal(one.lockStatus.unlockedRaceId, R1.id);
  assert.equal(one.lockStatus.unlockedUntil.toMillis(), ms(R1.race) - HOUR);
  assert.deepEqual(one.lockStatus.unlocks, { season: '2027', used: 1, raceIds: [R1.id] });
  assert.equal(one.lockStatus.aceLockTime.toMillis(), ms(R1.race), 'the weekend stamp is left alone');
  await refuses(unlock('one'), 'failed-precondition', /already open/);
  assert.equal((await unlock('empty')).used, 1);
  assert.equal((await team('control')).isLocked, true, 'a team that does not ask stays locked');
  await refuses(applyLineupSecure.run({ teamId: TEAM.control, sellDrivers: ['p12'], buyDrivers: [{ id: 'p13' }] }, as(UID.control)), 'failed-precondition', /Team is locked/);

  // The 15-minute sweep runs all weekend. It must leave an open unlock alone.
  clockTo('2027-03-13T06:45:00Z');
  await lockSweep();
  assert.equal((await team('one')).isLocked, false, 'the sweep does not close an open unlock');
  assert.equal((await team('empty')).isLocked, false);

  // 4. ONE sells p12 ($110) and buys p13 ($100) in one save. EMPTY sells p12 and buys nobody.
  clockTo('2027-03-13T07:00:00Z');
  const saved = await applyLineupSecure.run({ teamId: TEAM.one, sellDrivers: ['p12'], buyDrivers: [{ id: 'p13', contractLength: 6 }] }, as(UID.one));
  assert.equal(saved.success, true);
  assert.deepEqual(saved.sales.map((s) => [s.id, s.saleReturn, s.earlyTermFee, s.bankedPoints]), [['p12', 110, 0, 2]], 'no race held yet, so no fee');
  one = await team('one');
  assert.deepEqual(one.drivers.map((d) => d.driverId).sort(), ['p03', 'p08', 'p13', 'p15', 'p20']);
  assert.equal(one.budget, 210, '200 + 110 for p12 - 100 for p13');
  assert.equal(pick(one, 'p13').purchasePrice, 100);
  assert.equal(pick(one, 'p13').pointsScored, 0, 'the new pick starts at zero, although p13 qualified 13th (2 points)');
  assert.equal(one.lockedPoints, 2, "p12's qualifying points are banked");
  assert.equal(one.totalPoints, 17);
  assert.deepEqual(one.scoredRaces, [`quali_${R1.id}`]);
  const sold = await removeDriverSecure.run({ teamId: TEAM.empty, driverId: 'p12' }, as(UID.empty));
  assert.deepEqual([sold.saleReturn, sold.bankedPoints, sold.newBudget], [110, 2, 310]);
  assert.equal((await team('empty')).drivers.length, 4, 'a seat is left empty');

  // 5. The close, one hour before the race. A sweep a minute early changes nothing...
  clockTo('2027-03-14T02:59:00Z');
  await lockSweep();
  assert.equal((await team('one')).isLocked, false, '61 minutes before the race the unlock is still open');
  // ...from the close the roster callables refuse on the clock, before any sweep has run...
  clockTo('2027-03-14T03:01:00Z');
  await refuses(applyLineupSecure.run({ teamId: TEAM.one, sellDrivers: ['p13'], buyDrivers: [{ id: 'p12' }] }, as(UID.one)), 'failed-precondition', /unlock closed one hour before the race/);
  await refuses(addDriverSecure.run({ teamId: TEAM.empty, driverId: 'p12' }, as(UID.empty)), 'failed-precondition', /unlock closed one hour before the race/);
  await refuses(unlock('one'), 'failed-precondition', /already used an unlock this weekend/);
  assert.equal((await team('one')).isLocked, false, 'nothing has written the lock yet');
  // ...and the next sweep locks both teams again, filling the empty seat first.
  clockTo('2027-03-14T03:15:00Z');
  await lockSweep();
  for (const who of ['one', 'empty']) {
    const tm = await team(who);
    assert.equal(tm.isLocked, true, `${who} is locked again`);
    assert.equal(tm.lockStatus.canModify, false);
    assert.equal(tm.lockStatus.lockReason, 'Locked for Harbour');
    assert.equal(tm.lockStatus.unlockedUntil, null);
    assert.equal(tm.lockStatus.unlockedRaceId, R1.id, 'the weekend marker stays until the weekend is over');
    assert.equal(tm.lockStatus.nextUnlockTime.toMillis(), ms(R1.race) + 24 * HOUR);
    assert.equal(tm.lockStatus.aceLockTime.toMillis(), ms(R1.race));
    assert.deepEqual(tm.lockStatus.unlocks, { season: '2027', used: 1, raceIds: [R1.id] });
  }
  let empty = await team('empty');
  // No form on record yet, so the fill takes the cheapest driver not already held: p22 at $10.
  assert.deepEqual(empty.drivers.map((d) => d.driverId).sort(), ['p03', 'p08', 'p15', 'p20', 'p22']);
  assert.deepEqual([pick(empty, 'p22').isReservePick, pick(empty, 'p22').pointsScored, pick(empty, 'p22').purchasePrice], [true, 0, 10]);
  assert.equal(empty.budget, 300, '310 less $10 for p22');
  assert.equal(empty.lastAutoFill.raceId, R1.id);
  assert.equal(seasonTotal(empty), 19, 'the fill moves no points');

  // 6. The race. Finishers score the place points + (23 - place) + a point per place gained (or
  // lost); the fastest lap in the top ten is +1. p08 retires at half distance: -5.
  clockTo('2027-03-14T06:00:00Z');
  const delivered = await raceApprovedAndScored(R1, { raceResults: RACE1, qualifying: Q1, fastest: 'p03' });

  one = await team('one');
  // p03 3rd from 3rd: 33 + 20 + fastest lap 1 = 54 (59 with qualifying)
  // p08 retired lap 30 of 60: -5                    (-2 with qualifying)
  // p13 12th from 13th: 9 + 11 + 1 = 21             (bought after qualifying: 21 only)
  // p15 14th from 15th: 7 + 9 + 1 = 17              (19 with qualifying)
  // p20 19th from 20th: 2 + 4 + 1 = 7
  // k04: p07 7th = 20 + 16 = 36, p08 nothing        (43 with qualifying)
  assert.deepEqual(driverPoints(one), { p03: 59, p08: -2, p13: 21, p15: 19, p20: 7 });
  assert.equal(ctor(one).pointsScored, 43);
  assert.equal(one.lockedPoints, 2, "p12's banked qualifying points are untouched by the race");
  assert.equal(one.totalPoints, 147);
  assert.equal(seasonTotal(one), 149, 'qualifying 19 + race 130 (54 - 5 + 21 + 17 + 7 + 36)');
  assert.deepEqual(one.scoredRaces, [`quali_${R1.id}`, R1.id]);

  const control = await team('control');
  // the same, but p12 kept: 11th from 12th = 10 + 12 + 1 = 23 (25 with qualifying)
  assert.deepEqual(driverPoints(control), { p03: 59, p08: -2, p12: 25, p15: 19, p20: 7 });
  assert.equal(control.lockedPoints, 0);
  assert.equal(seasonTotal(control), 151, 'qualifying 19 + race 132');

  empty = await team('empty');
  // p22 (filled at the re-lock) 21st from 22nd: 0 + 2 + 1 = 3, and no qualifying points
  assert.deepEqual(driverPoints(empty), { p03: 59, p08: -2, p15: 19, p20: 7, p22: 3 });
  assert.equal(empty.lockedPoints, 2);
  assert.equal(seasonTotal(empty), 131, 'qualifying 19 + race 112 (54 - 5 + 3 + 17 + 7 + 36)');

  for (const who of ['one', 'control', 'empty']) {
    const tm = await team(who);
    assert.equal(tm.totalPoints, heldPoints(tm), `${who}: totalPoints is exactly what the held picks scored`);
    assert.equal(tm.racesSinceTransfer, 1);
  }
  // The weekend's own record and the league table agree with the hand totals.
  const snap = await data(`fantasyTeams/${TEAM.one}/raceSnapshots/${R1.id}`);
  assert.deepEqual([snap.phases.qualifying.points, snap.phases.race.points], [19, 130]);
  assert.equal(snap.phases.qualifying.entities.p12, 2, 'the qualifying record still names the pick that earned it');
  assert.equal(snap.phases.race.entities.p13, 21);
  const table = await data(`leagues/${LEAGUE}/raceResults/${R1.id}`);
  assert.deepEqual(Object.fromEntries(table.entries.map((e) => [e.userId, e.points])), { [UID.one]: 149, [UID.control]: 151, [UID.empty]: 131 });
  for (const [who, total] of [['one', 149], ['control', 151], ['empty', 131]]) {
    assert.equal((await data(`leagues/${LEAGUE}/members/${UID[who]}`)).totalPoints, total, `${who} in the league table`);
  }
  assert.equal((await db.doc('config/lockState').get()).exists, false, 'the weekend is no longer live');

  // Nothing is scored twice: the qualifying scorer run again and the race event delivered again
  // (the platform delivers at least once) change no points.
  const pointsBefore = {};
  for (const who of ['one', 'control', 'empty']) { const tm = await team(who); pointsBefore[who] = [tm.totalPoints, tm.lockedPoints, driverPoints(tm), ctor(tm).pointsScored, tm.scoredRaces]; }
  await handleQualifyingScoring(R1.id, delivered.after.data());
  await onRaceCompleted.run(delivered, { params: { raceId: R1.id } });
  for (const who of ['one', 'control', 'empty']) { const tm = await team(who); assert.deepEqual([tm.totalPoints, tm.lockedPoints, driverPoints(tm), ctor(tm).pointsScored, tm.scoredRaces], pointsBefore[who], `${who} after a repeat`); }

  // 7. One hour after the race is scored the unlock sweep reopens every team.
  clockTo('2027-03-14T06:30:00Z');
  await unlockSweep();
  assert.equal((await team('one')).isLocked, true, 'not before the hour is up');
  clockTo('2027-03-14T07:05:00Z');
  await unlockSweep();
  await reopenedWith('one', 1, [R1.id]);
  await reopenedWith('empty', 1, [R1.id]);
  await reopenedWith('control', 0);
  noErrorsLogged('round 1');
  t.diagnostic(`round 1 totals: one ${seasonTotal(one)}, control ${seasonTotal(control)}, empty ${seasonTotal(empty)}`);
});

// ════════════════════════════════════════════════════════════════════════════════════════════
test('round 2, a sprint weekend: the sprint alone opens nothing, the ace pick is sold, a constructor seat is filled', async (t) => {
  // Midweek: the round 1 race moved the market. ONE makes p20 the ace (the app's own write).
  clockTo('2027-03-17T12:00:00Z');
  const market = {};
  for (const id of ['p20', 'p21']) market[id] = await price('drivers', id);
  market.k04 = await price('constructors', 'k04');
  assert.ok(market.p20 <= 149, `fixture: p20 must be under the 2027 ace line, it is $${market.p20}`);
  assert.notDeepEqual([market.p20, market.p21, market.k04], [30, 20, 190], 'fixture: the round 1 price run should have moved these prices');
  await db.doc(`fantasyTeams/${TEAM.one}`).update({ aceDriverId: 'p20' }); // STAGED
  const start = { one: await team('one'), control: await team('control'), empty: await team('empty') };
  assert.deepEqual([seasonTotal(start.one), seasonTotal(start.control), seasonTotal(start.empty)], [149, 151, 131]);

  // 1. A sprint weekend locks at sprint qualifying.
  clockTo('2027-03-19T06:45:00Z');
  await lockSweep();
  for (const who of ['one', 'control', 'empty']) {
    const tm = await team(who);
    assert.equal(tm.isLocked, true, who);
    assert.equal(tm.lockStatus.lockReason, 'Locked for Ridge sprint qualifying');
    assert.equal(tm.lockStatus.aceSprintKey, `sprint_${R2.id}`);
    assert.equal(tm.lockStatus.aceLockTime.toMillis(), ms(R2.race));
    assert.equal(tm.lockStatus.unlockedRaceId, null);
  }

  // The sprint is run and scored (5 4 3 3 2 2 1 1, a retirement -3). It opens nothing by itself.
  clockTo('2027-03-20T04:10:00Z');
  await refuses(unlock('one'), 'failed-precondition', /Unlocks open once qualifying has been scored/);
  await sprintScored(R2, SPRINT2);
  await refuses(unlock('one'), 'failed-precondition', /Unlocks open once qualifying has been scored/);
  // ONE: p03 3rd = 3, p08 retired = -3, p13 0, p15 0, p20 5th = 2, doubled as the ace = 4
  assert.equal((await team('one')).totalPoints - start.one.totalPoints, 4);
  // CONTROL and EMPTY have no ace: 3 - 3 + 0 + 0 + 2
  assert.equal((await team('control')).totalPoints - start.control.totalPoints, 2);
  assert.equal((await team('empty')).totalPoints - start.empty.totalPoints, 2);

  // 2. Saturday qualifying is scored.
  clockTo('2027-03-20T08:10:00Z');
  await refuses(unlock('one'), 'failed-precondition', /Unlocks open once qualifying has been scored/);
  await qualifyingScored(R2, Q2);
  let one = await team('one');
  // p03 pole = 5, p08 8th = 3, p13 13th = 2, p15 15th = 2, p20 16th = 1 doubled = 2; k04 = 4 + 3
  assert.equal(one.totalPoints - start.one.totalPoints, 4 + 21, 'sprint 4 + qualifying 14 + 7');
  assert.equal(pick(one, 'p20').pointsScored, 13, 'round 1: 7, sprint: 4, qualifying: 2');
  assert.equal((await team('control')).totalPoints - start.control.totalPoints, 2 + 20, 'p12 12th = 2, p20 16th = 1: 13 + 7');
  assert.equal((await team('empty')).totalPoints - start.empty.totalPoints, 2 + 18, 'p22 last = 0: 11 + 7');

  // 3. Now it opens. The second of three for ONE and for EMPTY.
  clockTo('2027-03-20T08:30:00Z');
  const opened = await unlock('one');
  assert.deepEqual(opened, { success: true, raceId: R2.id, used: 2, limit: 3, closesAt: ms(R2.race) - HOUR });
  assert.equal((await unlock('empty')).used, 2);

  // 4. ONE sells the ace pick with the single-move callables, at today's prices. p20 has been held
  // for a race with five left on a six-race contract: the fee is 3% of the price for each.
  const fee20 = Math.floor(market.p20 * 0.03 * 5);
  const sale = await removeDriverSecure.run({ teamId: TEAM.one, driverId: 'p20' }, as(UID.one));
  assert.deepEqual([sale.saleReturn, sale.earlyTermFee, sale.bankedPoints], [market.p20 - fee20, fee20, 13]);
  const bought = await addDriverSecure.run({ teamId: TEAM.one, driverId: 'p21', contractLength: 6 }, as(UID.one));
  assert.equal(bought.driver.purchasePrice, market.p21, 'bought at the current price, not the opening $20');
  one = await team('one');
  assert.equal(one.budget, 210 + market.p20 - fee20 - market.p21);
  assert.equal(one.aceDriverId, null, 'selling the ace pick clears the ace');
  assert.equal(one.lockedPoints, 15, 'round 1: 2, and now p20: 13');
  assert.equal(pick(one, 'p21').pointsScored, 0, 'although p21 scored 2 in the sprint and 2 in qualifying');
  assert.equal(seasonTotal(one), 149 + 25, 'a sale and a buy move no points');

  // EMPTY sells its constructor and leaves the seat open.
  const feeK = Math.floor(market.k04 * 0.03 * 5);
  const soldCtor = await removeConstructorSecure.run({ teamId: TEAM.empty }, as(UID.empty));
  assert.deepEqual([soldCtor.saleReturn, soldCtor.earlyTermFee, soldCtor.bankedPoints], [market.k04 - feeK, feeK, 50], 'k04: round 1 43 + qualifying 7');
  let empty = await team('empty');
  assert.equal(ctor(empty), null);
  assert.equal(empty.budget, 300 + market.k04 - feeK);

  // 5. The close and the re-lock.
  clockTo('2027-03-21T05:59:00Z');
  await lockSweep();
  assert.equal((await team('one')).isLocked, false);
  clockTo('2027-03-21T06:00:00Z');
  await refuses(removeDriverSecure.run({ teamId: TEAM.one, driverId: 'p21' }, as(UID.one)), 'failed-precondition', /unlock closed one hour before the race/);
  await refuses(setConstructorSecure.run({ teamId: TEAM.empty, constructorId: 'k11' }, as(UID.empty)), 'failed-precondition', /unlock closed one hour before the race/);
  clockTo('2027-03-21T06:15:00Z');
  await lockSweep();
  for (const who of ['one', 'empty']) {
    const tm = await team(who);
    assert.equal(tm.isLocked, true, who);
    assert.equal(tm.lockStatus.unlockedUntil, null);
    assert.equal(tm.lockStatus.aceSprintKey, `sprint_${R2.id}`);
    assert.deepEqual(tm.lockStatus.unlocks, { season: '2027', used: 2, raceIds: [R1.id, R2.id] });
  }
  empty = await team('empty');
  const filled = ctor(empty);
  assert.ok(filled, 'the sweep filled the constructor seat');
  const filledPrice = await price('constructors', filled.constructorId);
  assert.deepEqual([filled.isReservePick, filled.pointsScored, filled.racesHeld, filled.purchasePrice], [true, 0, 0, filledPrice]);
  assert.equal(empty.budget, 300 + market.k04 - feeK - filledPrice);
  assert.equal(empty.lockedPoints, 52, 'round 1: 2, and now k04: 50');
  assert.equal(empty.lastAutoFill.constructorId, filled.constructorId);

  // 6. The race. Every pick held through round 1 now has a +1 loyalty bonus.
  clockTo('2027-03-21T09:30:00Z');
  const delivered = await raceApprovedAndScored(R2, { raceResults: RACE2, qualifying: Q2, sprint: SPRINT2, fastest: 'p01' });

  one = await team('one');
  // p03 2nd from pole: 37 + 21 - 1 + 1 = 58   (59 + 3 + 5 + 58 = 125)
  // p08 8th from 8th:  17 + 15 + 1 = 33       (-2 - 3 + 3 + 33 = 31)
  // p13 13th from 13th: 8 + 10 + 1 = 19       (21 + 0 + 2 + 19 = 42)
  // p15 14th from 15th: 7 + 9 + 1 + 1 = 18    (19 + 0 + 2 + 18 = 39)
  // p21 15th from 14th: 6 + 8 - 1 = 13        (bought after the sprint and qualifying: 13 only)
  // k04: p07 7th 36 + p08 8th 32 + 1 = 69     (43 + 7 + 69 = 119)
  assert.deepEqual(driverPoints(one), { p03: 125, p08: 31, p13: 42, p15: 39, p21: 13 });
  assert.equal(ctor(one).pointsScored, 119);
  assert.equal(one.lockedPoints, 15);
  assert.equal(one.totalPoints, 369);
  assert.equal(seasonTotal(one), 384, 'round 1 149 + sprint 4 + qualifying 21 + race 210');

  const control = await team('control');
  // p12 12th from 12th: 9 + 11 + 1 = 21; p20 16th from 16th: 5 + 7 + 1 = 13, no ace
  assert.deepEqual(driverPoints(control), { p03: 125, p08: 31, p12: 25 + 2 + 21, p15: 39, p20: 7 + 2 + 1 + 13 });
  assert.equal(seasonTotal(control), 385, 'round 1 151 + sprint 2 + qualifying 20 + race 212');

  empty = await team('empty');
  // p22 last from last: 0 + 1 + 1 = 2. The filled constructor scores the race only, no loyalty bonus.
  const filledRace = handConstructorRace(RACE2, filled.constructorId);
  assert.deepEqual(driverPoints(empty), { p03: 125, p08: 31, p15: 39, p20: 23, p22: 3 + 2 });
  assert.equal(ctor(empty).constructorId, filled.constructorId);
  assert.equal(ctor(empty).pointsScored, filledRace, 'the filled constructor scores from the race on');
  assert.equal(empty.lockedPoints, 52);
  assert.equal(seasonTotal(empty), 131 + 2 + 18 + 124 + filledRace, 'round 1 131 + sprint 2 + qualifying 18 + drivers 124 + the filled constructor');

  for (const who of ['one', 'control', 'empty']) { const tm = await team(who); assert.equal(tm.totalPoints, heldPoints(tm), who); }
  const snap = await data(`fantasyTeams/${TEAM.one}/raceSnapshots/${R2.id}`);
  assert.deepEqual([snap.phases.sprint.points, snap.phases.qualifying.points, snap.phases.race.points], [4, 21, 210]);
  const table = await data(`leagues/${LEAGUE}/raceResults/${R2.id}`);
  assert.deepEqual(Object.fromEntries(table.entries.map((e) => [e.userId, e.points])), { [UID.one]: 235, [UID.control]: 234, [UID.empty]: 144 + filledRace });
  assert.equal((await data(`leagues/${LEAGUE}/members/${UID.one}`)).totalPoints, 384);

  // Nothing twice: all three scorers again.
  const pointsBefore = {};
  for (const who of ['one', 'control', 'empty']) { const tm = await team(who); pointsBefore[who] = [tm.totalPoints, tm.lockedPoints, driverPoints(tm), ctor(tm).pointsScored]; }
  await handleSprintScoring(R2.id, SPRINT2, { seasonId: '2027', round: 2 });
  await handleQualifyingScoring(R2.id, delivered.after.data());
  await onRaceCompleted.run(delivered, { params: { raceId: R2.id } });
  for (const who of ['one', 'control', 'empty']) { const tm = await team(who); assert.deepEqual([tm.totalPoints, tm.lockedPoints, driverPoints(tm), ctor(tm).pointsScored], pointsBefore[who], `${who} after a repeat`); }

  // 7. Reopened, the count at two.
  clockTo('2027-03-21T10:35:00Z');
  await unlockSweep();
  await reopenedWith('one', 2, [R1.id, R2.id]);
  await reopenedWith('empty', 2, [R1.id, R2.id]);
  await reopenedWith('control', 0);
  noErrorsLogged('round 2');
  t.diagnostic(`round 2: p20 sold at $${market.p20} (fee $${fee20}), p21 bought at $${market.p21}; the sweep filled ${filled.constructorId} at $${filledPrice}, which scored ${filledRace}`);
  t.diagnostic(`season totals after round 2: one ${seasonTotal(one)}, control ${seasonTotal(control)}, empty ${seasonTotal(empty)}`);
});

// ════════════════════════════════════════════════════════════════════════════════════════════
test('rounds 3 and 4: the third unlock swaps the constructor, and a fourth in the season is refused', async () => {
  // Round 3.
  clockTo('2027-03-27T05:15:00Z');
  await lockSweep();
  assert.equal((await team('one')).isLocked, true);
  clockTo('2027-03-27T07:10:00Z');
  await qualifyingScored(R3, Q3);
  clockTo('2027-03-27T07:30:00Z');
  assert.equal((await unlock('one')).used, 3);

  // The cheapest other constructor, bought with the swap callable (it sells the held one itself).
  const before = await team('one');
  const k04 = ctor(before);
  const cheapest = (await db.collection('constructors').get()).docs.map((d) => ({ id: d.id, price: d.data().price }))
    .filter((c) => c.id !== 'k04').sort((a, b) => a.price - b.price || a.id.localeCompare(b.id))[0];
  const swap = await setConstructorSecure.run({ teamId: TEAM.one, constructorId: cheapest.id, contractLength: 6 }, as(UID.one));
  assert.equal(swap.bankedPoints, k04.pointsScored, 'everything k04 scored, this qualifying included, is banked');
  let one = await team('one');
  assert.deepEqual([ctor(one).constructorId, ctor(one).pointsScored, ctor(one).purchasePrice], [cheapest.id, 0, cheapest.price]);
  assert.equal(one.lockedPoints, before.lockedPoints + k04.pointsScored);
  assert.equal(seasonTotal(one), seasonTotal(before));

  clockTo('2027-03-28T04:15:00Z');
  await lockSweep();
  one = await team('one');
  assert.equal(one.isLocked, true);
  assert.deepEqual(one.lockStatus.unlocks, { season: '2027', used: 3, raceIds: [R1.id, R2.id, R3.id] });

  clockTo('2027-03-28T07:30:00Z');
  await raceApprovedAndScored(R3, { raceResults: RACE3, qualifying: Q3, fastest: 'p01' });
  one = await team('one');
  assert.equal(ctor(one).pointsScored, handConstructorRace(RACE3, cheapest.id), 'the new constructor scores the race only');
  assert.equal(one.lockedPoints, before.lockedPoints + k04.pointsScored);
  assert.equal(one.totalPoints, heldPoints(one));
  clockTo('2027-03-28T08:35:00Z');
  await unlockSweep();
  await reopenedWith('one', 3, [R1.id, R2.id, R3.id]);

  // Round 4: three used, so ONE stays locked; CONTROL, which has used none, may unlock.
  clockTo('2027-04-03T05:15:00Z');
  await lockSweep();
  clockTo('2027-04-03T07:10:00Z');
  await qualifyingScored(R4, Q4);
  clockTo('2027-04-03T07:30:00Z');
  await refuses(unlock('one'), 'resource-exhausted', /used all 3 of your lineup unlocks this season/);
  one = await team('one');
  assert.equal(one.isLocked, true);
  assert.equal(one.lockStatus.unlockedRaceId, null);
  assert.deepEqual(one.lockStatus.unlocks, { season: '2027', used: 3, raceIds: [R1.id, R2.id, R3.id] });
  await refuses(applyLineupSecure.run({ teamId: TEAM.one, sellDrivers: ['p03'] }, as(UID.one)), 'failed-precondition', /Team is locked/);
  assert.deepEqual(await unlock('control'), { success: true, raceId: R4.id, used: 1, limit: 3, closesAt: ms(R4.race) - HOUR });
  clockTo('2027-04-04T04:15:00Z');
  await lockSweep();
  assert.equal((await team('control')).isLocked, true);
  noErrorsLogged('rounds 3 and 4');
});
