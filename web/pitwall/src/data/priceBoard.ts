/**
 * F-200: how the price projection of a season on the expected-points board is worded.
 * The numbers come from the worker (model/boardPrices.ts), which asks the server's own board.
 */
import { money } from './logic';

/** "P6 or better", "a win", "any finish", or "not even a win" for the finish that holds a price. */
export function holdLabel(holdAt: number, gridSize: number): string {
  if (!Number.isFinite(holdAt) || holdAt <= 0) return 'not even a win';
  if (holdAt === 1) return 'a win';
  if (gridSize > 0 && holdAt >= gridSize) return 'any finish';
  return `P${Math.round(holdAt)} or better`;
}

const signed = (n: number): string => (n > 0 ? `+${money(n)}` : n < 0 ? `\u2212${money(-n)}` : money(0));

/** The central 70% of the simulated move: "−$15 to +$9"; one number when both ends agree. */
export function moveRange(lo: number, hi: number): string {
  const a = Math.round(Math.min(lo, hi)), b = Math.round(Math.max(lo, hi));
  return a === b ? signed(a) : `${signed(a)} to ${signed(b)}`;
}
