/**
 * The league's Moonshot season, summed per race (F-182): pure helpers.
 *
 * With a full league calling every race, the history as one line per call is a wall. This turns
 * the league's settled activity (F-107) into one entry per race (how many were called, how many
 * hit, what the league netted) and the call of that race, newest race first. Points and cash are
 * never added together: they are different stakes. Nothing here reads the network.
 */
import { shortRaceName } from './raceLeaderboard';
import { UNDERCUT_GLYPH, currencyWord, signed, type ActivityEntry, type BoardCall } from './moonshot';

export type SeasonOutcome = 'HIT' | 'MISSED' | 'VOID';
const OUTCOMES = new Map<string, SeasonOutcome>([['MOONSHOT_HIT', 'HIT'], ['MOONSHOT_MISSED', 'MISSED'], ['MOONSHOT_VOID', 'VOID']]);
export const outcomeOf = (e: Pick<ActivityEntry, 'type'>): SeasonOutcome | null => OUTCOMES.get(e.type) ?? null;

export interface RaceMoonshots {
  raceId: string;
  round: number | null;
  raceName: string | null;
  calls: number;
  hits: number;
  misses: number;
  voids: number;
  /** settled (not void) calls staked in each currency: a net is only shown for a currency someone staked */
  pointsCalls: number;
  cashCalls: number;
  netPoints: number;
  netCash: number;
  /** the call of the race, chosen as the round report chooses it: the hit the model gave the least chance */
  bestHit: ActivityEntry | null;
}

export interface SeasonMoonshots extends Omit<RaceMoonshots, 'raceId' | 'round' | 'raceName' | 'bestHit'> {
  /** newest race first */
  races: RaceMoonshots[];
}

interface RaceRef { id: string; name?: string; round?: number; seasonId?: string }

/** The same order as roundReport's callOfTheRound, so the summary and the report name the same call. */
const rankHit = (a: ActivityEntry, b: ActivityEntry): number =>
  (a.modelProbability ?? 1) - (b.modelProbability ?? 1) || b.adjustmentAmount - a.adjustmentAmount || a.id.localeCompare(b.id);

/** "2027" after "2026"; numeric when both are years, else by text. */
const compareSeason = (a: string, b: string): number => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
};

/**
 * `activity` is the league's history, newest first or not. Entries of a kind this build does not
 * know are left out. `races` (the season calendar) fills a missing round or name. The newest
 * season (by seasonId from the calendar, else the race id's `_2027` suffix) is the only one kept,
 * so last season's calls do not sit under this season's heading; a race whose season cannot be
 * told stays. Seasons are compared before rounds: 2027 RD 13 is newer than 2026 RD 24.
 */
export function seasonMoonshotSummary(activity: ActivityEntry[], races: RaceRef[] = []): SeasonMoonshots {
  const byId = new Map(races.map((r) => [r.id, r]));
  const seen = new Set<string>();
  const groups = new Map<string, RaceMoonshots & { latestMs: number }>();
  for (const e of activity) {
    if (!e || !e.raceId || seen.has(e.id)) continue;
    const outcome = outcomeOf(e);
    if (!outcome) continue;
    seen.add(e.id);
    const ref = byId.get(e.raceId);
    let g = groups.get(e.raceId);
    if (!g) {
      g = { raceId: e.raceId, round: e.roundNumber ?? ref?.round ?? null, raceName: e.raceName || ref?.name || null, calls: 0, hits: 0, misses: 0, voids: 0, pointsCalls: 0, cashCalls: 0, netPoints: 0, netCash: 0, bestHit: null, latestMs: 0 };
      groups.set(e.raceId, g);
    }
    g.calls++;
    g.latestMs = Math.max(g.latestMs, e.createdAtMs ?? 0);
    if (outcome === 'VOID') { g.voids++; continue; }
    if (outcome === 'HIT') { g.hits++; if (!g.bestHit || rankHit(e, g.bestHit) < 0) g.bestHit = e; } else g.misses++;
    const amount = Number.isFinite(e.adjustmentAmount) ? e.adjustmentAmount : 0;
    if (e.stakeCurrency === 'CASH') { g.cashCalls++; g.netCash += amount; } else { g.pointsCalls++; g.netPoints += amount; }
  }
  const seasonOf = (raceId: string): string | null => byId.get(raceId)?.seasonId || /_(\d{4})$/.exec(raceId)?.[1] || null;
  const newest = [...groups.keys()].map(seasonOf).reduce<string | null>((m, s) => (s && (!m || compareSeason(s, m) > 0) ? s : m), null);
  const list = [...groups.values()]
    .filter((g) => { const s = seasonOf(g.raceId); return !newest || !s || s === newest; })
    .sort((a, b) => (b.round ?? -1) - (a.round ?? -1) || b.latestMs - a.latestMs || a.raceId.localeCompare(b.raceId));
  const perRace: RaceMoonshots[] = list.map(({ latestMs: _latest, ...g }) => g);
  const sum = (k: 'calls' | 'hits' | 'misses' | 'voids' | 'pointsCalls' | 'cashCalls' | 'netPoints' | 'netCash') => perRace.reduce((n, g) => n + g[k], 0);
  return {
    races: perRace,
    calls: sum('calls'), hits: sum('hits'), misses: sum('misses'), voids: sum('voids'),
    pointsCalls: sum('pointsCalls'), cashCalls: sum('cashCalls'), netPoints: sum('netPoints'), netCash: sum('netCash'),
  };
}

/** "RD 24 · QATAR", or the race id when the round and name are both unknown. */
export function raceHeading(g: Pick<RaceMoonshots, 'raceId' | 'round' | 'raceName'>): string {
  const name = g.raceName ? shortRaceName(g.raceName).toUpperCase() : null;
  if (g.round != null) return name ? `RD ${g.round} · ${name}` : `RD ${g.round}`;
  return name ?? g.raceId.toUpperCase();
}

/** "NET +2,150 PTS · −100 CASH": only the currencies someone staked; null when every call was void. */
export function netLine(g: Pick<RaceMoonshots, 'pointsCalls' | 'cashCalls' | 'netPoints' | 'netCash'>): string | null {
  const parts = [g.pointsCalls > 0 ? `${signed(g.netPoints)} PTS` : null, g.cashCalls > 0 ? `${signed(g.netCash)} CASH` : null].filter(Boolean);
  return parts.length ? `NET ${parts.join(' · ')}` : null;
}

/** "RD 24 · QATAR · 9 CALLED · 3 HIT · NET +2,150 PTS" */
export function raceSummaryLine(g: RaceMoonshots): string {
  return [raceHeading(g), `${g.calls} CALLED`, `${g.hits} HIT`, netLine(g)].filter(Boolean).join(' · ');
}

/**
 * The pre-race board in one line (F-182): how many locked calls, and the one that would gain the
 * most if it hits. Points first: a cash reward is not comparable with a points one.
 */
export function boardSummary<T extends Pick<BoardCall, 'id' | 'potentialReward' | 'stakeCurrency'>>(board: T[]): { count: number; top: T | null } {
  const best = (c: 'POINTS' | 'CASH') => board.filter((b) => b.stakeCurrency === c).sort((a, b) => b.potentialReward - a.potentialReward || a.id.localeCompare(b.id))[0] ?? null;
  return { count: board.length, top: best('POINTS') ?? best('CASH') };
}

/** "🚀 9 MOONSHOTS CALLED" / "🚀 1 MOONSHOT CALLED" */
export const boardCountLine = (count: number): string => `${UNDERCUT_GLYPH} ${count} UNDERCUT${count === 1 ? '' : 'S'} CALLED`;

/** "TOP: +1,000 POINTS · LATE BRAKERS" */
export const boardTopLine = (top: Pick<BoardCall, 'potentialReward' | 'stakeCurrency'>, team: string): string =>
  `TOP: ${signed(top.potentialReward)} ${currencyWord(top.stakeCurrency)} · ${team.toUpperCase()}`;

/**
 * What the LEAGUE tab's Moonshot feed gets (F-182): nothing while Moonshot is off; otherwise the
 * season card shows whether or not a race is open to call (after the last race there is no next
 * race, and that is when the summary matters). The board only while the next race is open, and
 * the history only when it was read for this league (a league switch or failed read shows none).
 */
export function moonshotFeedInputs<B extends { raceId: string }>(i: {
  enabled: boolean; availability: string; nextRaceId: string | null; leagueId: string | null;
  board: B[]; activity: ActivityEntry[]; activityFor: string | null;
}): { show: boolean; board: B[]; activity: ActivityEntry[] } {
  if (!i.enabled || !i.leagueId) return { show: false, board: [], activity: [] };
  return {
    show: true,
    board: i.availability === 'open' && i.nextRaceId ? i.board.filter((b) => b.raceId === i.nextRaceId) : [],
    activity: i.activityFor === i.leagueId ? i.activity : [],
  };
}
