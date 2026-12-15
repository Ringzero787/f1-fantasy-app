/** F-200: price projection under the expected-points board, asked of the server's own board function. */
const test = require('node:test');
const assert = require('node:assert/strict');
const D = '../dist/workers/pitwall/src/';
const F = '../dist/functions/src/';
const { boardMover, currentBoard, holdFinishes, impliedPoints, nextBoard, HOLD_ANY, HOLD_UNPRICED } = require(D + 'model/boardPrices.js');
const { simulate, DEFAULT_SIM } = require(D + 'model/simulate.js');
const { estimateForm, DEFAULT_FORM } = require(D + 'model/strength.js');
const { runProjections, BOARD_PRICE_EVERY } = require(D + 'jobs/projections.js');
const { priceBoard, historyRace, PRICE_PER_POINT } = require(F + 'pricing/expectedPrices.js');

const stamp = (iso) => ({ toDate: () => new Date(iso), toMillis: () => Date.parse(iso) });
function fakeDb(data) {
  const rows = (name) => Object.entries(data[name] ?? {}).map(([id, x]) => ({ id, data: () => x }));
  const query = (list) => ({
    where: (f, op, v) => query(op === '==' ? list.filter((d) => d.data()[f] === v) : list),
    limit: () => query(list),
    get: async () => ({ docs: list }),
    doc: (id) => ({ set: async () => {}, get: async () => { if (data.__fail === id) throw new Error('unavailable'); const hit = list.find((d) => d.id === id); return { data: () => hit?.data() }; } }),
  });
  return { collection: (name) => query(rows(name)) };
}

// twelve drivers in six cars; ten 2026 races whose order rotates a little so everyone has a spread
const IDS = Array.from({ length: 6 }, (_, i) => [`a${i}`, `b${i}`]).flat();
const carOf = (id) => `car${id.slice(1)}`;
const orderFor = (k) => { const o = [...IDS]; const i = k % (IDS.length - 1); [o[i], o[i + 1]] = [o[i + 1], o[i]]; return o; };
const results = (order, dnf = []) => ({
  raceResults: order.map((id, i) => ({ driverId: id, constructorId: carOf(id), position: i + 1, gridPosition: i + 1, status: dnf.includes(id) ? 'dnf' : 'finished', laps: 50 })),
  qualifyingResults: order.map((id, i) => ({ driverId: id, constructorId: carOf(id), position: i + 1 })),
  sprintResults: [],
});
const races2026 = Object.fromEntries(Array.from({ length: 10 }, (_, k) => [`r${k + 1}_2026`, { seasonId: '2026', round: k + 1, status: 'completed', circuitId: 'nowhere', totalLaps: 50, schedule: { race: stamp(`2026-0${(k % 9) + 1}-10T13:00:00Z`) }, results: results(orderFor(k)) }]));
const history = Object.entries(races2026).map(([id, r]) => historyRace(id, r));
const seats = { drivers: IDS.map((id) => ({ id, constructorId: carOf(id) })), constructors: [...new Set(IDS.map(carOf))] };
const opening = priceBoard({ season: '2027', round: 1, history, drivers: seats.drivers, constructors: seats.constructors, gridSize: 22, baseTotal: null });
const prices = new Map([...opening.drivers, ...opening.constructors].map((r) => [r.id, r.price]));
const ctx = { season: '2027', round: 1, history, ...seats, gridSize: 22, baseTotal: opening.rawTotal, prices };
const raceOf = (order, dnf = []) => results(order, dnf).raceResults.map((r, i) => (dnf.includes(r.driverId) ? { ...r, status: 'dnf' } : r));
const qualiOf = (order) => results(order).qualifyingResults;

test('a simulated race moves prices exactly as the server board would', () => {
  const order = [...IDS].reverse();
  const moved = boardMover(ctx)(raceOf(order, ['a0']), qualiOf(order));
  const server = priceBoard({ season: '2027', round: 2, history: [...history, { raceId: 'x', seasonId: '2027', round: 1, race: raceOf(order, ['a0']), qualifying: qualiOf(order) }], drivers: seats.drivers, constructors: seats.constructors, gridSize: 22, baseTotal: opening.rawTotal });
  for (const row of [...server.drivers, ...server.constructors]) assert.equal(moved.get(row.id), row.price - prices.get(row.id), row.id);
  assert.equal(moved.size, IDS.length + seats.constructors.length);
  // the driver who went from the front to last and retired falls; the one who went from last to first rises
  assert.ok(moved.get('a0') < 0, `a0 ${moved.get('a0')}`);
  assert.ok(moved.get('b5') > 0, `b5 ${moved.get('b5')}`);
});

test('the board for round 2 does not read a 2027 race it must not: history is cut at the round', () => {
  const later = { raceId: 'later', seasonId: '2027', round: 3, race: raceOf([...IDS].reverse()), qualifying: qualiOf(IDS) };
  const order = orderFor(3);
  const a = boardMover({ ...ctx, history: [...history, later] })(raceOf(order), qualiOf(order));
  const b = boardMover(ctx)(raceOf(order), qualiOf(order));
  assert.deepEqual([...a], [...b]);
});

test('an entity with no price today, or one the board cannot price, does not move', () => {
  const noPrice = new Map(prices); noPrice.delete('a3'); noPrice.set('b3', 0);
  const moved = boardMover({ ...ctx, prices: noPrice })(raceOf(IDS), qualiOf(IDS));
  assert.equal(moved.has('a3'), false);
  assert.equal(moved.has('b3'), false);
  // both seats of a car new to the grid: nobody to fill from, so the server keeps their prices
  const rookies = { ...ctx, drivers: [...seats.drivers, { id: 'n1', constructorId: 'newcar' }, { id: 'n2', constructorId: 'newcar' }], constructors: [...seats.constructors, 'newcar'], prices: new Map([...prices, ['n1', 50], ['n2', 50], ['newcar', 50]]) };
  const m2 = boardMover(rookies)(raceOf(IDS), qualiOf(IDS));
  assert.equal(m2.has('n1'), false);
  assert.equal(m2.has('newcar'), false);
});

test('the finish that holds a price: at it the price holds, one place worse it falls', () => {
  const hold = holdFinishes(ctx);
  assert.equal(hold.size, IDS.length);
  const board = currentBoard(ctx);
  const by = (key) => [...board.drivers].sort((a, b) => a.prediction[key] - b.prediction[key] || a.id.localeCompare(b.id)).map((r) => r.id);
  const quali = qualiOf(by('qualifying'));
  const priceAt = (id, pos) => {
    const rest = by('finish').filter((x) => x !== id);
    const order = [...rest.slice(0, pos - 1), id, ...rest.slice(pos - 1)];
    return nextBoard(ctx, raceOf(order), quali).drivers.find((r) => r.id === id).price;
  };
  let checked = 0;
  for (const [id, pos] of hold) {
    assert.ok(pos === HOLD_ANY || (pos >= 0 && pos < IDS.length), `${id} ${pos}`);
    if (pos === HOLD_ANY) { assert.ok(priceAt(id, IDS.length) >= prices.get(id), `${id} holds even last`); continue; }
    if (pos >= 1) assert.ok(priceAt(id, pos) >= prices.get(id), `${id} holds at P${pos}`);
    if (pos === 0) assert.ok(priceAt(id, 1) < prices.get(id), `${id} falls even with a win`);
    if (pos >= 1 && pos < IDS.length) { assert.ok(priceAt(id, pos + 1) < prices.get(id), `${id} falls at P${pos + 1}`); checked++; }
    for (let k = 1; k <= pos; k++) assert.ok(priceAt(id, k) >= prices.get(id), `${id} holds at every place down to P${pos}`);
  }
  assert.ok(checked >= 6, `${checked} drivers have a real threshold`);
  // the front of the grid has to finish near the front; a back marker holds from further back
  assert.ok(hold.get('a0') < hold.get('b5'), `a0 P${hold.get('a0')} against b5 P${hold.get('b5')}`);
  assert.deepEqual([HOLD_ANY, HOLD_UNPRICED], [99, -1]);
});

test('a price stands for price / 5.25 / scale points', () => {
  assert.equal(impliedPoints(105, 1), 20);
  assert.equal(impliedPoints(105, 2), 10);
  assert.equal(impliedPoints(0, 1), 0);
  assert.equal(impliedPoints(105, 0), 0);
  const board = currentBoard(ctx);
  const top = board.drivers[0];
  assert.ok(Math.abs(impliedPoints(top.price, board.scale) - top.expected) < 0.2, 'the board\'s own expected points come back');
  assert.equal(PRICE_PER_POINT, 5.25);
});

test('the simulation asks the board every Nth run and reports the spread of the move', () => {
  const entrants = IDS.map((id) => ({ driverId: id, constructorId: carOf(id) }));
  const histRaces = Object.entries(races2026).map(([id, r]) => ({ id, season: '2026', circuitId: 'nowhere', round: r.round, hasSprint: false, totalLaps: 50, ...r.results }));
  const form = estimateForm(histRaces, entrants, DEFAULT_FORM, '2027');
  let asked = 0;
  const mover = boardMover(ctx);
  const out = simulate(form, { totalLaps: 50, round: 1, seasonId: '2027', hasSprint: false, prices, priceMove: (r, q) => { asked++; return mover(r, q); }, priceEvery: 4 }, { ...DEFAULT_SIM, runs: 400 });
  assert.equal(asked, 100);
  for (const p of out) {
    assert.ok(p.pRise >= 0 && p.pFall >= 0 && p.pRise + p.pFall <= 1.000001, p.entityId);
    assert.ok(p.priceLow <= p.priceHigh, p.entityId);
    assert.ok(p.expectedPriceChange >= p.priceLow - 40 && p.expectedPriceChange <= p.priceHigh + 40, p.entityId);
  }
  assert.ok(out.some((p) => p.pRise > 0) && out.some((p) => p.pFall > 0), 'prices move both ways across the grid');
  // without a mover the tier rule is asked every run and no spread is reported
  const tier = simulate(form, { totalLaps: 50, round: 1, seasonId: '2026', hasSprint: false, prices }, { ...DEFAULT_SIM, runs: 100 });
  assert.equal(tier.every((p) => p.priceLow === undefined && p.priceHigh === undefined), true);
  // and the stride means nothing to it: every run is counted, as before F-200
  const strided = simulate(form, { totalLaps: 50, round: 1, seasonId: '2026', hasSprint: false, prices, priceEvery: 4 }, { ...DEFAULT_SIM, runs: 100 });
  assert.deepEqual(strided, tier);
  for (const p of tier) for (const v of [p.pRise, p.pFall]) assert.ok(Math.abs(v * 100 - Math.round(v * 100)) < 1e-9, 'a share of all 100 runs');
  assert.equal(BOARD_PRICE_EVERY, 4);
});

// ---- the job, end to end ----
const boardDb = (extra = {}) => fakeDb({
  races: { ...races2026, opener_2027: { seasonId: '2027', round: 1, status: 'upcoming', circuitId: 'nowhere', name: 'Opener', totalLaps: 50, schedule: { race: stamp('2027-03-14T15:00:00Z') } } },
  drivers: Object.fromEntries(IDS.map((id, i) => [id, { name: `D ${id}`, number: i + 1, constructorId: carOf(id), price: prices.get(id), isActive: true }])),
  constructors: Object.fromEntries(seats.constructors.map((id) => [id, { name: id, price: prices.get(id), isActive: true }])),
  seasons: { 2027: { priceModel: 'expected', priceBase: { driverTotal: opening.rawTotal, round: 1 } } },
  ...extra,
});
const quick = { season: '2027', sessionKey: 'daily', apply: true, sim: { runs: 400 }, now: new Date('2027-01-05T06:00:00Z') };
const capture = (db) => {
  const wrote = {};
  const real = db.collection;
  db.collection = (name) => ({ ...real(name), doc: (id) => ({ ...real(name).doc(id), set: async (data) => { wrote[`${name}/${id}`] = data; } }) });
  return wrote;
};

test('runProjections on the expected board publishes the price projection in the paid document only', async () => {
  const db = boardDb();
  const wrote = capture(db);
  const run = await runProjections(db, quick);
  const full = wrote['pw_pages/2027_1'];
  const free = wrote['pw_public/2027_1'];
  assert.equal(full.priceRule, 'expected');
  assert.equal(free.priceRule, 'expected');
  assert.ok(full.drivers.some((d) => d.pRise > 0) && full.drivers.some((d) => d.pFall > 0));
  assert.ok(full.drivers.some((d) => d.dprice !== 0));
  for (const d of full.drivers) {
    assert.equal(d.ptsRise, 0, 'no points threshold exists under the board');
    assert.equal(d.ptsHold, 0);
    assert.ok(d.holdAt === HOLD_ANY || (d.holdAt >= 0 && d.holdAt < IDS.length), `${d.id} holdAt ${d.holdAt}`);
    assert.ok(d.dlo <= d.dhi, d.id);
    assert.ok(Number.isInteger(d.dprice) && Number.isInteger(d.dlo) && Number.isInteger(d.dhi));
    // price-implied points: what the price stands for on the board
    assert.ok(Math.abs(d.pm - (d.med - d.price / PRICE_PER_POINT)) < 0.06, `${d.id} pm ${d.pm}`);
  }
  assert.ok(full.drivers.some((d) => d.holdAt > 0 && d.holdAt < HOLD_ANY));
  assert.deepEqual(Object.fromEntries(full.drivers.map((d) => [d.id, d.holdAt])), Object.fromEntries(holdFinishes(ctx)), 'the job chose the inputs this test chose');
  for (const d of free.drivers) assert.deepEqual([d.dprice, d.pRise, d.pFall, d.holdAt, d.dlo, d.dhi, d.pm], [0, 0, 0, 0, 0, 0, 0], d.id);
  assert.equal(run.projections.find((p) => p.entityId === 'a0').priceLow !== undefined, true);
});

test('a corrected classification on record is read in place of the stored one, as the server reads it', async () => {
  // round 10 corrected: the whole order reversed
  const fixed = results([...IDS].reverse()).raceResults;
  const db = boardDb({ raceCorrections: { r10_2026: { raceResults: fixed } } });
  const wrote = capture(db); await runProjections(db, quick);
  const correctedHistory = Object.entries(races2026).map(([id, r]) => historyRace(id, r, id === 'r10_2026' ? fixed : undefined));
  const expected = holdFinishes({ ...ctx, history: correctedHistory });
  const got = Object.fromEntries(wrote['pw_pages/2027_1'].drivers.map((d) => [d.id, d.holdAt]));
  assert.deepEqual(got, Object.fromEntries(expected));
  assert.notDeepEqual(got, Object.fromEntries(holdFinishes(ctx)), 'and it differs from the uncorrected board');
});

test('round 2: this season\'s race counts, a race with no season field is found by its id, and the budget scale reaches the implied points', async () => {
  // round 1 of 2027 is completed and carries NO seasonId (the server reads the year off the id); the base is off 1.0 on purpose
  const r1 = { round: 1, status: 'completed', circuitId: 'nowhere', totalLaps: 50, schedule: { race: stamp('2027-03-14T15:00:00Z') }, results: results([...IDS].reverse()) };
  const base = Math.round(opening.rawTotal * 1.4);
  const db = boardDb({
    races: { ...races2026, opener_2027: r1, second_2027: { seasonId: '2027', round: 2, status: 'upcoming', circuitId: 'nowhere', name: 'Second', totalLaps: 50, schedule: { race: stamp('2027-03-28T15:00:00Z') } } },
    seasons: { 2027: { priceModel: 'expected', priceBase: { driverTotal: base, round: 1 } } },
  });
  const wrote = capture(db); await runProjections(db, quick);
  const full = wrote['pw_pages/2027_2'];
  assert.ok(full, 'published for round 2');
  const ctx2 = { ...ctx, round: 2, baseTotal: base, history: [...history, historyRace('opener_2027', r1)] };
  assert.equal(historyRace('opener_2027', r1).seasonId, '2027');
  assert.deepEqual(Object.fromEntries(full.drivers.map((d) => [d.id, d.holdAt])), Object.fromEntries(holdFinishes(ctx2)));
  const scale = currentBoard(ctx2).scale;
  assert.ok(Math.abs(scale - 1) > 0.2, `scale ${scale}`);
  for (const d of full.drivers) assert.ok(Math.abs(d.pm - (d.med - d.price / (PRICE_PER_POINT * scale))) < 0.06, `${d.id} pm ${d.pm}`);
  // no base on the season document: priced on its own total, as the server does (with a warning there)
  const noBase = boardDb({ races: { ...races2026, opener_2027: r1, second_2027: { seasonId: '2027', round: 2, status: 'upcoming', circuitId: 'nowhere', totalLaps: 50, schedule: { race: stamp('2027-03-28T15:00:00Z') } } }, seasons: { 2027: { priceModel: 'expected' } } });
  const w2 = capture(noBase); await runProjections(noBase, quick);
  assert.deepEqual(Object.fromEntries(w2['pw_pages/2027_2'].drivers.map((d) => [d.id, d.holdAt])), Object.fromEntries(holdFinishes({ ...ctx2, baseTotal: null })));
});

test('a driver the board cannot price is published as unpriced, not as "not even a win"', async () => {
  const db = boardDb({
    drivers: { ...Object.fromEntries(IDS.map((id, i) => [id, { name: `D ${id}`, number: i + 1, constructorId: carOf(id), price: prices.get(id), isActive: true }])), n1: { name: 'New One', number: 90, constructorId: 'newcar', price: 50, isActive: true }, n2: { name: 'New Two', number: 91, constructorId: 'newcar', price: 50, isActive: true } },
    constructors: { ...Object.fromEntries(seats.constructors.map((id) => [id, { name: id, price: prices.get(id), isActive: true }])), newcar: { name: 'New', price: 50, isActive: true } },
  });
  const wrote = capture(db); await runProjections(db, quick);
  const n1 = wrote['pw_pages/2027_1'].drivers.find((d) => d.id === 'n1');
  assert.deepEqual([n1.holdAt, n1.dprice, n1.pRise, n1.pFall, n1.dlo, n1.dhi], [HOLD_UNPRICED, 0, 0, 0, 0, 0]);
  assert.equal(wrote['pw_public/2027_1'].drivers.find((d) => d.id === 'n1').holdAt, 0, 'the free document says nothing either way');
});

test('a season on the tier rule is untouched, and an unreadable season document fails the job', async () => {
  const db = boardDb({ seasons: { 2027: { priceModel: 'tiers' } } });
  const wrote = capture(db);
  await runProjections(db, quick);
  const full = wrote['pw_pages/2027_1'];
  assert.equal(full.priceRule, 'tiers');
  assert.ok(full.drivers.every((d) => d.ptsRise > 0 && d.holdAt === 0 && d.dlo === 0 && d.dhi === 0));
  await assert.rejects(runProjections(boardDb({ __fail: '2027' }), quick), /unavailable/);
});
