import { describe, expect, it } from 'vitest';
import { previousResult, raceLabel, seasonResults, shortRaceName, toActivity, toRaceResult, type LeagueRaceResultDoc } from './leagueResults';

const r = (raceId: string, round: number | null, season: string | null, n = 1): LeagueRaceResultDoc =>
  ({ raceId, round, season, entries: Array.from({ length: n }, (_, i) => ({ userId: `u${i}`, points: 10, rank: 1 })), winners: [] });

describe('toRaceResult', () => {
  it('reads a stored result as the app does, dropping entries that are not entries', () => {
    const doc = toRaceResult('r19_2026', {
      season: 2026, round: 19, raceName: 'Harbour Grand Prix', winners: ['u1', 7], topPoints: 90, estimated: true,
      entries: [{ userId: 'u1', points: 90, rank: 1, displayName: ' Ana ', teamName: 'Apex', moonshotPoints: 100, raceTotal: 190, rosterValue: null }, { userId: 'u2', points: 'x' }, null],
    })!;
    expect(doc).toMatchObject({ raceId: 'r19_2026', season: '2026', round: 19, raceName: 'Harbour Grand Prix', winners: ['u1'], topPoints: 90, estimated: true });
    expect(doc.entries).toEqual([{ userId: 'u1', points: 90, rank: 1, displayName: 'Ana', teamName: 'Apex', moonshotPoints: 100, raceTotal: 190, rosterValue: null }]);
    expect(toRaceResult('x', null)).toBeNull();
    expect(toRaceResult('x', {})).toMatchObject({ entries: [], winners: [], estimated: false, round: null });
  });
});

describe('labels', () => {
  it('drops the series words and shouts the rest', () => {
    expect(shortRaceName('Harbour Grand Prix')).toBe('Harbour');
    expect(raceLabel({ raceId: 'r', round: 19, raceName: 'Harbour Grand Prix' })).toBe('RD 19 · HARBOUR');
    expect(raceLabel({ raceId: 'r', round: 19, raceName: null })).toBe('RD 19');
    expect(raceLabel({ raceId: 'r19_2026', round: null, raceName: null })).toBe('R19_2026');
  });
});

describe('seasonResults', () => {
  const all = [r('a17', 17, '2026'), r('a19', 19, '2026'), r('a18', 18, '2026', 0), r('old22', 22, '2025')];
  it('with the league’s list, only those rounds, newest first, and never an empty result', () => {
    expect(seasonResults(all, ['a17', 'a19', 'a18']).map((x) => x.raceId)).toEqual(['a19', 'a17']);
    // after the rollover the league’s list is empty: no round from last season is offered (pre-season)
    expect(seasonResults(all, [])).toEqual([]);
  });
  it('without the list, the newest season only', () => {
    expect(seasonResults(all, null).map((x) => x.raceId)).toEqual(['a19', 'a17']);
  });
});

describe('previousResult', () => {
  const list = [r('a19', 19, '2026'), r('a17', 17, '2026'), r('a16', 16, '2026')];
  it('is the nearest earlier round on record, skipping gaps; null for the first and for an unknown race', () => {
    expect(previousResult(list, 'a19')?.raceId).toBe('a17');
    expect(previousResult(list, 'a17')?.raceId).toBe('a16');
    expect(previousResult(list, 'a16')).toBeNull();
    expect(previousResult(list, 'nope')).toBeNull();
  });
});

describe('toActivity', () => {
  it('matches the app’s reader field for field', () => {
    const a = toActivity('x1', { type: 'MOONSHOT_HIT', userId: 'u1', driverId: 'drv_a', predictionType: 'PODIUM', stakeCurrency: 'CASH', stakeAmount: 50, adjustmentAmount: 250, raceId: 'r19_2026', roundNumber: 19, createdAt: { toMillis: () => 42 }, settledOnDriverId: 'drv_b' });
    expect(a).toMatchObject({ id: 'x1', type: 'MOONSHOT_HIT', stakeCurrency: 'CASH', stakeAmount: 50, adjustmentAmount: 250, multiplier: null, modelProbability: null, predictionTarget: null, createdAtMs: 42, settledOnDriverId: 'drv_b' });
    expect(toActivity('x2', {})).toMatchObject({ type: '', userId: '', stakeCurrency: 'POINTS', stakeAmount: 0, createdAtMs: null, settledOnDriverId: null });
  });
});
