/**
 * F-200: how the price projection of a season on the expected-points board is worded.
 * The numbers come from the worker (model/boardPrices.ts), which asks the server's own board.
 */
import { money } from './logic';

/** As the worker publishes it (model/boardPrices.ts): any finish holds, and the board does not price him. */
export const HOLD_ANY = 99;
export const HOLD_UNPRICED = -1;

/** "P6 or better", "a win", "any finish", "not even a win", or a dash for a driver the board does not price. */
export function holdLabel(holdAt: number): string {
  if (!Number.isFinite(holdAt) || holdAt < 0) return '\u2014';
  if (holdAt === 0) return 'not even a win';
  if (holdAt === 1) return 'a win';
  if (holdAt >= HOLD_ANY) return 'any finish';
  return `P${Math.round(holdAt)} or better`;
}

const signed = (n: number): string => (n > 0 ? `+${money(n)}` : n < 0 ? `\u2212${money(-n)}` : money(0));

/** The central 70% of the simulated move: "−$15 to +$9"; one number when both ends agree. */
export function moveRange(lo: number, hi: number): string {
  const a = Math.round(Math.min(lo, hi)), b = Math.round(Math.max(lo, hi));
  return a === b ? signed(a) : `${signed(a)} to ${signed(b)}`;
}
