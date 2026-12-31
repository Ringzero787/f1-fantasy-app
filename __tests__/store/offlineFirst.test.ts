/** F-216: the saved copy shows first, and an unreachable server never replaces it. */
const disk = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => disk.get(k) ?? null,
    setItem: async (k: string, v: string) => { disk.set(k, v); },
    removeItem: async (k: string) => { disk.delete(k); },
    getAllKeys: async () => [...disk.keys()],
  },
}));
const getDocsFromServer = jest.fn();
const onSnapshot = jest.fn();
jest.mock('firebase/firestore', () => {
  const noop = jest.fn();
  return new Proxy({ getDocsFromServer: (...a: unknown[]) => getDocsFromServer(...a), onSnapshot: (...a: unknown[]) => onSnapshot(...a), getDoc: async () => ({ exists: () => true, id: 'L1', data: () => ({ name: 'L1' }) }) } as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : noop) });
});
jest.mock('firebase/auth', () => ({ onAuthStateChanged: jest.fn() }));
jest.mock('../../src/config/firebase', () => ({ db: {}, functions: {}, httpsCallable: () => jest.fn(), firebaseAuth: { currentUser: { uid: 'u1' } }, collections: {} }));
jest.mock('expo-crypto', () => ({}));
const fetchAll = jest.fn();
jest.mock('../../src/services/remoteConfig.service', () => ({ remoteConfigService: { getDefaults: () => ({ totalRounds: 0 }), fetchAll: () => fetchAll() } }));

const setPlayerServer = jest.fn();
jest.mock('../../src/services/playerCall', () => ({ setPlayerServer: (v: unknown) => setPlayerServer(v), playerCallable: () => jest.fn() }));

import { onAuthStateChanged as fbAuthChanged } from 'firebase/auth';
import { authService } from '../../src/services/auth.service';
import { leagueService } from '../../src/services/league.service';
import { savedMemberTeam } from '../../src/services/leagueTeamsSaved';
import { freshnessLabel, isUnreachable, useConnectionStore } from '../../src/store/connection.store';
import { RETRY_DELAYS_MS, resetRemoteConfigRetry, useRemoteConfigStore } from '../../src/store/remoteConfig.store';
import { clearSaved, keepOnlyLeagues, readSaved, writeSaved } from '../../src/utils/savedCopy';
import { hasSavedSession } from '../../src/utils/savedSession';

const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); await new Promise((r) => setImmediate(r)); };
const unavailable = Object.assign(new Error('offline'), { code: 'unavailable' });
const race = (id: string, seasonId: string) => ({ id, seasonId, round: 1, name: id, status: 'upcoming', schedule: { race: new Date('2027-03-14T04:00:00Z'), qualifying: new Date('2027-03-13T05:00:00Z') } });
const good = { config: { budget: 1000 }, appConfig: { currentSeason: '2027' }, drivers: [{ id: 'd' }], constructors: [{ id: 'c' }], races: [race('a_2027', '2027'), race('b_2026', '2026')], teamColors: {}, configLive: true, appConfigLive: true };
const nothing = { ...good, drivers: [], constructors: [], races: [], configLive: false, appConfigLive: false };

beforeEach(() => { getDocsFromServer.mockReset(); onSnapshot.mockReset(); jest.spyOn(console, 'warn').mockImplementation(() => {}); jest.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => resetRemoteConfigRetry());

describe('a saved session', () => {
  it('opens only for the account Firebase stored on this phone', async () => {
    disk.set('firebase:authUser:key:[DEFAULT]', JSON.stringify({ uid: 'u1' }));
    expect(await hasSavedSession('u1', 'key')).toBe(true);
    expect(await hasSavedSession('u2', 'key')).toBe(false);
    disk.set('firebase:authUser:key:[DEFAULT]', '{broken');
    expect(await hasSavedSession('u1', 'key')).toBe(false);
    disk.clear(); // a reinstall: the keychain copy survives, Firebase's does not
    expect(await hasSavedSession('u1', 'key')).toBe(false);
  });
});

describe('drivers, prices and calendar', () => {
  const bundled = useRemoteConfigStore.getState();
  it('are saved from a good fetch, and a later offline launch shows them with real dates', async () => {
    fetchAll.mockResolvedValueOnce(good);
    await useRemoteConfigStore.getState().initialize();
    await flush();
    resetRemoteConfigRetry();
    useRemoteConfigStore.setState({ drivers: bundled.drivers, constructors: bundled.constructors, races: bundled.races, racesLive: false, driversLive: false, constructorsLive: false, config: bundled.config, appConfig: bundled.appConfig });
    fetchAll.mockResolvedValueOnce(nothing);
    await useRemoteConfigStore.getState().initialize();
    const s = useRemoteConfigStore.getState();
    expect(s.drivers).toEqual([{ id: 'd' }]);
    expect(s.races.map((r) => r.id)).toEqual(['a_2027']); // this season only
    expect(s.races[0].schedule.race).toEqual(new Date('2027-03-14T04:00:00Z'));
    expect(s.getCurrentSeasonId()).toBe('2027');
    expect(s.driversLive && s.racesLive).toBe(true);
    expect(s.liveComplete).toBe(false);
    expect(useConnectionStore.getState().offline).toBe(true);
  });
  it('the player-server switch holds from a saved start, before the server is asked (F-218)', async () => {
    fetchAll.mockResolvedValueOnce({ ...good, appConfig: { ...good.appConfig, playerServer: { enabled: false } } });
    await useRemoteConfigStore.getState().initialize();
    await flush();
    setPlayerServer.mockClear();
    resetRemoteConfigRetry(); // the app was closed
    useRemoteConfigStore.setState({ racesLive: false });
    await useRemoteConfigStore.getState().hydrate();
    expect(setPlayerServer).toHaveBeenCalledWith({ enabled: false });
  });
  it('a damaged or older-shaped copy is ignored', async () => {
    useRemoteConfigStore.setState({ racesLive: false, drivers: bundled.drivers });
    await writeSaved('config', { v: 0, drivers: [{ id: 'old' }] });
    await useRemoteConfigStore.getState().hydrate();
    expect(useRemoteConfigStore.getState().drivers).toBe(bundled.drivers);
    disk.set('saved:config', '{broken');
    expect(await readSaved('config')).toBeNull();
  });
});

describe('leagues', () => {
  it('an unreachable server is a failure, never "no leagues" or "no members"', async () => {
    getDocsFromServer.mockRejectedValue(unavailable);
    await expect(leagueService.getUserLeagues('u1')).rejects.toBe(unavailable);
    await expect(leagueService.getLeagueMembers('L1')).rejects.toBe(unavailable);
  });
  it('the server saying "none" is still none', async () => {
    getDocsFromServer.mockResolvedValue({ empty: true, docs: [] });
    expect(await leagueService.getUserLeagues('u1')).toEqual([]);
  });
  it('the live standings ignore an empty cache but not an empty league', async () => {
    getDocsFromServer.mockResolvedValue({ empty: true, docs: [] });
    const seen = jest.fn();
    leagueService.subscribeToLeagueMembers('L1', seen);
    const next = onSnapshot.mock.calls[0][1];
    await next({ empty: true, docs: [], metadata: { fromCache: true } });
    expect(seen).not.toHaveBeenCalled();
    await next({ empty: true, docs: [], metadata: { fromCache: false } });
    expect(seen).toHaveBeenCalledWith([]);
  });
  it('members\' lineups are kept from the standings read and forgotten at sign-out', async () => {
    const doc = (id: string, data: object) => ({ id, data: () => data });
    getDocsFromServer
      .mockResolvedValueOnce({ empty: false, docs: [doc('u2', { userId: 'u2', status: 'approved' })] })
      .mockResolvedValueOnce({ empty: false, docs: [doc('t2', { userId: 'u2', name: 'Apex', drivers: [{ driverId: 'x' }] })] });
    await leagueService.getLeagueMembers('L1');
    await flush();
    const t = await savedMemberTeam('L1', 'u2');
    expect(t).toMatchObject({ id: 't2', name: 'Apex', drivers: [{ driverId: 'x' }] });
    expect(t!.constructor).toBeNull(); // not Object's own constructor
    await clearSaved('league:');
    expect(await savedMemberTeam('L1', 'u2')).toBeNull();
    expect(disk.has('saved:config')).toBe(true);
  });
});

describe('copies are not written back after they were forgotten', () => {
  it('a standings read that ends after sign-out saves nothing', async () => {
    let answer!: (v: unknown) => void;
    getDocsFromServer
      .mockResolvedValueOnce({ empty: false, docs: [{ id: 'u2', data: () => ({ userId: 'u2' }) }] })
      .mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const read = leagueService.getLeagueMembers('L9');
    await flush();
    await clearSaved('league:');
    answer({ empty: false, docs: [{ id: 't2', data: () => ({ userId: 'u2', name: 'Apex' }) }] });
    await read; await flush();
    expect([...disk.keys()].filter((k) => k.includes('L9'))).toEqual([]);
  });
  it('leagues no longer in the list lose their copies, the others keep theirs', async () => {
    await writeSaved('league:A:teams', []); await writeSaved('league:B:teams', []); await writeSaved('league:B:result:r1', {});
    await keepOnlyLeagues(['A']);
    expect([...disk.keys()].filter((k) => k.startsWith('saved:league:'))).toEqual(['saved:league:A:teams']);
    expect(disk.has('saved:config')).toBe(true);
  });
});

describe('getting back online', () => {
  it('any unreachable read starts the retry, though the config had loaded, and it ends when the server answers', async () => {
    jest.useFakeTimers();
    try {
      fetchAll.mockReset(); fetchAll.mockResolvedValue(good);
      useRemoteConfigStore.setState({ liveComplete: true });
      useConnectionStore.setState({ offline: false });
      useConnectionStore.getState().unreachable();
      await jest.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
      expect(fetchAll).toHaveBeenCalledTimes(1);
      expect(useConnectionStore.getState().offline).toBe(false);
      await jest.advanceTimersByTimeAsync(10 * 60_000);
      expect(fetchAll).toHaveBeenCalledTimes(1);
      // the config loads but other reads keep failing: no more than one try per longest delay
      fetchAll.mockClear();
      await useRemoteConfigStore.getState().initialize();
      const off = useConnectionStore.subscribe((s) => { if (!s.offline) queueMicrotask(() => useConnectionStore.getState().unreachable()); });
      useConnectionStore.getState().unreachable();
      await jest.advanceTimersByTimeAsync(RETRY_DELAYS_MS.at(-1)! * 3 + 1000);
      off();
      expect(fetchAll.mock.calls.length).toBeLessThanOrEqual(4);
      expect(fetchAll.mock.calls.length).toBeGreaterThan(1);
    } finally { jest.useRealTimers(); }
  });
});

describe('who Firebase says is signed in', () => {
  const run = async (fbUser: unknown, saved: (uid: string) => unknown) => {
    const cb = jest.fn();
    authService.onAuthStateChanged(cb, saved as never);
    await (fbAuthChanged as jest.Mock).mock.calls.at(-1)[1](fbUser);
    return cb;
  };
  it('an unreadable profile keeps the saved one; signed out is signed out', async () => {
    const spy = jest.spyOn(authService, 'getUserProfile').mockRejectedValue(unavailable);
    const me = { id: 'u1' };
    expect(await run({ uid: 'u1' }, () => me)).toHaveBeenCalledWith(me);
    expect(await run(null, () => me)).toHaveBeenCalledWith(null);
    expect(await run({ uid: 'someone-gone' }, () => me)).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('the label', () => {
  const now = 10 * 24 * 3600_000; const h = 3600_000;
  it.each([
    [false, now - 60_000, null], [false, null, null], [false, now - 2 * h, 'UPDATED 2 H AGO'],
    [true, now - 5 * 60_000, 'OFFLINE · UPDATED 5 MIN AGO'], [true, now - 72 * h, 'OFFLINE · UPDATED 3 DAYS AGO'], [true, null, 'OFFLINE'],
  ])('offline %s at %s', (offline, at, want) => expect(freshnessLabel(offline as boolean, at as number | null, now)).toBe(want));
  it('only a server that was not reached counts as offline', () => {
    expect(isUnreachable(unavailable)).toBe(true);
    expect(isUnreachable({ code: 'auth/network-request-failed' })).toBe(true);
    expect(isUnreachable({ code: 'permission-denied' })).toBe(false);
  });
});
