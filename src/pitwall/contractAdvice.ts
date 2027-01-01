/**
 * F-222: how many races to sign a pick for, with the reason. Only what the projections already say:
 *  - the next price move, when it is likely and larger than the fee for leaving one race early
 *  - how the coming tracks suit the driver, once this season has enough races to judge that from
 * An early sale pays the fee for every race left. A contract that runs out pays none, but the driver
 * then sits out a race and the loyalty bonus starts again. So the length leaves the usual one, either
 * way, only for a reason, and a short one says what it costs. With nothing to go on it says so.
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
  // 3 is also the worker's "not enough to say", so only 1, 2, 4 and 5 count as knowing anything;
  // early on the figures are last season's
  const fit = p && !early ? p.fit : [];
  const give = (length: number, reason: string): ContractAdvice => (length > o.max
    ? { length: Math.max(1, o.max), reason: 'GOOD FOR LONGER, BUT THIS IS THE MOST ALLOWED', backed: true }
    : { length, reason, backed: true });

  if (falls) return give(Math.min(SHORT, usual), usual > SHORT ? 'PRICE LIKELY TO FALL, SO KEEP IT SHORT. THEY SIT OUT THE RACE AFTER' : 'PRICE LIKELY TO FALL, SO KEEP IT SHORT');
  const strong = (k: number) => fit[k] >= STRONG_FIT;
  const count = (from: number, to: number) => fit.slice(from, to).filter((f) => f >= STRONG_FIT).length;
  // this round is what the pick is for; the question is how many more to stay
  const weakAt = fit.findIndex((f, k) => k > 0 && f <= WEAK_FIT);
  // longer: to a strong track, when most of the races added are strong ones and it is not the only one
  for (let n = weakAt < 0 ? fit.length : weakAt; n > o.usual; n--) {
    if (strong(n - 1) && count(0, n) > 1 && count(o.usual, n) * 2 > n - o.usual) return give(n, `GOOD TRACKS FOR THEM UP TO RACE ${n}`);
  }
  if (rises) return give(o.usual, 'PRICE LIKELY TO RISE, SO DO NOT GO SHORT');
  // shorter: before a weak track, unless a strong one follows it inside the usual length
  if (weakAt > 0 && weakAt < usual && count(weakAt, usual) === 0) {
    return give(weakAt, `ENDS BEFORE A WEAK TRACK FOR THEM${o.rounds[weakAt] ? ` (${o.rounds[weakAt]})` : ''}. THEY SIT THAT RACE OUT`);
  }
  return { length: usual, reason: early ? 'TOO EARLY IN THE SEASON TO RECOMMEND A LENGTH' : 'NOT ENOUGH DATA TO RECOMMEND A LENGTH', backed: false };
}
