/** F-217: a saved lineup reaches the server once, or the player is told why not. */
const disk = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => disk.get(k) ?? null, setItem: async (k: string, v: string) => { disk.set(k, v); },
    removeItem: async (k: string) => { disk.delete(k); }, getAllKeys: async () => [...disk.keys()],
  },
}));
const auth = { currentUser: { uid: 'u' } as { uid: string } | null };
jest.mock('../../src/config/firebase', () => ({ get firebaseAuth() { return auth; } }));
const applyLineup = jest.fn(); const getUserTeamsFromServer = jest.fn();
jest.mock('../../src/services/team.service', () => ({ teamService: { applyLineup: (...a: unknown[]) => applyLineup(...a), getUserTeamsFromServer: (...a: unknown[]) => getUserTeamsFromServer(...a) } }));
jest.mock('../../src/services/errorLog.service', () => ({ errorLogService: { logError: jest.fn() } }));
jest.mock('../../src/utils/appClient', () => ({ saveClientTag: () => ({ version: '1', platform: 'ios' }) }));
const later: Array<() => void> = [];
let user: { id: string } | null = { id: 'u' };
jest.mock('../../src/store/auth.store', () => ({ useAuthStore: { getState: () => ({ user }) } }));
const mockTeams = { userTeams: [] as unknown[], currentTeam: null as unknown, adoptTeam: (t: { id: string }) => { mockTeams.userTeams = [t]; mockTeams.currentTeam = t; }, loadUserTeams: jest.fn(async () => {}) };
jest.mock('../../src/store/team.store', () => ({ useTeamStore: { getState: () => mockTeams } }));

const loadMarketCache = jest.fn(async () => true); const applyServerPrices = jest.fn();
jest.mock('../../src/store/admin.store', () => ({ useAdminStore: { getState: () => ({ loadMarketCache, applyServerPrices }) } }));

import { useLineupDraftStore } from '../../src/store/lineupDraft.store';
import { useConnectionStore } from '../../src/store/connection.store';
import { useAceCallPrompt } from '../../src/simple/grid/aceCallPrompt';
import type { FantasyTeam } from '../../src/types';

const e = (id: string, price: number) => ({ id, name: id, fullName: id, shortName: id, constructorId: 'x', price });
const market = { drivers: { a: e('a', 100), b: e('b', 200), c: e('c', 300) }, constructors: {} };
const team = (ids: string[], lastSaveId?: string) => ({ id: 't', userId: 'u', budget: 500, constructor: null, lastSaveId, drivers: ids.map((id) => ({ driverId: id, name: id, currentPrice: 100, racesHeld: 0, pointsScored: 0, contractLength: 3 })) }) as unknown as FantasyTeam;
const save = (driverIds: string[]) => useLineupDraftStore.getState().submit({ uid: 'u', team: mockTeams.currentTeam as FantasyTeam, pending: { driverIds, constructorId: null, contracts: {} }, market, before: null });
const draft = () => useLineupDraftStore.getState().drafts.t;
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r)); };
const lost = Object.assign(new Error('internal'), { code: 'functions/internal' });
const refusal = (details?: object, message = 'no') => Object.assign(new Error(message), { code: 'functions/failed-precondition', details });

beforeEach(() => {
  jest.spyOn(global, 'setTimeout').mockImplementation(((f: () => void) => { later.push(f); return 0; }) as never);
  later.length = 0; disk.clear(); applyLineup.mockReset(); getUserTeamsFromServer.mockReset(); user = { id: 'u' }; auth.currentUser = { uid: 'u' };
  mockTeams.adoptTeam(team(['a']));
  useLineupDraftStore.getState().forget();
  useConnectionStore.setState({ offline: false, lastServerAt: null });
  useAceCallPrompt.setState({ requestedAt: null });
});

it('is on the phone before the answer, and gone after it', async () => {
  let answer!: (t: unknown) => void;
  applyLineup.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  save(['b']); await flush();
  expect(draft().state).toBe('sending');
  expect(JSON.parse(disk.get('saved:draft:u')!).t.saveId).toBe(draft().saveId);
  expect(applyLineup).toHaveBeenCalledWith('t', expect.objectContaining({ sellDrivers: ['a'], saveId: draft().saveId, expect: { roster: ['a'], prices: { a: 100, b: 200 }, before: null } }));
  answer(team(['b'])); await flush();
  expect(draft()).toBeUndefined();
  expect(JSON.parse(disk.get('saved:draft:u')!)).toEqual({});
  expect((mockTeams.currentTeam as FantasyTeam).drivers[0].driverId).toBe('b');
  expect(useAceCallPrompt.getState().requestedAt).not.toBeNull();
});

it('without signal it waits, survives a restart, and goes out with the same id when the signal returns', async () => {
  getUserTeamsFromServer.mockRejectedValue(lost);
  applyLineup.mockRejectedValueOnce(lost);
  save(['b']); await flush();
  const id = draft().saveId;
  expect(draft()).toMatchObject({ state: 'waiting', tries: 1, faults: 0 });
  expect(useConnectionStore.getState().offline).toBe(true);
  useLineupDraftStore.getState().forget(); // the app was closed
  applyLineup.mockRejectedValueOnce(lost);
  await useLineupDraftStore.getState().resume('u'); await flush();
  expect(draft().state).toBe('waiting');
  applyLineup.mockResolvedValueOnce(team(['b']));
  useConnectionStore.getState().reached(); await flush();
  expect(applyLineup.mock.calls.map((c) => c[1].saveId)).toEqual([id, id, id]);
  expect(draft()).toBeUndefined();
});

it('a changed price asks; the player\'s yes sends the new price', async () => {
  applyLineup.mockRejectedValueOnce(refusal({ reason: 'prices', prices: { b: 215 } }));
  save(['b']); await flush();
  expect(draft()).toMatchObject({ state: 'prices', newPrices: { b: 215 } });
  expect(draft().market.drivers.b.price).toBe(215); // so EDIT starts from the new price
  expect(loadMarketCache).toHaveBeenCalled();
  expect(applyServerPrices).toHaveBeenCalledWith({ b: 215 });
  useLineupDraftStore.getState().flush(); await flush();
  expect(applyLineup).toHaveBeenCalledTimes(1); // never by itself
  applyLineup.mockResolvedValueOnce(team(['b']));
  useLineupDraftStore.getState().sendAtNewPrices('t'); await flush();
  expect(applyLineup.mock.calls[1][1].expect.prices).toEqual({ a: 100, b: 215 });
  expect(draft()).toBeUndefined();
});

it('a lineup changed elsewhere, or a locked one, is not sent again', async () => {
  getUserTeamsFromServer.mockResolvedValue([team(['c'])]);
  applyLineup.mockRejectedValueOnce(refusal({ reason: 'roster' }));
  save(['b']); await flush();
  expect(draft().state).toBe('roster');
  applyLineup.mockRejectedValueOnce(refusal(undefined, 'Team is locked'));
  save(['b']); await flush();
  expect(draft()).toMatchObject({ state: 'failed', message: 'Team is locked' });
  useLineupDraftStore.getState().flush(); await flush();
  expect(applyLineup).toHaveBeenCalledTimes(2);
});

it('a second save while the first is on its way follows it, from the roster the first made', async () => {
  let answer!: (t: unknown) => void;
  applyLineup.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  save(['b']); await flush();
  const first = draft().saveId;
  save(['c']); await flush();
  expect(applyLineup).toHaveBeenCalledTimes(1);
  applyLineup.mockResolvedValueOnce(team(['c']));
  answer(team(['b'], first)); await flush();
  expect(applyLineup.mock.calls[1][1]).toMatchObject({ sellDrivers: ['b'], buyDrivers: [{ id: 'c' }], expect: { roster: ['b'] } });
  expect(draft()).toBeUndefined();
});

it('the reply was lost, the player changed their mind: the save that landed is found and undone', async () => {
  getUserTeamsFromServer.mockRejectedValueOnce(lost);
  applyLineup.mockRejectedValueOnce(lost);
  save(['b']); await flush();
  const first = draft().saveId;
  getUserTeamsFromServer.mockResolvedValue([team(['b'], first)]);
  applyLineup.mockResolvedValueOnce(team(['a']));
  save(['a']); await flush(); // back to what the phone thinks the server holds
  expect(applyLineup.mock.calls[1][1]).toMatchObject({ sellDrivers: ['b'], buyDrivers: [{ id: 'a' }], expect: { roster: ['b'] } });
  expect(draft()).toBeUndefined();
});

it('a server that is up but keeps failing is said to the player, not retried for ever', async () => {
  applyLineup.mockRejectedValue(lost);
  getUserTeamsFromServer.mockResolvedValue([team(['a'])]);
  save(['b']); await flush();
  expect(useConnectionStore.getState().offline).toBe(false); // the app is not offline
  for (let i = 0; i < 8; i++) { later.splice(0).forEach((f) => f()); await flush(); }
  expect(draft()).toMatchObject({ state: 'failed', faults: 4 });
  expect(applyLineup).toHaveBeenCalledTimes(4);
});

it('a lost reply is settled by reading the team: it landed, so nothing is sent again', async () => {
  applyLineup.mockRejectedValueOnce(lost);
  getUserTeamsFromServer.mockImplementation(async () => [team(['b'], draft()?.saveId ?? applyLineup.mock.calls[0][1].saveId)]);
  save(['b']); await flush();
  expect(draft()).toBeUndefined();
  expect(applyLineup).toHaveBeenCalledTimes(1);
  expect((mockTeams.currentTeam as FantasyTeam).drivers[0].driverId).toBe('b');
});

describe('what the player asks for while a run is finishing is not lost', () => {
  const store = () => useLineupDraftStore.getState();
  const hold = () => { let settle!: { ok: (v: unknown) => void; fail: (e: unknown) => void }; const p = new Promise((ok, fail) => { settle = { ok, fail }; }); return { p, settle }; };
  it.each([
    ['TRY NOW', 'offline', () => store().retry('t'), 'b'], ['TRY NOW', 'up', () => store().retry('t'), 'b'],
    ['a new save', 'offline', () => save(['c']), 'c'], ['a new save', 'up', () => save(['c']), 'c'],
  ])('%s during the read after a lost reply (%s)', async (_what, server, ask, want) => {
    const probe = hold();
    applyLineup.mockRejectedValueOnce(lost).mockResolvedValueOnce(team([want]));
    getUserTeamsFromServer.mockReturnValueOnce(probe.p).mockResolvedValue([team(['a'])]);
    save(['b']); await flush();
    ask(); await flush();
    expect(applyLineup).toHaveBeenCalledTimes(1);
    if (server === 'up') probe.settle.ok([team(['a'])]); else probe.settle.fail(lost);
    await flush();
    expect(applyLineup).toHaveBeenCalledTimes(2);
    expect(applyLineup.mock.calls[1][1].buyDrivers[0].id).toBe(want);
    expect(draft()).toBeUndefined();
  });
  it('SAVE AT NEW PRICES while the market is still loading', async () => {
    const market = hold();
    loadMarketCache.mockReturnValueOnce(market.p as never);
    applyLineup.mockRejectedValueOnce(refusal({ reason: 'prices', prices: { b: 215 } })).mockResolvedValueOnce(team(['b']));
    save(['b']); await flush();
    store().sendAtNewPrices('t'); await flush();
    market.settle.ok(true); await flush();
    expect(applyLineup.mock.calls[1][1].expect.prices.b).toBe(215);
    expect(draft()).toBeUndefined();
  });
});

it('discarding one that had landed says so', async () => {
  applyLineup.mockRejectedValueOnce(lost);
  getUserTeamsFromServer.mockRejectedValueOnce(lost);
  save(['b']); await flush();
  getUserTeamsFromServer.mockResolvedValueOnce([team(['b'], draft().saveId)]);
  expect(await useLineupDraftStore.getState().discard('t')).toBe(true);
  expect(draft()).toBeUndefined();
});

it('is never sent as another account, and an answer after sign-out changes nothing', async () => {
  auth.currentUser = { uid: 'other' };
  save(['b']); await flush();
  expect(applyLineup).not.toHaveBeenCalled();
  expect(draft().state).toBe('waiting');
  auth.currentUser = { uid: 'u' };
  let answer!: (t: unknown) => void;
  applyLineup.mockReturnValueOnce(new Promise((r) => { answer = r; }));
  useLineupDraftStore.getState().retry('t'); await flush();
  user = null; useLineupDraftStore.getState().forget();
  answer(team(['b'])); await flush();
  expect((mockTeams.currentTeam as FantasyTeam).drivers[0].driverId).toBe('a');
  expect(draft()).toBeUndefined();
});
