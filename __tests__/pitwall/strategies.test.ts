// F-145, F-222: Pit Wall's one plan for the open seats. Invented drivers and teams.
import fs from 'fs';
import path from 'path';
import {
  DEFAULT_STRATEGY, EARLY_RACES, MAX_PER_TEAM, PRICE_BAND, earlyShare, planLineupAdvice, priceTier, teamHasRoom, worthOf,
  type HeldEntry, type PlanEntry, type PlanInput, type StrategyId,
} from '../../src/pitwall/strategies';

const TEAMS = ['kestrel', 'osprey', 'heron', 'merlin', 'petrel', 'plover', 'curlew', 'dunlin'];
// two drivers a team, priced about 5 dollars a projected point, the second a little behind
const DRIVER_PRICES = [310, 290, 255, 235, 205, 190, 165, 150, 130, 118, 100, 90, 70, 60, 45, 35];
const DRIVERS: PlanEntry[] = DRIVER_PRICES.map((price, i) => ({ id: `${TEAMS[i >> 1]}${(i % 2) + 1}`, price, team: TEAMS[i >> 1] }));
const CTORS: PlanEntry[] = TEAMS.map((team, i) => ({ id: team, price: Math.round((DRIVER_PRICES[i * 2] + DRIVER_PRICES[i * 2 + 1]) / 2), team }));
const MED = [62, 59, 50, 47, 41, 38, 33, 30, 26, 24, 20, 18, 13, 12, 8, 7];
const BY = Object.fromEntries([
  ...DRIVERS.map((d, i) => [d.id, { med: MED[i], floor: Math.round(MED[i] * 0.7), ceil: MED[i] + 12 }]),
  ...CTORS.map((c, i) => [c.id, { med: MED[i * 2] + MED[i * 2 + 1], floor: Math.round((MED[i * 2] + MED[i * 2 + 1]) * 0.7), ceil: 140 }]),
]);
const entry = (id: string) => [...DRIVERS, ...CTORS].find((e) => e.id === id)!;
const isCtor = (id: string) => TEAMS.includes(id);

/** A lineup being built: what is held, what came from the advice, and the bank left. */
class Build {
  ids: string[] = []; advised = new Set<string>();
  constructor(readonly start = 1000, readonly over: Partial<PlanInput> = {}) {}
  get bank() { return this.start - this.ids.reduce((s, id) => s + entry(id).price, 0); }
  input(): PlanInput {
    const held = (id: string): HeldEntry => ({ ...entry(id), advised: this.advised.has(id) });
    const drivers = this.ids.filter((id) => !isCtor(id)), ctor = this.ids.find(isCtor);
    return {
      strategy: DEFAULT_STRATEGY, drivers: DRIVERS.filter((d) => !drivers.includes(d.id)), constructors: CTORS,
      held: { drivers: drivers.map(held), constructor: ctor ? held(ctor) : null },
      seats: 5 - drivers.length, bank: this.bank, byId: BY, marketPrices: DRIVER_PRICES, ...this.over,
    };
  }
  plan() { return planLineupAdvice(this.input()); }
  marks() { const p = this.plan(); return p ? [...p.ids, ...(p.constructorId ? [p.constructorId] : [])] : []; }
  byHand(...ids: string[]) { this.ids.push(...ids); return this; }
  take(id: string) { expect(this.marks()).toContain(id); this.ids.push(id); this.advised.add(id); return this; }
}
const teamsOf = (ids: string[]) => ids.map((id) => entry(id).team);
const most = (ids: string[]) => Math.max(...teamsOf(ids).map((t) => teamsOf(ids).filter((x) => x === t).length));
const ALL: StrategyId[] = ['BALANCED', 'STARS', 'VALUE'];

describe('N6: balanced unless the player chooses stars', () => {
  it('is the default, and one top-third driver does not change it', () => {
    expect(DEFAULT_STRATEGY).toBe('BALANCED');
    const b = new Build().byHand('kestrel1');
    const share = b.bank / 5;
    expect(b.plan()!.strategy).toBe('BALANCED');
    for (const id of b.marks()) {
      expect(entry(id).price).toBeGreaterThanOrEqual(share * PRICE_BAND.min);
      expect(entry(id).price).toBeLessThanOrEqual(share * PRICE_BAND.max);
    }
  });
  it('with STARS chosen, a star already picked counts as the star', () => {
    // not the biggest name: the old plan went looking for a bigger one
    const b = new Build(1000, { strategy: 'STARS' }).byHand('heron1');
    expect(priceTier(entry('heron1').price, DRIVER_PRICES)).toBe('star');
    for (const id of b.plan()!.ids) expect(priceTier(entry(id).price, DRIVER_PRICES)).not.toBe('star');
  });
  it('with STARS chosen and none picked, it brings exactly one', () => {
    const p = new Build(1000, { strategy: 'STARS' }).plan()!;
    expect(p.ids.filter((id) => priceTier(entry(id).price, DRIVER_PRICES) === 'star')).toHaveLength(1);
  });
});

describe('N7: at most two picks per team, constructor included', () => {
  it('never brings a third, from any first pick and with either strategy', () => {
    for (const strategy of ALL) for (const d of DRIVERS) {
      const b = new Build(1000, { strategy }).byHand(d.id);
      expect(most([d.id, ...b.marks()])).toBeLessThanOrEqual(MAX_PER_TEAM);
    }
  });
  it('a team stacked by hand keeps its picks and gets no more; the rest is still advised', () => {
    const b = new Build(1300).byHand('heron1', 'heron2', 'heron');
    expect(b.marks()).toHaveLength(3);
    expect(teamsOf(b.marks())).not.toContain('heron');
  });
  it('teamHasRoom counts to two', () => {
    expect(teamHasRoom(['a', 'b'], 'a')).toBe(true);
    expect(teamHasRoom(['a', 'a'], 'a')).toBe(false);
  });
});

describe('N8: one plan for the whole lineup', () => {
  it('fills every seat within the bank, constructor included', () => {
    for (const strategy of ALL) for (const bank of [1000, 800, 600, 450]) {
      const b = new Build(bank, { strategy });
      const p = b.plan()!;
      expect(p.ids).toHaveLength(5);
      expect(p.constructorId).not.toBeNull();
      expect(p.cost).toBeLessThanOrEqual(bank);
    }
  });
  it('taking its picks in any order lights up nothing else', () => {
    for (const strategy of ALL) for (const bank of [1000, 700, 450]) for (const first of [null, ...DRIVERS.map((d) => d.id)]) {
      const start = new Build(bank, { strategy });
      if (first) start.byHand(first);
      const whole = start.marks();
      for (const order of [whole, [...whole].reverse(), [...whole.slice(3), ...whole.slice(0, 3)]]) {
        const b = new Build(bank, { strategy });
        if (first) b.byHand(first);
        for (const id of order) {
          b.take(id);
          expect([...b.advised, ...b.marks()].sort()).toEqual([...whole].sort());
        }
        expect(b.plan()).toBeNull();
        expect(b.bank).toBeGreaterThanOrEqual(0);
      }
    }
  });
  it('once a constructor is held no other is marked', () => {
    const b = new Build().byHand('merlin');
    expect(b.plan()!.constructorId).toBeNull();
    expect(b.marks().some(isCtor)).toBe(false);
  });
  it('a pick that leaves no full lineup gets no advice, rather than half of one', () => {
    expect(new Build(420).byHand('kestrel1').plan()).toBeNull();
  });
  it('the order of the market does not matter', () => {
    const i = new Build().input();
    expect(planLineupAdvice({ ...i, drivers: [...i.drivers].reverse(), constructors: [...i.constructors].reverse() })).toEqual(planLineupAdvice(i));
  });
  it('leaves out a pick with no projection', () => {
    const first = new Build().plan()!.ids[0];
    const byId = { ...BY };
    delete byId[first];
    expect(new Build(1000, { byId }).plan()!.ids).not.toContain(first);
  });
});

describe('N12: early in the season the low end of the range counts', () => {
  it('moves from the low end to the middle over the first races', () => {
    const p = { med: 40, floor: 20, ceil: 55 };
    expect(worthOf(p, 0)).toBe(20);
    expect(worthOf(p, 1)).toBeCloseTo(24);
    expect(worthOf(p, EARLY_RACES)).toBe(40);
    expect(worthOf(p, null)).toBe(40);      // a document that does not say
    expect(worthOf({ med: 40, floor: 0, ceil: 0 }, 0)).toBe(40);   // no range published
    expect(earlyShare(30)).toBe(0);
  });
  it('prefers the surer of two equal picks at round 1, and the higher middle later', () => {
    const byId = { ...BY, merlin1: { med: 34, floor: 8, ceil: 60 }, merlin2: { med: 31, floor: 27, ceil: 35 } };
    const two: Partial<PlanInput> = { byId, drivers: [entry('merlin1'), { ...entry('merlin2'), price: entry('merlin1').price }] };
    const held = ['heron1', 'petrel1', 'plover1', 'curlew1', 'osprey'];
    expect(new Build(1000, { ...two, ownRaces: 0 }).byHand(...held).plan()!.ids).toEqual(['merlin2']);
    expect(new Build(1000, { ...two, ownRaces: 8 }).byHand(...held).plan()!.ids).toEqual(['merlin1']);
  });
  it('ends when the worker stops showing last season', () => {
    const carry = fs.readFileSync(path.join(__dirname, '../../workers/pitwall/src/model/carry.ts'), 'utf8');
    expect(carry).toContain(`export const CARRY_UNTIL = ${EARLY_RACES};`);
  });
});

it('is quick enough to run while picking', () => {
  const drivers = Array.from({ length: 22 }, (_, i) => ({ id: `d${i}`, price: 40 + i * 12, team: `t${i >> 1}` }));
  const constructors = Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, price: 46 + i * 24, team: `t${i}` }));
  const byId = Object.fromEntries([...drivers, ...constructors].map((e, i) => [e.id, { med: e.price / 5 + (i % 3), floor: 1, ceil: 90 }]));
  for (const strategy of ALL) {
    const t0 = Date.now();
    planLineupAdvice({ strategy, drivers, constructors, held: { drivers: [], constructor: null }, seats: 5, bank: 1000, byId, marketPrices: drivers.map((d) => d.price) });
    expect(Date.now() - t0).toBeLessThan(500);
  }
});
