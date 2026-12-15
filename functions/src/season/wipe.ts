/**
 * F-196: the 2027 season wipe — pure, so the dry run and the tests see exactly what the run will do.
 * The script that applies it is functions/scripts/seasonWipe.js, run through `aidlc op`.
 *
 * The owner's decisions (2026-12-15), which replace the archive-and-reset rollover of F-150:
 *  - Everything a season made is deleted: every team and league with their history, race scores,
 *    price history, transactions, calls and their models, inbox notifications, held results. The
 *    only copy left is the op's backup on the ops share.
 *  - Accounts are kept, with their purchases and Pit Wall passes. The store-test accounts are
 *    deleted, and so are sign-ins that nothing knows: no Undercut profile, no Track Limits player,
 *    no purchase, no grant, no claim. Track Limits shares the project's sign-in system, so "no
 *    Undercut profile" alone never deletes an account.
 *  - Prices open on the expected-points board (F-195), and the season is switched to that model.
 *  - Race documents are kept: the price model reads last season's results, and Track Limits reads
 *    the same documents.
 */
import type { Board } from '../pricing/expectedPrices';
import { EXPECTED_MODEL } from '../pricing/boardSource';
import { ACE_MAX_PRICE_2027 } from '../scoring/scoringCore';
import { median, NOW, START_BUDGET, tierOf, type Op } from './rollover';

type Doc = Record<string, unknown>;
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** Deleted with everything below them (raceSnapshots, members, raceResults, messages, invites, archives). */
export const RECURSIVE_COLLECTIONS = ['fantasyTeams', 'leagues'] as const;
/** Deleted document by document; none has subcollections. */
export const FLAT_COLLECTIONS = [
  'raceScores', 'priceHistory', 'transactions', 'moonshots', 'moonshotQuotes', 'moonshotTokens', 'moonshotModels',
  'notifications', 'pendingResults', 'pw_leagues',
] as const;
/** Never read for deletion, whatever else changes: Track Limits' collections and what an account paid for. */
export const NEVER_DELETED = /^(tl_|ben_lines$|purchases$|pw_grants$|users$|races$|raceCorrections$|drivers$|constructors$|seasons$|config$)/;
for (const c of [...RECURSIVE_COLLECTIONS, ...FLAT_COLLECTIONS]) {
  if (NEVER_DELETED.test(c)) throw new Error(`${c} is listed for deletion and as never deleted`);
}

// ── accounts ────────────────────────────────────────────────────────────────────────────────────

/**
 * The test-account marks the wipe deletes: the three kinds markTestAccounts.js writes for store
 * traffic. Any other mark (an owner marking their own account, a demo account, a reason added
 * later) keeps the account and is reported, so a new kind of mark is never deleted by default.
 */
export const DELETABLE_TEST_REASONS = ['tester-farm', 'test-lab', 'store-reviewer'];
export function testReason(mark: unknown): string | null {
  if (!mark) return null;
  if (typeof mark === 'object') { const r = (mark as { reason?: unknown }).reason; return typeof r === 'string' ? r : 'unknown'; }
  return 'unknown';
}

export interface AuthAccount { uid: string; providers: number; hasClaims: boolean; createdMs: number; lastSignInMs: number }
export interface AccountInput {
  auth: AuthAccount[];
  /** uid → the Undercut profile's `testAccount` mark (absent, false or null: a real player) */
  profiles: Record<string, { testAccount: unknown }>;
  /** uids Track Limits, a purchase or a Pit Wall grant knows */
  protectedUids: string[];
  now: number;
  /** a sign-in with no profile younger than this may be someone half way through signing up */
  minEmptyAgeDays: number;
}
export interface AccountPlan {
  /** test accounts: profile and sign-in deleted */
  testers: string[];
  /** sign-ins nothing knows: deleted */
  empty: string[];
  /** test accounts kept whole because something else knows them, with why */
  testersKept: Array<{ uid: string; why: string }>;
  /** profiles whose sign-in is already gone: the profile is deleted with the testers */
  testerProfilesWithoutAuth: string[];
  kept: { real: number; protectedNoProfile: number; recentNoProfile: number };
}

/** Which sign-ins and profiles go. Anything protected is kept whole, a test account included. */
export function planAccounts(i: AccountInput): AccountPlan {
  const guarded = new Set(i.protectedUids);
  const out: AccountPlan = { testers: [], empty: [], testersKept: [], testerProfilesWithoutAuth: [], kept: { real: 0, protectedNoProfile: 0, recentNoProfile: 0 } };
  const seen = new Set<string>();
  for (const a of i.auth) {
    seen.add(a.uid);
    const profile = i.profiles[a.uid];
    if (profile) {
      if (!profile.testAccount) { out.kept.real++; continue; }
      const reason = testReason(profile.testAccount);
      if (!reason || !DELETABLE_TEST_REASONS.includes(reason)) out.testersKept.push({ uid: a.uid, why: `its test mark is "${reason}", not a store-test kind` });
      else if (guarded.has(a.uid)) out.testersKept.push({ uid: a.uid, why: 'Track Limits, a purchase or a grant knows this account' });
      else if (a.hasClaims) out.testersKept.push({ uid: a.uid, why: 'the sign-in carries a claim' });
      else out.testers.push(a.uid);
      continue;
    }
    if (guarded.has(a.uid) || a.hasClaims) { out.kept.protectedNoProfile++; continue; }
    const youngest = Math.max(a.createdMs, a.lastSignInMs);
    if (!(i.now - youngest >= i.minEmptyAgeDays * 864e5)) { out.kept.recentNoProfile++; continue; }
    out.empty.push(a.uid);
  }
  for (const [uid, p] of Object.entries(i.profiles)) {
    if (!seen.has(uid) && DELETABLE_TEST_REASONS.includes(testReason(p.testAccount) ?? '') && !guarded.has(uid)) out.testerProfilesWithoutAuth.push(uid);
  }
  return out;
}

// ── prices ──────────────────────────────────────────────────────────────────────────────────────

export interface EntityIn { coll: 'drivers' | 'constructors'; id: string; data: Doc }
export interface PriceRow { coll: string; id: string; from: number; to: number; tier: 'A' | 'B' | 'C'; basis: string; stamped: boolean }

/**
 * The opening price of every driver and constructor. One the board priced opens at its board price;
 * one it did not (inactive, or nobody to price him from) keeps his price. Every entity's season
 * points move to "last season" and it is stamped `pricedFor`, so a re-run changes nothing.
 */
export function planPrices(entities: EntityIn[], board: Board, to: string): { rows: PriceRow[]; ops: Op[] } {
  const priceOf = new Map<string, { price: number; basis: string }>();
  for (const d of board.drivers) priceOf.set(`drivers/${d.id}`, { price: d.price, basis: `expected ${d.expected} pts · ${d.basis}` });
  for (const c of board.constructors) priceOf.set(`constructors/${c.id}`, { price: c.price, basis: `average of ${c.drivers.join(' / ')} · expected ${c.expected} pts` });
  const rows: PriceRow[] = [];
  const ops: Op[] = [];
  for (const e of entities) {
    const key = `${e.coll}/${e.id}`;
    const stamped = e.data.pricedFor === to;
    const hit = priceOf.get(key);
    const from = num(e.data.price);
    const price = hit ? hit.price : from;
    rows.push({ coll: e.coll, id: e.id, from, to: stamped ? from : price, tier: tierOf(stamped ? from : price), basis: stamped ? 'already priced' : hit ? hit.basis : e.data.isActive === true ? 'not priced by the board: price kept' : 'inactive: price kept', stamped });
    if (stamped) continue;
    ops.push({ kind: 'update', path: key, data: { price, previousPrice: price, tier: tierOf(price), seasonPoints: num(e.data.fantasyPoints), fantasyPoints: 0, pricedFor: to } });
  }
  return { rows, ops };
}

// ── the season switch ───────────────────────────────────────────────────────────────────────────

export interface CalendarRace extends Doc { id: string; schedule: Record<string, string> }

/** The last writes: the calendar, then the season documents and the switch. Committed only on a run with no failures. */
export function planSwitch(i: { from: string; to: string; calendar: CalendarRace[]; existingRaces: string[]; board: Board; baseTotal: number | null }): { calendarOps: Op[]; switchOps: Op[]; newRaces: string[] } {
  const have = new Set(i.existingRaces);
  const fresh = i.calendar.filter((r) => !have.has(r.id));
  const first = i.calendar[0], last = i.calendar[i.calendar.length - 1];
  const newcomer = median(i.board.drivers.map((d) => d.price));
  return {
    newRaces: fresh.map((r) => r.id),
    calendarOps: fresh.map((r) => ({ kind: 'create', path: `races/${r.id}`, data: r })),
    switchOps: [
      {
        kind: 'merge', path: `seasons/${i.to}`, data: {
          id: i.to, year: Number(i.to), name: `${i.to} Season`, isActive: true,
          startDate: first ? (first.schedule.fp1 ?? first.schedule.race) : null, endDate: last ? last.schedule.race : null,
          totalRaces: i.calendar.length, currentRound: 1, budget: START_BUDGET, teamSize: 5,
          // F-195: the season is on the expected-points model; the base is the opening total before
          // rounding, the start of the 0.5%-a-round budget path. A re-run keeps the base first written.
          priceModel: EXPECTED_MODEL, priceBase: { driverTotal: i.baseTotal ?? i.board.baseTotal, round: 1 },
          // what setDriverSeat.js opens a driver new to the game at, until the next board prices him
          newcomerPrice: newcomer ?? START_BUDGET / 10,
        },
      },
      { kind: 'merge', path: `seasons/${i.from}`, data: { isActive: false, wipedAt: NOW } },
      // the app reads the ace line from here from the January 2027 build on
      { kind: 'merge', path: 'config/gameRules', data: { aceMaxPrice: ACE_MAX_PRICE_2027 } },
      { kind: 'merge', path: 'config/app', data: { currentSeason: i.to } },
    ],
  };
}

// ── preconditions ───────────────────────────────────────────────────────────────────────────────

export interface WipePreconditions {
  from: string;
  to: string;
  now: number;
  settleHours: number;
  fromSeason: Doc;
  currentSeason: unknown;
  fromRaces: Array<{ id: string; status?: unknown; raceTimeMs: number }>;
  pendingResultIds: string[];
  calendarSize: number;
  /** races of any season in progress right now */
  liveRaces: string[];
  /** drivers the board could not price */
  unpriced: string[];
  boardDrivers: number;
  activeDrivers: number;
}

/** Every reason the wipe must not write yet. Empty = go. */
export function wipeBlockers(i: WipePreconditions): string[] {
  const out: string[] = [];
  if (i.fromSeason.wipedAt || i.fromSeason.rolledOverAt) out.push(`seasons/${i.from} is already closed (wiped or rolled over)`);
  if (i.currentSeason !== undefined && i.currentSeason !== i.from && i.currentSeason !== i.to) out.push(`config/app.currentSeason is ${JSON.stringify(i.currentSeason)}, expected ${i.from}`);
  const completed = i.fromRaces.filter((r) => r.status === 'completed');
  if (completed.length === 0) out.push(`no completed ${i.from} race found`);
  const open = i.fromRaces.filter((r) => r.status !== 'completed' && r.status !== 'cancelled');
  if (open.length) out.push(`${open.length} ${i.from} race(s) not completed: ${open.map((r) => `${r.id} (${String(r.status)})`).join(', ')}`);
  const times = completed.map((r) => r.raceTimeMs).filter(Number.isFinite);
  const settledH = times.length ? (i.now - Math.max(...times)) / 3600e3 : NaN;
  if (!(settledH >= i.settleHours)) out.push(`last ${i.from} race was ${Number.isFinite(settledH) ? settledH.toFixed(1) : '?'} h ago; wait ${i.settleHours} h for corrections`);
  const held = i.pendingResultIds.filter((id) => id.endsWith(`_${i.from}`));
  if (held.length) out.push(`results still held for review: ${held.join(', ')}`);
  if (i.calendarSize === 0) out.push(`OpenF1 lists no ${i.to} races`);
  if (i.liveRaces.length) out.push(`a race is in progress (${i.liveRaces.join(', ')})`);
  if (i.boardDrivers === 0) out.push('the price board is empty: no race history could be read');
  if (i.unpriced.length) out.push(`the board cannot price ${i.unpriced.join(', ')} (no results and no teammate with any): give an opening price by hand first`);
  if (i.boardDrivers + i.unpriced.length !== i.activeDrivers) out.push(`the board covers ${i.boardDrivers + i.unpriced.length} drivers but ${i.activeDrivers} are active: an active driver has no seat (constructorId)`);
  return out;
}

// ── backup coverage ─────────────────────────────────────────────────────────────────────────────

/**
 * The paths the op's backup must hold: every collection the run deletes or rewrites, and — because a
 * collection backup reads that collection's own documents only — every subcollection below a team or
 * league, by path. `subcollections` are the paths found when the plan was made.
 */
export function wipeBackupPaths(i: { subcollections: string[]; calendar: string[]; to: string; testerUids: string[] }): string[] {
  return [
    ...RECURSIVE_COLLECTIONS, ...FLAT_COLLECTIONS, ...i.subcollections,
    'drivers', 'constructors', 'seasons', `seasons/${i.to}`, 'config/app', 'config/gameRules',
    ...i.testerUids.flatMap((u) => [`users/${u}`, `avatarRateLimits/${u}`]),
    ...i.calendar.map((id) => `races/${id}`),
  ];
}
