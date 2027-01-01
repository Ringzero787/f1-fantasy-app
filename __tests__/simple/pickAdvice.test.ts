// F-222: what the picker asks the shared advice.
import { NO_PLAN, pickAdviceInput } from '../../src/simple/grid/pickAdvice';
import { planLineup, type CurrentLineup, type PendingLineup } from '../../src/simple/grid/lineupPlan';
import { planBlock, planLineupAdvice } from '../../src/pitwall/strategies';

const drivers = ['arlo', 'bram', 'cato', 'dov', 'enzo', 'finn'].map((id, k) => ({ id, price: 100 + k * 10, team: ['kestrel', 'osprey', 'heron'][k >> 1] }));
const constructors = [{ id: 'kestrel', price: 60, team: 'kestrel' }, { id: 'osprey', price: 200, team: 'osprey' }];
const byId = Object.fromEntries([...drivers, ...constructors].map((e) => [e.id, { med: e.price / 5, floor: 1, ceil: 60 }])) as never;
const roster = (id: string, racesHeld: number) => ({ id, name: id, currentPrice: drivers.find((d) => d.id === id)!.price, contractLength: 3, racesHeld });
const ask = (current: CurrentLineup, pending: PendingLineup, over = {}) => pickAdviceInput({
  strategy: 'BALANCED', drivers, constructors, current, pending, advised: new Set(['bram']), canTake: () => true, projections: { round: 3, byId, ownRaces: 9 }, nextRound: 3,
  plan: planLineup(current, pending, { drivers: Object.fromEntries(drivers.map((d) => [d.id, { ...d, name: d.id }])), constructors: {} }, { teamSize: 5, defaultContract: 3 }), ...over,
});

it('prices a dropped roster pick at what its sale returned, and marks the advised ones', () => {
  const i = ask({ drivers: [roster('arlo', 1)], constructor: null, budget: 500 }, { driverIds: ['bram', 'cato'], constructorId: null, contracts: {} });
  expect(i.drivers.find((d) => d.id === 'arlo')!.price).toBe(94);   // $6 for the two races left
  expect(i.held.drivers.map((d) => d.advised)).toEqual([true, false]);
  expect(i.seats).toBe(3);
});

it('five drivers held and only a third pick of one team in reach: the reason is the team, not the bank', () => {
  const five = ['arlo', 'bram', 'cato', 'dov', 'enzo'];
  const i = ask({ drivers: [], constructor: null, budget: 700 }, { driverIds: five, constructorId: null, contracts: {} });
  expect(i.bank).toBe(100);
  expect(planLineupAdvice(i)).toBeNull();
  expect(NO_PLAN[planBlock(i)]).toMatch(/THIRD PICK OF ONE TEAM/);
});
