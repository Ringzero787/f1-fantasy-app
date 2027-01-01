/**
 * The pick advice (F-145, F-222): one plan for every open seat, constructor included, used by the
 * app's picker and by the portal (web/pitwall/src/data/logic.ts), so the two cannot drift.
 *
 *   BALANCED — the most projected points with every seat in a sensible price band (the default)
 *   STARS    — one star, the most points from cheaper drivers around it
 *   VALUE    — the most projected points per dollar spent, leaving bank in hand
 *
 * A plan always fills the whole lineup within the bank and never brings a team above MAX_PER_TEAM.
 * Following it does not change it: what was already taken on its advice (`advised`) still counts in
 * every rule, so the best finish after taking one of its picks is the rest of the same plan.
 *
 * Pure: the caller supplies the market, the projections and the bank.
 */
import type { Projection } from './projections';
import { projectionsAreForRound } from './aceAdvice';

export type StrategyId = 'STARS' | 'BALANCED' | 'VALUE';
export const DEFAULT_STRATEGY: StrategyId = 'BALANCED';

export const STRATEGIES: { id: StrategyId; label: string; blurb: string }[] = [
  { id: 'BALANCED', label: 'BALANCED', blurb: 'MID-PRICED ACROSS THE BOARD' },
  { id: 'STARS', label: 'STARS', blurb: 'ONE BIG NAME, THE REST CHEAPER' },
  { id: 'VALUE', label: 'VALUE', blurb: 'MOST POINTS PER DOLLAR' },
];

/** Owner rule, 2026-12-31: advice puts at most this many picks on one team, constructor included. */
export const MAX_PER_TEAM = 2;
/** BALANCED: a seat's price, as shares of an even split of the money the advice had to spend. */
export const PRICE_BAND = { min: 0.5, max: 1.5 };
/** Races of its own a season needs before last season stops steering the advice (the worker's CARRY_UNTIL). */
export const EARLY_RACES = 5;

/** How early in the season it is: 1 before its first race, 0 from EARLY_RACES on or when unknown. */
export function earlyShare(ownRaces: number | null | undefined): number {
  return ownRaces == null ? 0 : Math.max(0, Math.min(1, 1 - ownRaces / EARLY_RACES));
}

/** What the advice reads of a projection. `dnf` is a whole percent, published for drivers only. */
export type Ranged = Pick<Projection, 'med' | 'floor' | 'ceil'> & { dnf?: number };

/**
 * The points the advice counts on. Early in a season the middle figure is mostly last season's form,
 * so it starts from the low end of the published range and moves to the middle as races are run.
 * The published floor is of weekends the driver finishes, so the chance of retiring comes off it.
 */
export function worthOf(p: Ranged | undefined, ownRaces?: number | null): number {
  if (!p || !(p.med > 0)) return 0;
  const ranged = p.ceil > 0 && p.floor <= p.med;
  const low = p.floor > 0 ? p.floor * (1 - (p.dnf ?? 0) / 100) : p.floor;
  return ranged ? p.med - (p.med - low) * earlyShare(ownRaces) : p.med;
}

/** Whether advice may add one more pick of `team` to a lineup holding `teams`. */
export const teamHasRoom = (teams: string[], team: string): boolean => teams.filter((t) => t === team).length < MAX_PER_TEAM;

/** Price tier against the whole driver market: top third star, bottom third budget. */
export function priceTier(price: number, marketPrices: number[]): 'star' | 'mid' | 'budget' {
  const sorted = [...marketPrices].filter((p) => p > 0).sort((a, b) => a - b);
  if (sorted.length < 3) return 'mid';
  const lo = sorted[Math.floor(sorted.length / 3)];
  const hi = sorted[Math.floor((sorted.length * 2) / 3)];
  if (price >= hi) return 'star';
  if (price < lo) return 'budget';
  return 'mid';
}

export interface PlanEntry { id: string; price: number; team: string }
/** `advised`: taken on this advice since the lineup was opened, so it is still part of the plan. */
export interface HeldEntry extends PlanEntry { advised?: boolean }

export interface PlanInput {
  strategy: StrategyId;
  /** drivers the team may still take */
  drivers: PlanEntry[];
  /** constructors the team may take; read only while none is held */
  constructors: PlanEntry[];
  held: { drivers: HeldEntry[]; constructor: HeldEntry | null };
  /** open driver seats */
  seats: number;
  bank: number;
  byId: Record<string, Ranged>;
  /** every driver's price, for the star tier */
  marketPrices: number[];
  /** scored races of the season being played; null when the payload does not say */
  ownRaces?: number | null;
  /** the round the projections are for, and the one the team plays next; no plan when they differ */
  round?: number;
  nextRound?: number | null;
}

export interface StrategyPlan {
  strategy: StrategyId;
  /** the drivers to add */
  ids: string[];
  /** the constructor to add; null when one is already held */
  constructorId: string | null;
  cost: number;
  /** the projected points of what is added: the middle figures, as the rows show them */
  med: number;
}

/**
 * The picks made on the advice, after `id` was taken while `plan` was showing. Only a pick the plan
 * held counts: one the player chose alone is theirs, and the next plan is made around it.
 */
export function noteTaken(advised: ReadonlySet<string>, id: string, plan: StrategyPlan | null): ReadonlySet<string> {
  const next = new Set(advised);
  if (plan && (plan.ids.includes(id) || plan.constructorId === id)) next.add(id); else next.delete(id);
  return next;
}

/** Why there is no plan: old projections, missing projections, the team limit, or the bank. */
export type PlanBlock = 'round' | 'projection' | 'team' | 'bank';

/** The reason `planLineupAdvice` has no plan for a lineup with something open. */
export function planBlock(i: PlanInput): PlanBlock {
  if (!projectionsAreForRound(i.round ?? 0, i.nextRound)) return 'round';
  const projected = (e: PlanEntry) => (i.byId[e.id]?.med ?? 0) > 0;
  const fits = (keep: (e: PlanEntry) => boolean): boolean => {
    const cheapest = (list: PlanEntry[], n: number) => {
      const prices = list.filter((e) => e.price > 0 && keep(e)).map((e) => e.price).sort((a, b) => a - b).slice(0, n);
      return prices.length < n ? Infinity : prices.reduce((s, x) => s + x, 0);
    };
    return cheapest(i.drivers, i.seats) + (i.held.constructor ? 0 : cheapest(i.constructors, 1)) <= i.bank;
  };
  if (!fits(() => true)) return 'bank';
  // with a figure missing, the team limit may not be what stopped the plan
  return [...i.drivers, ...(i.held.constructor ? [] : i.constructors)].every((e) => e.price <= 0 || projected(e)) ? 'team' : 'projection';
}

interface Option extends PlanEntry { worth: number; star: boolean; off: number }

/**
 * The picks that finish the lineup, or null when no full lineup fits the bank and the team limit
 * (or nothing is open, or the projections are for another round). Exhaustive, skipping only branches that cannot beat the best one found.
 */
export function planLineupAdvice(i: PlanInput): StrategyPlan | null {
  const needCtor = !i.held.constructor;
  if (i.seats < 0 || (i.seats === 0 && !needCtor) || i.bank <= 0) return null;
  if (!projectionsAreForRound(i.round ?? 0, i.nextRound)) return null;

  const heldAll = [...i.held.drivers, ...(i.held.constructor ? [i.held.constructor] : [])];
  const advised = heldAll.filter((h) => h.advised);
  const share = (i.bank + advised.reduce((s, h) => s + h.price, 0)) / (i.seats + (needCtor ? 1 : 0) + advised.length);
  // tenths of a point as whole numbers, so sums are exact and ties stay ties
  const option = (e: PlanEntry, driver: boolean): Option => ({
    id: e.id, price: e.price, team: e.team,
    worth: Math.round(worthOf(i.byId[e.id], i.ownRaces) * 10),
    star: driver && priceTier(e.price, i.marketPrices) === 'star',
    off: e.price < share * PRICE_BAND.min || e.price > share * PRICE_BAND.max ? 1 : 0,
  });
  const order = (a: Option, b: Option) => b.worth - a.worth || a.price - b.price || (a.id < b.id ? -1 : 1);
  const usable = (e: PlanEntry) => e.price > 0 && e.price <= i.bank && (i.byId[e.id]?.med ?? 0) > 0;
  const pool = i.drivers.filter(usable).map((e) => option(e, true)).sort(order);
  const ctors: (Option | null)[] = needCtor ? i.constructors.filter(usable).map((e) => option(e, false)).sort(order) : [null];
  if (pool.length < i.seats || ctors.length === 0) return null;

  const heldOptions = i.held.drivers.map((e) => option(e, true));
  const base = advised.map((h) => option(h, i.held.constructor !== h));
  const baseWorth = base.reduce((s, o) => s + o.worth, 0);
  const baseCost = base.reduce((s, o) => s + o.price, 0);
  const baseOff = base.reduce((s, o) => s + o.off, 0);
  const heldStars = heldOptions.filter((o) => o.star);
  const heldTopStar = Math.max(0, ...heldStars.map((o) => o.worth));
  const bestCtor = ctors[0]?.worth ?? 0;
  const cheapestCtor = Math.min(...ctors.map((c) => c?.price ?? 0));

  const perTeam = new Map<string, number>();
  for (const h of heldAll) perTeam.set(h.team, (perTeam.get(h.team) ?? 0) + 1);

  // Higher is better. The rule of the strategy outranks points by a margin no lineup can score.
  const score = (worth: number, cost: number, off: number, stars: number, topStar: number): number => {
    if (i.strategy === 'VALUE') return worth / cost;
    if (i.strategy === 'STARS') return -1e9 * Math.abs(stars - 1) + 1e5 * topStar + worth;
    return worth - 1e6 * off;
  };

  let best: { score: number; cost: number; key: string; drivers: Option[]; ctor: Option | null } | null = null;
  const pick: Option[] = [];
  const keyOf = (c: Option | null) => [...base, ...pick, ...(c ? [c] : [])].map((o) => o.id).sort().join('|');

  const walk = (from: number, worth: number, cost: number, off: number, stars: number, topStar: number) => {
    const left = i.seats - pick.length;
    if (cost - baseCost + cheapestCtor > i.bank) return;
    if (left === 0) {
      for (const c of ctors) {
        if (c && (cost - baseCost + c.price > i.bank || (perTeam.get(c.team) ?? 0) >= MAX_PER_TEAM)) continue;
        const total = cost + (c?.price ?? 0);
        const s = score(worth + (c?.worth ?? 0), total, off + (c?.off ?? 0), stars, topStar);
        if (best && (s < best.score || (s === best.score && total > best.cost))) continue;
        const key = keyOf(c);
        if (best && s === best.score && total === best.cost && key >= best.key) continue;
        best = { score: s, cost: total, key, drivers: [...pick], ctor: c };
      }
      return;
    }
    if (best && i.strategy !== 'VALUE') {
      let most = worth + bestCtor;
      for (let k = from; k < from + left && k < pool.length; k++) most += pool[k].worth;
      const star = i.strategy === 'STARS' ? pool.slice(from).find((o) => o.star)?.worth ?? 0 : 0;
      if (score(most, 1, off, Math.max(stars, 1), Math.max(topStar, star)) < best.score) return;
    }
    for (let k = from; k <= pool.length - left; k++) {
      const o = pool[k];
      const n = perTeam.get(o.team) ?? 0;
      if (n >= MAX_PER_TEAM) continue;
      perTeam.set(o.team, n + 1);
      pick.push(o);
      walk(k + 1, worth + o.worth, cost + o.price, off + o.off, stars + (o.star ? 1 : 0), o.star ? Math.max(topStar, o.worth) : topStar);
      pick.pop();
      perTeam.set(o.team, n);
    }
  };
  walk(0, baseWorth, baseCost, baseOff, heldStars.length, heldTopStar);

  const b = best as { drivers: Option[]; ctor: Option | null } | null;
  if (!b) return null;
  const added = [...b.drivers, ...(b.ctor ? [b.ctor] : [])];
  return {
    strategy: i.strategy,
    ids: b.drivers.map((o) => o.id),
    constructorId: b.ctor?.id ?? null,
    cost: added.reduce((s, o) => s + o.price, 0),
    med: Math.round(added.reduce((s, o) => s + i.byId[o.id].med, 0) * 10) / 10,
  };
}
