import { formatCountdown, formatLockStatus, formatRoundStatus, seasonProgress, seasonRoundTotal } from '../../src/simple/grid/lockStatus';
import { contractDots } from '../../src/simple/grid/contractDots';
import { computeTiles, lineupStatus, openSlotCount, rosterRacePoints, tileNameSize, trendOf } from '../../src/simple/grid/tileState';
import type { FantasyTeam } from '../../src/types';

const H = 60 * 60 * 1000;
const now = new Date('2026-09-18T12:00:00Z');

describe('lock status', () => {
  it('counts down in days and hours before the lock', () => {
    expect(formatLockStatus({
      isLocked: false, lockTime: new Date(now.getTime() + 2 * 24 * H + 14 * H + 20 * 60000),
      qualifyingTime: null, raceStartTime: null, hasNextRace: true, now,
    })).toBe('LOCKS IN 2D 14H');
  });
  it('drops to minutes inside the last hour', () => {
    expect(formatCountdown(45 * 60000)).toBe('45M');
    expect(formatCountdown(3 * H + 5 * 60000)).toBe('3H');
    expect(formatCountdown(0)).toBe('NOW');
  });
  it('shows quali, then race, then racing once locked', () => {
    const base = { isLocked: true, lockTime: new Date(now.getTime() - H), hasNextRace: true, now };
    expect(formatLockStatus({ ...base, qualifyingTime: new Date(now.getTime() + 9 * H), raceStartTime: new Date(now.getTime() + 30 * H) })).toBe('LOCKED · QUALI IN 9H');
    expect(formatLockStatus({ ...base, qualifyingTime: new Date(now.getTime() - H), raceStartTime: new Date(now.getTime() + 2 * H) })).toBe('LOCKED · RACE IN 2H');
    expect(formatLockStatus({ ...base, qualifyingTime: new Date(now.getTime() - H), raceStartTime: new Date(now.getTime() - H) })).toBe('LOCKED · RACING');
  });
  it('reports the season over with no next race', () => {
    expect(formatLockStatus({ isLocked: true, lockTime: null, qualifyingTime: null, raceStartTime: null, hasNextRace: false, now })).toBe('SEASON OVER');
  });
  // F-136: results in, calendar already on the next round, server still holding the roster
  describe('held by the server after results', () => {
    const open = { isLocked: false, lockTime: new Date(now.getTime() + 5 * 24 * H), qualifyingTime: null, raceStartTime: null, hasNextRace: true, now };
    it('counts down to the stamped unlock instead of the next lock', () => {
      expect(formatLockStatus({ ...open, serverLocked: true, serverUnlockAt: new Date(now.getTime() + 45 * 60000) })).toBe('REOPENS IN 45M');
    });
    it('says the sweep is due once the stamp has passed or is missing', () => {
      expect(formatLockStatus({ ...open, serverLocked: true, serverUnlockAt: new Date(now.getTime() - 60000) })).toBe('REOPENING SOON');
      expect(formatLockStatus({ ...open, serverLocked: true, serverUnlockAt: null })).toBe('REOPENING SOON');
      expect(formatLockStatus({ ...open, serverLocked: true })).toBe('REOPENING SOON');
    });
    it('withholds the countdown while the stamp is still the pre-scoring failsafe', () => {
      expect(formatLockStatus({ ...open, serverLocked: true, resultsPending: true, serverUnlockAt: null })).toBe('RESULTS PENDING');
    });
    it('names a season lock rather than promising a reopen', () => {
      expect(formatLockStatus({ ...open, serverLocked: true, seasonLocked: true, serverUnlockAt: new Date(now.getTime() + H) })).toBe('SEASON LOCKED');
    });
    it('defers to the calendar while the weekend is actually locked', () => {
      expect(formatLockStatus({ ...open, isLocked: true, qualifyingTime: new Date(now.getTime() - H), raceStartTime: new Date(now.getTime() + 2 * H), serverLocked: true })).toBe('LOCKED · RACE IN 2H');
    });
    it('leaves an open team alone', () => {
      expect(formatLockStatus({ ...open, serverLocked: false, serverUnlockAt: new Date(now.getTime() + H) })).toBe('LOCKS IN 5D 0H');
    });
  });
  it('formats the round line and progress', () => {
    expect(formatRoundStatus(17, 24, 'Baku')).toBe('RD 17 / 24 · BAKU');
    expect(formatRoundStatus(17, 24, '')).toBe('RD 17 / 24');
    // F-157: no round yet → the app's season, never the device clock's year
    expect(formatRoundStatus(null, 0, null, '2026')).toBe('SEASON 2026');
    expect(formatRoundStatus(null, 0)).toBe('SEASON');
    expect(seasonProgress(16, 24)).toBeCloseTo(0.6667, 3);
    expect(seasonProgress(30, 24)).toBe(1);
  });
});

describe('contract dots', () => {
  it('fills the races left and hollows the used ones', () => {
    expect(contractDots(4, 1)).toEqual({ length: 4, left: 3, critical: false, dots: ['on', 'on', 'on', 'off'] });
  });
  it('turns red with one race left', () => {
    expect(contractDots(3, 2)).toEqual({ length: 3, left: 1, critical: true, dots: ['last', 'off', 'off'] });
  });
  it('falls back to the default contract and clamps', () => {
    expect(contractDots(undefined, undefined, 3).dots).toEqual(['on', 'on', 'on']);
    expect(contractDots(2, 5).left).toBe(0);
  });
});

describe('tiles', () => {
  const team = {
    id: 't1', userId: 'u1', leagueId: null, name: 'Apex', budget: 100, totalSpent: 900, totalPoints: 1284,
    isLocked: false, aceDriverId: 'fiorini',
    drivers: [
      { driverId: 'varga', name: 'Rafael Varga', shortName: 'VAR', constructorId: 'apex', purchasePrice: 400, currentPrice: 420, pointsScored: 312, racesHeld: 0, contractLength: 4 },
      { driverId: 'kowalczyk', name: 'Tomasz Kowalczyk', shortName: 'KOW', constructorId: 'cobalt_racing', purchasePrice: 400, currentPrice: 420, pointsScored: 251, racesHeld: 2, contractLength: 3 },
      { driverId: 'lindqvist', name: 'Sander Lindqvist', shortName: 'BAK', constructorId: 'silverline', purchasePrice: 100, currentPrice: 90, pointsScored: 62, racesHeld: 0, contractLength: 3, isReservePick: true },
      { driverId: 'fiorini', name: 'Mateo Fiorini', shortName: 'FIO', constructorId: 'scarlet_gp', purchasePrice: 300, currentPrice: 300, pointsScored: 224, racesHeld: 1, contractLength: 4 },
    ],
    constructor: { constructorId: 'apex', name: 'Apex Motorsport', purchasePrice: 200, currentPrice: 210, pointsScored: 610, racesHeld: 1, contractLength: 4 },
  } as unknown as FantasyTeam;
  const ctx = {
    teamSize: 5, defaultContract: 3, showCarNumbers: true,
    lastRace: { varga: 25, kowalczyk: 12, lindqvist: 0, fiorini: 15, apex: 43 },
    prevRace: { varga: 18, kowalczyk: 15, lindqvist: 6, fiorini: 12, apex: 43 },
    numbers: { varga: 4, kowalczyk: 1, lindqvist: 12, fiorini: 16 },
    constructorNames: { apex: 'Apex' },
  };

  it('lays out drivers, open slots, then the constructor', () => {
    const tiles = computeTiles(team, ctx);
    expect(tiles.map((t) => t.kind)).toEqual(['driver', 'driver', 'driver', 'driver', 'empty', 'constructor']);
    expect(openSlotCount(tiles)).toBe(1);
    expect(lineupStatus(1, false)).toEqual({ text: '1 OPEN', accent: true });
    expect(lineupStatus(0, false)).toEqual({ text: 'SET', accent: false });
    expect(lineupStatus(1, true)).toEqual({ text: 'LOCKED', accent: false });
  });
  it('derives number, name size, auto, ace, dots and trend per tile', () => {
    const [varga, ver, ant, lec, , mcl] = computeTiles(team, ctx);
    expect(varga).toMatchObject({ name: 'Varga', nameSize: 19, tag: '04', trend: { glyph: '▲', last: 25 }, dots: { left: 4 } });
    expect(ver).toMatchObject({ name: 'Kowalczyk', nameSize: 15, tag: '01', trend: { glyph: '▼' }, dots: { left: 1, critical: true } });
    expect(ant).toMatchObject({ name: 'Lindqvist', nameSize: 15, auto: true, trend: { glyph: '▼', last: 0 } });
    expect(lec).toMatchObject({ ace: true, dots: { left: 3 } });
    expect(mcl).toMatchObject({ kind: 'constructor', name: 'Apex', trend: { glyph: '•', last: 43 } });
  });
  it('hides car numbers when asked and reads flat with no history', () => {
    const [varga] = computeTiles(team, { ...ctx, showCarNumbers: false, prevRace: {} });
    expect(varga).toMatchObject({ tag: '', trend: { glyph: '•', last: 25 } });
    expect(trendOf(null, 5).last).toBeNull();
    expect(tileNameSize('Moreira')).toBe(19);
    expect(tileNameSize('Castelli')).toBe(17);
  });
  it('offers Ace only to picks at or under the price cap, by live price', () => {
    const capped = { ...ctx, aceMaxPrice: 200, prices: { varga: 150, fiorini: 250 } };
    const tiles = computeTiles(team, capped);
    const by: Record<string, boolean> = {};
    for (const t of tiles) if (t.kind !== 'empty') by[t.id] = t.aceEligible;
    expect(by.varga).toBe(true);        // live $150 beats the roster's $420
    expect(by.fiorini).toBe(false);     // live $250
    expect(by.kowalczyk).toBe(false);   // no live price → roster currentPrice 420
    expect(by.lindqvist).toBe(true);    // roster currentPrice 90
    expect(computeTiles(team, ctx).every((t) => t.kind === 'empty' || t.aceEligible)).toBe(true); // no cap given
  });
  it('sums roster points for the last race', () => {
    expect(rosterRacePoints(team, ctx.lastRace)).toBe(25 + 12 + 0 + 15 + 43);
    expect(rosterRacePoints(team, {})).toBeNull();
  });
  it('reads SET with no open slots for a full lineup', () => {
    const full = { ...team, drivers: [...team.drivers, { driverId: 'moreira', name: 'Eli Moreira', shortName: 'MAR', constructorId: 'apex', purchasePrice: 300, currentPrice: 300, pointsScored: 298, racesHeld: 0, contractLength: 3 }] } as unknown as FantasyTeam;
    const tiles = computeTiles(full, ctx);
    expect(tiles).toHaveLength(6);
    expect(openSlotCount(tiles)).toBe(0);
    expect(lineupStatus(openSlotCount(tiles), false)).toEqual({ text: 'SET', accent: false });
  });
  it('shows six open slots for a fresh team', () => {
    const fresh = { ...team, drivers: [], constructor: null } as unknown as FantasyTeam;
    expect(openSlotCount(computeTiles(fresh, ctx))).toBe(6);
  });
});

describe('seasonRoundTotal', () => {
  // The real 2026 shape: round 4 has no doc, Saudi (round 5) is on file as cancelled, the last round is 25.
  const races2026 = [
    ...[1, 2, 3, ...Array.from({ length: 19 }, (_, i) => i + 6)].map((round) => ({ round, seasonId: '2026', status: 'completed' })),
    { round: 5, seasonId: '2026', status: 'cancelled' },
    { round: 25, seasonId: '2026', status: 'upcoming' },
    { round: 3, seasonId: '2025', status: 'completed' },
    { round: 30, seasonId: '2027', status: 'upcoming' },
  ];
  it('is the last round number: RD 25 / 25 at Abu Dhabi, not 25 / 24', () => {
    expect(races2026.filter((r) => r.seasonId === '2026')).toHaveLength(24);
    expect(seasonRoundTotal(races2026, '2026')).toBe(25);
    expect(formatRoundStatus(25, seasonRoundTotal(races2026, '2026'), 'Abu Dhabi')).toBe('RD 25 / 25 · ABU DHABI');
  });
  it('keeps a cancelled last round in the total', () => {
    expect(seasonRoundTotal([{ round: 1, seasonId: '2026' }, { round: 2, seasonId: '2026', status: 'cancelled' }], '2026')).toBe(2);
  });
  it('falls back to the highest round, then the count, when the season has no rounds', () => {
    expect(seasonRoundTotal([{ round: 2 }, { round: 7 }], null)).toBe(7);
    expect(seasonRoundTotal([{ seasonId: '2026' }, { round: null, seasonId: '2026' }], '2026')).toBe(2);
    expect(seasonRoundTotal([], '2026')).toBe(0);
  });
});
