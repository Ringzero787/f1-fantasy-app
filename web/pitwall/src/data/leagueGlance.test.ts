import { describe, expect, it } from 'vitest';
import { leagueGaps, type LeagueStandings, type StandingRow } from './leagueStandings';

const row = (team: string, rank: number, points: number, me = false): StandingRow => ({ userId: `u-${team}`, teamId: null, team, manager: `M ${team}`, rank, move: null, points, lastRace: null, moonshot: 0, wins: 0, me });
const league = (rows: StandingRow[]): LeagueStandings => ({ id: 'l', name: 'L', size: rows.length, max: null, rows, me: rows.find((r) => r.me) ?? null });

describe('leagueGaps (F-194)', () => {
  it('gives the gap to the leader and to the team directly above, by team name', () => {
    const g = leagueGaps(league([row('Lead', 1, 1000), row('Mid', 2, 900), row('Above', 3, 880), row('Me', 4, 800, true), row('Below', 5, 700)]));
    expect(g).toEqual({ rank: 4, size: 5, points: 800, leader: { team: 'Lead', gap: 200 }, next: { team: 'Above', gap: 80 } });
    expect(JSON.stringify(g)).not.toContain('M Lead'); // never the manager's name
  });
  it('drops the next target when it is the leader', () => {
    const g = leagueGaps(league([row('Lead', 1, 300), row('Me', 2, 250, true)]));
    expect(g?.leader).toEqual({ team: 'Lead', gap: 50 });
    expect(g?.next).toBeNull();
  });
  it('the leader has no gaps, and a tie on points is not a gap', () => {
    expect(leagueGaps(league([row('Me', 1, 300, true), row('B', 2, 200)]))).toMatchObject({ leader: null, next: null });
    expect(leagueGaps(league([row('Tie', 1, 300), row('Me', 2, 300, true)]))).toMatchObject({ leader: null, next: null });
  });
  it('is null without a row of yours', () => {
    expect(leagueGaps(league([row('A', 1, 10)]))).toBeNull();
  });
});

describe('leagueGaps ties (F-194)', () => {
  it('two teams tied for the lead are one gap, not "leader" and "next" with the same number', () => {
    const g = leagueGaps(league([row('A', 1, 500), row('B', 2, 500), row('Me', 3, 400, true)]));
    expect(g?.leader?.gap).toBe(100);
    expect(g?.next).toBeNull();
  });
});
