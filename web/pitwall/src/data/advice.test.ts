// F-222: the portal's advice follows the app's rules (src/pitwall/strategies.ts).
import { describe, expect, it } from 'vitest';
import { OPEN_SEAT, advisable, advisedAfter, applySwap, bank, briefRecs, openPlan, openPlanBlock, purseOf, swapPool, swapRecs, topPickRec, type Purse } from './logic';
import type { Constructor, Driver, Lineup, Payload } from './types';
import { bankValues, planSave, teamLineup, type MarketPrices, type RealTeam } from './team';
import { noteTaken, planLineupAdvice } from '../../../../src/pitwall/strategies';
import { pickAdviceInput } from '../../../../src/simple/grid/pickAdvice';
import { planLineup, type CurrentLineup, type PendingLineup } from '../../../../src/simple/grid/lineupPlan';

const D = (id: string, team: string, price: number, med: number, floor = med, ceil = med): Driver => ({ id, num: 1, name: id, team, price, med, floor, ceil, form: [], dnf: 5, own: 0, pm: 0, cons: 0, dprice: 0, fit: [3], win: 0, pod: 0, t10: 50, ptsRise: 0, ptsHold: 0, pRise: 0, pFall: 0, holdAt: 0, dlo: 0, dhi: 0, q: 0, r: 0, val: 1, splits: [], mix: { quali: 0, race: 0, sprint: 0, fl: 0 } });
const C = (id: string, price: number, med: number, floor = med, ceil = med): Constructor => ({ id, name: id, team: id, price, med, floor, ceil, val: 1, ctor: true });
const payload = (drivers: Driver[], constructors: Constructor[], budget: number, races?: number): Payload => ({ example: true, asOf: '', round: { number: 1, name: 'Harbour', firstSession: '', locksIn: '', circuit: '' }, basis: races === undefined ? null : { season: '2027', races, carriedSeason: '2026', carriedRaces: 24, pagesIncludeCarried: races < 5 }, rounds: [], budget, teams: {}, drivers, constructors, news: [], rivals: [], league: { name: 'L', size: 2, myRank: 1 }, weather: [], weatherSource: null, weatherMap: null, circuit: null, pace: [], season: [] });

const drivers = [
  D('arlo', 'kestrel', 200, 50), D('bram', 'kestrel', 190, 48), D('cato', 'osprey', 150, 35), D('dov', 'osprey', 140, 33),
  D('enzo', 'heron', 120, 28), D('finn', 'heron', 110, 26), D('gus', 'merlin', 100, 22), D('hale', 'merlin', 90, 20),
];
const ctors = [C('kestrel', 195, 96), C('osprey', 145, 66), C('heron', 115, 52), C('merlin', 95, 40)];
const five: Lineup = { drivers: ['cato', 'dov', 'enzo', 'finn', 'gus'], ctor: 'merlin', ace: '' };

describe('at most two picks per team', () => {
  const p = payload(drivers, ctors, 2000);
  it('no swap brings a third pick of one team, the constructor counted', () => {
    const l: Lineup = { ...five, drivers: ['arlo', 'cato', 'dov', 'enzo', 'finn'], ctor: 'kestrel' };
    expect(swapRecs(p, l).every((x) => x.in !== 'bram')).toBe(true);
    expect(topPickRec(p, l, 'cato')?.b).not.toBe('bram');
    // in exchange for the one already there it is no third pick
    expect(advisable(p, l, 'arlo:bram', purseOf(p, l))).toBe(true);
    // the list still offers him: stacking by hand is the reader's choice
    expect(swapPool(p, l, 'cato').map((o) => o.e.id)).toContain('bram');
  });
  it('the constructor call counts the drivers', () => {
    const l: Lineup = { ...five, drivers: ['arlo', 'bram', 'cato', 'enzo', 'gus'] };
    expect(briefRecs(p, l).find((r) => r.kind === 'TEAM')?.b).not.toBe('kestrel');
  });
  it('still advises around a team stacked by hand', () => {
    const l: Lineup = { drivers: ['arlo', 'bram', 'gus', '', ''], ctor: 'kestrel', ace: '' };
    const plan = openPlan(p, l)!;
    expect(plan.ids).toHaveLength(2);
    expect(plan.constructorId).toBeNull();
  });
});

describe('the lineup stays affordable and complete', () => {
  it('a swap leaves enough for the open seats', () => {
    const l: Lineup = { drivers: ['cato', 'enzo', 'finn', 'gus', ''], ctor: 'merlin', ace: '' };
    const p = payload(drivers, ctors, 575 + 100); // $100 in the bank, the cheapest driver left is $90
    expect(bank(p, l)).toBe(100);
    expect(swapRecs(p, l).every((x) => x.cost <= 10)).toBe(true);
    expect(swapPool(p, l, 'gus').some((o) => o.e.id === 'dov')).toBe(true);
  });
  it('the first swap and the constructor call can both be taken', () => {
    for (let spare = 0; spare <= 200; spare += 10) {
      const p = payload(drivers, ctors, 620 + 95 + spare);
      const recs = briefRecs(p, five);
      const swap = recs.find((r) => r.kind === 'SWAP'), team = recs.find((r) => r.kind === 'TEAM' && r.act);
      if (!swap || !team) continue;
      const both = applySwap(applySwap(five, swap.act!), team.act!);
      expect(bank(p, both)).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('open seats', () => {
  it('the plan leads the list, and filling a seat from it changes nothing else', () => {
    const p = payload(drivers, ctors, 800);
    let l: Lineup = { drivers: ['', '', '', '', ''], ctor: '', ace: '' };
    let picked: ReadonlySet<string> = new Set<string>();
    const purse = (): Purse => ({ ...purseOf(p, l), picked, advised: picked });
    const first = openPlan(p, l, purse())!;
    const all = [...first.ids, first.constructorId!].sort();
    for (const id of first.ids) {
      expect(swapPool(p, l, OPEN_SEAT, purse())[0].e.id).toBeTruthy();
      const act = `${OPEN_SEAT}:${id}`;
      picked = advisedAfter(p, l, act, purse());
      l = applySwap(l, act);
      const now = openPlan(p, l, purse())!;
      expect([...picked, ...now.ids, now.constructorId!].sort()).toEqual(all);
    }
    expect(swapPool(p, l, 'CTOR', purse())[0].e.id).toBe(first.constructorId);
  });
});

it('a pick just made here is not put up for replacement', () => {
  const p = payload(drivers, ctors, 2000);
  const l = applySwap(five, 'gus:hale');
  expect(swapRecs(p, l).some((x) => x.out === 'hale')).toBe(true);
  expect(swapRecs(p, l, { ...purseOf(p, l), picked: new Set(['hale']) }).some((x) => x.out === 'hale')).toBe(false);
});

describe('early in the season', () => {
  // higher in the middle, lower at the bottom of the range
  const grid = [...drivers, D('ivo', 'petrel', 100, 30, 8, 60)];
  it('a swap has to hold up on the low end of the range before the season has its own races', () => {
    expect(swapRecs(payload(grid, ctors, 2000, 0), five).some((x) => x.in === 'ivo' && x.out === 'gus')).toBe(false);
    expect(swapRecs(payload(grid, ctors, 725, 5), five).some((x) => x.in === 'ivo' && x.out === 'gus')).toBe(true);
  });
});

// A real team, held since before this race with two races left on every contract.
const market: MarketPrices = { drivers: Object.fromEntries(drivers.map((d) => [d.id, { price: d.price, name: d.id }])), constructors: Object.fromEntries(ctors.map((c) => [c.id, { price: c.price, name: c.id }])) };
const teamOf = (l: Lineup, budget: number, racesHeld = 1): RealTeam => ({
  id: 't', name: 'T', leagueId: null, budget, isLocked: false, aceDriverId: null, totalPoints: 0, lockedPoints: 0, moonshotPoints: 0, moonshotStats: null, driverLockouts: {}, driverStreaks: {}, scoredRaces: [],
  drivers: l.drivers.filter(Boolean).map((id) => ({ driverId: id, name: id, currentPrice: market.drivers[id].price, contractLength: 3, racesHeld })),
  constructor: l.ctor ? { constructorId: l.ctor, name: l.ctor, currentPrice: market.constructors[l.ctor].price, contractLength: 3, racesHeld } : null,
} as unknown as RealTeam);
const purseFor = (t: RealTeam, l: Lineup, over: Partial<Purse> = {}): Purse => ({ room: planSave(t, l, market, 3, 5).bankAfter, unavailable: new Set<string>(), ...bankValues(t, market), ...over });

describe('the early-sale fee', () => {
  it('nothing is offered that the save would refuse, at any bank', () => {
    const p = payload(drivers, ctors, 2000);
    let atTheEdge = 0;
    for (let b = 0; b <= 120; b++) {
      const t = teamOf(five, b), l = teamLineup(t), purse = purseFor(t, l);
      const acts = [
        ...swapRecs(p, l, purse).map((x) => `${x.out}:${x.in}`), ...briefRecs(p, l, purse).flatMap((r) => r.act ?? []),
        ...[...l.drivers, 'CTOR'].flatMap((s) => [...swapPool(p, l, s, purse, Infinity).map((o) => `${s}:${o.e.id}`), ...(topPickRec(p, l, s, purse)?.act ? [topPickRec(p, l, s, purse)!.act!] : [])]),
      ];
      for (const act of acts) {
        const save = planSave(t, applySwap(l, act), market, 3, 5);
        expect(save.blocked).toBeNull();
        if (save.bankAfter < 6) atTheEdge++;
      }
    }
    expect(atTheEdge).toBeGreaterThan(0);
  });
  it('the cost shown is the one the save charges', () => {
    const p = payload(drivers, ctors, 2000), t = teamOf(five, 200), l = teamLineup(t);
    for (const x of swapRecs(p, l, purseFor(t, l))) expect(200 - x.cost).toBe(planSave(t, applySwap(l, `${x.out}:${x.in}`), market, 3, 5).bankAfter);
    expect(topPickRec(p, l, 'gus', purseFor(t, l))!.why).toContain('after the early-sale fee');
  });
});

it('no plan from projections for a race already run', () => {
  const p = payload(drivers, ctors, 2000), l: Lineup = { drivers: ['', '', '', '', ''], ctor: '', ace: '' };
  expect(openPlan(p, l, { ...purseOf(p, l), nextRound: 1 })).not.toBeNull();
  expect(openPlan(p, l, { ...purseOf(p, l), nextRound: 2 })).toBeNull();
  expect(openPlanBlock(p, l, { ...purseOf(p, l), nextRound: 2 })).toBe('round');
});

describe('the app and the portal give the same plan', () => {
  // the picker's own steps and the portal's own steps, over the same taps
  const p = payload(drivers, ctors, 2000), by = Object.fromEntries([...drivers, ...ctors].map((e) => [e.id, e]));
  const appMarket = { drivers: Object.fromEntries(drivers.map((d) => [d.id, d])), constructors: Object.fromEntries(ctors.map((c) => [c.id, c])) };
  const same = (start: Lineup, budget: number, taps: string[], follow: boolean) => {
    const t = teamOf(start, budget);
    const roster = (e: { driverId?: string; constructorId?: string; name: string; currentPrice: number; contractLength?: number; racesHeld?: number }) => ({ ...e, id: (e.driverId ?? e.constructorId)! });
    const current: CurrentLineup = { drivers: t.drivers.map(roster), constructor: t.constructor ? roster(t.constructor) : null, budget };
    let pending: PendingLineup = { driverIds: start.drivers.filter(Boolean), constructorId: start.ctor || null, contracts: {} };
    let l = teamLineup(t), appAdvised: ReadonlySet<string> = new Set<string>(), webAdvised: ReadonlySet<string> = new Set<string>();
    const app = () => planLineupAdvice(pickAdviceInput({
      strategy: 'BALANCED', drivers, constructors: ctors, current, pending, plan: planLineup(current, pending, appMarket, { teamSize: 5, defaultContract: 3 }),
      canTake: () => true, advised: appAdvised, projections: { round: 1, byId: by as never, ownRaces: null }, nextRound: 1,
    }));
    const purse = () => purseFor(t, l, { advised: webAdvised, nextRound: 1 });
    let n = 0;
    const check = () => { const a = app(); expect(openPlan(p, l, purse())).toEqual(a); n++; return a; };
    const take = (id: string) => {
      const ctor = ctors.some((c) => c.id === id), act = `${ctor ? 'CTOR' : OPEN_SEAT}:${id}`;
      appAdvised = noteTaken(appAdvised, id, app());
      pending = ctor ? { ...pending, constructorId: id } : { ...pending, driverIds: [...pending.driverIds, id] };
      webAdvised = advisedAfter(p, l, act, purse());
      l = applySwap(l, act);
    };
    let now = check();
    for (const id of taps) { if (l.drivers.includes(id) || l.ctor === id || l.drivers.filter(Boolean).length >= 5) continue; take(id); now = check(); }
    while (follow && now) { take(now.ids[0] ?? now.constructorId!); now = check(); }
    return n;
  };
  const empty: Lineup = { drivers: [], ctor: '', ace: '' };
  it('after any hand pick, and while following the plan from there', () => {
    let n = 0;
    for (const bank of [620, 800, 1000]) for (const a of drivers) for (const b of [...drivers, ...ctors]) n += same(empty, bank, [a.id, b.id], true);
    expect(n).toBeGreaterThan(500);
  });
  it('with a hand pick in the middle of the plan', () => {
    for (const d of drivers) {
      const first = openPlan(p, empty, { ...purseFor(teamOf(empty, 900), empty), nextRound: 1 })!;
      same(empty, 900, [first.ids[0], d.id], true);
    }
  });
  it('on a team already holding picks', () => {
    for (const d of drivers) same({ drivers: ['gus', 'enzo'], ctor: 'merlin', ace: '' }, 500, [d.id], true);
  });
});
