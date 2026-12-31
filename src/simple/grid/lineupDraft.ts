/**
 * F-217: a lineup the player has saved and the server has not confirmed yet. Pure.
 *
 * The draft holds the lineup they want (`pending`) and what they were looking at (`market`), so the
 * moves can be worked out again when an earlier save of theirs lands first.
 */
import type { FantasyConstructor, FantasyDriver, FantasyTeam } from '../../types';
import type { LineupPlanInput } from '../../services/team.service';
import { planLineup, type CurrentLineup, type PendingLineup } from './lineupPlan';

export interface DraftEntry { id: string; name: string; price: number; fullName: string; shortName: string; constructorId: string }
export interface DraftMarket { drivers: Record<string, DraftEntry>; constructors: Record<string, DraftEntry> }

/** sending/waiting: on its way. prices/roster: the player has to look. failed: refused, `message` says why. */
export type DraftState = 'sending' | 'waiting' | 'prices' | 'roster' | 'failed';

export interface LineupDraft {
  uid: string;
  teamId: string;
  saveId: string;
  /** ids of this player's earlier saves that may still have landed */
  after: string[];
  pending: PendingLineup;
  market: DraftMarket;
  plan: LineupPlanInput;
  expect: { roster: string[]; prices: Record<string, number>; before: number | null };
  view: { drivers: FantasyDriver[]; ctor: FantasyConstructor | null; budget: number };
  state: DraftState;
  message: string | null;
  /** the server's prices for what changed (state 'prices') */
  newPrices: Record<string, number> | null;
  /** times it was sent with no answer; a refusal after one may mean the first did land */
  tries: number;
  /** of those, times the server was plainly up */
  faults: number;
  savedAt: number;
}

const ctorOf = (team: FantasyTeam): FantasyConstructor | null => {
  const c = Object.prototype.hasOwnProperty.call(team, 'constructor') ? (team as { constructor: unknown }).constructor : null;
  return c && typeof c === 'object' ? (c as FantasyConstructor) : null;
};
const heldIds = (team: FantasyTeam): string[] => [...(team.drivers ?? []).map((d) => d.driverId), ...(ctorOf(team) ? [ctorOf(team)!.constructorId] : [])];

export interface DraftOptions { teamSize: number; defaultContract: number; defaultBudget: number }

function movesFor(team: FantasyTeam, pending: PendingLineup, market: DraftMarket, o: DraftOptions): Pick<LineupDraft, 'plan' | 'expect' | 'view'> & { before?: never } {
  const held = ctorOf(team);
  const entry = (x: { name: string; currentPrice: number; contractLength?: number; racesHeld?: number; isReservePick?: boolean }, id: string) =>
    ({ id, name: x.name, currentPrice: x.currentPrice, contractLength: x.contractLength, racesHeld: x.racesHeld, isReservePick: x.isReservePick });
  const current: CurrentLineup = {
    budget: team.budget ?? o.defaultBudget,
    drivers: (team.drivers ?? []).map((d) => entry(d, d.driverId)),
    constructor: held ? entry(held, held.constructorId) : null,
  };
  const p = planLineup(current, pending, market, o);
  const buyC = p.buys.find((b) => b.kind === 'constructor');
  const prices: Record<string, number> = {};
  for (const m of [...p.sells, ...p.buys]) {
    const known = (m.kind === 'driver' ? market.drivers : market.constructors)[m.id];
    if (known) prices[m.id] = known.price;
  }
  const fresh = { pointsScored: 0, racesHeld: 0 };
  const drivers = pending.driverIds.flatMap((id): FantasyDriver[] => {
    const have = (team.drivers ?? []).find((d) => d.driverId === id);
    const b = p.buys.find((x) => x.kind === 'driver' && x.id === id);
    const m = market.drivers[id];
    return have ? [have] : b && m ? [{ driverId: id, name: m.fullName, shortName: m.shortName, constructorId: m.constructorId, purchasePrice: b.price, currentPrice: b.price, contractLength: b.contract, ...fresh }] : [];
  });
  const cm = buyC ? market.constructors[buyC.id] : null;
  return {
    plan: {
      sellDrivers: p.sells.filter((s) => s.kind === 'driver').map((s) => s.id),
      sellConstructor: !!held && !pending.constructorId,
      buyConstructor: buyC ? { id: buyC.id, contractLength: buyC.contract } : null,
      buyDrivers: p.buys.filter((b) => b.kind === 'driver').map((b) => ({ id: b.id, contractLength: b.contract })),
    },
    expect: { roster: heldIds(team), prices, before: null },
    view: {
      drivers,
      ctor: buyC && cm ? { constructorId: buyC.id, name: cm.fullName, purchasePrice: buyC.price, currentPrice: buyC.price, contractLength: buyC.contract, ...fresh } : pending.constructorId ? held : null,
      budget: p.budgetAfter,
    },
  };
}

export function makeDraft(a: {
  uid: string; team: FantasyTeam; pending: PendingLineup; market: DraftMarket; before: number | null; saveId: string; now: number; previous: LineupDraft | null; options: DraftOptions;
}): LineupDraft {
  const ids = new Set([...heldIds(a.team), ...a.pending.driverIds, ...(a.pending.constructorId ? [a.pending.constructorId] : [])]);
  // the roster of an earlier unconfirmed save too: it may be what these moves start from
  for (const e of a.previous ? [...a.previous.pending.driverIds, a.previous.pending.constructorId ?? ''] : []) ids.add(e);
  const some = (m: Record<string, DraftEntry>) => Object.fromEntries(Object.entries(m).filter(([id]) => ids.has(id)));
  const market = { drivers: some(a.market.drivers), constructors: some(a.market.constructors) };
  const moves = movesFor(a.team, a.pending, market, a.options);
  return {
    uid: a.uid, teamId: a.team.id, saveId: a.saveId,
    after: a.previous ? [...a.previous.after, a.previous.saveId].slice(-5) : [],
    pending: a.pending, market, ...moves, expect: { ...moves.expect, before: a.before },
    state: 'sending', message: null, newPrices: null, tries: 0, faults: 0, savedAt: a.now,
  };
}

/** The same wish, worked out from the team as it is now. */
export function rebaseDraft(d: LineupDraft, team: FantasyTeam, options: DraftOptions): LineupDraft {
  const moves = movesFor(team, d.pending, d.market, options);
  return { ...d, ...moves, expect: { ...moves.expect, before: d.expect.before }, after: [] };
}

/** The draft with the prices the server quoted. `expect` keeps the old ones, which the notice shows beside them. */
export function repriceDraft(d: LineupDraft, prices: Record<string, number>): Partial<LineupDraft> {
  const over = (m: Record<string, DraftEntry>) => Object.fromEntries(Object.entries(m).map(([id, e]) => [id, id in prices ? { ...e, price: prices[id] } : e]));
  return { state: 'prices', newPrices: prices, market: { drivers: over(d.market.drivers), constructors: over(d.market.constructors) } };
}

export const hasMoves = (p: LineupPlanInput): boolean => p.sellDrivers.length + p.buyDrivers.length > 0 || p.sellConstructor || !!p.buyConstructor;

/** Is this earlier save of the player's own the last thing the server applied? */
export const landedBefore = (d: LineupDraft, team: FantasyTeam): boolean => !!team.lastSaveId && d.after.includes(team.lastSaveId);

/** Does the team already hold exactly the lineup the draft asks for? */
export function holdsLineup(d: LineupDraft, team: FantasyTeam): boolean {
  const want = [...d.pending.driverIds, ...(d.pending.constructorId ? [d.pending.constructorId] : [])];
  return want.sort().join('\n') === heldIds(team).sort().join('\n');
}

export function samePending(a: PendingLineup, b: PendingLineup): boolean {
  if (a.constructorId !== b.constructorId || [...a.driverIds].sort().join('\n') !== [...b.driverIds].sort().join('\n')) return false;
  const ids = [...a.driverIds, ...(a.constructorId ? [a.constructorId] : [])];
  return ids.every((id) => a.contracts[id] === b.contracts[id]);
}

/** On its way, and the lock it was made for has not passed. */
export const isOnItsWay = (d: LineupDraft | null | undefined, nowMs: number): d is LineupDraft =>
  !!d && (d.state === 'sending' || d.state === 'waiting') && (d.expect.before === null || nowMs < d.expect.before);

/** The team as the player saved it, while that is on its way; otherwise the server's team, unchanged. */
export function teamWithDraft(team: FantasyTeam | null, d: LineupDraft | null | undefined, nowMs: number): FantasyTeam | null {
  if (!team || !isOnItsWay(d, nowMs) || d.teamId !== team.id) return team;
  const { drivers, ctor, budget } = d.view;
  return {
    ...team, drivers, constructor: ctor, budget,
    aceDriverId: drivers.some((x) => x.driverId === team.aceDriverId) ? team.aceDriverId : undefined,
    aceConstructorId: ctor && ctor.constructorId === team.aceConstructorId ? team.aceConstructorId : undefined,
  };
}

export interface DraftNotice { title: string; body: string; busy: boolean; actions: Array<'send' | 'retry' | 'edit' | 'discard'> }

export function draftNotice(d: LineupDraft, nowMs: number): DraftNotice {
  const passed = d.expect.before !== null && nowMs >= d.expect.before;
  if (d.state === 'sending' || d.state === 'waiting') {
    if (passed) return { title: 'Not confirmed before the lock', body: 'This lineup had not reached the server when the lineup locked. We will check when you are back online.', busy: false, actions: ['discard'] };
    if (d.state === 'sending') return { title: 'Saving lineup', body: '', busy: true, actions: [] };
    return { title: 'Saved on this phone', body: 'It counts once it is sent. That happens by itself when you are back online, if lineups are still open. They can close up to an hour before the session.', busy: false, actions: ['retry', 'discard'] };
  }
  if (d.state === 'prices') {
    const name = (id: string) => (d.market.drivers[id] ?? d.market.constructors[id])?.name ?? id;
    const list = Object.entries(d.newPrices ?? {}).map(([id, p]) => `${name(id)} $${d.expect.prices[id]} → $${p}`).join(', ');
    return { title: 'Prices changed. Lineup not saved', body: `${list}.`, busy: false, actions: ['send', 'edit', 'discard'] };
  }
  if (d.state === 'roster') return { title: 'Your lineup changed elsewhere', body: 'The one you saved here was not sent. The team below is the current one.', busy: false, actions: ['edit', 'discard'] };
  return { title: 'Lineup not saved', body: d.message ?? 'Something went wrong.', busy: false, actions: passed ? ['discard'] : d.faults > 0 ? ['retry', 'edit', 'discard'] : ['edit', 'discard'] };
}
