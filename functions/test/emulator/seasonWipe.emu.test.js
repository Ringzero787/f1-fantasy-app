// F-196: the season wipe, end to end on the Firestore emulator (`npm --prefix functions run test:emulator`).
// Its own demo project: the emulator files run side by side and each clears its whole project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f196';
if (!EMU) {
  test('season wipe on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}

const admin = require('firebase-admin');
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const { Timestamp } = admin.firestore;
const { run: wipe } = require('../../scripts/seasonWipe.js');
const P = require('../../lib/pricing/expectedPrices.js');
const F = require('../fixtures/pricing2026Tail.json');

const CAL = [
  { id: 'bahrain_2027', seasonId: '2027', round: 1, name: 'Bahrain Grand Prix', status: 'upcoming', hasSprint: true, schedule: { fp1: '2027-03-12T11:30:00.000Z', race: '2027-03-14T15:00:00.000Z' } },
  { id: 'saudi_2027', seasonId: '2027', round: 2, name: 'Saudi Arabian Grand Prix', status: 'upcoming', hasSprint: false, schedule: { race: '2027-03-21T18:00:00.000Z' } },
];
const open = P.priceBoard({ season: '2027', round: 1, history: F.races, drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: null });
const mark = (reason) => ({ reason, markedAt: 'T', by: 'op' });

async function clearEmulator() {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
}

async function seed() {
  await clearEmulator();
  const w = db.batch();
  w.set(db.doc('config/app'), { currentSeason: '2026', minVersion: '2.3.2' });
  w.set(db.doc('config/gameRules'), { aceMaxPrice: 200, budget: 1000 });
  w.set(db.doc('seasons/2026'), { id: '2026', isActive: true });
  for (const r of F.races) {
    w.set(db.doc(`races/${r.raceId}`), { seasonId: '2026', round: r.round, status: 'completed', name: r.raceId, schedule: { race: Timestamp.fromDate(new Date('2026-12-06T13:00:00Z')) }, results: { raceResults: r.race, qualifyingResults: r.qualifying } });
  }
  for (const d of F.drivers) w.set(db.doc(`drivers/${d.id}`), { constructorId: d.constructorId, isActive: true, price: 500, previousPrice: 480, fantasyPoints: 300, tier: 'A' });
  w.set(db.doc('drivers/ocon'), { constructorId: 'haas', isActive: false, price: 256, fantasyPoints: 40 });
  for (const c of F.constructors) w.set(db.doc(`constructors/${c}`), { isActive: true, price: 700, fantasyPoints: 900, tier: 'A' });
  // teams and leagues with history below them
  for (const t of ['t1', 't2']) {
    w.set(db.doc(`fantasyTeams/${t}`), { userId: t === 't1' ? 'real' : 'farm', name: t, totalPoints: 900, constructor: { constructorId: 'mclaren' } });
    w.set(db.doc(`fantasyTeams/${t}/raceSnapshots/abu_dhabi_2026`), { raceId: 'abu_dhabi_2026' });
  }
  w.set(db.doc('leagues/L1'), { name: 'Family', ownerId: 'real' });
  w.set(db.doc('leagues/L1/members/real'), { userId: 'real', totalPoints: 900 });
  w.set(db.doc('leagues/L1/raceResults/abu_dhabi_2026'), { raceId: 'abu_dhabi_2026' });
  w.set(db.doc('leagues/L1/messages/m1'), { text: 'hello' });
  for (const c of ['raceScores', 'priceHistory', 'transactions', 'moonshots', 'moonshotQuotes', 'moonshotTokens', 'moonshotModels', 'notifications', 'pendingResults', 'pw_leagues']) w.set(db.doc(`${c}/x1`), { a: 1 });
  // accounts and what must survive
  w.set(db.doc('users/real'), { displayName: 'Real', pass: { season: '2026' } });
  w.set(db.doc('users/farm'), { displayName: 'Farm', testAccount: mark('tester-farm') });
  w.set(db.doc('users/owner'), { displayName: 'Owner', testAccount: mark('owner') });
  w.set(db.doc('avatarRateLimits/farm'), { n: 1 });
  w.set(db.doc('purchases/p1'), { userId: 'real' });
  w.set(db.doc('pw_grants/real'), { uid: 'real' });
  w.set(db.doc('tl_users/tl1'), { name: 'TL player' });
  w.set(db.doc('tl_garages/tl1'), { cars: 2 });
  w.set(db.doc('raceCorrections/mexico_2026'), { raceResults: F.races.find((r) => r.raceId === 'mexico_2026').race });
  await w.commit();
}

const conn = (over = {}) => ({ apply: false, failAfter: null, pathsOut: null, pathsCheck: null, emulator: EMU, useKey: false, ...over });
const run = async (over = {}) => {
  const log = console.log, err = console.error;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => out.push(a.join(' '));
  try { await wipe(conn(over), {}, { admin, calendar: CAL }); } finally { console.log = log; console.error = err; }
  return out.join('\n');
};
const exists = async (p) => (await db.doc(p).get()).exists;
const count = async (c) => (await db.collection(c).count().get()).data().count;
const data = async (p) => (await db.doc(p).get()).data();

test('dry run: reports the plan, writes the path list and changes nothing', async () => {
  await seed();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-')), 'paths.txt');
  const out = await run({ pathsOut: file });
  assert.match(out, /preconditions: met/);
  assert.match(out, /fantasyTeams\s+2 documents/);
  assert.match(out, /dry run: nothing written or deleted/);
  const paths = fs.readFileSync(file, 'utf8').trim().split('\n');
  for (const p of ['fantasyTeams', 'fantasyTeams/t1/raceSnapshots', 'leagues/L1/members', 'leagues/L1/messages', 'users/farm', 'races/bahrain_2027']) assert.ok(paths.includes(p), p);
  assert.ok(!paths.some((p) => p.startsWith('tl_') || p === 'users' || p === 'users/real' || p === 'users/owner'));
  assert.equal(await count('fantasyTeams'), 2);
  assert.equal((await data('drivers/verstappen')).price, 500);
  assert.equal((await data('config/app')).currentSeason, '2026');
});

async function assertWiped() {
  for (const c of ['fantasyTeams', 'leagues', 'raceScores', 'priceHistory', 'transactions', 'moonshots', 'moonshotQuotes', 'moonshotTokens', 'moonshotModels', 'notifications', 'pendingResults', 'pw_leagues']) assert.equal(await count(c), 0, c);
  for (const p of ['fantasyTeams/t1/raceSnapshots/abu_dhabi_2026', 'leagues/L1/members/real', 'leagues/L1/raceResults/abu_dhabi_2026', 'leagues/L1/messages/m1', 'users/farm', 'avatarRateLimits/farm']) assert.equal(await exists(p), false, p);
  // kept: the real player with their pass, an account with a mark that is not a store-test kind, payments, Track Limits, the races
  for (const p of ['users/real', 'users/owner', 'purchases/p1', 'pw_grants/real', 'tl_users/tl1', 'tl_garages/tl1', 'raceCorrections/mexico_2026', 'races/abu_dhabi_2026', 'seasons/2026']) assert.equal(await exists(p), true, p);
  assert.deepEqual((await data('users/real')).pass, { season: '2026' });
  for (const d of open.drivers) {
    const x = await data(`drivers/${d.id}`);
    assert.deepEqual([x.pricedFor, x.fantasyPoints, x.seasonPoints], ['2027', 0, 300], d.id);
  }
  assert.equal((await data('drivers/ocon')).price, 256);
  const s27 = await data('seasons/2027');
  assert.equal(s27.priceModel, 'expected');
  assert.equal(s27.totalRaces, 2);
  assert.ok(s27.startDate instanceof Timestamp);
  assert.ok((await data('seasons/2026')).wipedAt);
  assert.equal((await data('config/gameRules')).aceMaxPrice, 149);
  assert.equal((await data('config/gameRules')).budget, 1000);
  assert.deepEqual([(await data('config/app')).currentSeason, (await data('config/app')).minVersion], ['2027', '2.3.2']);
  const r1 = await data('races/bahrain_2027');
  assert.equal(r1.seasonId, '2027');
  assert.ok(r1.schedule.race instanceof Timestamp);
}

test('apply: everything of the season goes, accounts and Track Limits stay, the board opens the new season', async () => {
  await seed();
  // the corrected Mexico classification on record is what the board reads
  const out = await run({ apply: true });
  assert.match(out, /done: 3 teams and leagues/);
  await assertWiped();
  const s27 = await data('seasons/2027');
  const drivers = new Map((await db.collection('drivers').get()).docs.map((d) => [d.id, d.data().price]));
  assert.equal(drivers.get('verstappen'), 310);
  const total = open.drivers.reduce((n, d) => n + drivers.get(d.id), 0);
  assert.ok(Math.abs(total - s27.priceBase.driverTotal) <= 11, `prices sum to ${total}, base ${s27.priceBase.driverTotal}`);
  // a second apply refuses: the season is closed
  await assert.rejects(run({ apply: true }), /precondition/);
});

test('a run that dies half way is finished by running it again, and switches the season only then', async () => {
  await seed();
  await assert.rejects(run({ apply: true, failAfter: 4 }), /fail-after/);
  assert.equal((await data('config/app')).currentSeason, '2026', 'no switch on a run that died');
  assert.equal(await exists('seasons/2027'), false);
  assert.equal((await data('drivers/verstappen')).pricedFor, '2027');
  assert.ok(await count('raceScores') > 0, 'the flat collections were not reached');
  await run({ apply: true });
  await assertWiped();
  assert.equal((await data('drivers/verstappen')).seasonPoints, 300, 'last season\'s points were moved once, not zeroed by the second run');
});

test('apply refuses a path the backup list does not hold (something created since the dry run)', async () => {
  await seed();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-')), 'paths.txt');
  await run({ pathsOut: file });
  await db.doc('fantasyTeams/t1/seasons/2026').set({ archived: true }); // a subcollection the dry run never saw
  await assert.rejects(run({ apply: true, pathsCheck: file }), /not in the backup list/);
  assert.equal(await count('fantasyTeams'), 2);
  fs.appendFileSync(file, 'fantasyTeams/t1/seasons\n');
  await run({ apply: true, pathsCheck: file });
  await assertWiped();
});

test('refuses while a race of the season is not completed', async () => {
  await seed();
  await db.doc('races/qatar_2026').update({ status: 'upcoming' });
  const out = await run();
  assert.match(out, /NOT MET/);
  await assert.rejects(run({ apply: true }), /precondition/);
  assert.equal(await count('fantasyTeams'), 2);
});
