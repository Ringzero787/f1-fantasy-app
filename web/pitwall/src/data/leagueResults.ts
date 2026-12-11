/**
 * The league's stored per-race results and Undercut settlements, as the portal's League tab reads
 * them (F-191). Ported from the app's src/simple/grid/raceLeaderboard.ts and the `ActivityEntry`
 * shape in src/simple/grid/moonshot.ts (the portal imports nothing from the app). Pure: the reads
 * live in lib/leagueTabApi.ts.
 *
 * Per-race results exist only from round 16/17 of 2026 (F-062 shipped mid-season), so a league's
 * list of rounds starts there: the earlier rounds are gaps, never zeros.
 */

export interface RaceResultEntry {
  userId: string;
  displayName?: string | null;
  teamName?: string | null;
  points: number;
  rank: number;
  /** F-107: race points, the weekend's settled Undercut points and their sum; rank and wins stay on `points` */
  racePoints?: number;
  moonshotPoints?: number;
  raceTotal?: number;
  /** F-120: what the roster fielded was worth at lock; absent on results written before it, null when unknown */
  rosterValue?: number | null;
}

/** `leagues/{id}/raceResults/{raceId}` (F-062). */
export interface LeagueRaceResultDoc {
  raceId: string;
  season?: string | null;
  round?: number | null;
  raceName?: string | null;
  entries: RaceResultEntry[];
  winners: string[];
  topPoints?: number | null;
  /** backfilled from partial data (race-day points only), not from snapshots taken at the time */
  estimated?: boolean;
}

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** A stored result as the app's getLeagueRaceResult reads it; entries that are not entries are dropped. */
export function toRaceResult(raceId: string, d: Record<string, unknown> | null | undefined): LeagueRaceResultDoc | null {
  if (!d || typeof d !== 'object') return null;
  const entries: RaceResultEntry[] = (Array.isArray(d.entries) ? d.entries : [])
    .filter((e: unknown): e is Record<string, unknown> => !!e && typeof e === 'object' && typeof (e as Record<string, unknown>).userId === 'string' && fin((e as Record<string, unknown>).points))
    .map((e) => ({
      userId: e.userId as string,
      displayName: strOrNull(e.displayName),
      teamName: strOrNull(e.teamName),
      points: e.points as number,
      rank: fin(e.rank) ? e.rank : 0,
      ...(fin(e.racePoints) ? { racePoints: e.racePoints } : {}),
      ...(fin(e.moonshotPoints) ? { moonshotPoints: e.moonshotPoints } : {}),
      ...(fin(e.raceTotal) ? { raceTotal: e.raceTotal } : {}),
      ...(e.rosterValue === null || fin(e.rosterValue) ? { rosterValue: e.rosterValue as number | null } : {}),
    }));
  return {
    raceId,
    season: d.season == null ? null : String(d.season),
    round: fin(d.round) ? d.round : null,
    raceName: strOrNull(d.raceName),
    entries,
    winners: (Array.isArray(d.winners) ? d.winners : []).filter((w): w is string => typeof w === 'string'),
    topPoints: fin(d.topPoints) ? d.topPoints : null,
    estimated: d.estimated === true,
  };
}

/** Drop the series' own words from a race name so the label stays short and generic (app parity). */
export function shortRaceName(name: string): string {
  return name.replace(/\s*grand\s+prix\s*$/i, '').trim() || name;
}

/** "RD 19 · SINGAPORE", "RD 19" without a name, the id without either. */
export function raceLabel(r: Pick<LeagueRaceResultDoc, 'raceId' | 'round' | 'raceName'>): string {
  const name = r.raceName ? shortRaceName(r.raceName).toUpperCase() : null;
  if (r.round != null) return name ? `RD ${r.round} · ${name}` : `RD ${r.round}`;
  return name ?? r.raceId.toUpperCase();
}

const seasonCmp = (a: string, b: string): number => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
};

/**
 * The rounds a league can be shown, newest first. With `resultIds` (the league document's
 * `raceResultIds`, which the season rollover empties) only those; without the field, the newest
 * season among the stored results, so last season's rounds do not sit under this one. A result
 * with no entries is not a round anyone can be shown.
 */
export function seasonResults(all: LeagueRaceResultDoc[], resultIds: string[] | null): LeagueRaceResultDoc[] {
  const have = resultIds ? new Set(resultIds) : null;
  let list = all.filter((r) => r.entries.length > 0 && (!have || have.has(r.raceId)));
  if (!have) {
    const newest = list.reduce<string | null>((m, r) => (r.season && (!m || seasonCmp(r.season, m) > 0) ? r.season : m), null);
    if (newest) list = list.filter((r) => !r.season || r.season === newest);
  }
  return list.sort((a, b) => (b.round ?? -1) - (a.round ?? -1) || a.raceId.localeCompare(b.raceId));
}

/** The result before `raceId` in a newest-first list (app parity with previousRaceId); null for the first on record. */
export function previousResult(list: LeagueRaceResultDoc[], raceId: string): LeagueRaceResultDoc | null {
  const here = list.find((r) => r.raceId === raceId);
  if (!here || here.round == null) return null;
  return list.filter((r) => r.round != null && r.round < (here.round as number)).sort((a, b) => (b.round as number) - (a.round as number))[0] ?? null;
}

// ── the league's Undercut settlements (F-107) ─────────────────────────────

export type PredictionType = 'WIN' | 'PODIUM' | 'TOP_5' | 'EXACT_FINISH';
export type StakeCurrency = 'POINTS' | 'CASH';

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
  raceName?: string | null;
  createdAtMs: number | null;
  /** F-110: the driver whose result the call settled on — a substitute when the call followed the car */
  settledOnDriverId?: string | null;
}

/** The app's toActivity (src/services/moonshot.service.ts), field for field. */
export function toActivity(id: string, d: Record<string, unknown>): ActivityEntry {
  return {
    id,
    type: String(d.type ?? ''),
    userId: String(d.userId ?? ''),
    driverId: String(d.driverId ?? ''),
    predictionType: d.predictionType as PredictionType,
    predictionTarget: typeof d.predictionTarget === 'number' ? d.predictionTarget : null,
    officialDriverFinish: typeof d.officialDriverFinish === 'number' ? d.officialDriverFinish : null,
    stakeCurrency: d.stakeCurrency === 'CASH' ? 'CASH' : 'POINTS',
    stakeAmount: typeof d.stakeAmount === 'number' ? d.stakeAmount : 0,
    multiplier: typeof d.multiplier === 'number' ? d.multiplier : null,
    modelProbability: typeof d.modelProbability === 'number' ? d.modelProbability : null,
    adjustmentAmount: typeof d.adjustmentAmount === 'number' ? d.adjustmentAmount : 0,
    raceId: String(d.raceId ?? ''),
    roundNumber: typeof d.roundNumber === 'number' ? d.roundNumber : null,
    raceName: typeof d.raceName === 'string' ? d.raceName : null,
    settledOnDriverId: typeof d.settledOnDriverId === 'string' ? d.settledOnDriverId : null,
    createdAtMs: d.createdAt && typeof (d.createdAt as { toMillis?: unknown }).toMillis === 'function' ? (d.createdAt as { toMillis: () => number }).toMillis() : null,
  };
}
