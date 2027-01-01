/**
 * Pick Team planning — pure. The Picker edits a *pending* lineup locally and
 * commits once on SAVE LINEUP; this module turns (current roster, pending
 * lineup, market prices) into the sells and buys that commit implies, with
 * the same early-termination quote the server charges.
 */
import { estimateSaleQuote } from '../../utils/saleQuote';

export type Kind = 'driver' | 'constructor';

export interface RosterEntry {
  id: string;
  name: string;
  currentPrice: number;
  contractLength?: number;
  racesHeld?: number;
  isReservePick?: boolean;
}

export interface MarketEntry {
  id: string;
  name: string;
  price: number;
}

export interface CurrentLineup {
  drivers: RosterEntry[];
  constructor: RosterEntry | null;
  budget: number;
}

export interface PendingLineup {
  driverIds: string[];
  constructorId: string | null;
  /** contract length chosen for each *new* pick */
  contracts: Record<string, number>;
}

export interface Sell { kind: Kind; id: string; name: string; marketPrice: number; fee: number; saleReturn: number }
export interface Buy { kind: Kind; id: string; name: string; price: number; contract: number }

export interface LineupPlan {
  sells: Sell[];
  buys: Buy[];
  budgetBefore: number;
  budgetAfter: number;
  changed: boolean;
  /** 5 drivers + 1 constructor in the pending lineup */
  complete: boolean;
  missingDrivers: number;
  missingConstructor: boolean;
}

export function pendingFromCurrent(current: CurrentLineup): PendingLineup {
  return { driverIds: current.drivers.map((d) => d.id), constructorId: current.constructor?.id ?? null, contracts: {} };
}

function sellOf(kind: Kind, e: RosterEntry, marketPrice?: number): Sell {
  const q = estimateSaleQuote({ currentPrice: e.currentPrice, contractLength: e.contractLength, racesHeld: e.racesHeld, isReservePick: e.isReservePick }, marketPrice);
  return { kind, id: e.id, name: e.name, marketPrice: q.marketPrice, fee: q.earlyTermFee, saleReturn: q.saleReturn };
}

/** What dropping a roster pick puts back in the bank, and so what keeping it after all costs. */
export const saleReturnOf = (e: RosterEntry, marketPrice?: number): number => sellOf('driver', e, marketPrice).saleReturn;

export function planLineup(
  current: CurrentLineup,
  pending: PendingLineup,
  market: { drivers: Record<string, MarketEntry>; constructors: Record<string, MarketEntry> },
  opts: { teamSize: number; defaultContract: number },
): LineupPlan {
  const sells: Sell[] = [];
  const buys: Buy[] = [];
  const keep = new Set(pending.driverIds);

  for (const d of current.drivers) {
    if (!keep.has(d.id)) sells.push(sellOf('driver', d, market.drivers[d.id]?.price));
  }
  const have = new Set(current.drivers.map((d) => d.id));
  for (const id of pending.driverIds) {
    if (have.has(id)) continue;
    const m = market.drivers[id];
    if (!m) continue;
    buys.push({ kind: 'driver', id, name: m.name, price: m.price, contract: pending.contracts[id] ?? opts.defaultContract });
  }

  const curCtor = current.constructor?.id ?? null;
  if (curCtor !== pending.constructorId) {
    if (current.constructor) sells.push(sellOf('constructor', current.constructor, market.constructors[current.constructor.id]?.price));
    if (pending.constructorId) {
      const m = market.constructors[pending.constructorId];
      if (m) buys.push({ kind: 'constructor', id: m.id, name: m.name, price: m.price, contract: pending.contracts[m.id] ?? opts.defaultContract });
    }
  }

  const budgetAfter = current.budget + sells.reduce((s, x) => s + x.saleReturn, 0) - buys.reduce((s, x) => s + x.price, 0);
  const missingDrivers = Math.max(0, opts.teamSize - pending.driverIds.length);
  const missingConstructor = !pending.constructorId;
  return {
    sells,
    buys,
    budgetBefore: current.budget,
    budgetAfter,
    changed: sells.length > 0 || buys.length > 0,
    complete: missingDrivers === 0 && !missingConstructor,
    missingDrivers,
    missingConstructor,
  };
}

/**
 * Can this unselected market entry be added on top of the pending plan?
 *
 * `reserve` is the cheapest way to finish the rest of the lineup after this pick (the open
 * driver seats at the lowest prices, plus the cheapest constructor while none is picked). A pick
 * that fits the cash but leaves nothing for the slots still open is a dead end: the owner picked
 * every Pit Wall driver and then could not afford any constructor, because the cheapest one was
 * never held back. The picker therefore blocks such a row, and Pit Wall — which only ranks what
 * the picker allows — never recommends it.
 */
export function canAffordAdd(plan: LineupPlan, price: number, reserve = 0): boolean {
  return price + Math.max(0, reserve) <= plan.budgetAfter;
}

/**
 * A constructor row is affordable when the swap budget (the pending constructor refunded) covers
 * it and the cheapest fill of the open driver seats, since picking a constructor fills no seat.
 */
export function canAffordConstructor(price: number, swapBudget: number, driverFill: number): boolean {
  return price + Math.max(0, driverFill) <= swapBudget;
}

/** All five drivers picked and no constructor yet: the CONSTRUCTOR tab is where to go next. */
export function constructorNext(s: { driversFull: boolean; missingConstructor: boolean; locked: boolean }): boolean {
  return s.driversFull && s.missingConstructor && !s.locked;
}

/**
 * What the lineup still lacks, for the save summary: a partial lineup saves (the seats fill at
 * lock, F-044), the player is told what is open and what happens to it. Auto-fill only takes what
 * the bank covers, so when it cannot cover the cheapest fill the line says that instead.
 */
export function openSlotsLine(plan: LineupPlan, bankTooLow = false): string | null {
  const parts: string[] = [];
  if (plan.missingDrivers > 0) parts.push(`${plan.missingDrivers} DRIVER${plan.missingDrivers > 1 ? 'S' : ''}`);
  if (plan.missingConstructor) parts.push('CONSTRUCTOR');
  if (parts.length === 0) return null;
  return `${parts.join(' + ')} STILL OPEN · ${bankTooLow ? 'BANK TOO LOW TO FILL AT LOCK' : 'AUTO-FILLS AT LOCK'}`;
}

/**
 * Budget available to *replace* the pending constructor with another one:
 * dropping the pending pick refunds its buy price (new pick) or its sale
 * return (the current constructor).
 */
export function constructorSwapBudget(plan: LineupPlan, current: CurrentLineup, pending: PendingLineup, market: Record<string, MarketEntry>): number {
  if (!pending.constructorId) return plan.budgetAfter;
  const isCurrent = current.constructor?.id === pending.constructorId;
  if (isCurrent && current.constructor) {
    return plan.budgetAfter + sellOf('constructor', current.constructor, market[current.constructor.id]?.price).saleReturn;
  }
  return plan.budgetAfter + (market[pending.constructorId]?.price ?? 0);
}

/**
 * Save-button label per TRANSITION.md §4.
 *
 * It names what is missing rather than counting it. The first version added the missing drivers and
 * the missing constructor together and said `PICK 1 MORE`, so a player holding five drivers and no
 * constructor was told to pick one more driver — the one thing they could not do, since the driver
 * list was already full. The label now asks for one kind at a time: drivers first, because the
 * constructor is cheap to fit afterwards and the counts beside it (`3/5 · 0/1`) show the rest.
 *
 * A changed lineup saves whether or not it is complete. The second version held SAVE back until
 * all six seats were filled, so a player who had picked four drivers had to pick a constructor
 * they could not afford before any of the four could be kept; the open seats auto-fill at lock
 * anyway, and the summary says so. The PICK… labels now only guide an unchanged, incomplete lineup.
 */
export function saveLabel(plan: LineupPlan, locked: boolean): { label: string; ready: boolean } {
  if (locked) return { label: 'LOCKED · AUTO-FILL ON', ready: false };
  // a plan the bank cannot cover (stale prices between seeding and save) must not reach the server
  if (plan.changed) return plan.budgetAfter < 0 ? { label: 'OVER BUDGET', ready: false } : { label: 'SAVE LINEUP', ready: true };
  if (plan.missingDrivers > 0) {
    const n = plan.missingDrivers;
    return { label: `PICK ${n} DRIVER${n > 1 ? 'S' : ''}`, ready: false };
  }
  if (plan.missingConstructor) return { label: 'PICK A CONSTRUCTOR', ready: false };
  return { label: 'LINEUP SAVED', ready: false };
}
