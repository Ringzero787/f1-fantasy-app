// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-195: the expected-points price model. The fixture is the last ten races of 2026 as production
// held them on 2026-12-15, and the expected figures are Ben's published 2027 round 1 board
// (share model/27/v1/UNDERCUT_PRICING.md) for the drivers whose results his data and ours agree on.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/pricing/expectedPrices.js');
const core = require('../lib/scoring/scoringCore.js');
const F = require('./fixtures/pricing2026Tail.json');

const board = (over = {}) => P.priceBoard({ season: '2027', round: 1, history: F.races, drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: null, ...over });
const row = (b, id) => b.drivers.find((d) => d.id === id);

test('the opening board reproduces the published prices where the race data agrees', () => {
  const b = board();
  const published = { verstappen: [310, 59.1], antonelli: [280, 53.4], hamilton: [243, 46.2], leclerc: [242, 46.2], norris: [223, 42.5], russell: [201, 38.3], lindblad: [79, 15.0], alonso: [60, 11.4], camara: [58, 11.1] };
  for (const [id, [price, expected]] of Object.entries(published)) {
    assert.equal(row(b, id).price, price, id);
    assert.equal(row(b, id).expected, expected, id);
  }
  assert.equal(b.drivers.length, 22);
  assert.deepEqual(b.unpriced, []);
  // the published total is $3,012; a few drivers differ by stand-in and penalty data, in both directions
  assert.equal(b.rawTotal, 3011);
  assert.equal(b.drivers.reduce((s, d) => s + d.price, 0), 3009);
  assert.equal(b.scale, 1);
  assert.equal(b.baseTotal, b.rawTotal);
});

test('predictions: plain averages, a retirement three places below his finishes, the chance capped', () => {
  const p = (id) => P.predictFromOwn(id, F.races, '2027', 22);
  assert.equal(p('verstappen').finish.toFixed(2), '1.78');
  assert.equal(p('verstappen').qualifying.toFixed(2), '4.50');
  assert.equal(p('verstappen').dnfChance, 0);
  // Norris: eight finishes averaging 4.5 and one retirement counted as 7.5
  assert.equal(p('norris').finish.toFixed(2), '4.83');
  assert.equal(p('norris').dnfChance.toFixed(3), '0.111');
  // Stroll retired from five of nine: capped
  assert.equal(p('stroll').dnfChance, 0.25);
  // Bottas: a did-not-start counts with the retirements, and no retirement is placed below last
  assert.equal(p('bottas').finish.toFixed(2), '20.67');
});

test('a retirement is never placed below the last car', () => {
  const race = (round, position, status) => ({ raceId: `r${round}`, seasonId: '2026', round, race: [{ driverId: 'a', constructorId: 'x', position, status }], qualifying: [{ driverId: 'a', position: 21 }] });
  const p = P.predictFromOwn('a', [race(1, 21, 'finished'), race(2, 21, 'finished'), race(3, 0, 'dnf'), race(4, 21, 'finished')], '2027', 22);
  assert.equal(p.finish, (21 * 3 + 22) / 4);
});

test('races of the season being priced count double, and the window is the nine newest', () => {
  const race = (seasonId, round, position) => ({ raceId: `r${seasonId}_${round}`, seasonId, round, race: [{ driverId: 'a', constructorId: 'x', position, status: 'finished' }], qualifying: [{ driverId: 'a', position }] });
  const history = [race('2027', 1, 2), race('2027', 2, 2), ...Array.from({ length: 12 }, (_, k) => race('2026', k + 1, 10))];
  const p = P.predictFromOwn('a', history, '2027', 22);
  // nine races: two of 2027 at weight 2, seven of 2026 at weight 1
  assert.equal(p.races, 9);
  assert.equal(p.finish, (2 * 2 * 2 + 7 * 10) / (2 * 2 + 7));
  // qualifying: eight sessions, two of 2027 and six of 2026
  assert.equal(p.qualifying, (2 * 2 * 2 + 6 * 10) / (2 * 2 + 6));
});

test('a driver with too little history is filled out from his teammate, one place behind', () => {
  const drivers = [...F.drivers.filter((d) => d.id !== 'camara'), { id: 'rookie', constructorId: 'haas' }];
  const b = board({ drivers });
  const bearman = row(b, 'bearman'), rookie = row(b, 'rookie');
  assert.equal(rookie.prediction.filledFrom, 'bearman');
  assert.equal(rookie.prediction.finish, bearman.prediction.finish + 1);
  assert.equal(rookie.prediction.qualifying, bearman.prediction.qualifying + 1);
  assert.ok(rookie.price < bearman.price && rookie.price >= P.MIN_PRICE);
  // nobody to fill from: reported, not priced
  const lone = board({ drivers: [...F.drivers, { id: 'nobody', constructorId: 'new_team' }] });
  assert.deepEqual(lone.unpriced, ['nobody']);
  assert.equal(row(lone, 'nobody'), undefined);
});

test('a constructor is priced at the average of its two drivers', () => {
  const b = board();
  for (const c of b.constructors) {
    assert.equal(c.drivers.length, 2, c.id);
    const exp = c.drivers.map((id) => P.expectedPoints(row(b, id).prediction, 22));
    assert.equal(c.price, Math.max(P.MIN_PRICE, Math.round(P.PRICE_PER_POINT * (exp[0] + exp[1]) / 2)), c.id);
  }
  assert.equal(b.constructors.length, 11);
  assert.equal(b.constructors.find((c) => c.id === 'ferrari').price, 243);
});

test('the budget path grows half a percent a round from the opening total', () => {
  const open = board();
  const r25 = board({ round: 25, baseTotal: open.baseTotal });
  assert.equal(r25.targetTotal, Math.round(open.baseTotal * 1.005 ** 24));
  const total = r25.drivers.reduce((s, d) => s + d.price, 0);
  assert.ok(Math.abs(total - r25.targetTotal) <= 11, `rounded prices sum to ${total}, path ${r25.targetTotal}`);
  // the same results on a later round cost more, never less
  for (const d of open.drivers) assert.ok(row(r25, d.id).price >= d.price, d.id);
});

test('no price is below the minimum, and prices are whole dollars', () => {
  const b = board({ baseTotal: 300, round: 1 });
  for (const d of b.drivers) { assert.ok(d.price >= P.MIN_PRICE, d.id); assert.equal(d.price, Math.round(d.price)); }
});

test('position chances sum to one and stay on the grid', () => {
  for (const at of [1, 1.78, 11.5, 22]) {
    const c = P.positionChances(at, 22);
    assert.equal(c.length, 22);
    assert.ok(Math.abs(c.reduce((s, x) => s + x, 0) - 1) < 1e-12);
  }
});

test('the pricing tables are the scorer\'s tables', () => {
  assert.deepEqual(P.PRICING_RACE_POINTS, core.RACE_POINTS);
  assert.equal(P.finisherBonus(1, core.GRID_SIZE), 22);
  assert.equal(P.raceFinishPoints(1) + P.finisherBonus(1, 22), 67);
  assert.deepEqual([1, 3, 4, 7, 8, 11, 12, 15, 16, 17].map(P.qualifyingPoints), [5, 5, 4, 4, 3, 3, 2, 2, 1, 0]);
});

test('historyRace reads a completed race, prefers a corrected classification, and skips the rest', () => {
  const doc = { status: 'completed', seasonId: '2026', round: 17, results: { raceResults: [{ driverId: 'a', position: 1, status: 'finished' }], qualifyingResults: [{ driverId: 'a', position: 2 }] } };
  assert.equal(P.historyRace('azerbaijan_2026', doc).race[0].position, 1);
  assert.equal(P.historyRace('azerbaijan_2026', doc, [{ driverId: 'a', position: 3, status: 'finished' }]).race[0].position, 3);
  assert.equal(P.historyRace('x_2026', { ...doc, status: 'upcoming' }), null);
  assert.equal(P.historyRace('x_2026', { status: 'completed', results: {} }), null);
  assert.equal(P.historyRace('saudi_2026', { status: 'completed', round: 5, results: doc.results }).seasonId, '2026');
});

test('the ace line: $200 or less through 2026, under $150 from 2027', () => {
  for (const s of ['2026', 2026, '2025', null, undefined, '', 'next']) assert.equal(core.aceMaxPrice(s), 200, String(s));
  for (const s of ['2027', 2027, '2028']) assert.equal(core.aceMaxPrice(s), 149, String(s));
  assert.ok(149 <= core.aceMaxPrice('2027') && !(150 <= core.aceMaxPrice('2027')));
});

test('a race is of its seasonId, else of the year its id ends in', () => {
  const { raceSeason } = require('../lib/season/current.js');
  assert.equal(raceSeason('australia_2027', '2027'), '2027');
  assert.equal(raceSeason('australia_2027', 2027), '2027');
  assert.equal(raceSeason('australia_2027', undefined), '2027');
  assert.equal(raceSeason('australia_2027', null), '2027');
  assert.equal(raceSeason('australia', undefined), null);
});

test('a correction doubles an ace by the line of the race\'s season', () => {
  const { planTeamCorrection } = require('../lib/scoring/raceCorrection.js');
  const snap = { roster: { drivers: [{ driverId: 'hadjar', racesHeld: 1 }], constructor: null, aceDriverId: 'hadjar', aceConstructorId: null }, phases: { race: { entities: { hadjar: 15 }, points: 15 } } };
  const team = { drivers: [{ driverId: 'hadjar', racesHeld: 2, pointsScored: 40 }], constructor: null, totalPoints: 100, lockedPoints: 0 };
  const deltas = new Map([['hadjar', { race: -3, quali: 0, sprint: 0 }]]);
  // the same ace at $181 before the race: doubled under 2026's line (and by default), single under 2027's
  const at = (aceMax) => planTeamCorrection(snap, team, deltas, () => 181, undefined, undefined, aceMax).entityDelta.hadjar;
  assert.equal(at(core.aceMaxPrice('2026')), -6);
  assert.equal(planTeamCorrection(snap, team, deltas, () => 181).entityDelta.hadjar, -6);
  assert.equal(at(core.aceMaxPrice('2027')), -3);
  // $149 is the last price that can be the ace in 2027
  assert.equal(planTeamCorrection(snap, team, deltas, () => 149, undefined, undefined, core.aceMaxPrice('2027')).entityDelta.hadjar, -6);
  assert.equal(planTeamCorrection(snap, team, deltas, () => 150, undefined, undefined, core.aceMaxPrice('2027')).entityDelta.hadjar, -3);
});

test('a board reads earlier seasons and only the earlier rounds of its own', () => {
  const r = (seasonId, round) => ({ raceId: `r${seasonId}_${round}`, seasonId, round, race: [], qualifying: [] });
  const h = [r('2026', 24), r('2026', 25), r('2027', 1), r('2027', 2), r('2027', 3)];
  assert.deepEqual(P.historyBefore(h, '2027', 3).map((x) => x.raceId), ['r2026_24', 'r2026_25', 'r2027_1', 'r2027_2']);
  assert.deepEqual(P.historyBefore(h, '2027', 1).map((x) => x.raceId), ['r2026_24', 'r2026_25']);
});
