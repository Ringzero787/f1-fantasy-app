/**
 * F-179: a failed or partial fetch never puts the bundled calendar (every race upcoming) back over
 * live data, retries on its own, and a foreground/picker refresh fetches again when stale or incomplete.
 */
jest.mock('../../src/config/firebase', () => ({ db: {}, firebaseAuth: { currentUser: null } }));
jest.mock('firebase/auth', () => ({ onAuthStateChanged: jest.fn() }));
jest.mock('../../src/services/remoteConfig.service', () => ({
  remoteConfigService: { getDefaults: () => ({}), fetchAll: jest.fn() },
}));

import { remoteConfigService } from '../../src/services/remoteConfig.service';
import { heldConstructors, heldDrivers,
  useRemoteConfigStore, mergeLive, resetRemoteConfigRetry, shouldRefresh, REFRESH_AFTER_MS, RETRY_DELAYS_MS, RETRY_FLOOR_MS,
} from '../../src/store/remoteConfig.store';
import { demoRaces, demoDrivers } from '../../src/data/demoData';

const fetchAll = remoteConfigService.fetchAll as jest.Mock;
const live = (races: unknown[], drivers: unknown[] = [{ id: 'd' }], constructors: unknown[] = [{ id: 'c' }]) => ({
  config: {}, appConfig: {}, races, drivers, constructors, teamColors: {},
});
const liveRaces = [{ id: 'abu_dhabi_2026', seasonId: '2026', status: 'upcoming' }];

describe('mergeLive', () => {
  it('server data replaces', () => expect(mergeLive([1], [2], true, [3])).toEqual({ list: [1], live: true }));
  it('an empty fetch keeps earlier live data', () => expect(mergeLive([], [2], true, [3])).toEqual({ list: [2], live: true }));
  it('an empty fetch with nothing live falls back to bundled, not live', () => expect(mergeLive([], [2], false, [3])).toEqual({ list: [3], live: false }));
});

describe('shouldRefresh', () => {
  const now = 1_000_000_000;
  it('incomplete: not within the floor', () => expect(shouldRefresh({ liveComplete: false, lastFetched: now - 1000 }, now)).toBe(false));
  it('incomplete: after the floor', () => expect(shouldRefresh({ liveComplete: false, lastFetched: now - RETRY_FLOOR_MS }, now)).toBe(true));
  it('fresh and complete: no', () => expect(shouldRefresh({ liveComplete: true, lastFetched: now - 1000 }, now)).toBe(false));
  it('stale: yes', () => expect(shouldRefresh({ liveComplete: true, lastFetched: now - REFRESH_AFTER_MS }, now)).toBe(true));
  it('never fetched: yes', () => expect(shouldRefresh({ liveComplete: true, lastFetched: null }, now)).toBe(true));
});

describe('store fetch', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    resetRemoteConfigRetry();
    fetchAll.mockReset();
    useRemoteConfigStore.setState({ races: demoRaces, racesLive: false, drivers: demoDrivers, liveComplete: false, lastFetched: null });
  });
  afterEach(() => { resetRemoteConfigRetry(); jest.clearAllTimers(); jest.useRealTimers(); });

  it('a failed refetch after a good one keeps the live calendar', async () => {
    fetchAll.mockResolvedValueOnce(live(liveRaces));
    await useRemoteConfigStore.getState().initialize();
    expect(useRemoteConfigStore.getState().races).toBe(liveRaces);
    fetchAll.mockResolvedValueOnce(live([], [], []));
    await useRemoteConfigStore.getState().initialize();
    const s = useRemoteConfigStore.getState();
    expect(s.races).toBe(liveRaces);
    expect(s.racesLive).toBe(true);
    expect(s.drivers).toEqual([{ id: 'd' }]);
    expect(s.liveComplete).toBe(false);
  });

  it('F-215: the picker keeps the server lists after a failed refresh, and has none before the first good one', async () => {
    useRemoteConfigStore.setState({ driversLive: false, constructorsLive: false });
    expect(heldDrivers(useRemoteConfigStore.getState())).toBeNull();
    expect(heldConstructors(useRemoteConfigStore.getState())).toBeNull();
    fetchAll.mockResolvedValueOnce(live(liveRaces));
    await useRemoteConfigStore.getState().initialize();
    fetchAll.mockResolvedValueOnce(live([], [], []));
    await useRemoteConfigStore.getState().initialize();
    expect(useRemoteConfigStore.getState().liveComplete).toBe(false);
    expect(heldDrivers(useRemoteConfigStore.getState())).toEqual([{ id: 'd' }]);
    expect(heldConstructors(useRemoteConfigStore.getState())).toHaveLength(1);
  });

  it('a first fetch with no races stays on bundled data, not live, and retries', async () => {
    fetchAll.mockResolvedValueOnce(live([]));
    await useRemoteConfigStore.getState().initialize();
    expect(useRemoteConfigStore.getState().racesLive).toBe(false);
    expect(useRemoteConfigStore.getState().races).toBe(demoRaces);
    fetchAll.mockResolvedValueOnce(live(liveRaces));
    jest.advanceTimersByTime(RETRY_DELAYS_MS[0]);
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    expect(fetchAll).toHaveBeenCalledTimes(2);
  });

  it('refresh after a complete fetch is throttled; after an incomplete one it fetches', async () => {
    fetchAll.mockResolvedValue(live(liveRaces));
    await useRemoteConfigStore.getState().initialize();
    await useRemoteConfigStore.getState().refresh();
    expect(fetchAll).toHaveBeenCalledTimes(1);
    useRemoteConfigStore.setState({ liveComplete: false, lastFetched: Date.now() - RETRY_FLOOR_MS });
    await useRemoteConfigStore.getState().refresh();
    expect(fetchAll).toHaveBeenCalledTimes(2);
  });

  it('retries at 5 s, 30 s and 120 s, then stops', async () => {
    fetchAll.mockResolvedValue(live([]));
    await useRemoteConfigStore.getState().initialize();
    for (const [i, delay] of RETRY_DELAYS_MS.entries()) {
      jest.advanceTimersByTime(delay - 1);
      expect(fetchAll).toHaveBeenCalledTimes(i + 1);
      jest.advanceTimersByTime(1);
      for (let k = 0; k < 6; k++) await Promise.resolve();
      expect(fetchAll).toHaveBeenCalledTimes(i + 2);
    }
    jest.advanceTimersByTime(10 * 60 * 1000);
    for (let k = 0; k < 6; k++) await Promise.resolve();
    expect(fetchAll).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
  });

  it('a complete fetch resets the backoff', async () => {
    fetchAll.mockResolvedValueOnce(live([]));
    await useRemoteConfigStore.getState().initialize();
    fetchAll.mockResolvedValueOnce(live(liveRaces));
    jest.advanceTimersByTime(RETRY_DELAYS_MS[0]);
    for (let k = 0; k < 6; k++) await Promise.resolve();
    expect(useRemoteConfigStore.getState().liveComplete).toBe(true);
    fetchAll.mockResolvedValueOnce(live([]));
    await useRemoteConfigStore.getState().initialize();
    fetchAll.mockResolvedValueOnce(live(liveRaces));
    jest.advanceTimersByTime(RETRY_DELAYS_MS[0]);
    for (let k = 0; k < 6; k++) await Promise.resolve();
    expect(fetchAll).toHaveBeenCalledTimes(4);
  });

  it('a failed config/app read keeps the last good app config and game config', async () => {
    fetchAll.mockResolvedValueOnce({ ...live(liveRaces), config: { a: 1 }, appConfig: { moonshot: { enabled: true } } });
    await useRemoteConfigStore.getState().initialize();
    fetchAll.mockResolvedValueOnce({ ...live(liveRaces), config: { a: 0 }, appConfig: {}, configLive: false, appConfigLive: false });
    await useRemoteConfigStore.getState().initialize();
    const s = useRemoteConfigStore.getState();
    expect(s.appConfig).toEqual({ moonshot: { enabled: true } });
    expect(s.config).toEqual({ a: 1 });
  });

  it('a failed config/app read with no earlier copy takes the defaults', async () => {
    fetchAll.mockResolvedValueOnce({ ...live(liveRaces), appConfig: { d: 1 }, appConfigLive: false });
    await useRemoteConfigStore.getState().initialize();
    expect(useRemoteConfigStore.getState().appConfig).toEqual({ d: 1 });
  });
});

