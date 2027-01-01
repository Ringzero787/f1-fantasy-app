/**
 * F-222: how many races to sign a pick for, with the reason. Only what the projections already say:
 *  - the next price move, when it is likely and larger than the fee for leaving one race early
 *  - how the coming tracks suit the driver, once this season has enough races to judge that from
 * A contract that runs out costs nothing and an early sale pays the fee for every race left, so the
 * length goes past the usual one only for a reason. With neither figure it says so.
 */
import type { Projection } from './projections';
import { earlyShare } from './strategies';

export interface ContractAdvice {
  length: number;
  reason: string;
  /** false: the data does not support a recommendation and `length` is the usual default */
  backed: boolean;
}

/** A price move counts when the simulation has it in at least this share of its races, in percent. */
export const LIKELY = 60;
/** What a contract is cut to when the price is likely to fall. */
export const SHORT = 2;
const STRONG_FIT = 4;
const WEAK_FIT = 2;

export function contractAdvice(o: {
  projection: Projection | null | undefined;
  /** labels of the coming rounds, this one first; `projection.fit` lines up with them */
  rounds: string[];
  ownRaces?: number | null;
  price: number;
  /** the longest contract allowed */
  max: number;
  /** the default length */
  usual: number;
  /** the early-termination fee, as a share of the price per race left */
  feeRate: number;
}): ContractAdvice {
  const usual = Math.max(1, Math.min(o.usual, o.max));
  const p = o.projection;
  const early = earlyShare(o.ownRaces) > 0;
  const fee = o.price * o.feeRate;
  const falls = !!p && p.pFall >= LIKELY && -p.dprice > fee;
  const rises = !!p && p.pRise >= LIKELY && p.dprice > fee;
  // all 3 is the worker's "not enough to say"; early on the figures are last season's
  const fit = p && !early && p.fit.some((f) => f !== 3) ? p.fit : [];
  const give = (length: number, reason: string): ContractAdvice => (length > o.max
    ? { length: Math.max(1, o.max), reason: 'GOOD FOR LONGER, BUT THIS IS THE MOST ALLOWED', backed: true }
    : { length, reason, backed: true });

  if (falls) return give(Math.min(SHORT, usual), 'PRICE LIKELY TO FALL, SO KEEP IT SHORT');
  if (fit.length > 1) {
    // this round is what the pick is for; the question is how many more to stay
    const weakAt = fit.findIndex((f, k) => k > 0 && f <= WEAK_FIT);
    const run = weakAt < 0 ? fit.length : weakAt;
    const strong = fit.slice(0, run).reduce((last, f, k) => (f >= STRONG_FIT ? k + 1 : last), 0);
    if (strong > o.usual) return give(strong, `GOOD TRACKS FOR THEM UP TO RACE ${strong}`);
    if (rises) return give(o.usual, 'PRICE LIKELY TO RISE, SO DO NOT GO SHORT');
    if (run < o.usual) return give(run, `ENDS BEFORE A WEAK TRACK FOR THEM${o.rounds[run] ? ` (${o.rounds[run]})` : ''}`);
    return give(o.usual, `NO WEAK TRACK FOR THEM IN THE NEXT ${o.usual} RACES`);
  }
  if (rises) return give(o.usual, 'PRICE LIKELY TO RISE, SO DO NOT GO SHORT');
  return { length: usual, reason: early ? 'TOO EARLY IN THE SEASON TO RECOMMEND A LENGTH' : 'NOT ENOUGH DATA TO RECOMMEND A LENGTH', backed: false };
}
