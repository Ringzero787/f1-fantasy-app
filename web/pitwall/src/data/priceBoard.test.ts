import { describe, expect, it } from 'vitest';
import { HOLD_ANY, HOLD_UNPRICED, holdLabel, moveRange } from './priceBoard';
import { coverage } from './coverage';
import { toPayload } from '../lib/payloadApi';

const driver = (over: Record<string, unknown> = {}) => ({ id: 'stone', num: 12, name: 'Stone', team: 'car_a', price: 200, med: 40, ...over });
const payload = (drivers: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => toPayload({ round: { season: '2027', number: 1 }, drivers, ...extra }, '2027_1');

describe('the price projection under the expected-points board (F-200)', () => {
  it('words the finish that holds a price', () => {
    expect(holdLabel(6)).toBe('P6 or better');
    expect(holdLabel(21)).toBe('P21 or better');
    expect(holdLabel(1)).toBe('a win');
    expect(holdLabel(0)).toBe('not even a win');
    expect(holdLabel(HOLD_ANY)).toBe('any finish');
    // a driver the board does not price from results keeps his price: there is no finish to state
    expect(holdLabel(HOLD_UNPRICED)).toBe('\u2014');
    expect(holdLabel(NaN)).toBe('\u2014');
    expect([HOLD_ANY, HOLD_UNPRICED]).toEqual([99, -1]);
  });

  it('words the likely range of the move', () => {
    expect(moveRange(-15, 9)).toBe('−$15 to +$9');
    expect(moveRange(8, 46)).toBe('+$8 to +$46');
    expect(moveRange(9, -15)).toBe('−$15 to +$9');
    expect(moveRange(0, 0)).toBe('$0');
    expect(moveRange(4.4, 3.6)).toBe('+$4');
  });

  it('reads the rule and the new fields, and a payload from before them as the tier rule', () => {
    const p = payload([driver({ holdAt: 6, dlo: -15, dhi: 9, pRise: 59, pFall: 38, dprice: -6 })], { priceRule: 'expected' });
    expect(p.priceRule).toBe('expected');
    expect(p.drivers[0]).toMatchObject({ holdAt: 6, dlo: -15, dhi: 9, ptsRise: 0, ptsHold: 0 });
    const old = payload([driver({ ptsRise: 8, ptsHold: 4 })]);
    expect(old.priceRule).toBe('tiers');
    expect(old.drivers[0]).toMatchObject({ holdAt: 0, dlo: 0, dhi: 0 });
    expect(payload([driver()], { priceRule: 'none' }).priceRule).toBe('none');
    for (const junk of ['Expected', 7, null, {}]) expect(payload([driver()], { priceRule: junk }).priceRule).toBe('tiers');
    expect(payload([driver({ holdAt: '6', dlo: null, dhi: {} })], { priceRule: 'expected' }).drivers[0]).toMatchObject({ holdAt: 0, dlo: 0, dhi: 0 });
  });

  it('counts the price model as published by the rule the payload names', () => {
    // the board has no points threshold: it is published when the simulation gives anyone a chance of moving
    expect(coverage(payload([driver({ pRise: 59, pFall: 38 })], { priceRule: 'expected' })).priceModel).toBe(true);
    expect(coverage(payload([driver({ pFall: 12 })], { priceRule: 'expected' })).priceModel).toBe(true);
    expect(coverage(payload([driver()], { priceRule: 'expected' })).priceModel).toBe(false);          // the free document: every price field 0
    expect(coverage(payload([driver({ ptsRise: 8 })], { priceRule: 'expected' })).priceModel).toBe(false);
    // the tier rule, as before
    expect(coverage(payload([driver({ ptsRise: 8 })])).priceModel).toBe(true);
    expect(coverage(payload([driver({ pRise: 59 })])).priceModel).toBe(false);
    expect(coverage(payload([driver({ ptsRise: 8 })], { priceRule: 'none' })).priceModel).toBe(true);
  });
});
