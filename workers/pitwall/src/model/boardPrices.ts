/**
 * F-200: price projection for a season priced by the expected-points board (F-195).
 *
 * Under the board a price is not stepped by one race's points. After round N the server prices
 * every driver afresh for round N+1 from his recent results (`priceBoard` in
 * functions/src/pricing/expectedPrices.ts), on a budget path that grows 0.5% a round. So the next
 * price is a known function of history plus the race about to be run, and this module asks the
 * server's own function what it would be for a simulated race. Nothing is re-implemented here: a
 * projection cannot drift from the rule that will move the price.
 *
 * Three things come out of it:
 *   boardMover   the price move of every driver and constructor for one simulated race
 *   holdFinish   the worst classified finish that keeps a driver's price, the rest of the field
 *                finishing as the board itself expects
 *   impliedPoints  the weekend points a price stands for (price / 5.25 / the budget scale)
 */
import { PRICE_PER_POINT, historyBefore, priceBoard, type Board, type BoardDriver, type HistoryRace } from '../../../../functions/src/pricing/expectedPrices';
import type { HistQualiResult, HistRaceResult } from './types';

export interface BoardContext {
  season: string;
  /** the round about to be run; the prices projected are the ones for round + 1 */
  round: number;
  /** completed races of this season and the one before, as the server reads them */
  history: HistoryRace[];
  drivers: BoardDriver[];
  constructors: string[];
  gridSize: number;
  /** `seasons/{season}.priceBase.driverTotal`; null prices each board on its own total, as the server does */
  baseTotal: number | null;
  /** today's prices, by driver and constructor id */
  prices: Map<string, number>;
}

export type PriceMover = (race: HistRaceResult[], qualifying: HistQualiResult[]) => Map<string, number>;

const simulated = (ctx: BoardContext, race: HistRaceResult[], qualifying: HistQualiResult[]): HistoryRace => ({
  raceId: `sim_${ctx.season}_${ctx.round}`, seasonId: ctx.season, round: ctx.round,
  race: race.map((r) => ({ driverId: r.driverId, constructorId: r.constructorId, position: r.position, status: r.status })),
  qualifying: qualifying.map((q) => ({ driverId: q.driverId, position: q.position })),
});

/** The board the server would write for round + 1 if this race were the result. */
export function nextBoard(ctx: BoardContext, race: HistRaceResult[], qualifying: HistQualiResult[]): Board {
  const before = historyBefore(ctx.history, ctx.season, ctx.round);
  return priceBoard({ season: ctx.season, round: ctx.round + 1, history: [...before, simulated(ctx, race, qualifying)], drivers: ctx.drivers, constructors: ctx.constructors, gridSize: ctx.gridSize, baseTotal: ctx.baseTotal });
}

/** The board prices are on today (round N from the races before it): the scale and each price's expected points. */
export function currentBoard(ctx: BoardContext): Board {
  return priceBoard({ season: ctx.season, round: ctx.round, history: historyBefore(ctx.history, ctx.season, ctx.round), drivers: ctx.drivers, constructors: ctx.constructors, gridSize: ctx.gridSize, baseTotal: ctx.baseTotal });
}

/** Next price minus today's, for every entity the next board prices. One it cannot price keeps its price (0). */
export function movesOf(ctx: BoardContext, board: Board): Map<string, number> {
  const out = new Map<string, number>();
  for (const row of [...board.drivers, ...board.constructors]) {
    const now = ctx.prices.get(row.id);
    if (now !== undefined && now > 0) out.set(row.id, row.price - now);
  }
  return out;
}

export function boardMover(ctx: BoardContext): PriceMover {
  // the races the next board may read do not change between runs: filter them once
  const fixed: BoardContext = { ...ctx, history: historyBefore(ctx.history, ctx.season, ctx.round) };
  return (race, qualifying) => movesOf(fixed, nextBoard(fixed, race, qualifying));
}

/** The weekend points a price stands for on this board. */
export function impliedPoints(price: number, scale: number): number {
  return scale > 0 && price > 0 ? price / (PRICE_PER_POINT * scale) : 0;
}

/**
 * The worst classified finish at which each driver's next price is at least today's, when the rest
 * of the field finishes in the order the board predicts and everyone qualifies where it predicts.
 * 0 when not even a win holds the price; HOLD_ANY when any finish does. A driver the board cannot
 * price is absent (the payload says HOLD_UNPRICED for him).
 *
 * It is a reading aid, not a promise: the other drivers will not finish to prediction, and the
 * budget scale moves with all of them. The simulation's P(rise) and P(fall) carry that spread.
 */
/** Any classified finish holds the price. A value no grid reaches, so a reader needs no grid size. */
export const HOLD_ANY = 99;
/** The board does not price this driver from results (he keeps his price), so there is no finish to state. */
export const HOLD_UNPRICED = -1;

export function holdFinishes(ctx: BoardContext): Map<string, number> {
  const fixed: BoardContext = { ...ctx, history: historyBefore(ctx.history, ctx.season, ctx.round) };
  const board = currentBoard(fixed);
  const by = (key: 'finish' | 'qualifying') => [...board.drivers].sort((a, b) => (a.prediction?.[key] ?? 99) - (b.prediction?.[key] ?? 99) || a.id.localeCompare(b.id)).map((r) => r.id);
  const car = new Map(ctx.drivers.map((d) => [d.id, d.constructorId]));
  const qualifying: HistQualiResult[] = by('qualifying').map((id, k) => ({ driverId: id, constructorId: car.get(id) ?? '', position: k + 1 }));
  const grid = new Map(qualifying.map((q) => [q.driverId, q.position]));
  const expectedOrder = by('finish');
  const out = new Map<string, number>();
  for (const id of expectedOrder) {
    const now = ctx.prices.get(id);
    if (now === undefined || now <= 0) continue;
    const rest = expectedOrder.filter((x) => x !== id);
    let hold = 0;
    for (let pos = 1; pos <= expectedOrder.length; pos++) {
      const order = [...rest.slice(0, pos - 1), id, ...rest.slice(pos - 1)];
      const race: HistRaceResult[] = order.map((d, k) => ({ driverId: d, constructorId: car.get(d) ?? '', position: k + 1, gridPosition: grid.get(d) ?? k + 1, status: 'finished', fastestLap: false, laps: 1 }));
      const next = nextBoard(fixed, race, qualifying).drivers.find((r) => r.id === id);
      // stop at the first finish that does not hold: "P6 or better" must be true of every place from the win down
      if (!next || next.price < now) break;
      hold = pos;
    }
    out.set(id, hold >= expectedOrder.length ? HOLD_ANY : hold);
  }
  return out;
}
