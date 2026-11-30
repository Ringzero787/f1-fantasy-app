/**
 * F-181: the owner card on the LEAGUE tab and the manager's LEAGUE SIZE row.
 */
import { approvedCount, leagueCapacity, leagueSizeValue, managedLeague, ownerCardLabel, ownerCardVisible } from '../../src/simple/grid/ownerLeague';

const NOW = Date.UTC(2026, 10, 30, 12);
const LATER = NOW + 30 * 86400000;

describe('ownerCardVisible', () => {
  it('shows only for the signed-in owner of an approved league', () => {
    expect(ownerCardVisible({ isOwner: true, demo: false, pending: false })).toBe(true);
    expect(ownerCardVisible({ isOwner: false, demo: false, pending: false })).toBe(false);
    expect(ownerCardVisible({ isOwner: true, demo: true, pending: false })).toBe(false);
    expect(ownerCardVisible({ isOwner: true, demo: false, pending: true })).toBe(false);
  });
});

describe('counts', () => {
  const league = { id: 'L1', memberCount: 4 };
  it('takes the loaded members of this league, or the stored count if higher', () => {
    const members = [{ leagueId: 'L1' }, { leagueId: 'L1' }, { leagueId: 'L2' }];
    expect(approvedCount(members, league)).toBe(4);
    expect(approvedCount([...members, { leagueId: 'L1' }, { leagueId: 'L1' }, { leagueId: 'L1' }], league)).toBe(5);
    expect(approvedCount([], { id: 'L1', memberCount: 0 })).toBe(0);
  });
  it('capacity is maxMembers, or 22 + paid slots while chartered', () => {
    expect(leagueCapacity({ maxMembers: 25 }, NOW)).toBe(25);
    expect(leagueCapacity({ maxMembers: 0 }, NOW)).toBe(22);
    const chartered = { chartered: true, charter: { season: '2026', expiresAt: LATER, buyerId: 'o', source: 'play' as const, ref: 'r', purchasedAt: 0 } };
    expect(leagueCapacity({ maxMembers: 50, paidSlots: 3, ...chartered }, NOW)).toBe(25);
  });
});

describe('copy', () => {
  it('the owner card', () => {
    expect(ownerCardLabel(7, 22)).toBe('LEAGUE · 7/22 PLAYERS · MANAGE ›');
  });
  it('the LEAGUE SIZE row', () => {
    expect(leagueSizeValue(7, 22, 3, '$4.99')).toBe('7/22 · +3 · $4.99');
  });
});

describe('managedLeague', () => {
  const leagues = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
  it('prefers the league named in the route', () => {
    expect(managedLeague(leagues, 'C', 'B')?.id).toBe('C');
  });
  it('falls back to the team league when the routed one is not the user\'s', () => {
    expect(managedLeague(leagues, 'Z', 'B')?.id).toBe('B');
  });
  it('then the first league, and null when the team league is gone', () => {
    expect(managedLeague(leagues, undefined, null)?.id).toBe('A');
    expect(managedLeague(leagues, undefined, 'Z')).toBeNull();
    expect(managedLeague([], 'A', null)).toBeNull();
  });
});
