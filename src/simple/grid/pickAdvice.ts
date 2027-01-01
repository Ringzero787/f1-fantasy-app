/** F-222: what the picker asks the shared advice (src/pitwall/strategies.ts), and how it says there is no plan. Pure. */
import type { ProjectionSet } from '../../pitwall/projections';
import type { PlanBlock, PlanEntry, PlanInput, StrategyId } from '../../pitwall/strategies';
import { saleReturnOf, type CurrentLineup, type LineupPlan, type PendingLineup } from './lineupPlan';

export function pickAdviceInput(o: {
  strategy: StrategyId;
  drivers: PlanEntry[];
  constructors: PlanEntry[];
  current: CurrentLineup;
  pending: PendingLineup;
  plan: LineupPlan;
  /** whether the game would sell this driver to the team now */
  canTake: (id: string) => boolean;
  advised: ReadonlySet<string>;
  projections: Pick<ProjectionSet, 'round' | 'byId' | 'ownRaces'>;
  nextRound?: number | null;
}): PlanInput {
  const { current, pending, advised } = o;
  // a pick dropped from the roster comes back for what its sale returned
  const roster = new Map([...current.drivers, ...(current.constructor ? [current.constructor] : [])].map((e) => [e.id, e]));
  const priced = (e: PlanEntry): PlanEntry => { const r = roster.get(e.id); return r ? { ...e, price: saleReturnOf(r, e.price) } : e; };
  const held = (list: PlanEntry[], id: string, team: string) => {
    const e = list.find((x) => x.id === id);
    return { ...(e ? priced(e) : { id, price: 0, team }), advised: advised.has(id) };
  };
  return {
    strategy: o.strategy,
    drivers: o.drivers.filter((d) => !pending.driverIds.includes(d.id) && o.canTake(d.id)).map(priced),
    constructors: o.constructors.map(priced),
    held: {
      drivers: pending.driverIds.map((id) => held(o.drivers, id, '')),
      constructor: pending.constructorId ? held(o.constructors, pending.constructorId, pending.constructorId) : null,
    },
    seats: o.plan.missingDrivers, bank: o.plan.budgetAfter, byId: o.projections.byId,
    marketPrices: o.drivers.map((d) => d.price), ownRaces: o.projections.ownRaces,
    round: o.projections.round, nextRound: o.nextRound,
  };
}

export const NO_PLAN: Record<PlanBlock, string> = {
  round: 'NO PROJECTIONS FOR THIS RACE YET',
  projection: 'SOME PICKS THAT FIT YOUR BANK HAVE NO PROJECTION, SO THERE IS NO PLAN',
  team: 'ONLY A THIRD PICK OF ONE TEAM FITS YOUR BANK · DROP A PICK TO GET A PLAN',
  bank: 'NO FULL LINEUP FITS YOUR BANK · DROP A PICK TO GET A PLAN',
};
