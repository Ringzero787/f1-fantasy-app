// F-195: the expected-points price model through the real scoring trigger, on the Firestore emulator.
// Runs with `npm --prefix functions run test:emulator` (offline, project demo-f195).
//
// A 2027 season on the model: after round 1 is scored, every driver and constructor carries the
// board price for round 2, built from the 2026 tail plus the race just scored; and the ace line of
// a 2027 race is "under $150", so an ace at $180 scores single points.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
// Its own demo project: the rules runner runs the emulator files side by side, and each clears its whole project.
const PROJECT = 'demo-f195';
if (!EMU) {
  test('expected-points pricing on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!PROJECT.startsWith('demo-')) throw new Error(`refusing to run: project ${PROJECT} is not a demo- project`);

const fft = require('firebase-functions-test')({ projectId: PROJECT, storageBucket: `${PROJECT}.appspot.com` });
const admin = require('firebase-admin');
const { onRaceCompleted } = require('../../lib/index.js');
const P = require('../../lib/pricing/expectedPrices.js');
const { loadExpectedBoard, seatsOf } = require('../../lib/pricing/boardSource.js');
const F = require('../fixtures/pricing2026Tail.json');

const db = admin.firestore();
const { Timestamp } = admin.firestore;
const RACE_ID = 'australia_2027';
const LAPS = 58;

const open = P.priceBoard({ season: '2027', round: 1, history: F.races, drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: null });
const openPrice = new Map([...open.drivers, ...open.constructors].map((r) => [r.id, r.price]));
const seatOf = new Map(F.drivers.map((d) => [d.id, d.constructorId]));

// round 1 of 2027: the grid in the opening board's order, Verstappen retiring from the lead
const order = open.drivers.map((d) => d.id);
const raceResults = order.map((driverId, k) => (driverId === 'verstappen'
  ? { driverId, constructorId: seatOf.get(driverId), position: 0, gridPosition: 1, status: 'dnf', fastestLap: false, laps: 20 }
  : { driverId, constructorId: seatOf.get(driverId), position: k, gridPosition: k + 1, status: 'finished', fastestLap: k === 1, laps: LAPS }));
const qualifyingResults = order.map((driverId, k) => ({ driverId, constructorId: seatOf.get(driverId), position: k + 1 }));
const RESULTS = { raceResults, qualifyingResults, fastestLap: order[1] };

async function clearEmulator() {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200, `emulator reset failed: ${res.status}`);
}

const pickOf = (id) => ({ driverId: id, constructorId: seatOf.get(id), purchasePrice: openPrice.get(id), currentPrice: openPrice.get(id), contractLength: 3, racesHeld: 0, isReservePick: false, pointsScored: 0 });
const LINEUP = ['hadjar', 'lawson', 'hulkenberg', 'gasly', 'bottas'];
const team = (userId, aceDriverId) => ({
  userId, name: `Team ${userId}`, leagueId: null, budget: 100, totalSpent: 900, totalPoints: 0, lockedPoints: 0, isLocked: true,
  drivers: LINEUP.map(pickOf), constructor: null, aceDriverId, aceConstructorId: null, racesSinceTransfer: 0, scoredRaces: [],
});

async function seed(seasonExtra) {
  await clearEmulator();
  const w = db.batch();
  w.set(db.doc('config/app'), { currentSeason: '2027' });
  w.set(db.doc('seasons/2027'), { id: '2027', isActive: true, ...seasonExtra });
  for (const r of F.races) {
    w.set(db.doc(`races/${r.raceId}`), { seasonId: '2026', round: r.round, status: 'completed', name: r.raceId, results: { raceResults: r.race, qualifyingResults: r.qualifying } });
  }
  w.set(db.doc(`races/${RACE_ID}`), {
    seasonId: '2027', round: 1, status: 'in_progress', name: 'Australia', totalLaps: LAPS, qualifyingScored: false, sprintScored: false,
    schedule: { race: Timestamp.fromDate(new Date('2027-03-14T04:00:00Z')) },
  });
  for (const d of F.drivers) w.set(db.doc(`drivers/${d.id}`), { name: d.id, shortName: d.id.slice(0, 3).toUpperCase(), constructorId: d.constructorId, isActive: true, price: openPrice.get(d.id), previousPrice: openPrice.get(d.id), fantasyPoints: 0, tier: 'B' });
  w.set(db.doc('drivers/ocon'), { name: 'ocon', constructorId: 'haas', isActive: false, price: 77, previousPrice: 77, fantasyPoints: 0, tier: 'C' });
  for (const c of F.constructors) w.set(db.doc(`constructors/${c}`), { name: c, isActive: true, price: openPrice.get(c), previousPrice: openPrice.get(c), fantasyPoints: 0, tier: 'B' });
  // hadjar opens at $181: over the 2027 ace line, under 2026's. hulkenberg opens at $135: under both.
  w.set(db.doc('fantasyTeams/tOver'), team('u1', 'hadjar'));
  w.set(db.doc('fantasyTeams/tNone'), team('u2', null));
  w.set(db.doc('fantasyTeams/tUnder'), team('u3', 'hulkenberg'));
  // F-219: the same Ace, set by the lock
  w.set(db.doc('fantasyTeams/tAuto'), { ...team('u4', 'hulkenberg'), autoAce: { kind: 'driver', id: 'hulkenberg', raceId: RACE_ID } });
  await w.commit();
}

async function score() {
  const ref = `races/${RACE_ID}`;
  const before = (await db.doc(ref).get()).data();
  const after = { ...before, status: 'completed', results: RESULTS };
  await db.doc(ref).set(after);
  const change = fft.makeChange(fft.firestore.makeDocumentSnapshot(before, ref), fft.firestore.makeDocumentSnapshot(after, ref));
  const errors = [];
  const orig = console.error;
  console.error = (...a) => { errors.push(a.map(String).join(' ')); };
  try { await fft.wrap(onRaceCompleted)(change, { params: { raceId: RACE_ID } }); } finally { console.error = orig; }
  assert.deepEqual(errors, [], 'the trigger logged no error');
}

const prices = async (coll) => new Map((await db.collection(coll).get()).docs.map((d) => [d.id, d.data()]));
const round1 = { raceId: RACE_ID, seasonId: '2027', round: 1, race: raceResults, qualifying: qualifyingResults };

test('opening prices are in the fixture\'s range (the test\'s premise)', () => {
  assert.equal(openPrice.get('hadjar'), 181);
  assert.equal(openPrice.get('hulkenberg'), 135);
});

test('a season on the model: scoring round 1 writes the round 2 board to every driver and constructor', async () => {
  await seed({ priceModel: 'expected', priceBase: { driverTotal: open.baseTotal } });
  await score();
  const want = P.priceBoard({ season: '2027', round: 2, history: [...F.races, round1], drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: open.baseTotal });
  const drivers = await prices('drivers'), ctors = await prices('constructors');
  for (const d of want.drivers) {
    assert.equal(drivers.get(d.id).price, d.price, `${d.id} price`);
    assert.equal(drivers.get(d.id).previousPrice, openPrice.get(d.id), `${d.id} previousPrice`);
    const h = (await db.doc(`priceHistory/${RACE_ID}__${d.id}`).get()).data();
    assert.equal(h.price, d.price);
    assert.equal(h.previousPrice + h.change, h.price, `${d.id} history adds up`);
  }
  for (const c of want.constructors) assert.equal(ctors.get(c.id).price, c.price, `${c.id} price`);
  // the budget path: round 2's total is round 1's plus half a percent, within rounding
  const total = want.drivers.reduce((s, d) => s + drivers.get(d.id).price, 0);
  assert.ok(Math.abs(total - open.baseTotal * 1.005) <= 11, `total ${total}`);
  // a retirement from the lead costs Verstappen; the inactive driver is left alone
  assert.ok(drivers.get('verstappen').price < openPrice.get('verstappen'));
  assert.equal(drivers.get('ocon').price, 77);
  // the 2027 race counts double: the read side agrees with what the trigger wrote
  const again = await loadExpectedBoard(db, '2027', 2, seatsOf([...drivers].map(([id, data]) => ({ id, data })), [...ctors].map(([id, data]) => ({ id, data }))));
  assert.deepEqual(again.drivers.map((d) => [d.id, d.price]), want.drivers.map((d) => [d.id, d.price]));
});

test('a 2027 race: an ace at $181 scores single points, an ace at $135 scores double', async () => {
  await seed({ priceModel: 'expected', priceBase: { driverTotal: open.baseTotal } });
  await score();
  const pts = async (id) => (await db.doc(`fantasyTeams/${id}`).get()).data().totalPoints;
  const [over, none, under] = [await pts('tOver'), await pts('tNone'), await pts('tUnder')];
  // F-219: an automatic Ace scores like any other and is then taken off; a chosen one stays
  assert.equal(await pts('tAuto'), under);
  const [auto, chosen] = (await Promise.all(['tAuto', 'tUnder'].map((id) => db.doc(`fantasyTeams/${id}`).get()))).map((d) => d.data());
  assert.deepEqual([auto.aceDriverId ?? null, 'autoAce' in auto, chosen.aceDriverId], [null, false, 'hulkenberg']);
  const snap = (await db.doc(`fantasyTeams/tAuto/raceSnapshots/${RACE_ID}`).get()).data();
  assert.equal(snap.roster.aceDriverId, 'hulkenberg', 'a correction re-grades with the Ace the race had');
  assert.ok(none > 0, `the lineup scored (${none})`);
  assert.equal(over, none, 'an ace over the line is not doubled');
  assert.ok(under > none, 'an ace under the line is doubled');
});

test('a season not on the model keeps the old per-race price step', async () => {
  await seed({});
  await score();
  const drivers = await prices('drivers');
  const want = P.priceBoard({ season: '2027', round: 2, history: [...F.races, round1], drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: open.baseTotal });
  const same = want.drivers.filter((d) => drivers.get(d.id).price === d.price).length;
  assert.ok(same < want.drivers.length / 2, `${same} drivers happen to match the board`);
  assert.equal(await loadExpectedBoard(db, '2027', 2, { drivers: F.drivers, constructors: F.constructors }), null);
});

test('loadExpectedBoard reads a corrected classification when one is on record', async () => {
  await seed({ priceModel: 'expected', priceBase: { driverTotal: open.baseTotal } });
  const last = F.races[F.races.length - 1];
  const before = await loadExpectedBoard(db, '2027', 1, { drivers: F.drivers, constructors: F.constructors });
  // the official order drops the winner to last
  const winner = last.race.find((r) => r.position === 1 && r.status === 'finished').driverId;
  await db.doc(`raceCorrections/${last.raceId}`).set({ raceResults: last.race.map((r) => (r.driverId === winner ? { ...r, position: 22 } : r)) });
  const after = await loadExpectedBoard(db, '2027', 1, { drivers: F.drivers, constructors: F.constructors });
  const price = (b) => b.drivers.find((d) => d.id === winner).prediction.finish;
  assert.ok(price(after) > price(before));
});
