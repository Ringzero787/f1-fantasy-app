/**
 * The figures a market row shows and sorts by (F-229). Pure.
 *
 * Three at most: price, points, and one that says who to pick. That third is Pit Wall's projection
 * for the coming round when there is one, and points per dollar when there is not.
 *
 * Until a race is scored every season total is 0, so points and value tied on every row and both
 * sorts fell back to the price order. Last season's totals stand in until then; `seasonPoints` is
 * where the season reset files them.
 */
import { valueOf } from './pickerArithmetic';

export type MarketSort = 'price' | 'pts' | 'pick';

/** `season`: this season's points. `last`: last season's. `none`: neither exists, so price only. */
export type PointsBasis = 'season' | 'last' | 'none';

export interface PointsSource {
  currentSeasonPoints?: number;
  fantasyPoints?: number;
  seasonPoints?: number;
}

const thisSeason = (x: PointsSource): number => x.currentSeasonPoints ?? x.fantasyPoints ?? 0;
const lastSeason = (x: PointsSource): number => (Number.isFinite(x.seasonPoints) ? (x.seasonPoints as number) : 0);

/**
 * One answer for drivers and constructors together, so both tabs always speak of the same season.
 * `raced`: whether the calendar has a scored race this season; null when the calendar is not loaded.
 * It outranks the totals, which a phone that has not synced since the reset still holds from last season.
 */
export function pointsBasis(entries: readonly PointsSource[], raced: boolean | null = null): PointsBasis {
  if (raced !== false && entries.some((e) => thisSeason(e) !== 0)) return 'season';
  return entries.some((e) => lastSeason(e) !== 0) ? 'last' : 'none';
}

/** Null when there is no figure to show: a driver who did not score last season, or no basis at all. */
export function pointsOn(x: PointsSource, basis: PointsBasis): number | null {
  if (basis === 'season') return thisSeason(x);
  if (basis === 'last') return lastSeason(x) || null;
  return null;
}

export interface MarketFigures { price: number; points: number | null; value: number | null; proj: number | null }

export function marketFigures(x: PointsSource & { price: number }, basis: PointsBasis, proj: number | null): MarketFigures {
  const points = pointsOn(x, basis);
  return { price: x.price, points, value: points === null ? null : valueOf(points, x.price), proj };
}

/** "POINTS", or "'26 POINTS" while last season's stand in; "PTS" where room is short. */
export function pointsLabel(basis: PointsBasis, seasonId: string, short = false): string {
  const word = short ? 'PTS' : 'POINTS';
  return basis === 'last' ? `'${String(Number(seasonId) - 1).slice(-2)} ${word}` : word;
}

/** The sorts worth offering; a single one needs no control. */
export function marketSorts(basis: PointsBasis, hasProjections: boolean): MarketSort[] {
  return ['price', ...(basis === 'none' ? [] : ['pts' as const]), ...(hasProjections || basis !== 'none' ? ['pick' as const] : [])];
}

/** Highest first; a row without the figure goes last; equal rows keep the price order. */
export function compareMarket(a: MarketFigures, b: MarketFigures, sort: MarketSort, hasProjections: boolean): number {
  const key = (f: MarketFigures) => (sort === 'price' ? f.price : sort === 'pts' ? f.points : hasProjections ? f.proj : f.value);
  const x = key(a);
  const y = key(b);
  if (x !== y) {
    if (x === null) return 1;
    if (y === null) return -1;
    return y - x;
  }
  return b.price - a.price;
}
