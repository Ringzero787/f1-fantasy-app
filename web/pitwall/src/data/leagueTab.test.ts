import { describe, expect, it } from 'vitest';
import { coverageLine, defaultRival, leagueOptions, pickLeague, progression, roundTotal, sortStandings, tileSource } from './leagueTab';
import { NO_PASS } from './access';
import { standingsRows, type MemberDoc } from './leagueStandings';
import type { LeagueRaceResultDoc, RaceResultEntry } from './leagueResults';

describe('the league switcher', () => {
  const teams = [
    { id: 't1', name: 'Late Brakers', leagueId: 'L-office' },
    { id: 't2', name: 'Second Car', leagueId: null },
    { id: 't3', name: 'Box Box', leagueId: 'L-family' },
    { id: 't4', name: 'Third Car', leagueId: 'L-office' },
  ];
  it('lists each league once, in team order, carrying the viewer’s first team in it', () => {
    expect(leagueOptions(teams)).toEqual([
      { leagueId: 'L-office', teamId: 't1', teamName: 'Late Brakers' },
      { leagueId: 'L-family', teamId: 't3', teamName: 'Box Box' },
    ]);
    expect(leagueOptions([])).toEqual([]);
    expect(leagueOptions([{ id: 'x', name: 'Solo', leagueId: null }])).toEqual([]);
  });
  it('defaults to the first league, keeps a remembered one, and drops a remembered league the viewer has left', () => {
    const o = leagueOptions(teams);
    expect(pickLeague(o, null)?.leagueId).toBe('L-office');
    expect(pickLeague(o, 'L-family')?.leagueId).toBe('L-family');
    expect(pickLeague(o, 'L-gone')?.leagueId).toBe('L-office');
    expect(pickLeague([], 'L-office')).toBeNull();
  });
});

const members: MemberDoc[] = [
  { id: 'u-a', displayName: 'Ana', totalPoints: 300, rank: 1, previousRank: 2, lastRacePoints: 10 },
  { id: 'u-me', displayName: 'Me', totalPoints: 250, rank: 2, previousRank: 1, lastRacePoints: 60 },
  { id: 'u-c', displayName: 'Cy', totalPoints: 200, rank: 3, previousRank: 3, lastRacePoints: 60 },
  { id: 'u-d', displayName: 'Di', totalPoints: 90, rank: 4, previousRank: 4, lastRacePoints: 5 },
];
const rows = standingsRows(members, [
  { id: 't-a', userId: 'u-a', name: 'Apex', moonshotPoints: 0 }, { id: 't-me', userId: 'u-me', name: 'Mine', moonshotPoints: 0 },
  { id: 't-c', userId: 'u-c', name: 'Corner', moonshotPoints: 0 }, { id: 't-d', userId: 'u-d', name: 'Draft', moonshotPoints: 0 },
], 'u-me');

describe('sortStandings', () => {
  it('season is the server order untouched, movement included', () => {
    expect(sortStandings(rows, 'season')).toBe(rows);
    expect(rows.map((r) => r.move)).toEqual([1, -1, 0, 0]);
  });
  it('last race re-ranks on the last race, then the season total, then id, and shows no movement', () => {
    const last = sortStandings(rows, 'last');
    expect(last.map((r) => [r.rank, r.userId])).toEqual([[1, 'u-me'], [2, 'u-c'], [3, 'u-a'], [4, 'u-d']]);
    expect(last.every((r) => r.move === null)).toBe(true);
    expect(rows[0].rank).toBe(1);   // the season rows are not mutated
  });
});

describe('defaultRival', () => {
  it('is the team directly above the viewer, else the one below, else the leader', () => {
    expect(defaultRival(rows)?.userId).toBe('u-a');
    const first = standingsRows(members, [{ id: 't-a', userId: 'u-a', name: 'Apex', moonshotPoints: 0 }, { id: 't-me', userId: 'u-me', name: 'Mine', moonshotPoints: 0 }], 'u-a');
    expect(defaultRival(first)?.userId).toBe('u-me');
    expect(defaultRival(standingsRows(members, [{ id: 't-c', userId: 'u-c', name: 'Corner', moonshotPoints: 0 }], null))?.userId).toBe('u-c');
    expect(defaultRival([])).toBeNull();
  });
});

const e = (userId: string, points: number, extra: Partial<RaceResultEntry> = {}): RaceResultEntry => ({ userId, points, rank: 1, ...extra });
const res = (round: number, entries: RaceResultEntry[]): LeagueRaceResultDoc => ({ raceId: `r${round}_2026`, round, entries, winners: [] });

describe('progression', () => {
  it('is null before any round is stored', () => {
    expect(progression([], rows, 'u-me')).toBeNull();
  });
  it('accumulates race plus Undercut points per team, with a gap (not a zero) for a round with no stored result', () => {
    const p = progression([res(19, [e('u-a', 50), e('u-me', 40, { raceTotal: 140, moonshotPoints: 100 })]), res(17, [e('u-a', 30), e('u-me', 20)])], rows, 'u-me')!;
    expect(p.rounds).toEqual([17, 18, 19]);
    expect(p.stored).toEqual([17, 19]);
    expect(p.missing).toEqual([18]);
    const me = p.series.find((s) => s.me)!;
    expect(me.values).toEqual([20, null, 160]);
    expect(p.series.find((s) => s.userId === 'u-a')!.values).toEqual([30, null, 80]);
    // a member in no stored round has gaps throughout and a total of zero, at the foot
    expect(p.series.find((s) => s.userId === 'u-d')!.values).toEqual([null, null, null]);
    expect(p.series.map((s) => s.userId)).toEqual(['u-me', 'u-a', 'u-c', 'u-d']);
    expect(coverageLine(p)).toBe('Rounds 17–19 · no stored result for round 18');
  });
  it('a team that joined later has a gap before its first round, and the teams come from the results without a table', () => {
    const p = progression([res(20, [e('u-a', 10), e('u-new', 15, { teamName: 'Fresh' })]), res(19, [e('u-a', 10)])], null, 'u-new')!;
    expect(p.series.find((s) => s.userId === 'u-new')).toMatchObject({ team: 'Fresh', me: true, values: [null, 15] });
    expect(coverageLine(p)).toBe('Rounds 19–20');
    expect(coverageLine({ rounds: [18], stored: [18], missing: [] })).toBe('Round 18');
  });
  it('roundTotal prefers the stored sum and falls back to race plus Undercut points', () => {
    expect(roundTotal({ points: 40, raceTotal: 140 })).toBe(140);
    expect(roundTotal({ points: 40, moonshotPoints: -20 })).toBe(20);
    expect(roundTotal({ points: 40 })).toBe(40);
  });
});

describe('last race sort: the app’s rankStandings exactly (src/simple/grid/standings.ts)', () => {
  const app = (ms: Array<{ userId: string; totalPoints: number; lastRacePoints?: number }>) =>
    sortStandings(standingsRows(ms.map((m) => ({ id: m.userId, totalPoints: m.totalPoints, lastRacePoints: m.lastRacePoints })), [], null), 'last').map((r) => r.userId);
  it('re-ranks by the last race (the app’s own case)', () => {
    expect(app([{ userId: 'u1', totalPoints: 1284, lastRacePoints: 86 }, { userId: 'u2', totalPoints: 1251, lastRacePoints: 71 }, { userId: 'u3', totalPoints: 1190, lastRacePoints: 94 }])).toEqual(['u3', 'u1', 'u2']);
  });
  it('breaks a last-race tie on the season total, then on the id by localeCompare (not code-unit order)', () => {
    expect(app([{ userId: 'b', totalPoints: 10, lastRacePoints: 5 }, { userId: 'a', totalPoints: 10, lastRacePoints: 5 }, { userId: 'c', totalPoints: 10, lastRacePoints: 9 }])).toEqual(['c', 'a', 'b']);
    expect(app([{ userId: 'x', totalPoints: 10, lastRacePoints: 5 }, { userId: 'y', totalPoints: 30, lastRacePoints: 5 }])).toEqual(['y', 'x']);
    // '<' would put 'B' before 'a'; the app's localeCompare puts 'a' first
    expect(app([{ userId: 'B', totalPoints: 10, lastRacePoints: 5 }, { userId: 'a', totalPoints: 10, lastRacePoints: 5 }])).toEqual(['a', 'B']);
    // no last race counts as zero, as in the app
    expect(app([{ userId: 'n', totalPoints: 50 }, { userId: 'z', totalPoints: 10, lastRacePoints: 0 }])).toEqual(['n', 'z']);
  });
});

describe('tileSource: a locked frame reads nothing (F-191 security review)', () => {
  const paid = { access: 'pass' as const, expiresAt: 1, trial: false };
  it('a paid frame without the pass is drawn on the example league, so none of its reads is issued', () => {
    for (const f of ['league.progression', 'league.rivals', 'league.ownership', 'league.undercut'] as const) {
      expect(tileSource(NO_PASS, f, false, false)).toBe('example');
      expect(tileSource(paid, f, false, false)).toBe('real');
      expect(tileSource(NO_PASS, f, false, true)).toBe('real');    // content open: every frame is the real one
      expect(tileSource(paid, f, true, false)).toBe('example');    // the example page never reads
    }
  });
  it('the free frames are always the reader’s own league', () => {
    expect(tileSource(NO_PASS, 'league.standings', false, false)).toBe('real');
    expect(tileSource(NO_PASS, 'league.report', false, false)).toBe('real');
  });
});
