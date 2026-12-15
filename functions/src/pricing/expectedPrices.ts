/**
 * F-195: the expected-points price model (Ben's UNDERCUT_PRICING, share `model/27/v1`).
 *
 *   price = 5.25 × expected weekend points × budget scale      (minimum $10, whole dollars)
 *
 * A driver's expected points come from where he is predicted to qualify and finish:
 *  - finish: his average finish over his last 9 classified races; a retirement counts as 3 places
 *    below the average of his finishes, never worse than last place
 *  - qualifying: his average over the last 8 qualifying sessions
 *  - retirement chance: his retirement rate over the same races, capped at 25%
 * Races of the season being priced count double; the window is topped up from the season before.
 * Each prediction is spread over the grid in a bell shape, 3 places either side, and every possible
 * result is scored with the game's own rules. Sprints and the fastest lap are left out, so every
 * weekend is priced the same way.
 *
 * A constructor is priced at the average of its two drivers' expected points (the owner's decision,
 * 2026-12-15: Ben's approach, not the sum).
 *
 * The budget scale keeps the total of all driver prices on a fixed path: round 1's total, growing
 * 0.5% a round.
 *
 * Pure: the scorer and the op scripts read the documents and call this, so the tests see exactly
 * what is written.
 */

import { raceSeason } from '../season/current';

export const PRICE_PER_POINT = 5.25;
export const SPREAD_PLACES = 3;
export const MIN_PRICE = 10;
export const BUDGET_GROWTH_PER_ROUND = 0.005;
export const DNF_POINTS = -5;
export const RACE_WINDOW = 9;
export const QUALI_WINDOW = 8;
export const DNF_CHANCE_CAP = 0.25;
export const DNF_FINISH_DROP = 3;
export const CURRENT_SEASON_WEIGHT = 2;
/** Fewer own races than this in the window: the driver is filled out from his teammate (a rookie, a stand-in). */
export const MIN_OWN_RACES = 4;
/** How far behind his teammate a driver without enough history is placed, in places. */
export const ROOKIE_GAP_PLACES = 1;

/** Race finish points P1..P20, as scoringCore's RACE_POINTS; repeated here so pricing stays pure and is pinned by a test. */
export const PRICING_RACE_POINTS = [45, 37, 33, 29, 26, 23, 20, 17, 14, 12, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1];

export const raceFinishPoints = (pos: number): number => (pos >= 1 && pos <= PRICING_RACE_POINTS.length ? PRICING_RACE_POINTS[pos - 1] : 0);
/** Finisher bonus: 23 minus the finishing position on a 22-car grid (gridSize + 1 − position). */
export const finisherBonus = (pos: number, gridSize: number): number => (pos >= 1 && pos <= gridSize ? gridSize + 1 - pos : 0);
export const qualifyingPoints = (pos: number): number => (pos < 1 ? 0 : pos <= 3 ? 5 : pos <= 7 ? 4 : pos <= 11 ? 3 : pos <= 15 ? 2 : pos <= 16 ? 1 : 0);

export interface HistoryResult { driverId: string; constructorId?: string; position: number; status?: string }
export interface HistoryRace {
  raceId: string;
  seasonId: string;
  round: number;
  race: HistoryResult[];
  qualifying: Array<{ driverId: string; position: number }>;
}

export interface Prediction {
  qualifying: number;
  finish: number;
  dnfChance: number;
  /** his own races in the finish window */
  races: number;
  /** null when priced on his own results; the teammate he was filled out from otherwise */
  filledFrom: string | null;
}

const RETIRED = new Set(['dnf', 'dns', 'dsq', 'nc']);
const byRecency = (a: HistoryRace, b: HistoryRace) => (a.seasonId === b.seasonId ? b.round - a.round : Number(b.seasonId) - Number(a.seasonId));

/**
 * One driver's prediction from his own results, newest race first. Null when he has fewer than
 * MIN_OWN_RACES classified starts in the window.
 */
export function predictFromOwn(driverId: string, history: HistoryRace[], season: string, gridSize: number): Prediction | null {
  const ordered = [...history].sort(byRecency);
  const weightOf = (r: HistoryRace) => (r.seasonId === season ? CURRENT_SEASON_WEIGHT : 1);

  const starts: Array<{ weight: number; position: number | null }> = [];
  for (const r of ordered) {
    if (starts.length >= RACE_WINDOW) break;
    const row = r.race.find((x) => x.driverId === driverId);
    if (!row) continue;
    const finished = row.status === 'finished' || (row.status === undefined && row.position >= 1);
    if (!finished && !RETIRED.has(String(row.status))) continue;
    starts.push({ weight: weightOf(r), position: finished && row.position >= 1 ? row.position : null });
  }
  if (starts.length < MIN_OWN_RACES) return null;

  const finishes = starts.filter((s) => s.position !== null);
  const wSum = (rows: typeof starts) => rows.reduce((s, x) => s + x.weight, 0);
  const total = wSum(starts);
  // nobody finished: every start is a retirement at the back of the grid
  const finishAvg = finishes.length ? finishes.reduce((s, x) => s + x.weight * (x.position as number), 0) / wSum(finishes) : gridSize;
  const dnfPlace = Math.min(gridSize, finishAvg + DNF_FINISH_DROP);
  const finish = starts.reduce((s, x) => s + x.weight * (x.position ?? dnfPlace), 0) / total;
  const dnfChance = Math.min(DNF_CHANCE_CAP, (total - wSum(finishes)) / total);

  const quali: Array<{ weight: number; position: number }> = [];
  for (const r of ordered) {
    if (quali.length >= QUALI_WINDOW) break;
    const row = r.qualifying.find((x) => x.driverId === driverId);
    if (!row || !(row.position >= 1)) continue;
    quali.push({ weight: weightOf(r), position: row.position });
  }
  // no qualifying on record (a pit-lane start every time): he qualifies where he finishes
  const qualifying = quali.length ? quali.reduce((s, x) => s + x.weight * x.position, 0) / quali.reduce((s, x) => s + x.weight, 0) : finish;

  return { qualifying, finish, dnfChance, races: starts.length, filledFrom: null };
}

/** The chance of each position 1..gridSize for a predicted position: a bell curve, SPREAD_PLACES wide, cut to the grid. */
export function positionChances(predicted: number, gridSize: number, spread: number = SPREAD_PLACES): number[] {
  const w: number[] = [];
  let total = 0;
  for (let p = 1; p <= gridSize; p++) {
    const v = Math.exp(-0.5 * ((p - predicted) / spread) ** 2);
    w.push(v);
    total += v;
  }
  return w.map((v) => v / total);
}

/**
 * Expected points for the Grand Prix weekend, sprint and fastest lap left out:
 * qualifying + (1 − retirement chance) × (race points + finisher bonus + places gained) + retirement chance × −5.
 * Qualifying always counts: it happens even if he retires in the race.
 */
export function expectedPoints(p: { qualifying: number; finish: number; dnfChance: number }, gridSize: number): number {
  const q = positionChances(p.qualifying, gridSize).reduce((s, pr, i) => s + pr * qualifyingPoints(i + 1), 0);
  const race = positionChances(p.finish, gridSize).reduce((s, pr, i) => s + pr * (raceFinishPoints(i + 1) + finisherBonus(i + 1, gridSize)), 0);
  const gained = p.qualifying - p.finish;
  return q + (1 - p.dnfChance) * (race + gained) + p.dnfChance * DNF_POINTS;
}

export interface BoardDriver { id: string; constructorId: string }
export interface BoardInput {
  /** the season being priced */
  season: string;
  /** the round the prices are for (1 = the opening board) */
  round: number;
  /** completed races, any order; the season being priced and the one before */
  history: HistoryRace[];
  /** the active drivers with their current seats */
  drivers: BoardDriver[];
  /** the active constructor ids */
  constructors: string[];
  gridSize: number;
  /** round 1's total of driver prices (`seasons/{season}.priceBase.driverTotal`); null prices this board as round 1 */
  baseTotal: number | null;
}
export interface BoardRow { id: string; price: number; expected: number; prediction: Prediction | null; basis: string }
export interface Board {
  season: string;
  round: number;
  drivers: BoardRow[];
  constructors: Array<{ id: string; price: number; expected: number; drivers: string[] }>;
  /** total of the driver prices before the budget scale */
  rawTotal: number;
  /** the total the budget path asks for this round */
  targetTotal: number;
  scale: number;
  /** what to store as the season's base when this is the opening board */
  baseTotal: number;
  /** drivers who could not be priced from results (no history, and no teammate with any): they keep their price */
  unpriced: string[];
}

const priceOf = (expected: number, scale: number): number => Math.max(MIN_PRICE, Math.round(PRICE_PER_POINT * expected * scale));

/**
 * The whole board for one round. A driver with too little history is filled out from his teammate,
 * ROOKIE_GAP_PLACES behind him in qualifying and the race, so he is never priced off one or two results.
 */
export function priceBoard(i: BoardInput): Board {
  const own = new Map<string, Prediction | null>();
  for (const d of i.drivers) own.set(d.id, predictFromOwn(d.id, i.history, i.season, i.gridSize));

  const predictions = new Map<string, Prediction | null>();
  for (const d of i.drivers) {
    const mine = own.get(d.id) ?? null;
    if (mine) { predictions.set(d.id, mine); continue; }
    const mate = i.drivers.find((x) => x.constructorId === d.constructorId && x.id !== d.id);
    const from = mate ? own.get(mate.id) ?? null : null;
    predictions.set(d.id, from && mate ? {
      qualifying: Math.min(i.gridSize, from.qualifying + ROOKIE_GAP_PLACES),
      finish: Math.min(i.gridSize, from.finish + ROOKIE_GAP_PLACES),
      dnfChance: from.dnfChance,
      races: 0,
      filledFrom: mate.id,
    } : null);
  }

  const expected = new Map<string, number>();
  for (const d of i.drivers) {
    const p = predictions.get(d.id);
    if (p) expected.set(d.id, expectedPoints(p, i.gridSize));
  }
  const unpriced = i.drivers.filter((d) => !expected.has(d.id)).map((d) => d.id);

  const rawTotal = [...expected.values()].reduce((s, e) => s + Math.max(MIN_PRICE, PRICE_PER_POINT * e), 0);
  const base = i.baseTotal !== null && i.baseTotal > 0 ? i.baseTotal : rawTotal;
  const targetTotal = base * (1 + BUDGET_GROWTH_PER_ROUND) ** Math.max(0, i.round - 1);
  const scale = rawTotal > 0 ? targetTotal / rawTotal : 1;

  const drivers: BoardRow[] = i.drivers.filter((d) => expected.has(d.id)).map((d) => {
    const p = predictions.get(d.id) as Prediction;
    const e = expected.get(d.id) as number;
    return {
      id: d.id,
      price: priceOf(e, scale),
      expected: Math.round(e * 10) / 10,
      prediction: p,
      basis: p.filledFrom ? `filled from ${p.filledFrom} + ${ROOKIE_GAP_PLACES} place` : `${p.races} race(s)`,
    };
  }).sort((a, b) => b.price - a.price || a.id.localeCompare(b.id));

  const constructors = i.constructors.map((id) => {
    const seats = i.drivers.filter((d) => d.constructorId === id && expected.has(d.id));
    const avg = seats.length ? seats.reduce((s, d) => s + (expected.get(d.id) as number), 0) / seats.length : 0;
    return { id, price: seats.length ? priceOf(avg, scale) : 0, expected: Math.round(avg * 10) / 10, drivers: seats.map((d) => d.id) };
  }).filter((c) => c.drivers.length > 0).sort((a, b) => b.price - a.price || a.id.localeCompare(b.id));

  return { season: i.season, round: i.round, drivers, constructors, rawTotal: Math.round(rawTotal), targetTotal: Math.round(targetTotal), scale, baseTotal: Math.round(base), unpriced };
}

/** The classification a race document holds, in the shape the model reads; a corrected classification (F-173) wins. */
export function historyRace(raceId: string, race: Record<string, unknown>, corrected?: unknown): HistoryRace | null {
  if (race.status !== 'completed') return null;
  const results = (race.results ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(corrected) ? corrected : Array.isArray(results.raceResults) ? results.raceResults : [];
  if (!rows.length) return null;
  const season = raceSeason(raceId, race.seasonId);
  if (!season) return null;
  return {
    raceId,
    seasonId: season,
    round: typeof race.round === 'number' ? race.round : 0,
    race: (rows as HistoryResult[]).filter((r) => r && typeof r.driverId === 'string'),
    qualifying: (Array.isArray(results.qualifyingResults) ? results.qualifyingResults as Array<{ driverId: string; position: number }> : []).filter((r) => r && typeof r.driverId === 'string'),
  };
}

/**
 * The races a board for `round` of `season` may read: everything from earlier seasons, and this
 * season's races before that round. Without it, re-running the price step of an older race would
 * build that round's board from races run after it and overwrite today's prices with it.
 */
export function historyBefore(history: HistoryRace[], season: string, round: number): HistoryRace[] {
  return history.filter((r) => r.seasonId !== season || r.round < round);
}
