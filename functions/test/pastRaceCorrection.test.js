// F-173: the pure parts of the past-race correction.
const test = require('node:test');
const assert = require('node:assert/strict');
const { classificationOnly } = require('../lib/scoring/raceCorrection.js');
const { weekendUnderWay, PAST_RACES } = require('../scripts/correctPastRaces.js');

const stored = [
  { driverId: 'a', constructorId: 'x', position: 1, gridPosition: 3, status: 'finished', fastestLap: true, laps: 51 },
  { driverId: 'b', constructorId: 'y', position: 2, gridPosition: 1, status: 'finished', fastestLap: false, laps: 51 },
  { driverId: 'c', constructorId: 'z', position: 3, gridPosition: 2, status: 'finished', fastestLap: false, laps: 51 },
  { driverId: 'd', constructorId: 'z', position: 0, gridPosition: 4, status: 'dnf', fastestLap: false, laps: 12 },
];

test('only position and status come from the provider; grid, laps, fastest lap and constructor are kept', () => {
  const out = classificationOnly(stored, [
    { driverId: 'a', position: 3, status: 'finished' }, { driverId: 'b', position: 1, status: 'finished' },
    { driverId: 'c', position: 2, status: 'finished' }, { driverId: 'd', position: 0, status: 'dnf' },
  ]);
  assert.ok(!out.refused);
  const a = out.results.find((r) => r.driverId === 'a');
  assert.deepEqual(a, { driverId: 'a', constructorId: 'x', position: 3, gridPosition: 3, status: 'finished', fastestLap: true, laps: 51 });
  assert.equal(out.results.find((r) => r.driverId === 'd').laps, 12);
});

test('a disqualification after the race: the status moves too', () => {
  const out = classificationOnly(stored, [
    { driverId: 'a', position: 0, status: 'dsq' }, { driverId: 'b', position: 1, status: 'finished' },
    { driverId: 'c', position: 2, status: 'finished' }, { driverId: 'd', position: 0, status: 'dnf' },
  ]);
  assert.equal(out.results.find((r) => r.driverId === 'a').status, 'dsq');
});

test('refuses a provider list that is not the scored cars, a duplicate, or broken finishing positions', () => {
  const ok = [{ driverId: 'a', position: 1, status: 'finished' }, { driverId: 'b', position: 2, status: 'finished' }, { driverId: 'c', position: 3, status: 'finished' }];
  assert.match(classificationOnly(stored, ok).refused, /missing d/);
  assert.match(classificationOnly(stored, [...ok, { driverId: 'd', position: 0, status: 'dnf' }, { driverId: 'e', position: 0, status: 'dnf' }]).refused, /extra e/);
  assert.match(classificationOnly(stored, [...ok, { driverId: 'a', position: 0, status: 'dnf' }]).refused, /twice/);
  assert.match(classificationOnly(stored, [{ driverId: 'a', position: 1, status: 'finished' }, { driverId: 'b', position: 1, status: 'finished' }, { driverId: 'c', position: 3, status: 'finished' }, { driverId: 'd', position: 0, status: 'dnf' }]).refused, /1\.\.K/);
  assert.match(classificationOnly([], ok).refused, /no classification/);
  assert.match(classificationOnly(stored, [...ok, { driverId: 'd', position: 0, status: 'retired' }]).refused, /unknown status "retired"/);
});

test('a race weekend under way refuses the run; the off-season does not', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const done = { id: 'abu', status: 'completed', schedule: { race: '2026-12-06T13:00:00Z' } };
  assert.equal(weekendUnderWay([done], now), null);
  assert.equal(weekendUnderWay([done, { id: 'live', status: 'in_progress' }], now).id, 'live');
  assert.equal(weekendUnderWay([{ id: 'soon', status: 'upcoming', schedule: { race: '2026-12-14T13:00:00Z' } }], now).id, 'soon');
  assert.equal(weekendUnderWay([{ id: 'later', status: 'upcoming', schedule: { race: '2027-03-14T05:00:00Z' } }], now), null);
  assert.equal(weekendUnderWay([{ id: 'off', status: 'cancelled', schedule: { race: '2026-12-13T13:00:00Z' } }], now), null);
});

test('the owner-approved races, in round order', () => {
  assert.deepEqual(PAST_RACES, ['azerbaijan_2026', 'mexico_2026']);
});

const { planTeamCorrection } = require('../lib/scoring/raceCorrection.js');

test('past race: a pick sold and bought again since is banked, not credited to the new contract', () => {
  // round 17 snapshot: hadjar fielded with 1 race held; today he is back on a new contract added at round 22
  const snap = { roster: { drivers: [{ driverId: 'hadjar', racesHeld: 1 }], constructor: null }, phases: { race: { entities: { hadjar: 10 }, points: 10 } } };
  const team = { drivers: [{ driverId: 'hadjar', racesHeld: 3, addedAtRace: 22, pointsScored: 30 }], constructor: null, totalPoints: 30, lockedPoints: 200 };
  const deltas = new Map([['hadjar', { race: -4, quali: 0, sprint: 0 }]]);
  const price = () => 150;
  // the latest-race rule (racesHeld 3 >= 1 + 1) would have credited the new contract
  assert.equal(planTeamCorrection(snap, team, deltas, price).activeDelta, -4);
  const past = planTeamCorrection(snap, team, deltas, price, undefined, 17);
  assert.equal(past.activeDelta, 0);
  assert.equal(past.bankedDelta, -4);
  assert.equal(past.drivers[0].pointsScored, 30, 'the new contract keeps its points');
});

test('past race: a pick held since before the race is still the same contract', () => {
  const snap = { roster: { drivers: [{ driverId: 'hadjar', racesHeld: 1 }], constructor: null }, phases: { race: { entities: { hadjar: 10 }, points: 10 } } };
  const team = { drivers: [{ driverId: 'hadjar', racesHeld: 5, addedAtRace: 16, pointsScored: 60 }], constructor: null, totalPoints: 60, lockedPoints: 0 };
  const past = planTeamCorrection(snap, team, new Map([['hadjar', { race: 3, quali: 0, sprint: 0 }]]), () => 150, undefined, 17);
  assert.equal(past.activeDelta, 3);
  assert.equal(past.drivers[0].pointsScored, 63);
});
