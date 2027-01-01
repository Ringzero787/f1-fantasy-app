/**
 * Moonshot in the app (F-108) — the pure parts: the client's view of `config/app.moonshot`,
 * availability by round, the copy table (server-overridable, checked against the words the
 * design forbids), and the formatting the sheet, the team card and the live card share.
 * Every number shown comes from the server (menu, quote, call); nothing here prices anything.
 */

/**
 * The Undercut's glyph: the tyre 🛞 (Emoji 14). Older systems draw it as an empty box, so they get 💨:
 * Android 12L and older (API < 33, incl. Fire OS) and iOS before 15.4. Pure, so it can be tested.
 */
export function undercutGlyph(os: string | null | undefined, version: unknown): string {
  if (os === 'android' && Number(version) < 33) return '💨';
  if (os === 'ios' && parseFloat(String(version)) < 15.4) return '💨';
  return '🛞';
}

function currentPlatform(): { os: string | null; version: unknown } {
  try {
    // Lazy so this module stays pure for the node test runner, where react-native is not loaded.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Platform } = require('react-native');
    return { os: Platform?.OS ?? null, version: Platform?.Version };
  } catch {
    return { os: null, version: null };
  }
}

const platform = currentPlatform();
export const UNDERCUT_GLYPH = undercutGlyph(platform.os, platform.version);

export type PredictionType = 'WIN' | 'PODIUM' | 'TOP_5' | 'EXACT_FINISH';
export type StakeCurrency = 'POINTS' | 'CASH';
export type MoonshotStatus = 'CONFIRMED' | 'LOCKED' | 'LIVE' | 'HIT' | 'MISSED' | 'VOID' | 'SETTLED' | 'CANCELLED';

/** The client's read of `config/app.moonshot`; mirrors functions/src/moonshot/config.ts, fail-closed. */
export interface MoonshotClientConfig {
  enabled: boolean;
  unlockRound: number;
  tokensPerTeam: number;
  predictionTypesEnabled: PredictionType[];
  pointsStakeLevels: number[];
  cashStakeLevels: number[];
  tutorialEnabled: boolean;
  /** the race-day card may poll the live timing feed (off until the data arrangement covers it, see ADR-001) */
  liveTiming: boolean;
  /** the pricing cap, for the EXACT FINISH caption; the server prices, this only labels */
  maxMultiplier: number;
  /** F-182: the most one POINTS Moonshot can win (the server refuses a stake whose reward passes it); the sheet greys those stakes */
  maxSingleRewardPoints: number;
  copy: Record<string, string>;
}

const TYPES: PredictionType[] = ['WIN', 'PODIUM', 'TOP_5', 'EXACT_FINISH'];

export function parseMoonshotConfig(raw: unknown): MoonshotClientConfig {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const num = (k: string, d: number) => (typeof r[k] === 'number' && Number.isFinite(r[k] as number) ? (r[k] as number) : d);
  const bool = (k: string, d: boolean) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : d);
  const nums = (k: string, d: number[]) => (Array.isArray(r[k]) && (r[k] as unknown[]).every((x) => typeof x === 'number') ? (r[k] as number[]) : d);
  const types: PredictionType[] = Array.isArray(r.predictionTypesEnabled) ? (r.predictionTypesEnabled as unknown[]).filter((t): t is PredictionType => TYPES.includes(t as PredictionType)) : ['WIN', 'PODIUM', 'TOP_5'];
  const copy = r.copy && typeof r.copy === 'object' ? Object.fromEntries(Object.entries(r.copy as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : {};
  return {
    enabled: bool('enabled', false),
    unlockRound: num('unlockRound', 13),
    tokensPerTeam: num('tokensPerTeam', 3),
    predictionTypesEnabled: types,
    pointsStakeLevels: nums('pointsStakeLevels', [50, 100, 200]),
    cashStakeLevels: nums('cashStakeLevels', [50, 100, 200]),
    tutorialEnabled: bool('tutorialEnabled', true),
    liveTiming: bool('liveTiming', false),
    maxMultiplier: (() => { const pr = r.pricing as Record<string, unknown> | undefined; return pr && typeof pr.maxMultiplier === 'number' && pr.maxMultiplier > 0 ? pr.maxMultiplier : 8; })(),
    maxSingleRewardPoints: num('maxSingleRewardPoints', 1000),   // functions/src/moonshot/config.ts DEFAULT_CONFIG
    copy,
  };
}

export type Availability = 'off' | 'locked' | 'open';

/** Nothing renders when the feature is off; before the unlock round only the teaser row shows. */
export function moonshotAvailability(cfg: MoonshotClientConfig, round: number | null | undefined): Availability {
  if (!cfg.enabled) return 'off';
  if (round == null || round < cfg.unlockRound) return 'locked';
  return 'open';
}

/** One call, as `moonshots/{id}` reaches the client (dates as ms). */
export interface MoonshotCall {
  id: string;
  /** the team that made the call: a player may own two teams, and tokens are per team */
  teamId: string;
  raceId: string;
  roundNumber: number | null;
  driverId: string;
  predictionType: PredictionType;
  predictionTarget: number | null;
  stakeCurrency: StakeCurrency;
  stakeAmount: number;
  modelProbability: number;
  rewardBand: string;
  multiplier: number;
  potentialReward: number;
  ownsDriver: boolean;
  status: MoonshotStatus;
  lockAtMs: number | null;
  result: 'HIT' | 'MISSED' | 'VOID' | null;
  officialDriverFinish: number | null;
  adjustmentAmount: number | null;
}

/** What the server prices for one driver, per prediction type, before a stake is chosen. */
export interface MenuPrediction { type: PredictionType; probability: number; band: string; multiplier: number }

/** F-219: what a POINTS call pays extra for being behind the league leader; the server works it out and freezes it with the quote. */
export interface Chaser { boost: number; behind: number }

export function toChaser(v: unknown): Chaser | null {
  const c = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  return c && typeof c.boost === 'number' && Number.isFinite(c.boost) && c.boost > 1 && typeof c.behind === 'number' && Number.isFinite(c.behind) ? { boost: c.boost, behind: c.behind } : null;
}

/** The multiplier a call will be quoted at, for the choice before the quote: the menu's own, times the boost for POINTS (as functions/src/moonshot/chaser.ts). */
export const chasedMultiplier = (base: number, currency: StakeCurrency, chaser: Chaser | null | undefined): number =>
  currency === 'POINTS' && chaser ? Math.round(base * chaser.boost * 100) / 100 : base;

export interface MoonshotQuote {
  quoteId: string;
  modelProbability: number;
  rewardBand: string;
  multiplier: number;
  stakeAmount: number;
  potentialReward: number;
  /** F-219: absent from a server that predates it */
  chaser?: Chaser | null;
  expiresAt: number;
  ownsDriver: boolean;
  carriedFrom: string | null;
  tokensLeft: number;
  model: { expectedFinish: number; likelyLo: number; likelyHi: number; predicted: number };
}

// ── copy ────────────────────────────────────────────────────────────────────
// The design's words only. `config/app.moonshot.copy` overrides any key; these are the defaults.

export const MOONSHOT_COPY = {
  lockedTitle: 'THE UNDERCUT UNLOCKS AT MIDSEASON',
  lockedBody: 'From round {round}: call one driver’s result, risk points or cash, and a hit earns a multiplier.',
  tabTitle: 'THE UNDERCUT',
  callName: 'UNDERCUT',
  callTitle: 'CALL AN UNDERCUT',
  tokensLeft: 'YOU HAVE {n} UNDERCUT{s}',
  tokensNone: 'NO UNDERCUTS LEFT THIS SEASON',
  counter: 'UNDERCUTS {left}/{total}',
  counterInPlay: 'ONE IN PLAY · COUNTS WHEN SELECTIONS LOCK',
  counterUsed: 'ONE USED THIS WEEKEND',
  alreadyCalled: 'YOUR UNDERCUT THIS RACE',
  currencyTitle: 'WHAT ARE YOU RISKING?',
  currencyPoints: 'CHAMPIONSHIP POINTS',
  currencyPointsSub: 'Move up the standings.',
  currencyCash: 'CASH',
  currencyCashSub: 'Build a stronger roster.',
  predictionTitle: 'PICK YOUR CHALLENGE',
  predictionSub: 'Harder predictions earn bigger rewards.',
  stakeTitle: 'CHOOSE YOUR RISK',
  stakeCautious: 'CAUTIOUS',
  stakeBold: 'BOLD',
  stakeAllIn: 'ALL-IN',
  maxReward: 'MAX REWARD {n} PTS PER UNDERCUT',
  noStakeFits: 'NO STAKE FITS · AN UNDERCUT CAN WIN AT MOST {n} PTS',
  confirmTitle: 'CONFIRM UNDERCUT',
  confirmLockNote: 'This Undercut locks when race selections lock.',
  confirmButton: 'CONFIRM UNDERCUT',
  callButton: 'CALL IT',
  cancelButton: 'CANCEL',
  doubleDownTitle: 'DOUBLE DOWN',
  doubleDownBody: '{driver} is already on your roster. Think the result is coming? A poor race already hurts your score.',
  modelChance: 'MODEL CHANCE',
  whyMultiplier: 'WHY THIS MULTIPLIER?',
  carriedFrom: 'MODEL CARRIED FROM {race}',
  hit: 'HIT',
  miss: 'MISS',
  atRisk: 'AT RISK',
  reward: 'REWARD',
  locksAt: 'LOCKS WITH SELECTIONS',
  chaserTitle: 'CHASING THE LEADER',
  chaserBody: 'You are {behind} points behind, so a points hit pays {boost}. A miss costs no more than usual.',
  lockedCall: 'LOCKED · NO CHANGES THIS WEEKEND',
  change: 'CHANGE',
  cancelCall: 'CANCEL UNDERCUT',
  cancelled: 'UNDERCUT CANCELLED · TOKEN RETURNED',
  yourMoonshot: 'YOUR UNDERCUT',
  stateIn: 'IN',
  stateOut: 'OUT',
  stateClose: 'ONE POSITION AWAY',
  statePending: 'PENDING',
  resultHit: 'UNDERCUT HIT',
  resultMissed: 'UNDERCUT MISSED',
  resultVoid: 'UNDERCUT VOID · TOKEN RETURNED',
  tutorial1Title: 'THE UNDERCUT IS HERE',
  tutorial1Body: 'Tap any driver to call your shot.',
  tutorial2Title: 'PICK YOUR CHALLENGE',
  tutorial2Body: 'Harder predictions earn bigger rewards.',
  tutorial3Title: 'CHOOSE YOUR RISK',
  tutorial3Body: 'Risk Championship Points to climb the standings or Cash to strengthen your roster.',
  tutorial4Title: 'YOU GET {n}.',
  tutorial4Body: 'Choose wisely.',
  tutorialStart: 'START UNDERCUTTING',
  notAvailable: 'The Undercut is not available.',
  noModel: 'No model is published for this race yet.',
  noModelDriver: 'No model for this driver this race.',
  changeHint: 'To change it, cancel and call again; the token comes back.',
  tapToView: 'TAP TO VIEW',
  called: 'UNDERCUT CALLED',
  done: 'DONE',
  back: 'BACK',
  quoteChanged: 'THE TERMS CHANGED · CHECK THEM AND CONFIRM AGAIN',
  stateLocked: 'LOCKED',
  stateLive: 'LIVE',
  stateHit: 'HIT',
  stateMissed: 'MISSED',
  stateVoid: 'VOID',
  stateCancelled: 'CANCELLED',
  genericError: 'Something went wrong. Try again.',
  serverDown: 'The server is not answering right now. Try again in a moment.',
  signInAgain: 'Sign in again to make an Undercut.',
} as const;

export type CopyKey = keyof typeof MOONSHOT_COPY;

/** The words the design rules out of anything a player reads (SPEC §21, §34). */
export const FORBIDDEN_TERMS = ['bet', 'bets', 'betting', 'wager', 'wagers', 'wagering', 'odds', 'moneyline', 'parlay', 'parlays', 'sportsbook', 'gambling', 'gamble', 'bookmaker', 'bookmakers', 'bookie', 'payout', 'payouts', 'house'];

/** Does a string use any forbidden word (whole words, any case)? */
export function usesForbiddenTerm(text: string): string | null {
  const words = text.toLowerCase().split(/[^a-z]+/);
  return FORBIDDEN_TERMS.find((t) => words.includes(t)) ?? null;
}

/** A copy string with its placeholders filled; a server override wins when present — unless it uses a forbidden word, then the default stands. */
export function copyText(cfg: Pick<MoonshotClientConfig, 'copy'> | null | undefined, key: CopyKey, vars: Record<string, string | number> = {}): string {
  const override = cfg?.copy?.[key];
  const base = override && !usesForbiddenTerm(override) ? override : MOONSHOT_COPY[key];
  return base.replace(/\{(\w+)\}/g, (_, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

/** A call's status as the player reads it. */
export function statusLabel(status: MoonshotStatus, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  switch (status) {
    case 'CONFIRMED': return copyText(cfg, 'tapToView');
    case 'LOCKED': return copyText(cfg, 'stateLocked');
    case 'LIVE': return copyText(cfg, 'stateLive');
    case 'HIT': return copyText(cfg, 'stateHit');
    case 'MISSED': return copyText(cfg, 'stateMissed');
    case 'VOID': case 'SETTLED': return copyText(cfg, 'stateVoid');
    case 'CANCELLED': return copyText(cfg, 'stateCancelled');
    default: return String(status);
  }
}

// ── the wire ────────────────────────────────────────────────────────────────

const toMs = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (v && typeof (v as { toMillis?: unknown }).toMillis === 'function') return (v as { toMillis: () => number }).toMillis();
  if (v && typeof (v as { _seconds?: unknown })._seconds === 'number') return (v as { _seconds: number })._seconds * 1000;   // a Timestamp through onCall's JSON
  return null;
};

/** A `moonshots` document (from Firestore or through a callable) as the UI reads it; missing numbers read as 0, missing dates as null. */
export function toCall(id: string, d: Record<string, unknown>): MoonshotCall {
  const num = (v: unknown, fallback = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
  return {
    id,
    teamId: String(d.teamId ?? ''),
    raceId: String(d.raceId ?? ''),
    roundNumber: typeof d.roundNumber === 'number' ? d.roundNumber : null,
    driverId: String(d.driverId ?? ''),
    predictionType: d.predictionType as PredictionType,
    predictionTarget: typeof d.predictionTarget === 'number' ? d.predictionTarget : null,
    stakeCurrency: d.stakeCurrency === 'CASH' ? 'CASH' : 'POINTS',
    stakeAmount: num(d.stakeAmount),
    modelProbability: num(d.modelProbability),
    rewardBand: String(d.rewardBand ?? ''),
    multiplier: num(d.multiplier),
    potentialReward: num(d.potentialReward),
    ownsDriver: d.ownsDriver === true,
    status: (d.status as MoonshotStatus) ?? 'CONFIRMED',
    lockAtMs: toMs(d.lockAtMs ?? d.lockAt),
    result: d.result === 'HIT' || d.result === 'MISSED' || d.result === 'VOID' ? d.result : null,
    officialDriverFinish: typeof d.officialDriverFinish === 'number' ? d.officialDriverFinish : null,
    adjustmentAmount: typeof d.adjustmentAmount === 'number' ? d.adjustmentAmount : null,
  };
}

/** A label the server sends (band, carried-from race) is shown only if it keeps the vocabulary; otherwise a neutral word. */
export const safeLabel = (s: unknown, fallback = ''): string => (typeof s === 'string' && !usesForbiddenTerm(s) ? s : fallback);

/** The server's refusals are written as sentences for the player; transport trouble gets a plain one. */
export function callableMessage(e: unknown, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  const err = e as { code?: string; message?: string } | undefined;
  const code = (err?.code ?? '').replace(/^functions\//, '');
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'internal') return copyText(cfg, 'serverDown');
  if (code === 'unauthenticated') return copyText(cfg, 'signInAgain');
  return err?.message && err.message !== 'INTERNAL' && err.message !== 'internal' ? err.message : copyText(cfg, 'genericError');
}

// ── formatting ──────────────────────────────────────────────────────────────

export const predictionLabel = (type: PredictionType, target?: number | null): string =>
  type === 'WIN' ? 'WIN' : type === 'PODIUM' ? 'PODIUM' : type === 'TOP_5' ? 'TOP 5' : target ? `FINISH P${target}` : 'EXACT FINISH';

/** "Hadjar finishes on the podium" — the sentence under a prediction choice. */
export const predictionSentence = (type: PredictionType, driver: string, target?: number | null): string =>
  type === 'WIN' ? `${driver} wins the race` : type === 'PODIUM' ? `${driver} finishes on the podium` : type === 'TOP_5' ? `${driver} finishes in the top five` : `${driver} finishes exactly P${target ?? '?'}`;

export const chancePct = (p: number): string => `${Math.round(p * 100)}%`;
export const multiplierLabel = (m: number): string => `${Number.isInteger(m) ? m : m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`;

/** The 5× risk tier was called MOONSHOT before the feature was renamed The Undercut (F-190); calls stored before then still carry that label. */
export const bandLabel = (band: string): string => (band === 'MOONSHOT' ? 'FULL SEND' : band);
export const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString()}`;

/** The three stake levels with the design's labels; a fourth level or more is unlabelled. */
export function stakeOptions(levels: number[], cfg?: Pick<MoonshotClientConfig, 'copy'> | null): Array<{ amount: number; label: string }> {
  const labels: CopyKey[] = ['stakeCautious', 'stakeBold', 'stakeAllIn'];
  return levels.map((amount, i) => ({ amount, label: i < labels.length && levels.length <= 3 ? copyText(cfg, labels[i]) : '' }));
}

/**
 * F-182: which stakes the server would accept for this prediction. A POINTS stake whose reward
 * (Math.round(stake × multiplier), the server's own rounding in eligibility.ts) passes
 * `maxSingleRewardPoints` is refused there, so the sheet shows it greyed instead of letting the
 * player find out after tapping. CASH has no such cap; an unknown multiplier (EXACT FINISH is
 * priced by the quote) disables nothing — the server still decides.
 */
export function stakeLimits<T extends { amount: number }>(stakes: T[], currency: StakeCurrency, multiplier: number | null | undefined, cap: number): { stakes: Array<T & { disabled: boolean }>; anyDisabled: boolean; noneFit: boolean } {
  const capped = currency === 'POINTS' && typeof multiplier === 'number' && Number.isFinite(multiplier) && Number.isFinite(cap);
  const out = stakes.map((s) => ({ ...s, disabled: capped && Math.round(s.amount * (multiplier as number)) > cap }));
  const anyDisabled = out.some((s) => s.disabled);
  return { stakes: out, anyDisabled, noneFit: out.length > 0 && out.every((s) => s.disabled) };
}

/** "HIT +500 · MISS −100", always from the server's numbers. */
export const outcomeLine = (stake: number, potentialReward: number, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string =>
  `${copyText(cfg, 'hit')} ${signed(potentialReward)} · ${copyText(cfg, 'miss')} ${signed(-stake)}`;

export const currencyWord = (c: StakeCurrency): string => (c === 'POINTS' ? 'POINTS' : 'CASH');

/** Did a re-fetched quote keep the terms the player was looking at? If not, they confirm the new ones. */
export const sameTerms = (a: Pick<MoonshotQuote, 'multiplier' | 'potentialReward' | 'rewardBand'>, b: Pick<MoonshotQuote, 'multiplier' | 'potentialReward' | 'rewardBand'>): boolean =>
  a.multiplier === b.multiplier && a.potentialReward === b.potentialReward && bandLabel(a.rewardBand) === bandLabel(b.rewardBand);

/** A quote may be confirmed only while the server says it is fresh. */
export const quoteFresh = (quote: { expiresAt: number } | null | undefined, nowMs: number): boolean => !!quote && quote.expiresAt > nowMs;

/** Before lock a call can be changed or cancelled; the server is the judge, this only hides the controls. */
export const callOpen = (call: MoonshotCall, nowMs: number): boolean => call.status === 'CONFIRMED' && (call.lockAtMs == null || call.lockAtMs > nowMs);

// ── the counter (F-126) ─────────────────────────────────────────────────────
// A token is spent when its call locks, not when it is confirmed: before lock the player can still
// cancel and the token comes straight back, so the call is in play, not used. CANCELLED and VOID
// returned theirs. The server counts a confirmed call as spent the moment it exists — that is what
// stops a second call going out on the same token — but the two never disagree on screen: while a
// call is open the sheets show the call itself, not the count.

/** Has this call used up its token? */
export const tokenSpent = (call: MoonshotCall, nowMs: number): boolean =>
  call.status !== 'CANCELLED' && call.status !== 'VOID' && !callOpen(call, nowMs);

/** Tokens still unspent this season, never below zero. */
export const tokensLeftOf = (total: number, calls: MoonshotCall[], nowMs: number): number =>
  Math.max(0, total - calls.filter((c) => tokenSpent(c, nowMs)).length);

/**
 * The Team screen's counter: "UNDERCUTS 2/3" and the note that says why it just moved. `current` is
 * this race's call, if any: open, it is in play and the count has not moved yet; locked and not yet
 * settled, the count moved this weekend and the note says so, so the player knows a shot went.
 */
export function counterLines(cfg: Pick<MoonshotClientConfig, 'copy'> | null | undefined, total: number, calls: MoonshotCall[], current: MoonshotCall | null, nowMs: number): { main: string; note: string | null } {
  const left = tokensLeftOf(total, calls, nowMs);
  const main = copyText(cfg, 'counter', { left, total });
  if (current && callOpen(current, nowMs)) return { main, note: copyText(cfg, 'counterInPlay') };
  if (current && current.result == null && tokenSpent(current, nowMs)) return { main, note: copyText(cfg, 'counterUsed') };
  if (left === 0) return { main, note: copyText(cfg, 'tokensNone') };
  return { main, note: null };
}

export type LiveState = 'IN' | 'OUT' | 'CLOSE' | 'PENDING';

/** Race-day state from the driver's current position (SPEC §17): IN when the prediction currently holds, CLOSE one place outside it. */
export function liveState(call: Pick<MoonshotCall, 'predictionType' | 'predictionTarget'>, position: number | null | undefined): LiveState {
  if (position == null || position < 1) return 'PENDING';
  const limit = call.predictionType === 'WIN' ? 1 : call.predictionType === 'PODIUM' ? 3 : call.predictionType === 'TOP_5' ? 5 : call.predictionTarget ?? 0;
  if (call.predictionType === 'EXACT_FINISH') return position === limit ? 'IN' : Math.abs(position - limit) === 1 ? 'CLOSE' : 'OUT';
  if (position <= limit) return 'IN';
  return position === limit + 1 ? 'CLOSE' : 'OUT';
}

/** "HADJAR — PODIUM · 200 POINTS AT RISK · 5× · HIT +1,000 · MISS −200" */
export function callSummary(call: MoonshotCall, driverName: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  return `${driverName.toUpperCase()} — ${predictionLabel(call.predictionType, call.predictionTarget)} · ${call.stakeAmount.toLocaleString()} ${currencyWord(call.stakeCurrency)} ${copyText(cfg, 'atRisk')} · ${multiplierLabel(call.multiplier)} · ${outcomeLine(call.stakeAmount, call.potentialReward, cfg)}`;
}

/** The settled line (SPEC §18): result, what was called, where the driver finished, the adjustment. */
export function settledLine(call: MoonshotCall, driverName: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  const head = call.result === 'HIT' ? copyText(cfg, 'resultHit') : call.result === 'VOID' ? copyText(cfg, 'resultVoid') : copyText(cfg, 'resultMissed');
  const finish = call.officialDriverFinish ? `Finished P${call.officialDriverFinish}` : 'Not classified';
  const adj = call.result === 'VOID' || call.adjustmentAmount == null ? '' : ` · ${currencyWord(call.stakeCurrency)} ${signed(call.adjustmentAmount)}`;
  return `${head} · ${driverName.toUpperCase()} — ${predictionLabel(call.predictionType, call.predictionTarget)} · ${finish}${adj}`;
}

// ── the weekend recap (F-127) ───────────────────────────────────────────────

/**
 * The team's Moonshot on a race as the recap shows it: one that has settled (HIT, MISSED or VOID).
 * A call still open or locked has nothing to recap yet, a cancelled one never counted, and the
 * other team's call is the other team's (tokens are per team).
 */
export function recapMoonshot(calls: MoonshotCall[], teamId: string | null | undefined, raceId: string | null | undefined): MoonshotCall | null {
  if (!teamId || !raceId) return null;
  return calls.find((c) => c.teamId === teamId && c.raceId === raceId && c.status !== 'CANCELLED' && c.result != null) ?? null;
}

export interface RecapMoonshotLines {
  outcome: 'HIT' | 'MISSED' | 'VOID';
  /** "MISSED" — the state word, server-overridable */
  state: string;
  /** "VERSTAPPEN — WIN" */
  call: string;
  /** "FINISHED P3" / "NOT CLASSIFIED" / the void line with the token returned */
  finish: string;
  /** "−200 POINTS" / "+1,000 CASH"; nothing for a void */
  amount: string | null;
  /** "ROSTER +283 · UNDERCUT −200 · WEEKEND +83" (points stakes); a cash stake cannot be added to points, so it is named as cash; nothing for a void */
  total: string | null;
  /** the whole card in one sentence, for a screen reader */
  spoken: string;
}

/** The colour an outcome reads in, as a theme key: a hit is good news, a void is neither, a miss is the game's red. */
export const outcomeTone = (result: 'HIT' | 'MISSED' | 'VOID' | null | undefined): 'positive' | 'muted' | 'primary' =>
  result === 'HIT' ? 'positive' : result === 'VOID' ? 'muted' : 'primary';

/** The recap card's words for a settled call, beside the roster's points for the race. */
export function recapMoonshotLines(call: MoonshotCall, rosterPoints: number, driverName: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): RecapMoonshotLines {
  const outcome: RecapMoonshotLines['outcome'] = call.result === 'HIT' ? 'HIT' : call.result === 'VOID' ? 'VOID' : 'MISSED';
  const state = copyText(cfg, outcome === 'HIT' ? 'stateHit' : outcome === 'VOID' ? 'stateVoid' : 'stateMissed');
  const what = `${driverName.toUpperCase()} — ${predictionLabel(call.predictionType, call.predictionTarget)}`;
  const finish = outcome === 'VOID' ? copyText(cfg, 'resultVoid') : call.officialDriverFinish ? `FINISHED P${call.officialDriverFinish}` : 'NOT CLASSIFIED';
  const adj = outcome === 'VOID' || call.adjustmentAmount == null ? null : call.adjustmentAmount;
  const amount = adj == null ? null : `${signed(adj)} ${currencyWord(call.stakeCurrency)}`;
  const total = adj == null ? null
    : call.stakeCurrency === 'POINTS' ? `ROSTER ${signed(rosterPoints)} · UNDERCUT ${signed(adj)} · WEEKEND ${signed(rosterPoints + adj)}`
    : `ROSTER ${signed(rosterPoints)} · UNDERCUT ${signed(adj)} CASH`;
  const spokenFinish = outcome === 'VOID' ? 'void, token returned' : call.officialDriverFinish ? `finished P${call.officialDriverFinish}` : 'not classified';
  const spoken = `Undercut ${state.toLowerCase()}: you called ${driverName} ${predictionLabel(call.predictionType, call.predictionTarget).toLowerCase()}, ${spokenFinish}${adj == null ? '' : `, ${adj >= 0 ? 'plus' : 'minus'} ${Math.abs(adj).toLocaleString()} ${call.stakeCurrency === 'POINTS' ? 'points' : 'of cash'}`}`;
  return { outcome, state, call: what, finish, amount, total, spoken };
}

/** The standings column: "+500" / "−100", or nothing when a member never made a call. */
export const moonshotColumn = (points: number | null | undefined): string | null =>
  typeof points === 'number' && points !== 0 ? signed(points) : null;

// ── the league, the race weekend ────────────────────────────────────────────

/** A league-mate's call as the board returns it (locked or settled; never open, never cancelled). */
export interface BoardCall extends MoonshotCall { userId: string; displayName: string | null; teamName: string | null }

/** One entry of `leagues/{id}/activity`: a settlement, as F-107 writes it. */
export interface ActivityEntry {
  id: string;
  type: 'MOONSHOT_HIT' | 'MOONSHOT_MISSED' | 'MOONSHOT_VOID' | string;
  userId: string;
  driverId: string;
  predictionType: PredictionType;
  predictionTarget: number | null;
  officialDriverFinish: number | null;
  stakeCurrency: StakeCurrency;
  stakeAmount: number;
  multiplier: number | null;
  modelProbability: number | null;
  adjustmentAmount: number;
  raceId: string;
  roundNumber: number | null;
  /** F-182: the race's name as the server wrote it at settlement (absent on older entries) */
  raceName?: string | null;
  createdAtMs: number | null;
  /** F-110: the driver whose result the call settled on — a substitute when the call followed the car */
  settledOnDriverId?: string | null;
}

/** "🛞 NATHAN CALLED HIS SHOT · HADJAR — PODIUM · 200 POINTS AT RISK · MODEL CHANCE 11% · REWARD 5× · Potential Gain +1,000" (SPEC §16, without the pronoun). */
export function declarationLine(call: MoonshotCall, driverName: string, who: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  return `${UNDERCUT_GLYPH} ${who.toUpperCase()} CALLED AN UNDERCUT · ${driverName.toUpperCase()} — ${predictionLabel(call.predictionType, call.predictionTarget)} · ${call.stakeAmount.toLocaleString()} ${currencyWord(call.stakeCurrency)} ${copyText(cfg, 'atRisk')} · ${copyText(cfg, 'modelChance')} ${chancePct(call.modelProbability)} · ${copyText(cfg, 'reward')} ${multiplierLabel(call.multiplier)} · ${copyText(cfg, 'hit')} ${signed(call.potentialReward)}`;
}

/**
 * F-142: the league feed's one-liners — the call's points and the team, nothing else. The owner
 * found the full declaration (stake, risk, model chance, reward) too much for a list, and it named
 * the player rather than the team. The full lines above stay for the sheets.
 *   board:   "🛞 UNDERCUT +1,000 POINTS · BOX BOX BOYS"   (what it pays if it hits)
 *   history: "🔥 UNDERCUT +1,000 POINTS · BOX BOX BOYS" / "💥 UNDERCUT −200 POINTS · …" / "↩ UNDERCUT VOID · …"
 */
export function boardShortLine(call: Pick<MoonshotCall, 'potentialReward' | 'stakeCurrency'>, team: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  return `${UNDERCUT_GLYPH} ${copyText(cfg, 'callName')} ${signed(call.potentialReward)} ${currencyWord(call.stakeCurrency)} · ${team.toUpperCase()}`;
}

export function activityShortLine(e: Pick<ActivityEntry, 'type' | 'adjustmentAmount' | 'stakeCurrency'>, team: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  const title = copyText(cfg, 'callName');
  if (e.type === 'MOONSHOT_VOID') return `↩ ${title} VOID · ${team.toUpperCase()}`;
  const glyph = e.type === 'MOONSHOT_HIT' ? '🔥' : e.type === 'MOONSHOT_MISSED' ? '💥' : UNDERCUT_GLYPH;
  return `${glyph} ${title} ${signed(e.adjustmentAmount)} ${currencyWord(e.stakeCurrency)} · ${team.toUpperCase()}`;
}

/** "🔥 UNDERCUT HIT · Nathan called Hadjar Podium. Hadjar finished P3. +1,000 Points" (SPEC §29). An entry of a kind this build does not know reads as a plain Undercut line. */
export function activityLine(e: ActivityEntry, driverName: string, who: string, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  const known = e.type === 'MOONSHOT_HIT' || e.type === 'MOONSHOT_MISSED' || e.type === 'MOONSHOT_VOID';
  const glyph = e.type === 'MOONSHOT_HIT' ? '🔥' : e.type === 'MOONSHOT_MISSED' ? '💥' : known ? '↩' : UNDERCUT_GLYPH;
  const head = e.type === 'MOONSHOT_HIT' ? copyText(cfg, 'resultHit') : e.type === 'MOONSHOT_MISSED' ? copyText(cfg, 'resultMissed') : known ? copyText(cfg, 'resultVoid') : copyText(cfg, 'callName');
  const what = predictionLabel(e.predictionType, e.predictionTarget);
  const finish = e.officialDriverFinish ? `${driverName} finished P${e.officialDriverFinish}.` : `${driverName} was not classified.`;
  const amount = e.type === 'MOONSHOT_VOID' ? '' : ` ${signed(e.adjustmentAmount)} ${e.stakeCurrency === 'POINTS' ? 'Points' : 'Cash'}`;
  return `${glyph} ${head} · ${who} called ${driverName} ${what.charAt(0)}${what.slice(1).toLowerCase()}. ${finish}${amount}`;
}

/**
 * The race weekend as the Team screen sees it: the live card shows from the race start until three
 * hours after (six when the server still says `in_progress` — a race left in that state must not
 * keep every client polling forever).
 */
export type RaceWindow = 'before' | 'live' | 'after';
const LIVE_MS = 3 * 60 * 60 * 1000, LIVE_MAX_MS = 6 * 60 * 60 * 1000, EARLY_MS = 30 * 60 * 1000;
export function raceWindow(race: { status?: string; schedule?: { race?: Date | string | number | null } } | null | undefined, nowMs: number): RaceWindow {
  if (!race) return 'before';
  if (race.status === 'completed' || race.status === 'cancelled') return 'after';
  const start = race.schedule?.race ? new Date(race.schedule.race as string | number | Date).getTime() : NaN;
  const inProgress = race.status === 'in_progress';
  if (!Number.isFinite(start)) return inProgress ? 'live' : 'before';
  // `in_progress` is set at Friday's lock, so the status alone never opens the window: half an hour before the start does
  if (nowMs < start - EARLY_MS) return 'before';
  if (nowMs < start) return 'live';
  const since = nowMs - start;
  return since <= LIVE_MS || (inProgress && since <= LIVE_MAX_MS) ? 'live' : 'after';
}

/** The latest position per car from a position feed (OpenF1 `position` rows are a time series). */
export function latestPositions(rows: Array<{ driver_number: number; position: number; date: string }>): Map<number, number> {
  const out = new Map<number, { at: number; position: number }>();
  for (const r of rows) {
    const at = new Date(r.date).getTime();
    if (!Number.isFinite(at)) continue;   // a row without a usable time cannot be "latest"
    const prev = out.get(r.driver_number);
    if (!prev || at >= prev.at) out.set(r.driver_number, { at, position: r.position });
  }
  return new Map([...out].map(([n, v]) => [n, v.position]));
}

/** The race session that belongs to a race: the one whose start falls on the race's calendar day (UTC). */
export function sessionForRace<T extends { date_start: string; session_name?: string }>(sessions: T[], raceStart: Date | string | number | null | undefined): T | null {
  if (!raceStart) return null;
  const day = new Date(raceStart as string | number | Date).toISOString().slice(0, 10);
  const utcDay = (iso: string) => { const t = new Date(iso).getTime(); return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : iso.slice(0, 10); };   // the feed's offset is honoured
  const same = sessions.filter((s) => utcDay(s.date_start) === day && (!s.session_name || /race/i.test(s.session_name)) && !/sprint/i.test(s.session_name ?? ''));
  return same[0] ?? null;
}

/** The chip on the live card. */
export function liveChip(state: LiveState, cfg?: Pick<MoonshotClientConfig, 'copy'> | null): string {
  return state === 'IN' ? copyText(cfg, 'stateIn') : state === 'OUT' ? copyText(cfg, 'stateOut') : state === 'CLOSE' ? copyText(cfg, 'stateClose') : copyText(cfg, 'statePending');
}

/** `races/{raceId}/live/positions`, as F-111's sweep writes it and the race-day card reads it. */
/** F-129: the server's running score for the race session, per driver and per constructor; null until the sweep has written one. */
export interface LiveRunning { drivers: Record<string, number>; constructors: Record<string, number> }
export interface LivePositionsDoc { raceId: string; sessionKey: number | null; byDriver: Record<string, number>; atMs: number | null; running: LiveRunning | null }

/** an id → finite number map from a stored field, or an empty one */
function numberMapOf(v: unknown, min = -Infinity): Record<string, number> {
  if (!v || typeof v !== 'object') return {};
  return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] >= min));
}

export function toLiveDoc(d: Record<string, unknown> | undefined): LivePositionsDoc | null {
  if (!d) return null;
  const by = numberMapOf(d.byDriver, 1);
  const at = d.at && typeof (d.at as { toMillis?: unknown }).toMillis === 'function' ? (d.at as { toMillis: () => number }).toMillis() : null;
  const r = d.running && typeof d.running === 'object' ? (d.running as Record<string, unknown>) : null;
  // a running score can be negative (places lost), so no floor; a document from before F-129 has none
  const running = r ? { drivers: numberMapOf(r.drivers), constructors: numberMapOf(r.constructors) } : null;
  return { raceId: String(d.raceId ?? ''), sessionKey: typeof d.sessionKey === 'number' ? d.sessionKey : null, byDriver: by, atMs: at, running };
}

/** The menu as the UI reads it: every list an array, every balance a number, so a partial answer cannot throw inside a render. */
export function toMenu(d: Record<string, unknown>): {
  availability: Availability; unlockRound: number; tokensPerTeam: number; tokensLeft: number; lockAtMs: number | null; round: number | null;
  current: MoonshotCall | null; ownsDriver: boolean; modelAvailable: boolean; driverInModel: boolean; carriedFrom: string | null;
  predictions: MenuPrediction[]; exactFinishEnabled: boolean; positionsCount: number | null; maxMultiplier: number;
  stakes: Record<StakeCurrency, number[]>; balances: Record<StakeCurrency, number>;
  model: { expectedFinish: number; likelyLo: number; likelyHi: number; predicted: number } | null; copy: Record<string, string>; tutorialEnabled: boolean; chaser: Chaser | null;
} {
  const num = (v: unknown, f = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : f);
  const nums = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []);
  const avail = d.availability === 'open' || d.availability === 'locked' ? d.availability : 'off';
  const preds = Array.isArray(d.predictions) ? (d.predictions as Array<Record<string, unknown>>).filter((p) => p && TYPES.includes(p.type as PredictionType)).map((p) => ({ type: p.type as PredictionType, probability: num(p.probability), band: safeLabel(p.band, 'REWARD'), multiplier: num(p.multiplier) })) : [];
  const stakes = (d.stakes ?? {}) as Record<string, unknown>; const balances = (d.balances ?? {}) as Record<string, unknown>;
  const model = d.model && typeof d.model === 'object' ? (d.model as Record<string, unknown>) : null;
  const cur = d.current && typeof d.current === 'object' ? (d.current as Record<string, unknown> & { id?: unknown }) : null;
  return {
    availability: avail, unlockRound: num(d.unlockRound, 13), tokensPerTeam: num(d.tokensPerTeam, 3), tokensLeft: num(d.tokensLeft), lockAtMs: typeof d.lockAtMs === 'number' ? d.lockAtMs : null, round: typeof d.round === 'number' ? d.round : null,
    current: cur && typeof cur.id === 'string' ? toCall(cur.id, cur) : null, ownsDriver: d.ownsDriver === true, modelAvailable: d.modelAvailable === true, driverInModel: d.driverInModel === true,
    carriedFrom: typeof d.carriedFrom === 'string' && !usesForbiddenTerm(d.carriedFrom) ? d.carriedFrom : null,
    predictions: preds, exactFinishEnabled: d.exactFinishEnabled === true, positionsCount: typeof d.positionsCount === 'number' ? d.positionsCount : null, maxMultiplier: num(d.maxMultiplier, 8),
    stakes: { POINTS: nums(stakes.POINTS), CASH: nums(stakes.CASH) }, balances: { POINTS: num(balances.POINTS), CASH: num(balances.CASH) },
    model: model ? { expectedFinish: num(model.expectedFinish), likelyLo: num(model.likelyLo, 1), likelyHi: num(model.likelyHi, 22), predicted: num(model.predicted) } : null,
    copy: d.copy && typeof d.copy === 'object' ? Object.fromEntries(Object.entries(d.copy as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : {}, tutorialEnabled: d.tutorialEnabled !== false, chaser: toChaser(d.chaser),
  };
}
