/**
 * Moonshot in the portal (F-109) — the pure parts, mirrored from the app's
 * src/simple/grid/moonshot.ts the way data/team.ts mirrors the app's rules (the portal is its own
 * package and imports nothing from the app). Every number shown comes from the server: the menu
 * prices the predictions, the quote prices the stake, the model document carries the distribution.
 */

/** The Undercut's glyph, the tyre (Emoji 14). Render it through <UndercutGlyph /> so Windows 10 gets the Noto Color Emoji face. */
export const UNDERCUT_GLYPH = '🛞';

export type PredictionType = 'WIN' | 'PODIUM' | 'TOP_5' | 'EXACT_FINISH';
export type StakeCurrency = 'POINTS' | 'CASH';
export type MoonshotStatus = 'CONFIRMED' | 'LOCKED' | 'LIVE' | 'HIT' | 'MISSED' | 'VOID' | 'SETTLED' | 'CANCELLED';

export interface MoonshotCall {
  id: string;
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

export interface BoardCall extends MoonshotCall { userId: string; displayName: string | null; teamName: string | null }

export interface MenuPrediction { type: PredictionType; probability: number; band: string; multiplier: number }

/** F-219: worked out by the server (functions/src/moonshot/chaser.ts) and frozen with the quote. */
export interface Chaser { boost: number; behind: number }

/** What a call will be quoted at: the menu's own multiplier, times the boost for points. */
export const chasedMultiplier = (base: number, currency: StakeCurrency, chaser: Chaser | null | undefined): number =>
  currency === 'POINTS' && chaser ? Math.round(base * chaser.boost * 100) / 100 : base;

export interface MoonshotMenu {
  availability: 'off' | 'locked' | 'open';
  unlockRound: number;
  tokensPerTeam: number;
  tokensLeft: number;
  lockAtMs: number | null;
  round: number | null;
  current: MoonshotCall | null;
  ownsDriver: boolean;
  modelAvailable: boolean;
  driverInModel: boolean;
  carriedFrom: string | null;
  predictions: MenuPrediction[];
  exactFinishEnabled: boolean;
  positionsCount: number | null;
  maxMultiplier: number;
  stakes: Record<StakeCurrency, number[]>;
  balances: Record<StakeCurrency, number>;
  model: { expectedFinish: number; likelyLo: number; likelyHi: number; predicted: number } | null;
  copy: Record<string, string>;
  /** F-219: what a points call pays extra for being behind the league leader; null or absent when it does not */
  chaser?: Chaser | null;
}

export interface MoonshotQuote {
  quoteId: string;
  modelProbability: number;
  rewardBand: string;
  multiplier: number;
  stakeAmount: number;
  potentialReward: number;
  expiresAt: number;
  ownsDriver: boolean;
  carriedFrom: string | null;
  tokensLeft: number;
  chaser?: Chaser | null;
}

/** `moonshotModels/{raceId}`: every driver's finishing-position distribution (index 0 = P1). */
export interface MoonshotModelDoc {
  raceId: string;
  round: number;
  source: string;
  modelVersion: string;
  positionsCount: number;
  drivers: Record<string, { predicted: number; sigma: number; positions: number[] }>;
}

/** The words the design keeps out of anything a player reads (SPEC §21, §34). */
export const FORBIDDEN_TERMS = ['bet', 'bets', 'betting', 'wager', 'wagers', 'wagering', 'odds', 'moneyline', 'parlay', 'parlays', 'sportsbook', 'gambling', 'gamble', 'bookmaker', 'bookmakers', 'bookie', 'payout', 'payouts', 'house'];

export function usesForbiddenTerm(text: string): string | null {
  const words = text.toLowerCase().split(/[^a-z]+/);
  return FORBIDDEN_TERMS.find((t) => words.includes(t)) ?? null;
}

// ── formatting (the portal writes in sentence case where the app shouts) ────

export const predictionLabel = (type: PredictionType, target?: number | null): string =>
  type === 'WIN' ? 'Win' : type === 'PODIUM' ? 'Podium' : type === 'TOP_5' ? 'Top 5' : target ? `Finish P${target}` : 'Exact finish';

export const predictionSentence = (type: PredictionType, driver: string, target?: number | null): string =>
  type === 'WIN' ? `${driver} wins the race` : type === 'PODIUM' ? `${driver} finishes on the podium` : type === 'TOP_5' ? `${driver} finishes in the top five` : `${driver} finishes exactly P${target ?? '?'}`;

export const chancePct = (p: number): string => `${Math.round(p * 100)}%`;
export const multiplierLabel = (m: number): string => `${Number.isInteger(m) ? m : m.toFixed(2).replace(/0+$/, '').replace(/\.$/, '')}×`;

/** The 5× risk tier was called MOONSHOT before the feature was renamed The Undercut (F-190); calls stored before then still carry that label. */
export const bandLabel = (band: string): string => (band === 'MOONSHOT' ? 'FULL SEND' : band);
export const signed = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toLocaleString()}`;
export const currencyWord = (c: StakeCurrency): string => (c === 'POINTS' ? 'points' : 'cash');

/** "Hit +500 · Miss −100", always from the server's numbers. */
export const outcomeLine = (stake: number, potentialReward: number): string => `Hit ${signed(potentialReward)} · Miss ${signed(-stake)}`;

/** The three stake levels with the design's labels; a fourth level or more is unlabelled. */
/**
 * F-182/F-189: which stakes the server would accept for this prediction. A POINTS stake whose
 * reward (Math.round(stake × multiplier), the server's rounding in eligibility.ts) passes
 * `maxSingleRewardPoints` is refused there, so it is shown greyed instead. CASH has no cap; an
 * unknown multiplier (EXACT FINISH is priced by the quote) disables nothing. Mirrors the app's
 * src/simple/grid/moonshot.ts stakeLimits.
 */
export function stakeLimits<T extends { amount: number }>(stakes: T[], currency: StakeCurrency, multiplier: number | null | undefined, cap: number): { stakes: Array<T & { disabled: boolean }>; anyDisabled: boolean; noneFit: boolean } {
  const capped = currency === 'POINTS' && typeof multiplier === 'number' && Number.isFinite(multiplier) && Number.isFinite(cap);
  const out = stakes.map((s) => ({ ...s, disabled: capped && Math.round(s.amount * (multiplier as number)) > cap }));
  return { stakes: out, anyDisabled: out.some((s) => s.disabled), noneFit: out.length > 0 && out.every((s) => s.disabled) };
}

export function stakeOptions(levels: number[]): Array<{ amount: number; label: string }> {
  const labels = ['Cautious', 'Bold', 'All-in'];
  return levels.map((amount, i) => ({ amount, label: levels.length <= 3 && i < labels.length ? labels[i] : '' }));
}

export const quoteFresh = (quote: { expiresAt: number } | null | undefined, nowMs: number): boolean => !!quote && quote.expiresAt > nowMs;
export const sameTerms = (a: Pick<MoonshotQuote, 'multiplier' | 'potentialReward' | 'rewardBand'>, b: Pick<MoonshotQuote, 'multiplier' | 'potentialReward' | 'rewardBand'>): boolean =>
  a.multiplier === b.multiplier && a.potentialReward === b.potentialReward && bandLabel(a.rewardBand) === bandLabel(b.rewardBand);

/** Before lock a call can be cancelled; the server is the judge, this only shows the control. */
export const callOpen = (call: MoonshotCall, nowMs: number): boolean => call.status === 'CONFIRMED' && (call.lockAtMs == null || call.lockAtMs > nowMs);

/** "Hadjar — Podium · 200 points at risk · 5× · Hit +1,000 · Miss −200" */
export const callSummary = (call: MoonshotCall, driverName: string): string =>
  `${driverName} — ${predictionLabel(call.predictionType, call.predictionTarget)} · ${call.stakeAmount.toLocaleString()} ${currencyWord(call.stakeCurrency)} at risk · ${multiplierLabel(call.multiplier)} · ${outcomeLine(call.stakeAmount, call.potentialReward)}`;

/** The settled line (SPEC §18). */
export function settledLine(call: MoonshotCall, driverName: string): string {
  const head = call.result === 'HIT' ? 'Undercut hit' : call.result === 'VOID' ? 'Undercut void · token returned' : 'Undercut missed';
  const finish = call.officialDriverFinish ? `finished P${call.officialDriverFinish}` : 'not classified';
  const adj = call.result === 'VOID' || call.adjustmentAmount == null ? '' : ` · ${signed(call.adjustmentAmount)} ${currencyWord(call.stakeCurrency)}`;
  return `${head} · ${driverName} — ${predictionLabel(call.predictionType, call.predictionTarget)} · ${finish}${adj}`;
}

/** "Turn One called Hadjar Podium · 200 pts · 5×" (SPEC §16, the rivals frame). */
export const declarationLine = (call: BoardCall, driverName: string): string =>
  `${call.teamName ?? call.displayName ?? 'A rival'} called ${driverName} ${predictionLabel(call.predictionType, call.predictionTarget)} · ${call.stakeAmount.toLocaleString()} ${call.stakeCurrency === 'POINTS' ? 'pts' : 'cash'} · ${multiplierLabel(call.multiplier)}`;

/** The distribution as chart bars: each position's share, scaled to the largest, with the predicted finish marked. */
export function distributionBars(d: { predicted: number; positions: number[] } | null | undefined): Array<{ position: number; share: number; height: number; predicted: boolean }> {
  if (!d || !Array.isArray(d.positions) || d.positions.length === 0) return [];
  const max = Math.max(...d.positions, 1e-9);
  const mark = Math.max(1, Math.min(d.positions.length, Math.round(d.predicted)));
  return d.positions.map((share, i) => ({ position: i + 1, share, height: Math.max(2, Math.round((share / max) * 100)), predicted: i + 1 === mark }));
}

/** How a prediction reads off the distribution, for the depth view: the positions it covers. */
export const coveredPositions = (type: PredictionType, target?: number | null): number[] =>
  type === 'WIN' ? [1] : type === 'PODIUM' ? [1, 2, 3] : type === 'TOP_5' ? [1, 2, 3, 4, 5] : target ? [target] : [];

/** Season Moonshot record lines for the Season page (SPEC §28/§30). */
export function statsLines(s: { used: number; hit: number; missed: number; voided: number; pointsRisked: number; pointsWon: number; cashRisked: number; cashWon: number; biggestHit: { adjustmentAmount: number; driverId: string; predictionType: string } | null } | null | undefined, driverName: (id: string) => string): Array<[string, string]> {
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  if (!s || n(s.used) === 0) return [];
  const used = n(s.used), hit = n(s.hit), missed = n(s.missed), voided = n(s.voided);
  const hitRate = used ? Math.round((hit / used) * 100) : 0;
  const out: Array<[string, string]> = [
    ['Undercuts used', String(used)],
    ['Hit · missed', `${hit} · ${missed}${voided ? ` · ${voided} void` : ''}`],
    ['Hit rate', `${hitRate}%`],
    ['Points risked · won', `${n(s.pointsRisked).toLocaleString()} · ${n(s.pointsWon).toLocaleString()}`],
  ];
  if (n(s.cashRisked)) out.push(['Cash risked · won', `$${n(s.cashRisked).toLocaleString()} · $${n(s.cashWon).toLocaleString()}`]);
  const b = s.biggestHit;
  if (b && typeof b.driverId === 'string' && typeof b.adjustmentAmount === 'number' && Number.isFinite(b.adjustmentAmount)) out.push(['Biggest hit', `${driverName(b.driverId)} ${predictionLabel(b.predictionType as PredictionType)} · ${signed(b.adjustmentAmount)}`]);
  return out;
}

/** A `moonshots` document (from Firestore or a callable) as the UI reads it. */
export function toCall(id: string, d: Record<string, unknown>): MoonshotCall {
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  const ms = (v: unknown): number | null => (typeof v === 'number' ? v : v && typeof (v as { toMillis?: unknown }).toMillis === 'function' ? (v as { toMillis: () => number }).toMillis() : v && typeof (v as { _seconds?: unknown })._seconds === 'number' ? (v as { _seconds: number })._seconds * 1000 : null);
  return {
    id, teamId: String(d.teamId ?? ''), raceId: String(d.raceId ?? ''), roundNumber: typeof d.roundNumber === 'number' ? d.roundNumber : null, driverId: String(d.driverId ?? ''),
    predictionType: d.predictionType as PredictionType, predictionTarget: typeof d.predictionTarget === 'number' ? d.predictionTarget : null,
    stakeCurrency: d.stakeCurrency === 'CASH' ? 'CASH' : 'POINTS', stakeAmount: num(d.stakeAmount), modelProbability: num(d.modelProbability), rewardBand: String(d.rewardBand ?? ''),
    multiplier: num(d.multiplier), potentialReward: num(d.potentialReward), ownsDriver: d.ownsDriver === true, status: (d.status as MoonshotStatus) ?? 'CONFIRMED',
    lockAtMs: ms(d.lockAtMs ?? d.lockAt), result: d.result === 'HIT' || d.result === 'MISSED' || d.result === 'VOID' ? d.result : null,
    officialDriverFinish: typeof d.officialDriverFinish === 'number' ? d.officialDriverFinish : null, adjustmentAmount: typeof d.adjustmentAmount === 'number' ? d.adjustmentAmount : null,
  };
}

/** The server's refusals are sentences for the player; transport trouble gets a plain one. */
export function moonshotErrorText(e: unknown): string {
  const err = e as { code?: string; message?: string } | undefined;
  const code = (err?.code ?? '').replace(/^functions\//, '');
  if (code === 'unavailable' || code === 'deadline-exceeded' || code === 'internal') return 'The server is not answering right now. Try again in a moment.';
  if (code === 'unauthenticated') return 'Sign in again to make an Undercut.';
  return err?.message && !/^internal$/i.test(err.message) ? err.message : 'Something went wrong. Try again.';
}

// ── race day (F-111) ────────────────────────────────────────────────────────

export type LiveState = 'IN' | 'OUT' | 'CLOSE' | 'PENDING';

/** Race-day state from the driver's current position (SPEC §17): IN when the prediction currently holds, CLOSE one place outside it. */
export function liveState(call: Pick<MoonshotCall, 'predictionType' | 'predictionTarget'>, position: number | null | undefined): LiveState {
  if (position == null || position < 1) return 'PENDING';
  const limit = call.predictionType === 'WIN' ? 1 : call.predictionType === 'PODIUM' ? 3 : call.predictionType === 'TOP_5' ? 5 : call.predictionTarget ?? 0;
  if (call.predictionType === 'EXACT_FINISH') return position === limit ? 'IN' : Math.abs(position - limit) === 1 ? 'CLOSE' : 'OUT';
  if (position <= limit) return 'IN';
  return position === limit + 1 ? 'CLOSE' : 'OUT';
}

export const liveChip = (s: LiveState): string => (s === 'IN' ? 'In' : s === 'OUT' ? 'Out' : s === 'CLOSE' ? 'One position away' : 'Pending');

/** `races/{raceId}/live/positions`, as the server sweep writes it. */
export interface LivePositionsDoc { raceId: string; sessionKey: number | null; byDriver: Record<string, number>; atMs: number | null }

export function toLiveDoc(d: Record<string, unknown> | undefined): LivePositionsDoc | null {
  if (!d) return null;
  const by = d.byDriver && typeof d.byDriver === 'object' ? Object.fromEntries(Object.entries(d.byDriver as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] >= 1)) : {};
  const at = d.at && typeof (d.at as { toMillis?: unknown }).toMillis === 'function' ? (d.at as { toMillis: () => number }).toMillis() : null;
  return { raceId: String(d.raceId ?? ''), sessionKey: typeof d.sessionKey === 'number' ? d.sessionKey : null, byDriver: by, atMs: at };
}
