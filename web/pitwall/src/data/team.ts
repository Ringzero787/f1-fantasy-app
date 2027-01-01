/**
 * The user's REAL team, as the app stores it, and the plan to move it to a what-if lineup
 * through the server callables (F-073). Pure: every rule here is unit-tested.
 *
 * The web never writes `fantasyTeams` rosters. A save sends the diff to applyLineupSecure as one
 * plan (F-176/F-189), which applies it in the app's order — driver sells, constructor change, driver
 * buys — all or nothing. Budget, fees, contracts and locks stay server-authoritative; the numbers
 * shown before saving are estimates that mirror the server's quoteSale and contract rules.
 */
import type { Lineup } from './types';

export interface RosterDriver { driverId: string; name: string; shortName: string; constructorId: string; purchasePrice: number; currentPrice: number; contractLength?: number; racesHeld?: number; isReservePick?: boolean; pointsScored?: number }
export interface RosterConstructor { constructorId: string; name: string; purchasePrice: number; currentPrice: number; contractLength?: number; racesHeld?: number; isReservePick?: boolean; pointsScored?: number }

export interface RealTeam {
  id: string;
  name: string;
  leagueId: string | null;
  /** F-107: the Moonshot share of the season (server-written), and the season's Moonshot record */
  moonshotPoints?: number;
  moonshotStats?: MoonshotStats | null;
  drivers: RosterDriver[];
  constructor: RosterConstructor | null;
  budget: number;
  isLocked: boolean;
  /**
   * F-095/F-098: the window in which the server refuses an ace change, epoch ms, or null.
   * It runs from `aceFreezeFrom` — the weekend's first session whose points the ace
   * doubles, qualifying or the sprint — to `aceLockUntil`, with one gap: once
   * `aceQualiKey` is in `scoredRaces` and before `aceLockTime` (lights out), the ace
   * moves freely. It carries an end so nothing has to ask whether the team is locked —
   * a window cannot be opened early by clearing the lock, and one nobody clears expires
   * rather than freezing the ace for ever.
   */
  aceFreezeFrom: number | null;
  aceLockTime: number | null;
  aceLockUntil: number | null;
  aceQualiKey: string | null;
  aceSprintKey: string | null;
  /** Server-written; carries `quali_<raceId>` once qualifying has been scored. */
  scoredRaces: string[];
  aceDriverId: string | null;
  totalPoints: number;
  lockedPoints: number;
  driverLockouts: Record<string, number>;
  /**
   * F-169: drivers sold in the current window, with the races they had been held in a row and the
   * race count at the sale. A re-buy in the same window continues that run (F-189).
   */
  driverStreaks?: Record<string, { held: number; atRace: number }>;
  /** the app's constructor ace (2× the constructor); exclusive with the driver ace (F-189: shown, kept) */
  aceConstructorId?: string | null;
}

export const TEAM_SIZE = 5;
export const BUDGET = 1000;
/** the length a purchase asks for, as the app's default; the server clamps it (F-169), and so does planSave */
export const CONTRACT_LENGTH = 3;
/** F-169, mirrors functions/src/teams/contractRules.ts */
export const MAX_CONTRACT_LENGTH = 6;
export const MAX_IN_A_ROW = 6;

/** Races this team already held `driverId` in a row, when it sold them in this same window (contractRules.priorStreak). */
export function priorStreak(streaks: RealTeam['driverStreaks'], driverId: string, completedRaces: number): number {
  const e = streaks && Object.prototype.hasOwnProperty.call(streaks, driverId) ? streaks[driverId] : undefined;
  if (!e || typeof e.held !== 'number' || e.atRace !== completedRaces) return 0;
  return Math.max(0, Math.floor(e.held));
}

/**
 * The contract a purchase actually gets: the server's allowedContractLength. Never past the season's
 * last race, never past six in a row with one driver; 0 means the driver cannot be bought now.
 * `racesLeft` null (the season could not be read) caps nothing but the six, as the server does.
 */
export function contractFor(requested: number, racesLeft: number | null, prior = 0): number {
  const streakRoom = MAX_IN_A_ROW - prior;
  if (streakRoom <= 0) return 0;
  const seasonRoom = racesLeft === null ? MAX_CONTRACT_LENGTH : Math.max(1, racesLeft);
  return Math.max(1, Math.min(requested, MAX_CONTRACT_LENGTH, seasonRoom, streakRoom));
}
export const EARLY_TERMINATION_RATE = 0.03;
/**
 * The ace line: the highest price a pick may have and still be the ace. The server decides it per
 * season (scoringCore `aceMaxPrice`: $200 through 2026, $149 from 2027) and the worker publishes
 * the current one in the payload (F-158), so no season rule lives in this build. `ACE_MAX_DEFAULT`
 * is what a payload from before that field means.
 */
export const ACE_MAX_DEFAULT = 200;
let aceLine = ACE_MAX_DEFAULT;
export const aceMax = (): number => aceLine;
/** Called when a payload is taken on; anything but a positive number is the default. */
export function setAceMax(v: unknown): void {
  aceLine = typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : ACE_MAX_DEFAULT;
}

export const teamLineup = (t: RealTeam): Lineup => ({ drivers: t.drivers.map((d) => d.driverId), ctor: t.constructor?.constructorId ?? '', ace: t.aceDriverId ?? '' });

/** Mirrors functions/src/teams/teamOperations.ts quoteSale and src/utils/saleQuote.ts exactly. */
export function saleQuote(e: { currentPrice: number; contractLength?: number; racesHeld?: number; isReservePick?: boolean }, marketPrice?: number) {
  const price = marketPrice ?? e.currentPrice;
  const racesHeld = e.racesHeld || 0;
  const contractLength = e.contractLength || CONTRACT_LENGTH;
  const racesLeft = contractLength - racesHeld;
  const feeWaived = racesHeld === 0 || e.isReservePick === true || racesLeft <= 0;
  const earlyTermFee = feeWaived ? 0 : Math.floor(price * EARLY_TERMINATION_RATE * Math.max(0, racesLeft));
  return { marketPrice: price, earlyTermFee, saleReturn: price - earlyTermFee, feeWaived };
}

/** What each pick moves this team's bank by: its market price, or for one it holds what selling it returns (F-222). `fees`: the held picks whose sale pays one. */
export function bankValues(team: RealTeam, market: MarketPrices): { values: Record<string, number>; fees: ReadonlySet<string> } {
  const values: Record<string, number> = {}, fees = new Set<string>();
  for (const [id, m] of [...Object.entries(market.drivers), ...Object.entries(market.constructors)]) values[id] = m.price;
  const held = (id: string, q: ReturnType<typeof saleQuote>) => { values[id] = q.saleReturn; if (q.earlyTermFee > 0) fees.add(id); };
  for (const d of team.drivers) held(d.driverId, saleQuote(d, market.drivers[d.driverId]?.price));
  if (team.constructor) held(team.constructor.constructorId, saleQuote(team.constructor, market.constructors[team.constructor.constructorId]?.price));
  return { values, fees };
}

export type Step =
  | { op: 'sellDriver'; id: string; name: string; returns: number; fee: number }
  | { op: 'removeConstructor'; id: string; name: string; returns: number; fee: number }
  | { op: 'setConstructor'; id: string; name: string; cost: number; contractLength: number }
  | { op: 'addDriver'; id: string; name: string; cost: number; contractLength: number };

export interface Plan {
  steps: Step[];
  bankAfter: number;
  /** why this cannot be saved, or null */
  blocked: string | null;
  changed: boolean;
}

export interface MarketPrices {
  drivers: Record<string, { price: number; name: string; isActive?: boolean }>;
  constructors: Record<string, { price: number; name: string }>;
  /** F-169: races of the season still to run (not completed, not cancelled); null if unread */
  racesLeft?: number | null;
  /** the round the team plays next; null if unread */
  nextRound?: number | null;
}

/**
 * @param completedRaces how many races have been completed (contract-expiry lockouts are stored in that unit)
 */
export function planSave(team: RealTeam, target: Lineup, market: MarketPrices, contractLength: number, completedRaces: number): Plan {
  const steps: Step[] = [];
  let bank = team.budget;
  const have = new Set(team.drivers.map((d) => d.driverId));
  const want = new Set(target.drivers.filter(Boolean));
  const ctorChanged = (team.constructor?.constructorId ?? '') !== target.ctor;

  // F-095: the weekend lock refuses ROSTER changes, and only those. An ace-only save in
  // the window between the qualifying lock and lights out has no steps at all, and it has
  // to get through — that window is the point of the ace, and the rules allow it until the
  // race starts. Blocking unconditionally on isLocked meant every portal ace move from
  // Saturday on died here with "locked for this weekend", which is how the relaxation in
  // state.tsx and Compare.tsx would have shipped as a change that did nothing.
  const rosterChanged = ctorChanged
    || team.drivers.some((d) => !want.has(d.driverId))
    || [...want].some((id) => !have.has(id));
  if (team.isLocked && rosterChanged) return { steps, bankAfter: bank, blocked: 'Your team is locked for this weekend.', changed: true };
  if (want.size > TEAM_SIZE) return { steps, bankAfter: bank, blocked: `A lineup holds at most ${TEAM_SIZE} drivers.`, changed: true };

  for (const d of team.drivers) if (!want.has(d.driverId)) {
    const q = saleQuote(d, market.drivers[d.driverId]?.price);
    steps.push({ op: 'sellDriver', id: d.driverId, name: d.name, returns: q.saleReturn, fee: q.earlyTermFee });
    bank += q.saleReturn;
  }
  if (ctorChanged && team.constructor) {
    const c = team.constructor;
    const q = saleQuote(c, market.constructors[c.constructorId]?.price);
    steps.push({ op: 'removeConstructor', id: c.constructorId, name: c.name, returns: q.saleReturn, fee: q.earlyTermFee });
    bank += q.saleReturn;
  }
  if (ctorChanged && target.ctor) {
    const m = market.constructors[target.ctor];
    if (!m) return { steps, bankAfter: bank, blocked: 'That constructor is not on the market.', changed: true };
    steps.push({ op: 'setConstructor', id: target.ctor, name: m.name, cost: m.price, contractLength: contractFor(contractLength, market.racesLeft ?? null) });
    bank -= m.price;
  }
  for (const id of target.drivers) if (id && !have.has(id)) {
    const m = market.drivers[id];
    if (!m) return { steps, bankAfter: bank, blocked: 'That driver is not on the market.', changed: true };
    if (m.isActive === false) return { steps, bankAfter: bank, blocked: `${m.name} is not active this season.`, changed: true };
    const lockout = team.driverLockouts[id];
    if (typeof lockout === 'number' && lockout > completedRaces) return { steps, bankAfter: bank, blocked: `${m.name} sits out until after the next race: a contract that ran out, or six races in a row.`, changed: true };
    // F-169: a driver sold and re-bought in one window keeps the run; at six the driver sits out a race.
    const length = contractFor(contractLength, market.racesLeft ?? null, priorStreak(team.driverStreaks, id, completedRaces));
    if (length === 0) return { steps, bankAfter: bank, blocked: `${m.name} has been on this team ${MAX_IN_A_ROW} races in a row, so cannot be bought again until after the next race.`, changed: true };
    steps.push({ op: 'addDriver', id, name: m.name, cost: m.price, contractLength: length });
    bank -= m.price;
  }
  const changed = steps.length > 0;
  if (bank < 0) return { steps, bankAfter: bank, blocked: `This lineup is $${Math.abs(Math.round(bank)).toLocaleString('en-US')} over your bank.`, changed };
  return { steps, bankAfter: bank, blocked: null, changed };
}

/**
 * F-095: whether the ace is frozen for this team right now.
 *
 * Mirrors `aceIsFrozen` in firestore.rules, fallbacks and all: three sessions score with
 * the ace applied and the freeze covers them all, with one gap once qualifying has been
 * scored. The portal used to gate the ace on `isLocked`, which is the QUALIFYING lock:
 * that refused every ace move from Saturday on and threw away the window the game
 * deliberately gives you. A weekend stamped before `aceFreezeFrom` existed still freezes
 * from the race start it does carry, and a half-written window freezes nothing — fail
 * open, not shut.
 */
export function aceFrozen(team: RealTeam, now: number = Date.now()): boolean {
  const from = team.aceFreezeFrom ?? team.aceLockTime;
  if (from === null || team.aceLockUntil === null) return false;
  if (now < from || now >= team.aceLockUntil) return false;
  const qualifyingScored = team.aceQualiKey !== null && team.scoredRaces.includes(team.aceQualiKey);
  // The sprint can miss its own scoring run too, and is then folded into race scoring
  // from a live ace read. Only stamped on sprint weekends; elsewhere it asks nothing.
  const sprintSettled = team.aceSprintKey === null || team.scoredRaces.includes(team.aceSprintKey);
  return !(qualifyingScored && sprintSettled && team.aceLockTime !== null && now < team.aceLockTime);
}

/** Whether the Ace change is allowed: the driver must be on the target lineup and priced at or under the cap. */
export function aceChange(team: RealTeam, target: Lineup, market: MarketPrices): { to: string | null; blocked: string | null } {
  const current = team.aceDriverId ?? '';
  if (target.ace === current) return { to: null, blocked: null };
  if (!target.ace) return { to: '', blocked: null };
  if (!target.drivers.includes(target.ace)) return { to: null, blocked: 'The ace must be on your lineup.' };
  const price = market.drivers[target.ace]?.price ?? Number.POSITIVE_INFINITY;
  if (price > aceMax()) return { to: null, blocked: `Only picks priced at $${aceMax()} or less can be your ace.` };
  return { to: target.ace, blocked: null };
}

/** F-107: the team's season Moonshot record, as settlement writes it. */
export interface MoonshotStats {
  used: number; hit: number; missed: number; voided: number;
  pointsRisked: number; pointsWon: number; cashRisked: number; cashWon: number;
  biggestHit: { moonshotId: string; adjustmentAmount: number; driverId: string; predictionType: string; raceId: string } | null;
}

/**
 * A live team update folded into what the portal already holds. Prices and the race count stay as
 * they were (they move on their own, slower clock); the chosen team is kept when it still exists.
 * Returns the SAME object when nothing the portal reads has changed, so a listener's echo of the
 * first load (or a write to a field nobody shows) does not churn every page below it.
 */
export function withTeams<C extends { team: RealTeam; teams: RealTeam[] }>(cur: C, teams: RealTeam[], chosenId: string | null): C | null {
  if (teams.length === 0) return null;
  const team = teams.find((t) => t.id === chosenId) ?? teams[0];
  if (team.id === cur.team.id && JSON.stringify(teams) === JSON.stringify(cur.teams)) return cur;
  return { ...cur, team, teams };
}
