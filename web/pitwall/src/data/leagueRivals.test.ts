import { describe, expect, it } from 'vitest';
import { currentLineup, lineupFromSnapshot, ownershipCells, teamSeasonPoints, toLeagueTeam, toRaceSnapshot } from './leagueRivals';

const names = { driver: (id: string) => ({ drv_a: 'Arlo', drv_b: 'Bex', drv_c: 'Cato' } as Record<string, string>)[id] ?? id, constructor: (id: string) => (id === 'ctor_x' ? 'Xeno Racing' : id) };

describe('race snapshots', () => {
  const stored = {
    raceId: 'r19_2026', round: 19,
    roster: { drivers: [{ driverId: 'drv_a', racesHeld: 3 }, { driverId: 'drv_b', isReservePick: true }, { nope: 1 }], constructor: { constructorId: 'ctor_x' }, aceDriverId: 'drv_a' },
    phases: { qualifying: { points: 12, entities: { drv_a: 8, ctor_x: 4 } }, race: { points: 60, entities: { drv_a: 40, drv_b: 10, ctor_x: 15, bad: 'x' }, adjustment: -5 } },
  };
  it('reads the recorded roster and sums each pick over the weekend, high to low, as the app’s recap does', () => {
    const snap = toRaceSnapshot(stored)!;
    expect(snap.drivers.map((d) => d.id)).toEqual(['drv_a', 'drv_b']);
    const l = lineupFromSnapshot(snap, names);
    expect(l.picks.map((p) => [p.name, p.points, p.isAce, p.isReserve, p.isConstructor])).toEqual([
      ['Arlo', 48, true, false, false], ['Xeno Racing', 19, false, false, true], ['Bex', 10, false, true, false],
    ]);
    expect([l.total, l.adjustment, l.open]).toEqual([72, -5, 3]);
  });
  it('is null for anything that is not a snapshot, and a bare roster has no constructor', () => {
    expect(toRaceSnapshot(null)).toBeNull();
    expect(toRaceSnapshot({ round: 3 })).toBeNull();
    expect(toRaceSnapshot({ raceId: 'r', roster: {} })!.constructor).toBeNull();
  });
});

describe('league teams', () => {
  it('reads the lineup held now and the season total (active + banked + Undercut)', () => {
    const t = toLeagueTeam('t1', { userId: 'u1', name: 'Apex', drivers: [{ driverId: 'drv_a', name: 'A. Arlo' }, { driverId: 'drv_z', shortName: 'Zed' }, null], constructor: { constructorId: 'ctor_x', name: 'Xeno' }, aceDriverId: 'drv_a', totalPoints: 100, lockedPoints: 400, moonshotPoints: -50 })!;
    expect(t.seasonPoints).toBe(450);
    expect(currentLineup(t, names).map((p) => [p.name, p.isAce, p.points])).toEqual([['Arlo', true, null], ['Zed', false, null], ['Xeno Racing', false, null]]);
    expect(toLeagueTeam('t2', { name: 'No owner' })).toBeNull();
    expect(toLeagueTeam('t3', { userId: 'u3' })!.ctor).toBeNull();
    expect(teamSeasonPoints({ totalPoints: 'x' })).toBe(0);
  });
});

describe('ownershipCells', () => {
  it('lists every entity with its share (0% included), marks yours and the rival’s, highest first', () => {
    const cells = ownershipCells({ drv_a: 80, ctor_x: 80, drv_b: 140, ghost: 10 },
      { drivers: [{ id: 'drv_a', name: 'Arlo' }, { id: 'drv_b', name: 'Bex' }, { id: 'drv_c', name: 'Cato' }], constructors: [{ id: 'ctor_x', name: 'Xeno Racing' }] },
      ['drv_a'], ['drv_b']);
    expect(cells.map((c) => [c.id, c.pct, c.mine, c.theirs])).toEqual([
      ['drv_b', 100, false, true], ['drv_a', 80, true, false], ['ctor_x', 80, false, false], ['ghost', 10, false, false], ['drv_c', 0, false, false],
    ]);
  });
});
