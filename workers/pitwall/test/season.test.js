/** F-158: the worker follows the server's season and starts a new one from the season before. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const D = '../dist/workers/pitwall/src/';
const { resolveSeason } = require(D + 'jobs/season.js');
const { loadProjectionInputs, loadRound, runProjections } = require(D + 'jobs/projections.js');
const { estimateForm, DEFAULT_FORM, bySeasonThenRound } = require(D + 'model/strength.js');
const { carryWindow, scoresFor, previousSeason, CARRY_UNTIL } = require(D + 'model/carry.js');
const { scoreWeekend } = require(D + 'model/scoreRace.js');
const { simulate } = require(D + 'model/simulate.js');
const { CIRCUITS } = require(D + 'model/circuits.js');
const { CIRCUIT_TRAITS } = require(D + 'model/circuitTraits.js');
const { buildPayload } = require(D + 'model/payload.js');

const stamp = (iso) => ({ toDate: () => new Date(iso), toMillis: () => Date.parse(iso) });
/** A two-collection fake of the Admin SDK surface the worker uses. */
function fakeDb(data) {
  const rows = (name) => Object.entries(data[name] ?? {}).map(([id, x]) => ({ id, data: () => x }));
  const query = (list) => ({
    where: (f, op, v) => query(op === '==' ? list.filter((d) => d.data()[f] === v) : list),
    limit: () => query(list),
    get: async () => ({ docs: list }),
    doc: (id) => ({ get: async () => { if (data.__fail === id) throw new Error('unavailable'); const hit = list.find((d) => d.id === id); return { data: () => hit?.data() }; } }),
  });
  return { collection: (name) => query(rows(name)) };
}
const order22 = Array.from({ length: 6 }, (_, i) => [`a${i}`, `b${i}`]).flat();
const carOf = (id) => (id[0] === 'a' ? 'car_a' : 'car_b');
const results = (order, dnf = []) => ({
  raceResults: order.map((id, i) => ({ driverId: id, constructorId: carOf(id), position: i + 1, gridPosition: i + 1, status: dnf.includes(id) ? 'dnf' : 'finished', laps: dnf.includes(id) ? 3 : 50 })),
  qualifyingResults: order.map((id, i) => ({ driverId: id, constructorId: carOf(id), position: i + 1 })),
  sprintResults: [],
});
const raceDoc = (season, round, status, order, at) => ({ seasonId: season, round, status, circuitId: 'bahrain', totalLaps: 50, schedule: { race: stamp(at) }, ...(order ? { results: results(order) } : {}) });
const hist = (season, round, order, dnf) => ({ id: `r${round}_${season}`, season, circuitId: 'bahrain', round, hasSprint: false, totalLaps: 50, ...results(order, dnf) });

test('season: the pinned value, else the calendar, else null; an unreadable document throws', async () => {
  const races = { a_2026: raceDoc('2026', 25, 'completed', order22, '2026-12-06T13:00:00Z'), b_2027: raceDoc('2027', 1, 'upcoming', null, '2027-03-14T15:00:00Z') };
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(await resolveSeason(fakeDb({ config: { app: { currentSeason: '2027' } }, races }), now), '2027');
  assert.equal(await resolveSeason(fakeDb({ config: { app: { currentSeason: 2027 } }, races }), now), '2027', 'a number is the same year');
  assert.equal(await resolveSeason(fakeDb({ config: { app: {} }, races }), now), '2026', 'absent: the season of the last race that has started');
  assert.equal(await resolveSeason(fakeDb({ config: { app: { currentSeason: 'next' } }, races }), now), '2026', 'junk is absent');
  assert.equal(await resolveSeason(fakeDb({ races }), now), '2026', 'no config document at all');
  assert.equal(await resolveSeason(fakeDb({}), now), null, 'no race: no season');
  await assert.rejects(resolveSeason(fakeDb({ __fail: 'app', races }), now), /unavailable/);
});

test('round 1 of a new season: the round is found and the season before is carried into the model', async () => {
  const db = fakeDb({
    races: {
      r24_2026: raceDoc('2026', 24, 'completed', order22, '2026-11-29T13:00:00Z'),
      r25_2026: raceDoc('2026', 25, 'completed', [...order22].reverse(), '2026-12-06T13:00:00Z'),
      bahrain_2027: raceDoc('2027', 1, 'upcoming', null, '2027-03-14T15:00:00Z'),
    },
    drivers: Object.fromEntries(order22.map((id, i) => [id, { name: id, number: i + 1, constructorId: carOf(id), price: 100, isActive: true }])),
    constructors: { car_a: { name: 'A', price: 100 }, car_b: { name: 'B', price: 100 } },
    raceScores: {},   // the 2027 reset deletes them
  });
  assert.equal((await loadRound(db, '2027')).round, 1);
  const inp = await loadProjectionInputs(db, '2027');
  assert.deepEqual(inp.modelRaces.map((r) => r.id), ['r24_2026', 'r25_2026']);
  assert.deepEqual(inp.basis, { season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 2, pagesIncludeCarried: true });
  assert.equal(inp.history.races.length, 0, 'the season table has no race of another season');
  assert.equal(inp.history.scores.length, 0);
  assert.equal(inp.pages.races.length, 2);
  // with no raceScores the carried races are scored from their classification, for drivers and cars
  const row = inp.pages.scores.find((s) => s.raceId === 'r24_2026' && s.entityId === 'a0');
  const expect = scoreWeekend(...Object.values(results(order22)), { totalLaps: 50, round: 24, seasonId: '2026' }).points.get('a0');
  assert.equal(row.totalPoints, expect);
  assert.equal(row.entityType, 'driver');
  assert.equal(inp.pages.scores.find((s) => s.entityId === 'car_a').entityType, 'constructor');
  assert.equal(inp.upcoming[0].id, 'bahrain_2027');
});

test('stored scores win over derived ones, race by race', () => {
  const a = hist('2026', 24, order22), b = hist('2027', 1, order22);
  const out = scoresFor([b, a], [{ raceId: b.id, round: 1, entityId: 'a0', entityType: 'driver', totalPoints: 999 }]);
  assert.deepEqual(out.filter((s) => s.raceId === b.id), [{ raceId: b.id, round: 1, entityId: 'a0', entityType: 'driver', totalPoints: 999 }]);
  assert.ok(out.filter((s) => s.raceId === a.id).length > order22.length, 'the race without rows is scored: every driver and both cars');
  assert.equal(out[0].raceId, a.id, 'oldest race first across seasons');
});

test('carry window: the pages drop the season before once the new one has enough races; the model never does', () => {
  const old = [hist('2026', 24, order22), hist('2026', 25, order22)];
  const own = (n) => Array.from({ length: n }, (_, i) => hist('2027', i + 1, order22));
  assert.equal(carryWindow('2027', own(CARRY_UNTIL - 1), old).pages.length, CARRY_UNTIL - 1 + 2);
  const later = carryWindow('2027', own(CARRY_UNTIL), old);
  assert.equal(later.pages.length, CARRY_UNTIL);
  assert.equal(later.model.length, CARRY_UNTIL + 2);
  assert.equal(later.basis.pagesIncludeCarried, false);
  assert.deepEqual(carryWindow('2027', own(2), []).basis, { season: '2027', races: 2, carriedSeason: null, carriedRaces: 0, pagesIncludeCarried: false });
  assert.equal(previousSeason('2027'), '2026');
  assert.equal(previousSeason('next'), null);
});

test('form: races order by season before round, and a carried race counts less than one of the season', () => {
  const entrants = order22.map((id) => ({ driverId: id, constructorId: carOf(id) }));
  // 2026 round 25 says a0 wins; 2027 round 1 says a0 is last. Sorted by round alone the 2026 race would be "newest".
  const last = hist('2026', 25, order22), first = hist('2027', 1, [...order22.slice(1), 'a0']);
  assert.deepEqual([last, first].sort(bySeasonThenRound).map((r) => r.season), ['2026', '2027']);
  assert.deepEqual([first, last].sort(bySeasonThenRound).map((r) => r.season), ['2026', '2027']);
  const mu = (form) => form.drivers.find((d) => d.driverId === 'a0').raceMu;
  const plain = mu(estimateForm([last, first], entrants, { ...DEFAULT_FORM, seasonCarry: 1 }, '2027'));
  const carried = mu(estimateForm([last, first], entrants, DEFAULT_FORM, '2027'));
  assert.ok(carried > plain, `the 2026 win counts less with the carry weight (${carried} > ${plain})`);
  // only carried races: the weight still applies, so thin old data is pulled harder towards the car and the middle
  const only = mu(estimateForm([last], entrants, DEFAULT_FORM, '2027')), full = mu(estimateForm([last], entrants, { ...DEFAULT_FORM, seasonCarry: 1 }, '2027'));
  assert.ok(only > full);
  // no target season: nothing is discounted (the backtest and older callers)
  assert.equal(mu(estimateForm([last, first], entrants, DEFAULT_FORM)), plain);
});

test('a 2027 retirement is scored by the 2027 rule, not judged as a 2026 round before the switch', () => {
  const core = require('../dist/functions/src/scoring/scoringCore.js');
  const r = results(order22, ['a0']);
  const pts = (ctx) => scoreWeekend(r.raceResults, [], [], ctx).points.get('a0');
  assert.equal(pts({ totalLaps: 50, round: 1 }), core.DNF_PENALTY, 'no season: the flat legacy penalty');
  assert.equal(pts({ totalLaps: 50, round: 1, seasonId: '2027' }), core.calculateDnfPenalty(3, 50, 1, '2027'));
  assert.notEqual(core.calculateDnfPenalty(3, 50, 1, '2027'), core.DNF_PENALTY);
  // and the simulation passes its season through: same seed, different season, different retirement points
  const form = estimateForm([hist('2026', 25, order22, ['a0', 'a1', 'b0'])], order22.map((id) => ({ driverId: id, constructorId: carOf(id) })));
  const run = (seasonId) => simulate(form, { totalLaps: 50, round: 1, seasonId, hasSprint: false, prices: new Map() }, { runs: 400, seed: 3, carSd: 1.5, qualiSd: 2.2, chaosRate: 0.3, chaosFactor: 1.25, gridWeight: 0.25 }).find((p) => p.entityId === 'a0').mean;
  assert.notEqual(run('2027'), run(undefined));
});

test('every circuit the calendar seed can write has a place and a traits row', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'functions', 'src', 'season', 'calendar.ts'), 'utf8');
  const ids = [...new Set([...src.matchAll(/circuitId: '([a-z_]+)'/g)].map((m) => m[1]))];
  assert.ok(ids.length >= 24, `read ${ids.length} circuits from the seed table`);
  for (const id of ids) {
    assert.ok(CIRCUITS[id], `circuits.ts has no place for ${id}`);
    assert.ok(CIRCUIT_TRAITS[id], `circuitTraits.ts has no row for ${id}`);
  }
});

test('the payload names its season, its basis and the ace line in both documents', () => {
  const basis = { season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 25, pagesIncludeCarried: true };
  const { full, free } = buildPayload({
    round: { season: '2027', round: 1, raceId: 'bahrain_2027', name: 'Bahrain', city: 'Sakhir', circuit: 'Sakhir', firstSession: null, lockAt: null, hasSprint: true },
    nextRounds: [], drivers: [{ id: 'a0', number: 1, name: 'A Zero', constructorId: 'car_a', price: 100, isActive: true }], constructors: [{ id: 'car_a', name: 'A', price: 100 }],
    projections: [], form: new Map(), ownership: new Map(), priceImplied: () => 0, asOf: new Date('2027-01-01T06:00:00Z'), budget: 1000, basis, aceMax: 149,
  });
  for (const doc of [full, free]) {
    assert.equal(doc.round.season, '2027');
    assert.deepEqual(doc.basis, basis);
    assert.equal(doc.aceMax, 149);
  }
});

test('a season on the expected-points board publishes no tier-rule price projection', () => {
  const base = {
    round: { season: '2027', round: 1, raceId: 'bahrain_2027', name: 'Bahrain', city: 'Sakhir', circuit: 'Sakhir', firstSession: null, lockAt: null, hasSprint: false },
    nextRounds: [], drivers: [{ id: 'a0', number: 1, name: 'A Zero', constructorId: 'car_a', price: 100, isActive: true }], constructors: [{ id: 'car_a', name: 'A', price: 100 }],
    projections: [{ entityId: 'a0', entityType: 'driver', floor: 5, median: 20, ceiling: 30, mean: 19, pWin: 0.1, pPodium: 0.3, pTop10: 0.9, pDnf: 0.1, aceMedian: 40, pRise: 0.6, pFall: 0.4, expectedPriceChange: 7 }],
    form: new Map([['a0', [10, 30]]]), ownership: new Map(), priceImplied: (price) => price * 0.04, pricingHistory: new Map([['a0', [20, 20]]]), asOf: new Date('2027-01-01T06:00:00Z'), budget: 1000,
  };
  const tiers = buildPayload({ ...base, priceRule: 'tiers' }).full.drivers[0];
  assert.ok(tiers.ptsRise > 0 && tiers.pRise === 60 && tiers.dprice !== 0);
  const none = buildPayload({ ...base, priceRule: 'none' }).full.drivers[0];
  assert.deepEqual([none.ptsRise, none.ptsHold, none.pRise, none.pFall, none.dprice, none.pm, none.cons], [0, 0, 0, 0, 0, 0, 0]);
  assert.equal(none.med, 20, 'the projection itself is untouched');
  // absent means the tier rule, as before
  assert.deepEqual(buildPayload(base).full.drivers[0], tiers);
});

// ---- the job itself, end to end (no network: the fake round's circuit has no place, so no forecast is asked for) ----
const round1Db = (seasonDoc, extra = {}) => fakeDb({
  races: {
    r24_2026: { ...raceDoc('2026', 24, 'completed', order22, '2026-11-29T13:00:00Z'), circuitId: 'nowhere' },
    r25_2026: { ...raceDoc('2026', 25, 'completed', order22, '2026-12-06T13:00:00Z'), circuitId: 'nowhere', results: results(order22, ['b5']) },
    opener_2027: { ...raceDoc('2027', 1, 'upcoming', null, '2027-03-14T15:00:00Z'), circuitId: 'nowhere', name: 'Opener' },
  },
  drivers: Object.fromEntries(order22.map((id, i) => [id, { name: `D ${id}`, number: i + 1, constructorId: carOf(id), price: 100 + i, isActive: true }])),
  constructors: { car_a: { name: 'A', price: 100 }, car_b: { name: 'B', price: 100 } },
  seasons: seasonDoc ? { 2027: seasonDoc } : {},
  ...extra,
});
const quick = { season: '2027', sessionKey: 'daily', apply: false, sim: { runs: 300 }, now: new Date('2027-01-05T06:00:00Z') };

test('runProjections, round 1 on the expected board: 2026 form, the 2027 ace line and rule, no tier-rule prices (F-200 prices it from the board; this grid has too little history to move)', async () => {
  const core = require('../dist/functions/src/scoring/scoringCore.js');
  const run = await runProjections(round1Db({ priceModel: 'expected' }), quick);
  assert.equal(run.round, 1);
  assert.deepEqual(run.basis, { season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 2, pagesIncludeCarried: true });
  assert.equal(run.counts.pastRaces, 2);
  // form came from 2026: the driver who won both races projects above the one who was last
  const med = (id) => run.projections.find((p) => p.entityId === id).median;
  assert.ok(med('a0') > med('b5'), `a0 ${med('a0')} > b5 ${med('b5')}`);
  // no move: this grid has two races of history, too few for the board to price anyone, so every price is kept
  for (const p of run.projections) assert.deepEqual([p.pRise, p.pFall, p.expectedPriceChange], [0, 0, 0], p.entityId);
  assert.equal(run.seasonTable.every((r) => r.points === 0 && r.starts === 0), true, 'the season table holds no 2026 points');
  assert.ok(run.pace.length > 0, 'pace still has last season to show');
  assert.equal(core.aceMaxPrice('2027'), 149);
});

test('runProjections on a season without the expected board keeps the tier-rule price projection', async () => {
  const run = await runProjections(round1Db({ priceModel: 'tiers' }), quick);
  assert.ok(run.projections.some((p) => p.pRise > 0 || p.pFall > 0), 'the tier rule moves someone');
  const none = await runProjections(round1Db(null), quick);
  assert.ok(none.projections.some((p) => p.pRise > 0 || p.pFall > 0), 'no season document: the tier rule, as before F-195');
});

test('runProjections fails when the season document cannot be read, rather than guess the price rule', async () => {
  await assert.rejects(runProjections(round1Db({ priceModel: 'expected' }, { __fail: '2027' }), quick), /unavailable/);
});

test('the published documents carry the season, the basis and the ace line the job worked out', async () => {
  const wrote = {};
  const db = round1Db({ priceModel: 'expected' });
  const real = db.collection;
  db.collection = (name) => ({ ...real(name), doc: (id) => ({ ...real(name).doc(id), set: async (data) => { wrote[`${name}/${id}`] = data; } }) });
  await runProjections(db, { ...quick, apply: true });
  for (const key of ['pw_pages/2027_1', 'pw_public/2027_1']) {
    assert.equal(wrote[key].round.season, '2027', key);
    assert.equal(wrote[key].aceMax, 149, key);
    assert.equal(wrote[key].basis.carriedSeason, '2026', key);
    assert.equal(wrote[key].priceRule, 'expected', key);
    assert.equal(wrote[key].drivers.every((d) => d.ptsRise === 0 && d.ptsHold === 0 && d.dprice === 0), true, key);
  }
});
