import { describe, expect, it } from 'vitest';
import { CONTRACT_LENGTH, contractFor, planSave, priorStreak, type MarketPrices, type RealTeam } from './team';
import { stakeLimits, stakeOptions } from './moonshot';

/**
 * F-189: the Lab plans what the server will do with a buy (F-169): the contract never outlasts the
 * season nor six races in a row with one driver, and a driver at six cannot be re-bought this window.
 */
const RD = (driverId: string) => ({ driverId, name: driverId.toUpperCase(), shortName: driverId.toUpperCase(), constructorId: 'car', purchasePrice: 100, currentPrice: 100, contractLength: 3, racesHeld: 3 });
const team = (over: Partial<Omit<RealTeam, 'constructor'>> = {}): RealTeam => ({ id: 't1', name: 'T', leagueId: null, budget: 500, isLocked: false, aceFreezeFrom: null, aceLockTime: null, aceLockUntil: null, aceQualiKey: null, aceSprintKey: null, scoredRaces: [], aceDriverId: null, totalPoints: 0, lockedPoints: 0, driverLockouts: {}, drivers: [RD('a')], constructor: null, ...over });
const market = (racesLeft: number | null): MarketPrices => ({ drivers: { a: { price: 100, name: 'A' }, b: { price: 100, name: 'B' } }, constructors: { c: { price: 50, name: 'C' } }, racesLeft });

describe('contractFor mirrors the server allowedContractLength', () => {
  it('clamps to the races left, to six, and to the room left in a run', () => {
    expect(contractFor(3, 1)).toBe(1);          // Abu Dhabi only
    expect(contractFor(3, 0)).toBe(1);          // after the final, before the rollover
    expect(contractFor(3, 10)).toBe(3);
    expect(contractFor(9, 10)).toBe(6);
    expect(contractFor(3, null)).toBe(3);       // season unread: only the six applies
    expect(contractFor(3, 10, 4)).toBe(2);
    expect(contractFor(3, 10, 6)).toBe(0);
  });
  it('a streak only carries within the window it was sold in', () => {
    expect(priorStreak({ b: { held: 6, atRace: 24 } }, 'b', 24)).toBe(6);
    expect(priorStreak({ b: { held: 6, atRace: 23 } }, 'b', 24)).toBe(0);
    expect(priorStreak(undefined, 'b', 24)).toBe(0);
  });
});

describe('planSave asks for the contract the server will give', () => {
  it('with one race left, a new driver and constructor get one-race contracts', () => {
    const plan = planSave(team(), { drivers: ['a', 'b'], ctor: 'c', ace: '' }, market(1), CONTRACT_LENGTH, 24);
    expect(plan.blocked).toBeNull();
    expect(plan.steps.filter((s) => 'contractLength' in s).map((s) => ('contractLength' in s ? s.contractLength : -1))).toEqual([1, 1]);
  });
  it('a constructor swap near the end of the season asks for what is left', () => {
    const held = { constructorId: 'old', name: 'OLD', purchasePrice: 40, currentPrice: 40, contractLength: 3, racesHeld: 3 };
    const plan = planSave({ ...team(), constructor: held }, { drivers: ['a'], ctor: 'c', ace: '' }, { ...market(2), constructors: { c: { price: 50, name: 'C' }, old: { price: 40, name: 'OLD' } } }, CONTRACT_LENGTH, 23);
    expect(plan.steps.map((s) => s.op)).toEqual(['removeConstructor', 'setConstructor']);
    expect(plan.steps[1]).toMatchObject({ contractLength: 2 });
  });
  it('refuses a driver re-bought after six in a row, before anything is sent', () => {
    const plan = planSave(team({ driverStreaks: { b: { held: 6, atRace: 24 } } }), { drivers: ['a', 'b'], ctor: '', ace: '' }, market(1), CONTRACT_LENGTH, 24);
    expect(plan.blocked).toMatch(/6 races in a row/);
  });
  it('a lockout says the driver sits out, not that he was just sold', () => {
    const plan = planSave(team({ driverLockouts: { b: 25 } }), { drivers: ['a', 'b'], ctor: '', ace: '' }, market(1), CONTRACT_LENGTH, 24);
    expect(plan.blocked).toMatch(/sits out until after the next race/);
  });
});

describe('Moonshot stakes over the reward cap (F-182/F-189)', () => {
  const stakes = stakeOptions([50, 100, 200]);
  it('greys POINTS stakes whose reward passes the cap, as the server refuses them', () => {
    const r = stakeLimits(stakes, 'POINTS', 6, 300);
    expect(r.stakes.map((s) => s.disabled)).toEqual([false, true, true]);
    expect(r.anyDisabled).toBe(true);
    expect(r.noneFit).toBe(false);
    expect(stakeLimits(stakes, 'POINTS', 7, 300).noneFit).toBe(true);
  });
  it('leaves CASH, an unknown multiplier and an unread cap alone', () => {
    expect(stakeLimits(stakes, 'CASH', 8, 300).anyDisabled).toBe(false);
    expect(stakeLimits(stakes, 'POINTS', null, 300).anyDisabled).toBe(false);
    expect(stakeLimits(stakes, 'POINTS', 8, Number.POSITIVE_INFINITY).anyDisabled).toBe(false);
  });
});
