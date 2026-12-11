import { boardCountLine, boardSummary, boardTopLine, moonshotFeedInputs, netLine, raceHeading, raceSummaryLine, seasonMoonshotSummary } from '../../src/simple/grid/moonshotSeason';
import { parseMoonshotConfig, stakeLimits, stakeOptions, usesForbiddenTerm, MOONSHOT_COPY, type ActivityEntry } from '../../src/simple/grid/moonshot';

let seq = 0;
const entry = (over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: `a${++seq}`, type: 'MOONSHOT_MISSED', userId: 'u1', driverId: 'hadjar', predictionType: 'PODIUM', predictionTarget: null, officialDriverFinish: 9,
  stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 2.5, modelProbability: 0.3, adjustmentAmount: -100, raceId: 'qatar_2026', roundNumber: 24, raceName: 'Qatar Grand Prix', createdAtMs: 1_000, ...over,
});
const hit = (over: Partial<ActivityEntry> = {}) => entry({ type: 'MOONSHOT_HIT', officialDriverFinish: 3, adjustmentAmount: 250, ...over });
const voided = (over: Partial<ActivityEntry> = {}) => entry({ type: 'MOONSHOT_VOID', officialDriverFinish: null, adjustmentAmount: 0, ...over });

describe('seasonMoonshotSummary', () => {
  it('groups by race, newest round first, and counts hits, misses and voids', () => {
    const s = seasonMoonshotSummary([
      entry({ raceId: 'vegas_2026', roundNumber: 23, raceName: 'Las Vegas Grand Prix' }),
      hit(), entry(), voided(),
      hit({ raceId: 'vegas_2026', roundNumber: 23, raceName: 'Las Vegas Grand Prix', adjustmentAmount: 125 }),
    ]);
    expect(s.races.map((r) => r.raceId)).toEqual(['qatar_2026', 'vegas_2026']);
    expect(s.races[0]).toMatchObject({ round: 24, calls: 3, hits: 1, misses: 1, voids: 1, netPoints: 150, pointsCalls: 2, cashCalls: 0, netCash: 0 });
    expect(s.races[1]).toMatchObject({ round: 23, calls: 2, hits: 1, misses: 1, netPoints: 25 });
    expect([s.calls, s.hits, s.misses, s.voids, s.netPoints]).toEqual([5, 2, 2, 1, 175]);
  });

  it('a 22-team league calling the same race stays one race line', () => {
    const calls = Array.from({ length: 22 }, (_, i) => (i % 4 === 0
      ? hit({ userId: `u${i}`, adjustmentAmount: 100 + i, modelProbability: 0.5 - i / 100 })
      : entry({ userId: `u${i}`, adjustmentAmount: -50 })));
    const s = seasonMoonshotSummary(calls);
    expect(s.races).toHaveLength(1);
    const g = s.races[0];
    expect([g.calls, g.hits, g.misses]).toEqual([22, 6, 16]);
    expect(g.netPoints).toBe([0, 4, 8, 12, 16, 20].reduce((n, i) => n + 100 + i, 0) - 16 * 50);
    // the call of the race is the hit the model gave the least chance (as the round report picks it)
    expect(g.bestHit?.userId).toBe('u20');
    expect(raceSummaryLine(g)).toBe(`RD 24 · QATAR · 22 CALLED · 6 HIT · NET ${g.netPoints > 0 ? '+' : '−'}${Math.abs(g.netPoints).toLocaleString()} PTS`);
  });

  it('keeps points and cash apart', () => {
    const s = seasonMoonshotSummary([
      hit({ stakeCurrency: 'POINTS', adjustmentAmount: 2_500 }),
      entry({ stakeCurrency: 'CASH', adjustmentAmount: -100 }),
      hit({ stakeCurrency: 'CASH', adjustmentAmount: 40 }),
      entry({ stakeCurrency: 'POINTS', adjustmentAmount: -350 }),
    ]);
    const g = s.races[0];
    expect([g.netPoints, g.netCash, g.pointsCalls, g.cashCalls]).toEqual([2_150, -60, 2, 2]);
    expect(netLine(g)).toBe('NET +2,150 PTS · −60 CASH');
    expect(raceSummaryLine(g)).toBe('RD 24 · QATAR · 4 CALLED · 2 HIT · NET +2,150 PTS · −60 CASH');
    expect(netLine({ pointsCalls: 0, cashCalls: 1, netPoints: 0, netCash: 0 })).toBe('NET 0 CASH');
  });

  it('shows no net when every call was void, and leaves out unknown kinds and duplicates', () => {
    const v = voided({ id: 'dup' });
    const s = seasonMoonshotSummary([v, v, entry({ type: 'LEAGUE_JOINED' }), entry({ raceId: '' })]);
    expect(s.races).toHaveLength(1);
    expect(s.races[0]).toMatchObject({ calls: 1, voids: 1 });
    expect(netLine(s.races[0])).toBeNull();
    expect(raceSummaryLine(s.races[0])).toBe('RD 24 · QATAR · 1 CALLED · 0 HIT');
  });

  it('fills round and name from the calendar and keeps the newest race\'s season only', () => {
    const races = [
      { id: 'abu_dhabi_2025', name: 'Abu Dhabi Grand Prix', round: 24, seasonId: '2025' },
      { id: 'qatar_2026', name: 'Qatar Grand Prix', round: 24, seasonId: '2026' },
      { id: 'vegas_2026', name: 'Las Vegas Grand Prix', round: 23, seasonId: '2026' },
    ];
    const s = seasonMoonshotSummary([
      entry({ raceId: 'vegas_2026', roundNumber: null, raceName: null, createdAtMs: 500 }),
      entry({ raceId: 'abu_dhabi_2025', roundNumber: 24, raceName: null, createdAtMs: 1 }),
      hit({ createdAtMs: 900 }),
    ], races);
    expect(s.races.map((r) => raceHeading(r))).toEqual(['RD 24 · QATAR', 'RD 23 · LAS VEGAS']);
    expect(s.calls).toBe(2);
  });

  it('a new season\'s early round beats last season\'s late round, and the old season is dropped', () => {
    // no calendar entry for either: the season comes from the race id
    const s = seasonMoonshotSummary([
      entry({ raceId: 'abu_dhabi_2026', roundNumber: 24, raceName: 'Abu Dhabi Grand Prix', createdAtMs: 100 }),
      hit({ raceId: 'monaco_2027', roundNumber: 13, raceName: 'Monaco Grand Prix', createdAtMs: 900 }),
      entry({ raceId: 'spain_2027', roundNumber: 12, raceName: 'Spain Grand Prix', createdAtMs: 800 }),
    ]);
    expect(s.races.map((r) => r.raceId)).toEqual(['monaco_2027', 'spain_2027']);
    // the calendar's seasonId decides when it knows the race
    const c = seasonMoonshotSummary([
      entry({ raceId: 'r24', roundNumber: 24 }), hit({ raceId: 'r13', roundNumber: 13 }),
    ], [{ id: 'r24', seasonId: '2026' }, { id: 'r13', seasonId: '2027' }]);
    expect(c.races.map((r) => r.raceId)).toEqual(['r13']);
  });

  it('is empty for no activity', () => {
    expect(seasonMoonshotSummary([])).toMatchObject({ races: [], calls: 0, netPoints: 0, netCash: 0 });
    expect(raceHeading({ raceId: 'mystery_2026', round: null, raceName: null })).toBe('MYSTERY_2026');
  });
});

describe('pre-race board summary', () => {
  const b = (id: string, potentialReward: number, stakeCurrency: 'POINTS' | 'CASH') => ({ id, potentialReward, stakeCurrency });
  it('counts the calls and names the biggest points reward first', () => {
    expect(boardSummary([b('x', 250, 'CASH'), b('y', 1_000, 'POINTS'), b('z', 125, 'POINTS')])).toEqual({ count: 3, top: b('y', 1_000, 'POINTS') });
    expect(boardSummary([b('x', 250, 'CASH')]).top?.id).toBe('x');
    expect(boardSummary([])).toEqual({ count: 0, top: null });
    expect(boardCountLine(1)).toBe('🛞 1 UNDERCUT CALLED');
    expect(boardCountLine(9)).toBe('🛞 9 UNDERCUTS CALLED');
    expect(boardTopLine(b('y', 1_000, 'POINTS'), 'Late Brakers')).toBe('TOP: +1,000 POINTS · LATE BRAKERS');
  });
});

describe('stake cap (maxSingleRewardPoints)', () => {
  const stakes = stakeOptions([50, 100, 200]);
  it('parses the cap with the server default', () => {
    expect(parseMoonshotConfig({}).maxSingleRewardPoints).toBe(1000);
    expect(parseMoonshotConfig({ maxSingleRewardPoints: 300 }).maxSingleRewardPoints).toBe(300);
    expect(parseMoonshotConfig({ maxSingleRewardPoints: 'lots' }).maxSingleRewardPoints).toBe(1000);
  });
  it('greys POINTS stakes whose rounded reward passes the cap', () => {
    const r = stakeLimits(stakes, 'POINTS', 4, 300);
    expect(r.stakes.map((s) => [s.amount, s.disabled])).toEqual([[50, false], [100, true], [200, true]]);
    expect(r.stakes[0].label).toBe('CAUTIOUS');
    expect([r.anyDisabled, r.noneFit]).toEqual([true, false]);
    // exactly at the cap is allowed; the server rounds the same way (149 × 2.015 = 300.2 → 300)
    expect(stakeLimits([{ amount: 149 }], 'POINTS', 2.015, 300).stakes[0].disabled).toBe(false);
    expect(stakeLimits([{ amount: 150 }], 'POINTS', 2.005, 300).stakes[0].disabled).toBe(true);
  });
  it('says so when no stake fits', () => {
    expect(stakeLimits(stakes, 'POINTS', 8, 300)).toMatchObject({ anyDisabled: true, noneFit: true });
  });
  it('leaves cash, an unknown multiplier and an empty list alone', () => {
    expect(stakeLimits(stakes, 'CASH', 8, 300).anyDisabled).toBe(false);
    expect(stakeLimits(stakes, 'POINTS', null, 300).anyDisabled).toBe(false);
    expect(stakeLimits([], 'POINTS', 8, 300)).toMatchObject({ anyDisabled: false, noneFit: false });
  });
  it('the new copy keeps to the design\'s words', () => {
    for (const key of ['maxReward', 'noStakeFits'] as const) expect(usesForbiddenTerm(MOONSHOT_COPY[key])).toBeNull();
  });
});

describe('moonshotFeedInputs (LEAGUE tab gate)', () => {
  const board = [{ raceId: 'abu_dhabi_2026', id: 'b1' }, { raceId: 'qatar_2026', id: 'b2' }];
  const activity = [hit()];
  const base = { enabled: true, availability: 'open', nextRaceId: 'abu_dhabi_2026', leagueId: 'L1', board, activity, activityFor: 'L1' };
  it('shows nothing while Moonshot is off or there is no league', () => {
    expect(moonshotFeedInputs({ ...base, enabled: false })).toEqual({ show: false, board: [], activity: [] });
    expect(moonshotFeedInputs({ ...base, leagueId: null }).show).toBe(false);
  });
  it('shows only the next race\'s board while it is open', () => {
    expect(moonshotFeedInputs(base)).toEqual({ show: true, board: [board[0]], activity });
  });
  it('after the season (no next race, Moonshot locked) the season card still shows', () => {
    expect(moonshotFeedInputs({ ...base, availability: 'locked', nextRaceId: null })).toEqual({ show: true, board: [], activity });
  });
  it('never shows another league\'s history', () => {
    expect(moonshotFeedInputs({ ...base, activityFor: 'L2' }).activity).toEqual([]);
    expect(moonshotFeedInputs({ ...base, activityFor: null }).activity).toEqual([]);
  });
});
