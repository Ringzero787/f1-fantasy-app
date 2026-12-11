import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { leagueExample } from './leagueExample';
import { buildRoundReport } from './roundReport';
import { previousResult } from './leagueResults';
import { progression } from './leagueTab';
import { visibleRows } from './leagueStandings';
import { lineupFromSnapshot } from './leagueRivals';
import { LOCKED_COPY, can, NO_PASS } from './access';
import { usesForbiddenTerm } from './moonshot';

const ex = leagueExample({ drivers: Array.from({ length: 22 }, (_, i) => `drv_${i}`), constructors: Array.from({ length: 11 }, (_, i) => `ctor_${i}`) });

describe('the example league', () => {
  it('is the Sunday Drivers table with a full set of rounds, a report, a chart and lineups', () => {
    expect(ex.standings.name).toBe('Sunday Drivers');
    expect(ex.results.map((r) => r.round)).toEqual([16, 15, 14, 13, 12]);
    // coherent with its own table: five rounds sit inside every team's season total
    const totals = new Map(ex.standings.rows.map((r) => [r.userId, r.points]));
    const chart0 = progression(ex.results, ex.standings.rows, 'ex-me')!;
    for (const s of chart0.series) expect(s.total, s.userId).toBeLessThanOrEqual(totals.get(s.userId)!);
    const report = buildRoundReport(ex.results[0], previousResult(ex.results, ex.results[0].raceId), 'ex-me', ex.activity)!;
    expect(report.me?.of).toBe(10);
    expect(report.podium.length).toBeGreaterThanOrEqual(3);
    expect(report.callOfTheRound?.who.isMe).toBe(true);
    const chart = progression(ex.results, ex.standings.rows, 'ex-me')!;
    expect(chart.missing).toEqual([]);
    expect(chart.series).toHaveLength(10);
    const snap = ex.snapshot(ex.teams[0].id, ex.results[0].raceId)!;
    expect(lineupFromSnapshot(snap, { driver: (id) => id, constructor: (id) => id }).picks).toHaveLength(6);
    expect(Object.values(ex.ownership).every((v) => v > 0 && v <= 100)).toBe(true);
    expect(ex.board.every((b) => b.result === null)).toBe(true);
  });
  it('names no real driver or team: every entity comes from the payload by position, and the race names are invented', () => {
    const ids = [...ex.teams.flatMap((t) => [...t.drivers.map((d) => d.id), t.ctor!.id]), ...ex.activity.map((a) => a.driverId), ...ex.board.map((b) => b.driverId), ...Object.keys(ex.ownership)];
    expect(ids.every((id) => /^(drv|ctor)_\d+$/.test(id))).toBe(true);
    expect(ex.teams.every((t) => t.drivers.every((d) => d.name === '') && t.ctor!.name === '')).toBe(true);
    expect(ex.results.every((r) => !/grand\s+prix/i.test(r.raceName ?? ''))).toBe(true);
  });
});

describe('a full 22-team example league', () => {
  it('has 22 invented teams, and a collapsed wide table keeps the top twelve plus the viewer', () => {
    const big = leagueExample({ drivers: ['drv_0', 'drv_1'], constructors: ['ctor_0'] }, 22);
    expect(big.standings.size).toBe(22);
    expect(new Set(big.standings.rows.map((r) => r.team)).size).toBe(22);
    expect(visibleRows(big.standings.rows, false, 12)).toHaveLength(12);   // the viewer is already in the top twelve
    const low = big.standings.rows.map((r) => ({ ...r, me: r.rank === 20 }));
    expect(visibleRows(low, false, 12).map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 20]);
    expect(visibleRows(low, true, 12)).toHaveLength(22);
  });
});

describe('League tab access (F-191)', () => {
  it('standings and the round report are free; progression, rivals, ownership and the board are the pass’s, each with an offer', () => {
    expect(can(NO_PASS, 'league.standings', false)).toBe(true);
    expect(can(NO_PASS, 'league.report', false)).toBe(true);
    for (const f of ['league.progression', 'league.rivals', 'league.ownership', 'league.undercut'] as const) {
      expect(can(NO_PASS, f, false)).toBe(false);
      expect(can({ access: 'pass', expiresAt: 1, trial: false }, f, false)).toBe(true);
      expect(can(NO_PASS, f)).toBe(true);   // open while PITWALL_CONTENT_OPEN
      expect(LOCKED_COPY[f], f).toBeTruthy();
      expect(usesForbiddenTerm(LOCKED_COPY[f]!)).toBeNull();
      expect(LOCKED_COPY[f]!.toLowerCase()).not.toContain('moonshot');
    }
  });
  it('the page writes no forbidden word and never the old name in its copy', () => {
    const page = readFileSync(new URL('../pages/League.tsx', import.meta.url), 'utf8').split('\n').filter((l) => !/^import /.test(l)).join('\n');
    // player-facing text only: JSX text and string literals, not identifiers like moonshotPoints
    const text = [...page.matchAll(/>([^<>{}]+)</g), ...page.matchAll(/'([^'\n]*)'|`([^`\n]*)`/g)].map((m) => m[1] ?? m[2] ?? '').join(' ');
    expect(usesForbiddenTerm(text)).toBeNull();
    expect(/\bmoonshot\b/i.test(text)).toBe(false);
  });
});
