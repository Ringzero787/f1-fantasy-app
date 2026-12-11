import { describe, expect, it } from 'vitest';
import { activityRow, boardRow, netLine, raceSummaryLine, seasonUndercuts, settledResult } from './leagueUndercut';
import { usesForbiddenTerm, type BoardCall } from './moonshot';
import type { ActivityEntry } from './leagueResults';

const act = (id: string, type: string, raceId: string, extra: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id, type, userId: 'u1', driverId: 'drv_a', predictionType: 'PODIUM', predictionTarget: null, officialDriverFinish: 3, stakeCurrency: 'POINTS', stakeAmount: 200,
  multiplier: 5, modelProbability: 0.11, adjustmentAmount: 1000, raceId, roundNumber: Number(/r(\d+)/.exec(raceId)?.[1] ?? 0), createdAtMs: 1, ...extra,
});

describe('seasonUndercuts', () => {
  const s = seasonUndercuts([
    act('a', 'MOONSHOT_HIT', 'r19_2026', { modelProbability: 0.3, adjustmentAmount: 600 }),
    act('b', 'MOONSHOT_HIT', 'r19_2026', { modelProbability: 0.1, adjustmentAmount: 400 }),
    act('c', 'MOONSHOT_MISSED', 'r19_2026', { adjustmentAmount: -200 }),
    act('d', 'MOONSHOT_MISSED', 'r19_2026', { stakeCurrency: 'CASH', adjustmentAmount: -50 }),
    act('e', 'MOONSHOT_VOID', 'r20_2026', { adjustmentAmount: 0 }),
    act('a', 'MOONSHOT_HIT', 'r19_2026'),                  // the same id twice counts once
    act('f', 'SOMETHING_NEW', 'r19_2026'),                 // a kind this build does not know
    act('g', 'MOONSHOT_HIT', 'r24_2025'),                  // last season
  ]);
  it('groups per race, newest first, this season only, and picks the call of the race as the report does', () => {
    expect(s.races.map((g) => g.raceId)).toEqual(['r20_2026', 'r19_2026']);
    const r19 = s.races[1];
    expect([r19.calls, r19.hits, r19.misses, r19.netPoints, r19.netCash]).toEqual([4, 2, 2, 800, -50]);
    expect(r19.bestHit?.id).toBe('b');
    expect(r19.entries.map((x) => x.id)).toEqual(['b', 'a', 'd', 'c']);
    expect([s.calls, s.hits]).toEqual([5, 2]);
  });
  it('says the net only for the currencies staked, and nothing for a race of voids', () => {
    expect(netLine(s.races[1])).toBe('Net +800 points · −50 cash');
    expect(netLine(s.races[0])).toBeNull();
    expect(raceSummaryLine(s.races[0])).toBe('1 called · 0 hit');
  });
});

describe('rows', () => {
  it('a settled call reads hit, missed or void, in the Undercut’s words', () => {
    expect(settledResult(act('h', 'MOONSHOT_HIT', 'r1_2026')).text).toBe('Hit +1,000 points · P3');
    expect(settledResult(act('m', 'MOONSHOT_MISSED', 'r1_2026', { adjustmentAmount: -200, officialDriverFinish: null })).text).toBe('Missed −200 points');
    expect(settledResult(act('v', 'MOONSHOT_VOID', 'r1_2026')).text).toBe('Void · token returned');
    const row = activityRow(act('h', 'MOONSHOT_HIT', 'r1_2026', { settledOnDriverId: 'drv_b' }), () => 'Apex', 'u1', null);
    expect(row).toMatchObject({ who: 'Apex', me: true, driverId: 'drv_b', prediction: 'Podium', atRisk: '200 pts', tone: 'pos', best: false });
  });
  it('a locked call on the board shows what it would gain, named by the league’s team name first', () => {
    const c: BoardCall = { id: 'b1', teamId: 't', raceId: 'r', roundNumber: 1, driverId: 'drv_a', predictionType: 'TOP_5', predictionTarget: null, stakeCurrency: 'CASH', stakeAmount: 100, modelProbability: 0.3, rewardBand: 'BOLD', multiplier: 3, potentialReward: 300, ownsDriver: false, status: 'LOCKED', lockAtMs: null, result: null, officialDriverFinish: null, adjustmentAmount: null, userId: 'u2', displayName: 'Private Name', teamName: 'Board Team' };
    expect(boardRow(c, () => 'Table Team', null)).toMatchObject({ who: 'Table Team', atRisk: '$100', result: 'Locked · pays $300 if it hits', tone: 'mut' });
    expect(boardRow({ ...c, stakeCurrency: 'POINTS', potentialReward: 60 }, () => null, null).result).toBe('Locked · pays +60 points if it hits');
    expect(boardRow(c, () => null, null).who).toBe('Board Team');
    expect(boardRow({ ...c, result: 'MISSED', adjustmentAmount: -100 }, () => null, null)).toMatchObject({ result: 'Missed −100 cash', tone: 'neg' });
  });
  it('never uses a forbidden word or the feature’s old name', () => {
    const lines = [settledResult(act('h', 'MOONSHOT_HIT', 'r')).text, settledResult(act('m', 'MOONSHOT_MISSED', 'r')).text, settledResult(act('v', 'MOONSHOT_VOID', 'r')).text, 'Locked · pays +60 points if it hits', 'Locked · pays $50 if it hits', netLine({ pointsCalls: 1, cashCalls: 1, netPoints: 1, netCash: -1 })!];
    for (const l of lines) { expect(usesForbiddenTerm(l), l).toBeNull(); expect(l.toLowerCase()).not.toContain('moonshot'); }
  });
});
