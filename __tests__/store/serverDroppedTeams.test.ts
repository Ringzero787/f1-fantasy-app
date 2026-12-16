/**
 * F-204: a team the server no longer has is dropped from the device.
 *
 * After the 2027 season wipe every player still saw their 2026 team: the store kept any local
 * team missing from the server's list. The list is now read from the server only, and a team of
 * this player that was held before the read and is absent from it goes.
 */

import type { FantasyTeam } from '../../src/types';
import { teamsServerLacks } from '../../src/utils/teamReconcile';

const getUserTeamsFromServer = jest.fn();
const syncTeams = jest.fn(async () => []);
const logError = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => store.get(k) ?? null),
      setItem: jest.fn(async (k: string, v: string) => void store.set(k, v)),
      removeItem: jest.fn(async (k: string) => void store.delete(k)),
    },
  };
});
jest.mock('../../src/services/team.service', () => ({
  teamService: {
    getUserTeamsFromServer: (...a: unknown[]) => getUserTeamsFromServer(...a),
    // the cache-tolerant read must not be what decides a deletion
    getUserTeams: () => { throw new Error('loadUserTeams must read from the server'); },
    syncTeams: (...a: unknown[]) => (syncTeams as (...x: unknown[]) => Promise<unknown[]>)(...a),
  },
}));
jest.mock('../../src/services/errorLog.service', () => ({
  errorLogService: { logError: (...a: unknown[]) => logError(...a) },
}));
jest.mock('../../src/store/auth.store', () => ({
  useAuthStore: { getState: () => ({ isDemoMode: false, user: { id: 'u1' } }) },
}));
jest.mock('../../src/store/admin.store', () => ({
  useAdminStore: { getState: () => ({ raceResults: {}, driverPrices: {}, constructorPrices: {}, getCompletedRaceCount: () => 0 }) },
}));
jest.mock('../../src/store/remoteConfig.store', () => ({
  useRemoteConfigStore: { getState: () => ({ races: [] }) },
}));

import { useTeamStore } from '../../src/store/team.store';

const team = (id: string, over: Record<string, unknown> = {}): FantasyTeam =>
  ({
    id, userId: 'u1', leagueId: null, name: `Team ${id}`,
    drivers: [], constructor: null, budget: 1000, totalSpent: 0, totalPoints: 0, lockedPoints: 0,
    aceDriverId: null, racesSinceTransfer: 0, isLocked: false,
    lockStatus: { isSeasonLocked: false, seasonLockRacesRemaining: 0, canModify: true },
    createdAt: new Date('2026-03-01T00:00:00Z'), updatedAt: new Date('2026-11-01T18:00:00Z'),
    ...over,
  }) as unknown as FantasyTeam;

const seed = (teams: FantasyTeam[], current: FantasyTeam | null = teams[0] ?? null) =>
  useTeamStore.setState({ userTeams: teams, currentTeam: current, isLoading: false, error: null });

beforeEach(() => { getUserTeamsFromServer.mockReset(); syncTeams.mockClear(); logError.mockReset(); });

describe('teamsServerLacks', () => {
  const held = new Set(['A', 'B', 'C']);
  it('names this player\'s teams that were held before the read and are not in the answer', () => {
    expect(teamsServerLacks([team('A'), team('B')], [{ id: 'B' }], 'u1', held).map((t) => t.id)).toEqual(['A']);
  });
  it('names nothing when the server has them all', () => {
    expect(teamsServerLacks([team('A')], [{ id: 'A' }, { id: 'Z' }], 'u1', held)).toEqual([]);
  });
  it('leaves a team that appeared while the read was in flight', () => {
    expect(teamsServerLacks([team('A'), team('NEW')], [], 'u1', held).map((t) => t.id)).toEqual(['A']);
  });
  it('leaves another account\'s team alone', () => {
    expect(teamsServerLacks([team('A', { userId: 'u2' })], [], 'u1', held)).toEqual([]);
  });
});

describe('loadUserTeams', () => {
  it('after a wipe: the server has no teams, so the device has none and no team is current', async () => {
    seed([team('A', { totalPoints: 3967 }), team('B')]);
    getUserTeamsFromServer.mockResolvedValue([]);
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().userTeams).toEqual([]);
    expect(useTeamStore.getState().currentTeam).toBeNull();
    expect(syncTeams).not.toHaveBeenCalled();
  });

  it('drops only the missing team and moves the current team to one that exists', async () => {
    seed([team('A'), team('B')]);
    getUserTeamsFromServer.mockResolvedValue([team('B', { totalPoints: 12 })]);
    await useTeamStore.getState().loadUserTeams('u1');
    const s = useTeamStore.getState();
    expect(s.userTeams.map((t) => t.id)).toEqual(['B']);
    expect(s.currentTeam?.id).toBe('B');
    expect(s.currentTeam?.totalPoints).toBe(12);
  });

  it('keeps every team when the server cannot be reached', async () => {
    seed([team('A'), team('B')]);
    getUserTeamsFromServer.mockRejectedValue(new Error('unavailable'));
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().userTeams.map((t) => t.id)).toEqual(['A', 'B']);
    expect(useTeamStore.getState().currentTeam?.id).toBe('A');
    expect(logError).toHaveBeenCalledWith('loadUserTeams', expect.any(Error));
  });

  it('keeps a team created while the read was in flight', async () => {
    seed([team('A')]);
    getUserTeamsFromServer.mockImplementation(async () => {
      useTeamStore.setState({ userTeams: [...useTeamStore.getState().userTeams, team('NEW')] });
      return [team('A')];
    });
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().userTeams.map((t) => t.id)).toEqual(['A', 'NEW']);
  });

  it('drops a current team that is held outside the list', async () => {
    seed([], team('A'));
    getUserTeamsFromServer.mockResolvedValue([]);
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().currentTeam).toBeNull();
  });

  it('drops a team with edits still waiting to be pushed: they had nowhere to go', async () => {
    seed([team('A', { dirtyKeys: ['name'] })]);
    getUserTeamsFromServer.mockResolvedValue([]);
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().userTeams).toEqual([]);
    expect(syncTeams).not.toHaveBeenCalled();
  });

  it('never makes another account\'s held team the current one', async () => {
    const other = team('X', { userId: 'u2' });
    // the pre-read filter narrows the list to this player only when it changes its length, so a
    // read that arrives after an account switch can still find the other account's team in it
    getUserTeamsFromServer.mockImplementation(async () => {
      useTeamStore.setState({ userTeams: [other, ...useTeamStore.getState().userTeams] });
      return [];
    });
    seed([team('A')]);
    await useTeamStore.getState().loadUserTeams('u1');
    const s = useTeamStore.getState();
    expect(s.userTeams.map((t) => t.id)).toEqual(['X']);
    expect(s.currentTeam).toBeNull();
  });

  it('still adds a team the server has and the device does not', async () => {
    seed([]);
    getUserTeamsFromServer.mockResolvedValue([team('S')]);
    await useTeamStore.getState().loadUserTeams('u1');
    expect(useTeamStore.getState().userTeams.map((t) => t.id)).toEqual(['S']);
    expect(useTeamStore.getState().currentTeam?.id).toBe('S');
  });
});

describe('the read that decides a deletion', () => {
  const fs = jest.requireActual('fs') as typeof import('fs');
  const path = jest.requireActual('path') as typeof import('path');
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '../../src', f), 'utf8');
  it('is the server-only read in the service, and the one loadUserTeams uses', () => {
    const service = src('services/team.service.ts');
    const body = service.slice(service.indexOf('async getUserTeamsFromServer'), service.indexOf('async getLeagueTeams'));
    expect(body).toContain("getDocsFromServer(query(teamsCollection, where('userId', '==', userId)))");
    expect(body).not.toMatch(/[^a-zA-Z]getDocs\(/);
    const store = src('store/team.store.ts');
    const load = store.slice(store.indexOf('loadUserTeams: async'), store.indexOf('// Select a team from userTeams'));
    expect(load).toContain('teamService.getUserTeamsFromServer(userId)');
    expect(load).not.toContain('teamService.getUserTeams(');
  });
});
