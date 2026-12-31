import { create } from 'zustand';
import { remoteConfigService, type GameConfig, type RemoteData, type AppVersionConfig } from '../services/remoteConfig.service';
import { demoDrivers, demoConstructors, demoRaces } from '../data/demoData';
import type { Driver, Constructor, Race } from '../types';
import { TEAM_COLORS } from '../config/constants';
import { firebaseAuth } from '../config/firebase';
import { onAuthStateChanged } from 'firebase/auth';
import { resolveSeasonId } from '../utils/season';

interface RemoteConfigState {
  // Config
  config: GameConfig;
  appConfig: AppVersionConfig;

  // Live data (falls back to demoData)
  drivers: Driver[];
  constructors: Constructor[];
  races: Race[];
  /** F-157: `races` came from the server, not the bundled demo calendar (which must never decide the season) */
  racesLive: boolean;
  /**
   * F-215: `drivers` / `constructors` came from the server at some point (not the bundled lists). Unlike
   * liveComplete these stay true when a later refresh fails, because the good lists are kept.
   */
  driversLive: boolean;
  constructorsLive: boolean;
  /**
   * F-179: the last fetch got the races, drivers and constructors from the server. False means the
   * screens are on bundled or older data: the store retries, and the next foreground fetches again.
   */
  liveComplete: boolean;
  teamColors: Record<string, { primary: string; secondary: string }>;

  // State
  isLoaded: boolean;
  /** F-130: the last fetch ran with a signed-in session, so the signed-in-only documents were readable */
  fetchedSignedIn: boolean;
  ensureSignedInConfig: () => Promise<void>;
  isLoading: boolean;
  lastFetched: number | null;

  // Actions
  initialize: () => Promise<void>;
  refresh: () => Promise<void>;

  // Getters (convenience)
  getDriver: (id: string) => Driver | undefined;
  getConstructor: (id: string) => Constructor | undefined;
  getRace: (id: string) => Race | undefined;
  getActiveDrivers: () => Driver[];
  getActiveConstructors: () => Constructor[];
  getUpcomingRaces: () => Race[];
  /** F-157: the season the app is in (src/utils/season.ts): pinned, else the live calendar, else the last resort */
  getCurrentSeasonId: () => string;
}

export const useRemoteConfigStore = create<RemoteConfigState>((set, get) => ({
  config: remoteConfigService.getDefaults(),
  appConfig: { minVersion: null, latestVersion: null, updateMessage: null, androidUrl: null, iosUrl: null },
  drivers: demoDrivers,
  constructors: demoConstructors,
  races: demoRaces,
  racesLive: false,
  driversLive: false,
  constructorsLive: false,
  liveComplete: false,
  teamColors: TEAM_COLORS,
  isLoaded: false,
  fetchedSignedIn: false,
  isLoading: false,
  lastFetched: null,

  initialize: () => {
    // One fetch at a time; a second caller waits for the one in flight rather than being dropped
    // (ensureSignedInConfig relies on this: it must see the first fetch finish before deciding).
    if (inflight) return inflight;
    inflight = runInitialize(set, get).finally(() => { inflight = null; });
    return inflight;
  },

  // F-130: `config/app` and `config/gameRules` are readable only when signed in. The startup fetch
  // can run before the session has been restored, in which case both fall back to defaults —
  // Moonshot reads as off, the version gate as open — for the rest of the session. Called once
  // sign-in is known: waits for any fetch in flight, then for the Firebase session itself (the
  // persisted sign-in flag is true before Firebase has restored the user), then fetches again.
  // A no-op when the last fetch already ran signed in.
  // F-179: called when the app comes back to the foreground and when the picker opens. Fetches when
  // the data is older than REFRESH_AFTER_MS, or at once when the last fetch came back incomplete:
  // the calendar decides the contract lengths and the lock, and the app can stay open for days.
  refresh: async () => {
    if (!shouldRefresh(get(), Date.now())) return;
    await get().initialize();
  },

  getDriver: (id: string) => get().drivers.find(d => d.id === id),
  getConstructor: (id: string) => get().constructors.find(c => c.id === id),
  getRace: (id: string) => get().races.find(r => r.id === id),
  getActiveDrivers: () => get().drivers.filter(d => d.isActive),
  getActiveConstructors: () => get().constructors.filter(c => c.isActive),
  getUpcomingRaces: () => get().races.filter(r => r.status === 'upcoming'),
  getCurrentSeasonId: () => selectCurrentSeasonId(get()),

  ensureSignedInConfig: async () => {
    if (get().fetchedSignedIn) return;
    if (inflight) await inflight;
    if (get().fetchedSignedIn) return;
    if (!firebaseAuth.currentUser) await firebaseUser();
    if (get().fetchedSignedIn) return;
    await get().initialize();
  },
}));

/** F-215: the server's lists the phone holds, or null when it has only the bundled ones. */
export const heldDrivers = (s: Pick<RemoteConfigState, 'drivers' | 'driversLive'>): Driver[] | null => (s.driversLive ? s.drivers : null);
export const heldConstructors = (s: Pick<RemoteConfigState, 'constructors' | 'constructorsLive'>): Constructor[] | null => (s.constructorsLive ? s.constructors : null);

let inflight: Promise<void> | null = null;

/** F-179: how old the server data may get before a foreground or picker refresh fetches it again */
export const REFRESH_AFTER_MS = 5 * 60 * 1000;
/** F-179: retries after a fetch that came back without races, drivers or constructors */
export const RETRY_DELAYS_MS = [5_000, 30_000, 120_000];
/** F-179: the least time between refreshes after an incomplete fetch */
export const RETRY_FLOOR_MS = 30_000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryIndex = 0;
/** F-179: which lists and documents the store holds from the server (not the bundled or default copies) */
const live = { drivers: false, constructors: false, config: false, appConfig: false };

/** F-179: whether a refresh should fetch now. */
export function shouldRefresh(s: Pick<RemoteConfigState, 'lastFetched' | 'liveComplete'>, nowMs: number): boolean {
  if (!s.lastFetched) return true;
  const age = nowMs - s.lastFetched;
  // incomplete: fetch again soon, but not on every foreground or picker open (each is a full read)
  return age >= (s.liveComplete ? REFRESH_AFTER_MS : RETRY_FLOOR_MS);
}

/**
 * F-179: what the store keeps after a fetch. A list the server returned replaces the old one; an empty
 * one (the read failed, offline or a blip) keeps what the store already had from the server, and falls
 * back to the bundled data only when it never had any. Before this a failed refetch put the bundled
 * calendar back (every race upcoming) while `racesLive` stayed true, and the picker offered 6 races
 * with one left in the season.
 */
export function mergeLive<T>(fetched: T[], current: T[], currentLive: boolean, bundled: T[]): { list: T[]; live: boolean } {
  if (fetched.length > 0) return { list: fetched, live: true };
  return currentLive ? { list: current, live: true } : { list: bundled, live: false };
}

/** F-179: tests only — forget a pending retry and the backoff position. */
export function resetRemoteConfigRetry(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  retryIndex = 0;
  live.drivers = live.constructors = live.config = live.appConfig = false;
}

function scheduleRetry(get: () => RemoteConfigState): void {
  if (retryTimer || retryIndex >= RETRY_DELAYS_MS.length) return;
  const delay = RETRY_DELAYS_MS[retryIndex++];
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (!get().liveComplete) void get().initialize();
  }, delay);
}

/**
 * F-157: the current season from store state. A selector (stable string) so components can
 * `useRemoteConfigStore(selectCurrentSeasonId)`. The bundled demo calendar is 2026 data and is never read.
 */
export function selectCurrentSeasonId(s: Pick<RemoteConfigState, 'races' | 'racesLive' | 'appConfig'>, nowMs: number = Date.now()): string {
  return resolveSeasonId(s.racesLive ? s.races : [], nowMs, s.appConfig?.currentSeason);
}

/** Resolves once Firebase has a signed-in user; never resolves while there is none (nothing to fetch for). */
function firebaseUser(): Promise<void> {
  return new Promise((resolve) => {
    const off = onAuthStateChanged(firebaseAuth, (u) => { if (u) { off(); resolve(); } });
  });
}

async function runInitialize(set: (p: Partial<RemoteConfigState>) => void, get: () => RemoteConfigState): Promise<void> {
    set({ isLoading: true });
    const signedIn = !!firebaseAuth.currentUser;

    try {
      const data = await remoteConfigService.fetchAll();
      const s = get();
      // Server data when it came back; else what the store already had from the server; else the
      // bundled data (F-179). The same for config/gameRules and config/app: a failed or signed-out
      // refetch keeps the last good copy instead of resetting Moonshot and the version gate (F-130).
      const races = mergeLive(data.races, s.races, s.racesLive, demoRaces);
      const drivers = mergeLive(data.drivers, s.drivers, live.drivers, demoDrivers);
      const constructors = mergeLive(data.constructors, s.constructors, live.constructors, demoConstructors);
      live.drivers = drivers.live;
      live.constructors = constructors.live;
      const configOk = data.configLive !== false;
      const appConfigOk = data.appConfigLive !== false;
      const keepConfig = !configOk && live.config;
      const keepAppConfig = !appConfigOk && live.appConfig;
      live.config = configOk || live.config;
      live.appConfig = appConfigOk || live.appConfig;
      const complete = data.races.length > 0 && data.drivers.length > 0 && data.constructors.length > 0;
      set({
        config: keepConfig ? s.config : data.config,
        appConfig: keepAppConfig ? s.appConfig : data.appConfig,
        drivers: drivers.list,
        constructors: constructors.list,
        races: races.list,
        racesLive: races.live,
        driversLive: drivers.live,
        constructorsLive: constructors.live,
        liveComplete: complete,
        teamColors: Object.keys(data.teamColors).length > 0 ? data.teamColors : TEAM_COLORS,
        isLoaded: true,
        isLoading: false,
        lastFetched: Date.now(),
      });
      if (complete) retryIndex = 0;
      else {
        console.warn('[RemoteConfig] Incomplete load (races/drivers/constructors missing); retrying');
        scheduleRetry(get);
      }
      console.log('[RemoteConfig] Loaded from Firestore');
    } catch (err) {
      console.warn('[RemoteConfig] Failed to load, using defaults:', err);
      set({ isLoaded: true, isLoading: false, liveComplete: false });
      scheduleRetry(get);
    }
    // a signed-in fetch that failed still counts: the recap must not wait forever offline
    set({ fetchedSignedIn: signedIn || get().fetchedSignedIn });
}
