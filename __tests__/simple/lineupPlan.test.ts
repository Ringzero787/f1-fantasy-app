import { planLineup, pendingFromCurrent, canAffordAdd, canAffordConstructor, constructorSwapBudget, saveLabel, openSlotsLine, constructorNext } from '../../src/simple/grid/lineupPlan';

const market = {
  drivers: {
    varga: { id: 'varga', name: 'Rafael Varga', price: 400 },
    marchetti: { id: 'marchetti', name: 'Eli Marchetti', price: 380 },
    lindqvist: { id: 'lindqvist', name: 'Noa Lindqvist', price: 90 },
  },
  constructors: {
    apex: { id: 'apex', name: 'Apex Motorsport', price: 200 },
    scarlet: { id: 'scarlet', name: 'Scarlet GP', price: 150 },
  },
};
const opts = { teamSize: 5, defaultContract: 3 };
const current = {
  budget: 100,
  drivers: [
    { id: 'varga', name: 'Rafael Varga', currentPrice: 400, contractLength: 4, racesHeld: 1 },
    { id: 'lindqvist', name: 'Noa Lindqvist', currentPrice: 90, contractLength: 3, racesHeld: 0 },
  ],
  constructor: { id: 'apex', name: 'Apex Motorsport', currentPrice: 200, contractLength: 3, racesHeld: 2 },
};

describe('planLineup', () => {
  it('is a no-op when pending equals current', () => {
    const plan = planLineup(current, pendingFromCurrent(current), market, opts);
    expect(plan.changed).toBe(false);
    expect(plan.budgetAfter).toBe(100);
    expect(plan.complete).toBe(false);
    expect(plan.missingDrivers).toBe(3);
    expect(saveLabel(plan, false)).toEqual({ label: 'PICK 3 DRIVERS', ready: false });
  });
  it('names the kind that is missing, and does not count a constructor as a driver', () => {
    // The regression: five drivers, no constructor used to read `PICK 1 MORE`, which a player reads
    // as one more driver — and the driver list is full, so there is nothing there to pick.
    const full = {
      budget: 1000,
      drivers: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: id, currentPrice: 1 })),
      constructor: null,
    };
    const noCtor = planLineup(full, pendingFromCurrent(full), market, opts);
    expect(noCtor.missingDrivers).toBe(0);
    expect(noCtor.missingConstructor).toBe(true);
    expect(saveLabel(noCtor, false)).toEqual({ label: 'PICK A CONSTRUCTOR', ready: false });

    // One driver short reads as a driver, singular, whether or not the constructor is also missing.
    const four = { ...full, drivers: full.drivers.slice(0, 4), constructor: { id: 'apex', name: 'Apex Motorsport', currentPrice: 200 } };
    expect(saveLabel(planLineup(four, pendingFromCurrent(four), market, opts), false)).toEqual({ label: 'PICK 1 DRIVER', ready: false });
    const fourNoCtor = { ...full, drivers: full.drivers.slice(0, 4) };
    expect(saveLabel(planLineup(fourNoCtor, pendingFromCurrent(fourNoCtor), market, opts), false)).toEqual({ label: 'PICK 1 DRIVER', ready: false });
  });
  it('saves a changed lineup even when seats are still open, and names what auto-fills', () => {
    // The owner picked four drivers, was told PICK A CONSTRUCTOR, could not afford one, and left
    // with nothing kept. Open seats auto-fill at lock; the picks must save.
    const empty = { budget: 1000, drivers: [], constructor: null };
    const partial = planLineup(empty, { driverIds: ['lindqvist'], constructorId: null, contracts: {} }, market, opts);
    expect(partial.changed).toBe(true);
    expect(partial.complete).toBe(false);
    expect(saveLabel(partial, false)).toEqual({ label: 'SAVE LINEUP', ready: true });
    expect(saveLabel(partial, true)).toEqual({ label: 'LOCKED · AUTO-FILL ON', ready: false });
    expect(openSlotsLine(partial)).toBe('4 DRIVERS + CONSTRUCTOR STILL OPEN · AUTO-FILLS AT LOCK');
    const oneShort = planLineup(empty, { driverIds: ['lindqvist', 'a', 'b', 'c'], constructorId: 'apex', contracts: {} }, { ...market, drivers: { ...market.drivers, a: { id: 'a', name: 'A', price: 1 }, b: { id: 'b', name: 'B', price: 1 }, c: { id: 'c', name: 'C', price: 1 } } }, opts);
    expect(openSlotsLine(oneShort)).toBe('1 DRIVER STILL OPEN · AUTO-FILLS AT LOCK');
    const noCtor = planLineup(empty, { driverIds: ['lindqvist', 'a', 'b', 'c', 'varga'], constructorId: null, contracts: {} }, { ...market, drivers: { ...market.drivers, a: { id: 'a', name: 'A', price: 1 }, b: { id: 'b', name: 'B', price: 1 }, c: { id: 'c', name: 'C', price: 1 } } }, opts);
    expect(openSlotsLine(noCtor)).toBe('CONSTRUCTOR STILL OPEN · AUTO-FILLS AT LOCK');
    expect(openSlotsLine(noCtor, true)).toBe('CONSTRUCTOR STILL OPEN · BANK TOO LOW TO FILL AT LOCK');
    expect(openSlotsLine(planLineup(empty, { driverIds: ['lindqvist', 'a', 'b', 'c', 'varga'], constructorId: 'apex', contracts: {} }, { ...market, drivers: { ...market.drivers, a: { id: 'a', name: 'A', price: 1 }, b: { id: 'b', name: 'B', price: 1 }, c: { id: 'c', name: 'C', price: 1 } } }, opts))).toBeNull();
    // the bank going negative (stale prices) holds the save on the client, before the server would
    expect(saveLabel({ ...partial, budgetAfter: -1 }, false)).toEqual({ label: 'OVER BUDGET', ready: false });
    // an unchanged, incomplete lineup still gets the guidance rather than a dead SAVE
    expect(saveLabel(planLineup(empty, pendingFromCurrent(empty), market, opts), false)).toEqual({ label: 'PICK 5 DRIVERS', ready: false });
  });
  it('sells with the early-termination fee and buys with the chosen contract', () => {
    const pending = { driverIds: ['lindqvist', 'marchetti'], constructorId: 'apex', contracts: { marchetti: 5 } };
    const plan = planLineup(current, pending, market, opts);
    expect(plan.sells).toHaveLength(1);
    expect(plan.sells[0]).toMatchObject({ id: 'varga', marketPrice: 400 });
    expect(plan.sells[0].fee).toBeGreaterThan(0);          // 1 of 4 races held → fee applies
    expect(plan.buys).toEqual([{ kind: 'driver', id: 'marchetti', name: 'Eli Marchetti', price: 380, contract: 5 }]);
    expect(plan.budgetAfter).toBe(100 + plan.sells[0].saleReturn - 380);
    expect(plan.changed).toBe(true);
  });
  it('waives the fee in the grace period', () => {
    const pending = { driverIds: ['varga'], constructorId: 'apex', contracts: {} };
    const plan = planLineup(current, pending, market, opts);
    expect(plan.sells[0]).toMatchObject({ id: 'lindqvist', fee: 0, saleReturn: 90 });
  });
  it('swaps the constructor as a sell plus a buy', () => {
    const pending = { driverIds: ['varga', 'lindqvist'], constructorId: 'scarlet', contracts: {} };
    const plan = planLineup(current, pending, market, opts);
    expect(plan.sells.map((s) => s.id)).toEqual(['apex']);
    expect(plan.buys).toEqual([{ kind: 'constructor', id: 'scarlet', name: 'Scarlet GP', price: 150, contract: 3 }]);
  });
  it('flags a complete lineup and the save state', () => {
    const full = { budget: 2000, drivers: [], constructor: null };
    const pending = { driverIds: ['varga', 'marchetti', 'lindqvist', 'a', 'b'], constructorId: 'scarlet', contracts: {} };
    const plan = planLineup(full, pending, { ...market, drivers: { ...market.drivers, a: { id: 'a', name: 'A', price: 10 }, b: { id: 'b', name: 'B', price: 10 } } }, opts);
    expect(plan.complete).toBe(true);
    expect(plan.budgetAfter).toBe(2000 - 400 - 380 - 90 - 20 - 150);
    expect(saveLabel(plan, false)).toEqual({ label: 'SAVE LINEUP', ready: true });
    expect(saveLabel(plan, true)).toEqual({ label: 'LOCKED · AUTO-FILL ON', ready: false });
    expect(saveLabel(planLineup(current, pendingFromCurrent({ ...current, drivers: [...current.drivers, ...['a', 'b', 'c'].map((id) => ({ id, name: id, currentPrice: 1 }))] }), market, opts), false)).toEqual({ label: 'LINEUP SAVED', ready: false });
  });
  it('gates adds on the pending budget and refunds the pending constructor on swap', () => {
    const plan = planLineup(current, pendingFromCurrent(current), market, opts);
    expect(canAffordAdd(plan, 90)).toBe(true);
    expect(canAffordAdd(plan, 380)).toBe(false);
    // the reserve is the cheapest finish for the seats still open: a $65 driver on a $65 budget is
    // not affordable while the cheapest constructor costs $20
    expect(canAffordAdd({ ...plan, budgetAfter: 65 }, 65)).toBe(true);
    expect(canAffordAdd({ ...plan, budgetAfter: 65 }, 65, 20)).toBe(false);
    expect(canAffordAdd({ ...plan, budgetAfter: 65 }, 45, 20)).toBe(true);
    expect(canAffordAdd({ ...plan, budgetAfter: 65 }, 65, -5)).toBe(true);
    // a constructor fills no driver seat: the whole cheapest driver fill is held back
    expect(canAffordConstructor(29, 65, 36)).toBe(true);
    expect(canAffordConstructor(30, 65, 36)).toBe(false);
    expect(canAffordConstructor(65, 65, 0)).toBe(true);
    expect(canAffordConstructor(65, 65, -4)).toBe(true);
    // keeping McLaren: swapping means selling it (2 of 3 held → fee) first
    const swapBudget = constructorSwapBudget(plan, current, pendingFromCurrent(current), market.constructors);
    expect(swapBudget).toBeGreaterThan(100);
    expect(swapBudget).toBeLessThan(300);
    // pending Ferrari as a new buy: dropping it refunds the full price
    const p2 = { driverIds: ['varga', 'lindqvist'], constructorId: 'scarlet', contracts: {} };
    const plan2 = planLineup(current, p2, market, opts);
    expect(constructorSwapBudget(plan2, current, p2, market.constructors)).toBe(plan2.budgetAfter + 150);
  });
});

describe('constructorNext (F-224)', () => {
  const at = (driversFull: boolean, missingConstructor: boolean, locked = false) => constructorNext({ driversFull, missingConstructor, locked });
  it('points at the constructor only after the fifth driver, and never on a locked lineup', () => {
    expect([at(true, true), at(false, true), at(true, false), at(true, true, true)]).toEqual([true, false, false, false]);
  });
});
