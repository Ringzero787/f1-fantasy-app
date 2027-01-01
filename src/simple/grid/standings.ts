/**
 * Standings rows for the LEAGUE tab — pure. Sorting mirrors the server's
 * rankLeagueMembers order (totalPoints desc, lastRacePoints desc, userId
 * asc); the LAST RACE toggle re-ranks by the last race alone, and 2ND HALF by
 * the points since the second half began (F-219).
 */
import { moonshotColumn } from './moonshot';

export type StandingsSort = 'season' | 'last' | 'half';

export interface StandingsMember {
  userId: string;
  displayName: string;
  teamName?: string;
  totalPoints: number;
  lastRacePoints?: number;
  /** Rank before the last race (F-054); undefined → movement shows `—` */
  previousRank?: number;
  rank?: number;
  isWithdrawn?: boolean;
  /** F-107: the Moonshot share of totalPoints (server-written); undefined or 0 → no column */
  moonshotPoints?: number;
  /** F-219: server-written once the second half has a result */
  secondHalfPoints?: number;
}

/** F-219: the 2ND HALF table is offered once the server has counted a round of it. */
export const secondHalfStarted = (members: Pick<StandingsMember, 'secondHalfPoints'>[]): boolean =>
  members.some((m) => typeof m.secondHalfPoints === 'number');

export interface StandingsRow {
  userId: string;
  rank: number;
  rankLabel: string;      // "01"
  name: string;
  team: string;
  value: number;
  shown: string;          // "1,284" or "+86"
  delta: string;          // "LEADER" or "-33"
  isLeader: boolean;
  isMe: boolean;
  movement: string;       // "▲ 1", "▼ 2", "—"
  movementDir: 'up' | 'down' | 'flat';
  /** F-108: "+500" / "−100" when a member has Moonshot points; null otherwise */
  moonshot: string | null;
}

/**
 * F-221: how a player is named in a table. Without a profile name the team's is the only name, so it
 * moves to `name` and the small line goes away.
 */
export function publicPerson(displayName: string | null | undefined, teamName: string | null | undefined): { name: string; team: string } {
  return displayName ? { name: displayName, team: teamName || '' } : { name: teamName || 'Player', team: '' };
}

export function rankStandings(members: StandingsMember[], sortBy: StandingsSort, userId: string | null): StandingsRow[] {
  const byLast = sortBy === 'last';
  const value = (m: StandingsMember) => (byLast ? m.lastRacePoints ?? 0 : sortBy === 'half' ? m.secondHalfPoints ?? 0 : m.totalPoints ?? 0);
  const sorted = members
    .filter((m) => !m.isWithdrawn)
    .slice()
    .sort((a, b) =>
      value(b) - value(a)
      || (b.lastRacePoints ?? 0) - (a.lastRacePoints ?? 0)
      || (sortBy !== 'season' ? (b.totalPoints ?? 0) - (a.totalPoints ?? 0) : 0)
      || a.userId.localeCompare(b.userId),
    );
  const lead = sorted.length ? value(sorted[0]) : 0;
  return sorted.map((m, i) => {
    const rank = i + 1;
    const v = value(m);
    const gap = lead - v;
    // Movement compares two server-written ranks (the server ranks every member
    // doc, withdrawn included), never the client's filtered index.
    const mv = sortBy === 'season' && m.previousRank != null && m.rank != null ? m.previousRank - m.rank : null;
    return {
      userId: m.userId,
      rank,
      rankLabel: String(rank).padStart(2, '0'),
      ...publicPerson(m.displayName, m.teamName),
      value: v,
      shown: byLast ? `${v >= 0 ? '+' : ''}${v}` : v.toLocaleString(),
      delta: gap === 0 ? 'LEADER' : `-${gap.toLocaleString()}`,
      isLeader: gap === 0,
      isMe: !!userId && m.userId === userId,
      movement: mv == null ? '—' : mv > 0 ? `▲ ${mv}` : mv < 0 ? `▼ ${-mv}` : '—',
      movementDir: mv == null || mv === 0 ? 'flat' : mv > 0 ? 'up' : 'down',
      // the season table shows the Moonshot share; the other tables are points alone
      moonshot: sortBy !== 'season' ? null : moonshotColumn(m.moonshotPoints),
    };
  });
}

/** `LEAGUE` / `6 PLAYERS` header captions. */
export function playersCaption(count: number, max?: number): string {
  if (max && max > 0) return `${count} / ${max} PLAYERS`;
  return `${count} PLAYER${count === 1 ? '' : 'S'}`;
}

/** Profile status line: `P1 · PADDOCK PALS`, or `RACING SOLO` without a league. */
export function profileStatusLine(rank: number | null | undefined, leagueName: string | null | undefined): string {
  if (!leagueName) return 'RACING SOLO';
  const name = leagueName.trim().toUpperCase();
  return rank ? `P${rank} · ${name}` : name;
}
