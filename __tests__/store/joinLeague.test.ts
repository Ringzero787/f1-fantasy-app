/** F-223: joining goes to the server in one call, with the app's own steps only when the server lacks it. */
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
const call = jest.fn();
jest.mock('../../src/services/playerCall', () => ({ playerCallable: () => (data: unknown) => call(data) }));
jest.mock('../../src/config/firebase', () => ({ db: {}, functions: {}, httpsCallable: () => jest.fn(), firebaseAuth: {} }));
jest.mock('firebase/firestore', () => new Proxy({}, { get: () => jest.fn(() => ({})) }));
jest.mock('expo-crypto', () => ({}));
jest.mock('../../src/services/errorLog.service', () => ({ errorLogService: { logError: jest.fn() } }));
jest.mock('../../src/store/auth.store', () => ({ useAuthStore: { getState: () => ({ isDemoMode: false, user: { id: 'ann' } }) } }));
jest.mock('../../src/store/remoteConfig.store', () => ({ useRemoteConfigStore: { getState: () => ({}) } }));
const mockTeams = { userTeams: [] as Array<{ id: string; leagueId: string | null }>, currentTeam: null as { id: string; leagueId: string | null } | null };
jest.mock('../../src/store/team.store', () => ({ useTeamStore: { getState: () => mockTeams, setState: (f: (s: typeof mockTeams) => object) => Object.assign(mockTeams, f(mockTeams)) } }));

import { leagueService } from '../../src/services/league.service';
import { useLeagueStore } from '../../src/store/league.store';
import { joinByCodeAndAttach } from '../../src/simple/grid/joinLeague';

const L1 = { id: 'L1', name: 'Paddock Pals', memberCount: 1, maxMembers: 22 } as never;
const attach = jest.fn(async () => {});
const go = () => joinByCodeAndAttach('ABC12345', 'ann', 'Ann', 'T', attach);
const err = (code: string, message: string) => Object.assign(new Error(message), { code: `functions/${code}` });
let oldJoin: jest.SpyInstance; let read: jest.SpyInstance;

beforeEach(() => {
  jest.restoreAllMocks(); call.mockReset(); attach.mockClear();
  useLeagueStore.setState({ leagues: [], currentLeague: null, pendingLeagueIds: [], error: null, loadUserLeagues: jest.fn(async () => true) });
  mockTeams.userTeams = [{ id: 'T', leagueId: null }, { id: 'T2', leagueId: null }]; mockTeams.currentTeam = mockTeams.userTeams[0];
  read = jest.spyOn(leagueService, 'getLeagueById').mockResolvedValue(L1);
  jest.spyOn(leagueService, 'getLeagueByCode').mockResolvedValue(L1);
  oldJoin = jest.spyOn(leagueService, 'joinLeague').mockResolvedValue({ status: 'approved' } as never);
});

it('one call brings the team in; nothing else is written and the league shows at once', async () => {
  call.mockResolvedValue({ data: { leagueId: 'L1', status: 'approved', teamLinked: true } });
  await go();
  expect(call.mock.calls).toEqual([[{ code: 'ABC12345', displayName: 'Ann', teamId: 'T' }]]);
  expect(oldJoin).not.toHaveBeenCalled(); expect(attach).not.toHaveBeenCalled();
  expect(mockTeams.userTeams.map((t) => t.leagueId)).toEqual(['L1', null]);
  expect(mockTeams.currentTeam?.leagueId).toBe('L1');
  expect(useLeagueStore.getState().currentLeague).toBe(L1);
});

it('a league that approves players shows as waiting, and a failed read after joining is not a failed join', async () => {
  call.mockResolvedValue({ data: { leagueId: 'L1', status: 'pending', teamLinked: true } });
  read.mockRejectedValue(new Error('offline'));
  await go();
  expect(useLeagueStore.getState().pendingLeagueIds).toEqual(['L1']);
  expect(useLeagueStore.getState().error).toBeNull();
});

it('a server without the call: the app joins the old way and attaches the team', async () => {
  call.mockRejectedValue(err('not-found', 'NOT_FOUND'));
  await go();
  expect(oldJoin).toHaveBeenCalledTimes(1);
  expect(attach).toHaveBeenCalledWith('L1');
});

it.each([['failed-precondition', 'League is full', 'League is full'], ['not-found', 'Invalid invite code', 'Invalid invite code'], ['deadline-exceeded', 'deadline-exceeded', 'Could not join that league. Try again.']])(
  'a refusal or a lost answer is shown and never tried the old way: %s', async (code, message, shown) => {
    call.mockRejectedValue(err(code, message));
    await expect(go()).rejects.toThrow(shown);
    expect(useLeagueStore.getState().error).toBe(shown);
    expect(oldJoin).not.toHaveBeenCalled(); expect(attach).not.toHaveBeenCalled();
    expect(mockTeams.userTeams[0].leagueId).toBeNull();
  });
