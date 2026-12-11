/**
 * The league's Undercut board on the League tab (F-191): this round's locked calls (the
 * `moonshotLeagueBoard` callable) and this season's settled ones (the league's activity feed,
 * F-107), summed per race. The per-race summary is the app's seasonMoonshotSummary
 * (src/simple/grid/moonshotSeason.ts) so the two pick the same call of each race. Pure.
 *
 * Player-facing words follow F-190: "The Undercut", "an Undercut"; never the old name, and none of
 * the words in FORBIDDEN_TERMS.
 */
import { currencyWord, predictionLabel, signed, type BoardCall } from './moonshot';
import { raceLabel, type ActivityEntry } from './leagueResults';

export type SeasonOutcome = 'HIT' | 'MISSED' | 'VOID';
const OUTCOMES = new Map<string, SeasonOutcome>([['MOONSHOT_HIT', 'HIT'], ['MOONSHOT_MISSED', 'MISSED'], ['MOONSHOT_VOID', 'VOID']]);
export const outcomeOf = (e: Pick<ActivityEntry, 'type'>): SeasonOutcome | null => OUTCOMES.get(e.type) ?? null;

export interface RaceUndercuts {
  raceId: string;
  round: number | null;
  raceName: string | null;
  calls: number;
  hits: number;
  misses: number;
  voids: number;
  pointsCalls: number;
  cashCalls: number;
  netPoints: number;
  netCash: number;
  /** the call of the race: the hit the model gave the least chance */
  bestHit: ActivityEntry | null;
  /** every settled call of the race: hits first, then misses, then voids; bigger amounts first */
  entries: ActivityEntry[];
}

export interface SeasonUndercuts {
  /** newest race first */
  races: RaceUndercuts[];
  calls: number;
  hits: number;
  netPoints: number;
  netCash: number;
  pointsCalls: number;
  cashCalls: number;
}

const rankHit = (a: ActivityEntry, b: ActivityEntry): number =>
  (a.modelProbability ?? 1) - (b.modelProbability ?? 1) || b.adjustmentAmount - a.adjustmentAmount || a.id.localeCompare(b.id);

const compareSeason = (a: string, b: string): number => {
  const x = Number(a), y = Number(b);
  return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
};

/**
 * One group per race, newest first, from the league's settled activity. Entries of a kind this build
 * does not know are left out; a repeated id counts once; only the newest season (by the race id's
 * `_2027` suffix) is kept, so last season's calls do not sit under this one. Points and cash are
 * never added together.
 */
export function seasonUndercuts(activity: ActivityEntry[]): SeasonUndercuts {
  const seen = new Set<string>();
  const groups = new Map<string, RaceUndercuts & { latestMs: number }>();
  for (const e of activity) {
    if (!e || !e.raceId || seen.has(e.id)) continue;
    const outcome = outcomeOf(e);
    if (!outcome) continue;
    seen.add(e.id);
    let g = groups.get(e.raceId);
    if (!g) {
      g = { raceId: e.raceId, round: e.roundNumber ?? null, raceName: e.raceName || null, calls: 0, hits: 0, misses: 0, voids: 0, pointsCalls: 0, cashCalls: 0, netPoints: 0, netCash: 0, bestHit: null, entries: [], latestMs: 0 };
      groups.set(e.raceId, g);
    }
    g.calls++;
    g.entries.push(e);
    g.latestMs = Math.max(g.latestMs, e.createdAtMs ?? 0);
    if (outcome === 'VOID') { g.voids++; continue; }
    if (outcome === 'HIT') { g.hits++; if (!g.bestHit || rankHit(e, g.bestHit) < 0) g.bestHit = e; } else g.misses++;
    const amount = Number.isFinite(e.adjustmentAmount) ? e.adjustmentAmount : 0;
    if (e.stakeCurrency === 'CASH') { g.cashCalls++; g.netCash += amount; } else { g.pointsCalls++; g.netPoints += amount; }
  }
  const seasonOf = (raceId: string): string | null => /_(\d{4})$/.exec(raceId)?.[1] ?? null;
  const newest = [...groups.keys()].map(seasonOf).reduce<string | null>((m, s) => (s && (!m || compareSeason(s, m) > 0) ? s : m), null);
  const order = { HIT: 0, MISSED: 1, VOID: 2 } as const;
  const races = [...groups.values()]
    .filter((g) => { const s = seasonOf(g.raceId); return !newest || !s || s === newest; })
    .sort((a, b) => (b.round ?? -1) - (a.round ?? -1) || b.latestMs - a.latestMs || a.raceId.localeCompare(b.raceId))
    .map(({ latestMs: _latest, ...g }) => ({
      ...g,
      entries: [...g.entries].sort((a, b) => Number(b === g.bestHit) - Number(a === g.bestHit) || order[outcomeOf(a)!] - order[outcomeOf(b)!] || b.adjustmentAmount - a.adjustmentAmount || a.id.localeCompare(b.id)),
    }));
  const sum = (k: 'calls' | 'hits' | 'netPoints' | 'netCash' | 'pointsCalls' | 'cashCalls') => races.reduce((n, g) => n + g[k], 0);
  return { races, calls: sum('calls'), hits: sum('hits'), netPoints: sum('netPoints'), netCash: sum('netCash'), pointsCalls: sum('pointsCalls'), cashCalls: sum('cashCalls') };
}

/** "RD 24 · QATAR", or the race id when the round and name are both unknown. */
export const raceHeading = (g: Pick<RaceUndercuts, 'raceId' | 'round' | 'raceName'>): string => raceLabel(g);

/** "Net +2,150 points · −100 cash": only the currencies someone staked; null when every call was void. */
export function netLine(g: Pick<RaceUndercuts, 'pointsCalls' | 'cashCalls' | 'netPoints' | 'netCash'>): string | null {
  const parts = [g.pointsCalls > 0 ? `${signed(g.netPoints)} points` : null, g.cashCalls > 0 ? `${signed(g.netCash)} cash` : null].filter(Boolean);
  return parts.length ? `Net ${parts.join(' · ')}` : null;
}

/** "3 called · 1 hit · Net +500 points" */
export function raceSummaryLine(g: RaceUndercuts): string {
  return [`${g.calls} called`, `${g.hits} hit`, netLine(g)].filter(Boolean).join(' · ');
}

/** One call as a table row: who, the driver, the prediction, what was at risk, and how it ended. */
export interface UndercutRow {
  id: string;
  who: string;
  me: boolean;
  driverId: string;
  prediction: string;
  atRisk: string;
  result: string;
  tone: 'pos' | 'neg' | 'mut';
  best: boolean;
}

const atRiskText = (amount: number, currency: 'POINTS' | 'CASH') => (currency === 'CASH' ? `$${amount.toLocaleString()}` : `${amount.toLocaleString()} pts`);

/** A settled call: "Hit +1,000 points" / "Missed −200 points" / "Void · token returned". */
export function settledResult(e: Pick<ActivityEntry, 'type' | 'adjustmentAmount' | 'stakeCurrency' | 'officialDriverFinish'>): { text: string; tone: UndercutRow['tone'] } {
  const o = outcomeOf(e);
  const finish = e.officialDriverFinish ? ` · P${e.officialDriverFinish}` : '';
  if (o === 'VOID') return { text: 'Void · token returned', tone: 'mut' };
  if (o === 'HIT') return { text: `Hit ${signed(e.adjustmentAmount)} ${currencyWord(e.stakeCurrency)}${finish}`, tone: 'pos' };
  return { text: `Missed ${signed(e.adjustmentAmount)} ${currencyWord(e.stakeCurrency)}${finish}`, tone: 'neg' };
}

export function activityRow(e: ActivityEntry, teamOf: (userId: string) => string, uid: string | null, best: ActivityEntry | null): UndercutRow {
  const r = settledResult(e);
  return {
    id: e.id, who: teamOf(e.userId), me: !!uid && e.userId === uid, driverId: e.settledOnDriverId ?? e.driverId,
    prediction: predictionLabel(e.predictionType, e.predictionTarget), atRisk: atRiskText(e.stakeAmount, e.stakeCurrency), result: r.text, tone: r.tone, best: e === best,
  };
}

/** A call on the board for the round being run: locked until the race settles it. */
export function boardRow(c: BoardCall, teamOf: (userId: string) => string | null, uid: string | null): UndercutRow {
  const settled = c.result != null;
  const tone: UndercutRow['tone'] = c.result === 'HIT' ? 'pos' : c.result === 'MISSED' ? 'neg' : 'mut';
  // a pending call states its reward in the Undercut's own words (Reward / Hit / Miss), never a figure that reads like a result
  const result = !settled ? `Locked · reward ${c.stakeCurrency === 'CASH' ? `$${c.potentialReward.toLocaleString()}` : signed(c.potentialReward)} if it hits`
    : c.result === 'VOID' ? 'Void · token returned'
    : `${c.result === 'HIT' ? 'Hit' : 'Missed'} ${signed(c.adjustmentAmount ?? (c.result === 'HIT' ? c.potentialReward : -c.stakeAmount))} ${currencyWord(c.stakeCurrency)}`;
  return {
    id: c.id, who: teamOf(c.userId) ?? c.teamName ?? c.displayName ?? 'A league member', me: !!uid && c.userId === uid, driverId: c.driverId,
    prediction: predictionLabel(c.predictionType, c.predictionTarget), atRisk: atRiskText(c.stakeAmount, c.stakeCurrency), result, tone, best: false,
  };
}
