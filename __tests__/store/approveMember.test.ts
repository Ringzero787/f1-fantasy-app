/** F-223: an approval shows as soon as the server says yes, with one refresh behind it. */
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
const svc = { approveMember: jest.fn(), getPendingMembers: jest.fn(), getLeagueMembers: jest.fn(), getLeagueById: jest.fn(), getUserLeagues: jest.fn() };
jest.mock('../../src/services/league.service', () => ({ leagueService: new Proxy({}, { get: (_t, k: string) => (svc as Record<string, unknown>)[k] }) }));
jest.mock('../../src/services/errorLog.service', () => ({ errorLogService: { logError: jest.fn() } }));
jest.mock('../../src/store/auth.store', () => ({ useAuthStore: { getState: () => ({ isDemoMode: false, user: { id: 'owner' } }) } }));
jest.mock('../../src/store/remoteConfig.store', () => ({ useRemoteConfigStore: { getState: () => ({}) } }));
jest.mock('../../src/store/team.store', () => ({ useTeamStore: { getState: () => ({ userTeams: [], currentTeam: null }) } }));

import { useLeagueStore } from '../../src/store/league.store';

const row = (userId: string) => ({ id: userId, userId, leagueId: 'L1', displayName: userId }) as never;
const league = (id: string) => ({ id, name: id, memberCount: 4, maxMembers: 22 }) as never;
beforeEach(() => {
  Object.values(svc).forEach((f) => f.mockReset());
  useLeagueStore.setState({ currentLeague: league('L1'), leagues: [league('L1'), league('L2')], pendingMembers: [row('ann'), row('ben')], pendingCountsByLeague: { L1: 2, L2: 1 } });
});

it('is done before any list is read again, and each list is read once', async () => {
  svc.approveMember.mockResolvedValue(undefined);
  svc.getPendingMembers.mockReturnValue(new Promise(() => {})); // a slow line
  svc.getLeagueMembers.mockReturnValue(new Promise(() => {}));
  await useLeagueStore.getState().approveMember('L1', 'ann');
  const s = useLeagueStore.getState();
  expect(s.pendingMembers.map((m) => m.userId)).toEqual(['ben']);
  expect(s.pendingCountsByLeague).toEqual({ L1: 1, L2: 1 });
  expect([s.currentLeague?.memberCount, ...s.leagues.map((l) => l.memberCount)]).toEqual([5, 5, 4]);
  await new Promise((r) => setImmediate(r));
  expect([svc.getPendingMembers, svc.getLeagueMembers, svc.getLeagueById, svc.getUserLeagues].map((f) => f.mock.calls.length)).toEqual([1, 1, 0, 0]);
});

it('a refusal changes nothing and is passed on', async () => {
  svc.approveMember.mockRejectedValue(new Error('League is full'));
  await expect(useLeagueStore.getState().approveMember('L1', 'ann')).rejects.toThrow('League is full');
  expect(useLeagueStore.getState().pendingMembers).toHaveLength(2);
  expect(useLeagueStore.getState().currentLeague?.memberCount).toBe(4);
  expect(svc.getPendingMembers).not.toHaveBeenCalled();
});
