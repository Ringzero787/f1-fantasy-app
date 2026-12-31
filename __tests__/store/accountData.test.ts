/** F-216: what one account read is never left for the next, whichever way it goes. */
const disk = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => disk.get(k) ?? null, setItem: async (k: string, v: string) => { disk.set(k, v); },
    removeItem: async (k: string) => { disk.delete(k); }, getAllKeys: async () => [...disk.keys()],
  },
}));
jest.mock('../../src/utils/secureStorage', () => ({ secureStorage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
jest.mock('../../src/config/firebase', () => ({ firebaseAuth: { currentUser: null }, db: {}, functions: {} }));
jest.mock('../../src/services/auth.service', () => ({ authService: { signOut: jest.fn(async () => {}), getLinkedProviders: () => [] } }));
const league = { getUserLeagues: jest.fn(), getPendingMembers: jest.fn(async () => []), getLeagueMembers: jest.fn(), getLeagueById: jest.fn(), leaveLeague: jest.fn(async () => {}) };
jest.mock('../../src/services/league.service', () => ({ leagueService: new Proxy({}, { get: (_t, k: string) => (league as Record<string, unknown>)[k] }) }));
jest.mock('../../src/services/errorLog.service', () => ({ errorLogService: { logError: jest.fn() } }));
jest.mock('../../src/store/remoteConfig.store', () => ({ useRemoteConfigStore: { getState: () => ({ getCurrentSeasonId: () => '2027' }) } }));
const forgetAnnouncements = jest.fn();
jest.mock('../../src/store/announcement.store', () => ({ useAnnouncementStore: { getState: () => ({ activeAnnouncements: [] }), setState: (s: unknown) => forgetAnnouncements(s) } }));
const resetTeamState = jest.fn();
jest.mock('../../src/store/team.store', () => ({ useTeamStore: { getState: () => ({ userTeams: [], currentTeam: null, resetTeamState }) } }));
jest.mock('../../src/store/chat.store', () => ({ useChatStore: { getState: () => ({ clearChatState: jest.fn() }) } }));
jest.mock('../../src/store/notification.store', () => ({ useNotificationStore: { getState: () => ({ removeToken: jest.fn(), reset: jest.fn() }) } }));
jest.mock('../../src/store/lineupDraft.store', () => ({ useLineupDraftStore: { getState: () => ({ forget: jest.fn() }) } }));
jest.mock('../../src/simple/hooks/useRoundReport', () => ({ clearRoundReportCache: jest.fn() }));

import { useAuthStore } from '../../src/store/auth.store';
import { useLeagueStore } from '../../src/store/league.store';
import { errorLogService } from '../../src/services/errorLog.service';
import { writeSaved } from '../../src/utils/savedCopy';

const flush = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r)); };
const A = { id: 'a' } as never; const B = { id: 'b' } as never;
const member = (leagueId: string) => ({ id: 'm', leagueId, userId: 'm', displayName: 'M', totalPoints: 1 }) as never;
const copies = () => [...disk.keys()].filter((k) => k.startsWith('saved:league:'));
const unavailable = Object.assign(new Error('x'), { code: 'unavailable' });

beforeEach(async () => {
  useAuthStore.getState().setUser(A);
  await writeSaved('league:L1:teams', []);
  await writeSaved('league:L2:teams', []);
  useLeagueStore.setState({ leagues: [{ id: 'L1' }, { id: 'L2' }] as never, membersByLeague: { L1: [member('L1')], L2: [member('L2')] }, error: null });
  resetTeamState.mockClear();
  forgetAnnouncements.mockClear();
});

it.each([
  ['sign-out', () => useAuthStore.getState().signOut()],
  ['a deleted or rejected account', async () => useAuthStore.getState().setUser(null)],
  ['another account', async () => useAuthStore.getState().setUser(B)],
])('%s forgets leagues, standings, lineups and teams', async (_n, go) => {
  await go(); await flush();
  expect(useLeagueStore.getState()).toMatchObject({ leagues: [], membersByLeague: {} });
  expect(copies()).toEqual([]);
  expect(resetTeamState).toHaveBeenCalled();
  expect(forgetAnnouncements).toHaveBeenCalledWith(expect.objectContaining({ activeAnnouncements: [] }));
});

it('the same account confirmed again keeps everything', async () => {
  useAuthStore.getState().setUser({ id: 'a' } as never); await flush();
  expect(useLeagueStore.getState().leagues).toHaveLength(2);
  expect(copies()).toHaveLength(2);
});

it('answers that arrive after the account went are dropped', async () => {
  let leagues!: (v: unknown) => void; let members!: (v: unknown) => void;
  league.getUserLeagues.mockReturnValueOnce(new Promise((r) => { leagues = r; }));
  league.getLeagueMembers.mockReturnValueOnce(new Promise((r) => { members = r; }));
  let one!: (v: unknown) => void;
  league.getLeagueById.mockReturnValueOnce(new Promise((r) => { one = r; }));
  const o = useLeagueStore.getState().loadLeague('L1');
  const l = useLeagueStore.getState().loadUserLeagues('a');
  const m = useLeagueStore.getState().loadLeagueMembers('L1', true);
  useAuthStore.getState().setUser(B); await flush();
  one({ id: 'L1', inviteCode: 'X' }); leagues([{ id: 'L1' }]); members([member('L1')]);
  expect(await l).toBe(false); await m; await o; await flush();
  expect(useLeagueStore.getState().currentLeague).toBeNull();
  expect(useLeagueStore.getState()).toMatchObject({ leagues: [], membersByLeague: {}, isLoading: false });
});

it('a league the player left, or is no longer in, loses its copies', async () => {
  await useLeagueStore.getState().leaveLeague('L1', 'a'); await flush();
  expect(Object.keys(useLeagueStore.getState().membersByLeague)).toEqual(['L2']);
  expect(copies()).toEqual(['saved:league:L2:teams']);
  league.getUserLeagues.mockResolvedValueOnce([]);
  expect(await useLeagueStore.getState().loadUserLeagues('a')).toBe(true); await flush();
  expect(useLeagueStore.getState().membersByLeague).toEqual({});
  expect(copies()).toEqual([]);
});

it('when only owned leagues could be read, joined ones and their copies stay and the caller is told', async () => {
  league.getUserLeagues.mockImplementationOnce(async (_u: string, onPartial: () => void) => { onPartial(); return [{ id: 'L2' }]; });
  expect(await useLeagueStore.getState().loadUserLeagues('a')).toBe(false); await flush();
  expect(useLeagueStore.getState().leagues.map((l) => l.id).sort()).toEqual(['L1', 'L2']);
  expect(copies()).toHaveLength(2);
  expect(Object.keys(useLeagueStore.getState().membersByLeague)).toEqual(['L1', 'L2']);
});

it('an unreachable server keeps the list, says so to the caller, and is not logged as an error', async () => {
  league.getUserLeagues.mockRejectedValueOnce(unavailable);
  league.getLeagueMembers.mockRejectedValueOnce(unavailable);
  expect(await useLeagueStore.getState().loadUserLeagues('a')).toBe(false);
  await useLeagueStore.getState().loadLeagueMembers('L1', true);
  expect(useLeagueStore.getState().leagues).toHaveLength(2);
  expect(useLeagueStore.getState().members).toHaveLength(1);
  expect(errorLogService.logError).not.toHaveBeenCalled();
});
