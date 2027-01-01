// F-222 (N9): how long to sign a pick for, and why.
import { contractAdvice } from '../../src/pitwall/contractAdvice';
import type { Projection } from '../../src/pitwall/projections';

const P = (over: Partial<Projection> = {}): Projection => ({
  id: 'arlo', med: 30, floor: 20, ceil: 40, dnf: 10, win: 0, pod: 0, t10: 0, val: 0, price: 200, dprice: 0,
  ptsRise: 0, ptsHold: 0, pRise: 0, pFall: 0, own: 0, form: [], fit: [3, 3, 3, 3, 3, 3], mix: null, splits: [], ...over,
});
const ask = (projection: Projection | null, over: Partial<Parameters<typeof contractAdvice>[0]> = {}) =>
  contractAdvice({ projection, rounds: ['ONE', 'TWO', 'TRI', 'FOR', 'FIV', 'SIX'], ownRaces: 10, price: 200, max: 6, usual: 3, feeRate: 0.03, ...over });

describe('contractAdvice', () => {
  it('keeps it short when the price is likely to fall by more than the fee', () => {
    expect(ask(P({ dprice: -12, pFall: 70 }))).toMatchObject({ length: 2, backed: true });
    expect(ask(P({ dprice: -5, pFall: 70 })).backed).toBe(false);    // under the $6 fee for a race
    expect(ask(P({ dprice: -12, pFall: 50 })).backed).toBe(false);   // a coin flip
  });
  it('goes longer only when most of the added races are good tracks, and stops before a weak one', () => {
    expect(ask(P({ fit: [3, 4, 3, 4, 5, 2] }))).toMatchObject({ length: 5, reason: 'GOOD TRACKS FOR THEM UP TO RACE 5' });
    expect(ask(P({ fit: [4, 3, 3, 4, 3, 3] }))).toMatchObject({ length: 4, backed: true });
  });
  it('one good track far off is no reason for a long contract', () => {
    for (const fit of [[3, 3, 3, 3, 3, 4], [3, 3, 3, 5, 3, 3], [4, 3, 3, 3, 3, 4]]) expect(ask(P({ fit }))).toMatchObject({ length: 3, backed: false });
  });
  it('3 may mean unknown, so it is never called a good or a safe track', () => {
    expect(ask(P({ fit: [4, 3, 3, 3, 3, 3] }))).toEqual({ length: 3, reason: 'NOT ENOUGH DATA TO RECOMMEND A LENGTH', backed: false });
  });
  it('goes short for a weak track, and says what a short contract costs', () => {
    expect(ask(P({ fit: [4, 3, 2, 5, 5, 5] }))).toMatchObject({ length: 2, reason: 'ENDS BEFORE A WEAK TRACK FOR THEM (TRI). THEY SIT THAT RACE OUT' });
    expect(ask(P({ fit: [4, 2, 5, 3, 3, 3] }))).toMatchObject({ length: 3, backed: false });  // a good track follows
    expect(ask(P({ dprice: -12, pFall: 70 })).reason).toContain('THEY SIT OUT THE RACE AFTER');
  });
  it('a likely rise holds the usual length even before a weak track', () => {
    expect(ask(P({ dprice: 12, pRise: 70, fit: [4, 2, 3, 3, 3, 3] }))).toMatchObject({ length: 3, backed: true });
  });
  it('says so and keeps the default when there is nothing to go on', () => {
    expect(ask(P())).toEqual({ length: 3, reason: 'NOT ENOUGH DATA TO RECOMMEND A LENGTH', backed: false });
    expect(ask(null)).toMatchObject({ length: 3, backed: false });
    // a constructor: the worker publishes no price move or track fit for one
    expect(ask(P({ fit: [] }))).toMatchObject({ length: 3, backed: false });
  });
  it('does not read track form early in the season, when it is last season\'s', () => {
    expect(ask(P({ fit: [3, 4, 3, 4, 5, 2] }), { ownRaces: 2 })).toEqual({ length: 3, reason: 'TOO EARLY IN THE SEASON TO RECOMMEND A LENGTH', backed: false });
  });
  it('never more than the longest contract allowed', () => {
    expect(ask(P({ fit: [3, 4, 3, 4, 5, 2] }), { max: 4 })).toMatchObject({ length: 4, backed: true });
    expect(ask(P({ dprice: -12, pFall: 70 }), { max: 1 })).toMatchObject({ length: 1 });
    expect(ask(P(), { max: 2 })).toMatchObject({ length: 2, backed: false });
  });
});
