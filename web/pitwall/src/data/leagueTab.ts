/**
 * The League tab (F-191): which league the page shows, the standings sort, and the season
 * progression series. Pure; the reads live in lib/leagueTabApi.ts.
 */
import type { StandingRow } from './leagueStandings';
import type { LeagueRaceResultDoc } from './leagueResults';
import { can, PITWALL_CONTENT_OPEN, type Feature, type PassState } from './access';

// ── the league switcher ─────────────────────────────────────────────────────

export interface LeagueOption { leagueId: string; /** the viewer's team in it (the first, for a player with two) */ teamId: string; teamName: string }

/** Every league the viewer's teams are in, once each, in the order the teams come (the first is the default). */
export function leagueOptions(teams: Array<{ id: string; name: string; leagueId: string | null }>): LeagueOption[] {
  const seen = new Set<string>();
  const out: LeagueOption[] = [];
  for (const t of teams) {
    if (!t.leagueId || seen.has(t.leagueId)) continue;
    seen.add(t.leagueId);
    out.push({ leagueId: t.leagueId, teamId: t.id, teamName: t.name });
  }
  return out;
}

/** The remembered league when the viewer is still in it; otherwise the first. Null with no league at all. */
export function pickLeague(options: LeagueOption[], remembered: string | null | undefined): LeagueOption | null {
  return options.find((o) => o.leagueId === remembered) ?? options[0] ?? null;
}

// ── standings sort ──────────────────────────────────────────────────────────

export type StandingsSort = 'season' | 'last';

/**
 * The table under either sort. SEASON is the server's order exactly as `standingsRows` builds it
 * (movement from the server's two ranks). LAST RACE re-ranks by the last race alone, as the app's
 * rankStandings does (last race, then season total, then id) — and shows no movement, because the
 * server's ranks are season ranks and have nothing to say about one race.
 */
export function sortStandings(rows: StandingRow[], sort: StandingsSort): StandingRow[] {
  if (sort === 'season') return rows;
  return [...rows]
    // the app's comparator exactly: last race, last race again (its value IS the last race), season total, then localeCompare on the id
    .sort((a, b) => (b.lastRace ?? 0) - (a.lastRace ?? 0) || (b.lastRace ?? 0) - (a.lastRace ?? 0) || b.points - a.points || a.userId.localeCompare(b.userId))
    .map((r, i) => ({ ...r, rank: i + 1, move: null }));
}

/** The team the Rivals frame opens on: the one directly above the viewer, else the one below, else the leader. */
export function defaultRival(rows: StandingRow[]): StandingRow | null {
  const withTeam = rows.filter((r) => r.teamId);
  const i = withTeam.findIndex((r) => r.me);
  if (i > 0) return withTeam[i - 1];
  if (i === 0) return withTeam[1] ?? null;
  return withTeam[0] ?? null;
}

// ── season progression ─────────────────────────────────────────────────────

/** A round's points for one entry: the race plus the weekend's settled Undercut points, as the season total counts them. */
export const roundTotal = (e: { points: number; raceTotal?: number; moonshotPoints?: number }): number =>
  typeof e.raceTotal === 'number' && Number.isFinite(e.raceTotal) ? e.raceTotal : e.points + (typeof e.moonshotPoints === 'number' && Number.isFinite(e.moonshotPoints) ? e.moonshotPoints : 0);

export interface ProgressionSeries {
  userId: string;
  team: string;
  me: boolean;
  /** cumulative points after each round on the axis; null where the round has no stored result or the team was not in it */
  values: Array<number | null>;
  /** the points over the covered rounds */
  total: number;
}

export interface Progression {
  /** every round number from the first stored round to the last, so a missing one shows as a gap */
  rounds: number[];
  /** the rounds on that axis with a stored result */
  stored: number[];
  /** rounds on the axis with no stored result */
  missing: number[];
  series: ProgressionSeries[];
}

/**
 * Points per round per team, cumulative, from the stored results. A round with no stored result is
 * a gap on every line (never a zero), and a team that was not in a round's result has a gap there
 * too; the running total carries across a gap. Teams come from the standings when they are known
 * (approved members, named as the table names them), ordered by the total over these rounds.
 */
export function progression(results: LeagueRaceResultDoc[], rows: Array<Pick<StandingRow, 'userId' | 'team' | 'me'>> | null, uid: string | null): Progression | null {
  const byRound = new Map<number, LeagueRaceResultDoc>();
  for (const r of results) if (r.round != null && r.entries.length && !byRound.has(r.round)) byRound.set(r.round, r);
  const stored = [...byRound.keys()].sort((a, b) => a - b);
  if (stored.length === 0) return null;
  const rounds: number[] = [];
  for (let n = stored[0]; n <= stored[stored.length - 1]; n++) rounds.push(n);
  const people = rows && rows.length
    ? rows.map((r) => ({ userId: r.userId, team: r.team, me: r.me }))
    : (() => {
      const seen = new Map<string, { userId: string; team: string; me: boolean }>();
      for (const n of stored) for (const e of byRound.get(n)!.entries) if (!seen.has(e.userId)) seen.set(e.userId, { userId: e.userId, team: e.teamName || e.displayName || 'Team', me: !!uid && e.userId === uid });
      return [...seen.values()];
    })();
  const series = people.map((p) => {
    let run = 0, any = false;
    const values = rounds.map((n) => {
      const res = byRound.get(n);
      const e = res?.entries.find((x) => x.userId === p.userId);
      if (!e) return null;
      run += roundTotal(e); any = true;
      return run;
    });
    return { ...p, values, total: any ? run : 0 };
  });
  series.sort((a, b) => b.total - a.total || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  return { rounds, stored, missing: rounds.filter((n) => !byRound.has(n)), series };
}

/** "Rounds 17–24", "Round 17", plus the rounds in between that have no stored result. */
export function coverageLine(p: Pick<Progression, 'rounds' | 'missing' | 'stored'>): string {
  const first = p.rounds[0], last = p.rounds[p.rounds.length - 1];
  const span = first === last ? `Round ${first}` : `Rounds ${first}–${last}`;
  const gaps = p.missing.length ? ` · no stored result for round${p.missing.length === 1 ? '' : 's'} ${p.missing.join(', ')}` : '';
  return `${span}${gaps}`;
}

// ── locked frames ───────────────────────────────────────────────────────────

/**
 * Where a frame's data comes from (F-191 security review). A frame the reader can open shows their
 * league; one they cannot is drawn on the example league, so its reads are never issued and no real
 * league data sits under the veil. The example page is always the example.
 */
export function tileSource(pass: PassState, feature: Feature, example: boolean, contentOpen = PITWALL_CONTENT_OPEN): 'real' | 'example' {
  return !example && can(pass, feature, contentOpen) ? 'real' : 'example';
}

