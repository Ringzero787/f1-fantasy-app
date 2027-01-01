// F-222: the portal's advice follows the app's rules (src/pitwall/strategies.ts).
import { describe, expect, it } from 'vitest';
import { OPEN_SEAT, advisable, applySwap, bank, briefRecs, openPlan, purseOf, swapPool, swapRecs, topPickRec, type Purse } from './logic';
import type { Constructor, Driver, Lineup, Payload } from './types';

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
    const picked = new Set<string>();
    const purse = (): Purse => ({ ...purseOf(p, l), picked });
    const first = openPlan(p, l, purse())!;
    const all = [...first.ids, first.constructorId!].sort();
    for (const id of first.ids) {
      expect(swapPool(p, l, OPEN_SEAT, purse())[0].e.id).toBeTruthy();
      l = applySwap(l, `${OPEN_SEAT}:${id}`);
      picked.add(id);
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
