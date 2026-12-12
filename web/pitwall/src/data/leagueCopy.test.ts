import { describe, expect, it } from 'vitest';
import { COPY_LINK, COPY_ROWS, copyNames, leagueCopyText } from './leagueCopy';
import { buildRoundReport } from './roundReport';
import type { StandingRow } from './leagueStandings';
import type { LeagueRaceResultDoc, RaceResultEntry } from './leagueResults';

const row = (rank: number, extra: Partial<StandingRow> = {}): StandingRow => ({
  userId: `u${rank}`, teamId: `t${rank}`, team: `Team ${rank}`, manager: `Manager ${rank}`, rank, move: null,
  points: 2000 - rank * 10, lastRace: 50, moonshot: 0, wins: 0, me: false, ...extra,
});
const e = (userId: string, points: number, rank: number): RaceResultEntry => ({ userId, displayName: `Name ${userId}`, teamName: `${userId} team`, points, rank });
const doc = (round: number, entries: RaceResultEntry[]): LeagueRaceResultDoc => ({ raceId: `r${round}`, round, entries, winners: [] });

describe('the League copy text', () => {
  it('lists the top ten, adds the viewer below them after a gap, and counts the rest', () => {
    const rows = Array.from({ length: 14 }, (_, i) => row(i + 1, i === 12 ? { me: true } : i === 0 ? { move: 2 } : {}));
    const text = leagueCopyText({ leagueName: 'Office League', rows, report: null, roundLabel: null });
    const lines = text.split('\n');
    expect(lines[0]).toBe('🏁 Office League · standings');
    expect(lines[1]).toBe('1. Team 1 · 1,990 pts ▲2');
    expect(lines.filter((l) => /^\d+\. /.test(l))).toHaveLength(COPY_ROWS + 1);
    expect(text).toContain('…\n13. Team 13 (me) · 1,870 pts');
    expect(text).toContain('(14 teams in all)');
    expect(text).not.toContain('14. Team 14');
    expect(text).toContain('The first round report comes after round 1.');
    expect(lines[lines.length - 1]).toBe(COPY_LINK);
  });

  it('carries the round report: podium with medals, callouts by team, never manager names or ids', () => {
    const now = doc(25, [e('ann', 300, 1), e('bob', 250, 2), e('cat', 200, 3), e('dan', 120, 4), e('eve', 90, 5)]);
    const before = doc(24, [e('ann', 310, 1), e('bob', 100, 4), e('cat', 260, 2), e('dan', 240, 3), e('eve', 60, 5)]);
    const report = buildRoundReport(now, before, 'bob');
    const rows = ['ann', 'bob', 'cat'].map((u, i) => ({ ...row(i + 1), userId: u, team: `${u} team`, me: u === 'bob' }));
    const text = leagueCopyText({ leagueName: 'L', rows, report, roundLabel: 'RD 25 · ABU DHABI' });
    expect(text.split('\n')[0]).toBe('🏁 L · standings after RD 25 · ABU DHABI');
    expect(text).toContain('Round report · RD 25 · ABU DHABI\n🥇 ann team +300\n🥈 bob team (me) +250\n🥉 cat team +200');
    expect(text).toContain('Biggest climb: bob team (me) ▲150');
    expect(text).toContain('Biggest drop: dan team ▼120');
    expect(text).toContain('Low score: eve team +90');
    expect(text).not.toMatch(/Name |Manager |\bu\d\b|\bYou\b/);
  });

  it('marks a gap only where rows were skipped, and adds no extra row for a viewer in the top ten', () => {
    const at = (me: number) => leagueCopyText({ leagueName: 'L', rows: Array.from({ length: 14 }, (_, i) => row(i + 1, { me: i + 1 === me })), report: null, roundLabel: null });
    expect(at(11)).toContain('10. Team 10 · 1,900 pts\n11. Team 11 (me)');
    expect(at(11)).not.toContain('…');
    expect(at(4).split('\n').filter((l) => /^\d+\. /.test(l))).toHaveLength(COPY_ROWS);
    expect(at(4)).toContain('4. Team 4 (me)');
  });

  it('says nothing about round 1 when the results could not be read', () => {
    const text = leagueCopyText({ leagueName: 'L', rows: [row(1)], report: null, roundLabel: null, resultsRead: false });
    expect(text).not.toContain('round 1');
    expect(text.endsWith(COPY_LINK)).toBe(true);
  });

  it('says when there is no podium, marks an estimated round, and handles an empty league', () => {
    const r = buildRoundReport({ ...doc(3, [e('a', 0, 1), e('b', -5, 2)]), estimated: true }, null, null);
    const text = leagueCopyText({ leagueName: 'L', rows: [row(1)], report: r, roundLabel: 'RD 3' });
    expect(text).toContain('Nobody scored above zero, so no podium.');
    expect(text).toContain('(Estimated');
    expect(leagueCopyText({ leagueName: 'L', rows: [], report: null, roundLabel: null })).toContain('No approved members yet.');
  });

  it('never falls back to a display name when a result entry has no team name', () => {
    const now = doc(5, [{ userId: 'x', displayName: 'Real Person', teamName: '', points: 50, rank: 1 }, e('y', 40, 2)]);
    const text = leagueCopyText({ leagueName: 'L', rows: [row(1)], report: buildRoundReport(now, null, null), roundLabel: 'RD 5' });
    expect(text).toContain('🥇 A team +50');
    expect(text).not.toContain('Real Person');
  });

  it('names ties by team, the viewer marked, and folds three or more', () => {
    const p = (team: string, isMe = false) => ({ userId: team, name: `n-${team}`, team, isMe });
    expect(copyNames({ people: [p('A', true)], value: 1, includesMe: true })).toBe('A (me)');
    expect(copyNames({ people: [p('A'), p('B')], value: 1, includesMe: false })).toBe('A & B');
    expect(copyNames({ people: [p('A'), p('B'), p('C')], value: 1, includesMe: false })).toBe('A & 2 others');
    expect(copyNames({ people: [], value: 1, includesMe: false })).toBe('');
  });
});
