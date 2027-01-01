import { doc, getDoc, collection, getDocs, orderBy, query } from 'firebase/firestore';
import { db } from '../config/firebase';
import { setPlayerServer } from './playerCall';
import { PRICING_CONFIG } from '../config/pricing.config';
import { TEAM_COLORS, RACE_POINTS, SPRINT_POINTS, GRID_SIZE, BUDGET, TEAM_SIZE } from '../config/constants';
import { raceService } from './race.service';
import type { Driver, Constructor, Race } from '../types';
import { resolveSeasonId, seasonShape } from '../utils/season';
import { APP_STORE_URL, PLAY_STORE_URL } from '../config/storeLinks';

// ─── Types ───

export interface GameConfig {
  // Budget & team
  budget: number;
  teamSize: number;
  gridSize: number;

  // Points
  racePoints: number[];
  sprintPoints: number[];
  fastestLapBonus: number;
  positionGainedBonus: number;
  dnfPenalty: number;
  sprintDnfPenalty: number;

  // Ace
  aceMultiplier: number;
  aceMaxPrice: number;

  // Contracts
  contractDefault: number;
  contractMax: number;
  contractLockoutRaces: number;
  earlyTerminationRate: number;

  // Stale penalty
  stalePenaltyAfter: number;
  stalePenaltyPerRace: number;

  // Pricing
  minPrice: number;
  maxPrice: number;
  diminishFloor: number;

  // Season
  totalRounds: number;
  sprintRounds: number[];
}

/**
 * App-version gate, stored at config/app. ENTIRELY OPTIONAL and fail-open:
 * if the doc is missing or a field is absent, that tier of gating is off.
 *   - minVersion:    below this → hard block ("must update")
 *   - latestVersion: below this → dismissible "update available" prompt
 */
export interface AppVersionConfig {
  minVersion: string | null;
  latestVersion: string | null;
  updateMessage: string | null;
  androidUrl: string | null;
  iosUrl: string | null;
  /** F-157: the Amazon Appstore link for the Amazon build's update prompt (absent → src/config/storeLinks.ts) */
  amazonUrl?: string | null;
  /**
   * F-161: the oldest system the store's newest build installs on, e.g. `{ ios: "16.4" }`; `android` is an
   * API level. A device below it gets no update prompt, because it could not install the update. Read only
   * by 2.13.0 and later; older builds ignore it. Parsed by src/utils/updateGate.ts (absent → no limit).
   */
  minOs?: unknown;
  /** F-150/F-169: the season the rollover pinned (server-owned); the server's season source, read first */
  currentSeason?: string | null;
  /** F-108: the Moonshot block, parsed by src/simple/grid/moonshot.ts (absent → off) */
  moonshot?: unknown;
  /** F-174: the Team panel notice, parsed fail-closed by src/simple/grid/notice.ts (absent → no banner) */
  notice?: unknown;
  /** F-175: `{ enabled }`, the Charter sale switch, read fail-closed by src/simple/grid/charter.ts */
  charter?: unknown;
  /** F-218: `{ enabled }`, false sends player calls to their own functions, read fail-open by ./playerCall.ts */
  playerServer?: unknown;
  /** F-207: `{ enabled }`, the "coming soon" gate, read fail-open by src/utils/comingSoon.ts (absent → off) */
  comingSoon?: unknown;
}

const DEFAULT_APP_CONFIG: AppVersionConfig = {
  minVersion: null,
  latestVersion: null,
  updateMessage: null,
  androidUrl: PLAY_STORE_URL,
  iosUrl: APP_STORE_URL,
};

export interface RemoteData {
  config: GameConfig;
  appConfig: AppVersionConfig;
  drivers: Driver[];
  constructors: Constructor[];
  races: Race[];
  teamColors: Record<string, { primary: string; secondary: string }>;
  /** F-179: false when `config/gameRules` could not be read and `config` is the defaults */
  configLive?: boolean;
  /** F-179: false when `config/app` could not be read (signed out, offline) and `appConfig` is the defaults */
  appConfigLive?: boolean;
}

// ─── Defaults (current hardcoded values as fallback) ───

const DEFAULT_CONFIG: GameConfig = {
  budget: BUDGET,
  teamSize: TEAM_SIZE,
  gridSize: GRID_SIZE,
  racePoints: RACE_POINTS,
  sprintPoints: SPRINT_POINTS,
  fastestLapBonus: 1,
  positionGainedBonus: 1,
  dnfPenalty: -5,
  sprintDnfPenalty: -3,
  aceMultiplier: PRICING_CONFIG.ACE_MULTIPLIER,
  aceMaxPrice: PRICING_CONFIG.ACE_MAX_PRICE,
  contractDefault: PRICING_CONFIG.CONTRACT_LENGTH,
  contractMax: PRICING_CONFIG.MAX_CONTRACT_LENGTH,
  contractLockoutRaces: PRICING_CONFIG.CONTRACT_LOCKOUT_RACES,
  earlyTerminationRate: PRICING_CONFIG.EARLY_TERMINATION_RATE,
  stalePenaltyAfter: PRICING_CONFIG.STALE_ROSTER_THRESHOLD,
  stalePenaltyPerRace: PRICING_CONFIG.STALE_ROSTER_PENALTY,
  minPrice: PRICING_CONFIG.MIN_PRICE,
  maxPrice: PRICING_CONFIG.MAX_PRICE,
  diminishFloor: PRICING_CONFIG.DIMINISH_FLOOR,
  // F-157: no season's shape is bundled. 0 and [] mean "not set": fetchAll fills them from the
  // current season's race documents (seasonShape: highest round, hasSprint rounds), and a
  // config/gameRules value, when the doc sets one, still wins. Round numbers, not race counts:
  // 2026 ran to round 25 with 24 races (round 4 vacant).
  totalRounds: 0,
  sprintRounds: [],
};

/**
 * F-157: fill the season-shaped fields a config/gameRules doc leaves unset from the current season's
 * race documents. Exported for the test.
 */
export function withSeasonShape(config: GameConfig, races: ReadonlyArray<Race>, appConfig: Pick<AppVersionConfig, 'currentSeason'>, nowMs: number = Date.now()): GameConfig {
  if (config.totalRounds > 0 && config.sprintRounds?.length) return config;
  const shape = seasonShape(races, resolveSeasonId(races, nowMs, appConfig.currentSeason));
  return {
    ...config,
    totalRounds: config.totalRounds > 0 ? config.totalRounds : shape.totalRounds,
    sprintRounds: config.sprintRounds?.length ? config.sprintRounds : shape.sprintRounds,
  };
}

// ─── Service ───

export const remoteConfigService = {
  /**
   * Fetch game config from Firestore. Falls back to defaults on failure.
   */
  async fetchConfig(): Promise<GameConfig> {
    try {
      const docRef = doc(db, 'config', 'gameRules');
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        return { ...DEFAULT_CONFIG, ...snap.data() } as GameConfig;
      }
    } catch (err) {
      console.warn('[RemoteConfig] Failed to fetch config, using defaults:', err);
    }
    return DEFAULT_CONFIG;
  },

  /**
   * Fetch the app-version gate (config/app). Fail-open: any error or missing
   * doc returns defaults with no min/latest version → no gating.
   */
  async fetchAppConfig(): Promise<AppVersionConfig> {
    try {
      const snap = await getDoc(doc(db, 'config', 'app'));
      if (snap.exists()) {
        const appConfig = { ...DEFAULT_APP_CONFIG, ...snap.data() } as AppVersionConfig;
        setPlayerServer(appConfig.playerServer);
        return appConfig;
      }
    } catch (err) {
      console.warn('[RemoteConfig] Failed to fetch app config:', err);
    }
    return DEFAULT_APP_CONFIG;
  },

  /**
   * Fetch live driver roster from Firestore.
   */
  async fetchDrivers(): Promise<Driver[]> {
    try {
      const snap = await getDocs(collection(db, 'drivers'));
      if (!snap.empty) {
        return snap.docs.map(d => ({ id: d.id, ...d.data() } as Driver));
      }
    } catch (err) {
      console.warn('[RemoteConfig] Failed to fetch drivers:', err);
    }
    return [];
  },

  /**
   * Fetch live constructor roster from Firestore.
   */
  async fetchConstructors(): Promise<Constructor[]> {
    try {
      const snap = await getDocs(collection(db, 'constructors'));
      if (!snap.empty) {
        return snap.docs.map(d => ({ id: d.id, ...d.data() } as Constructor));
      }
    } catch (err) {
      console.warn('[RemoteConfig] Failed to fetch constructors:', err);
    }
    return [];
  },

  /**
   * Fetch live race schedule from Firestore.
   *
   * Schedule fields are stored as Firestore Timestamps (written by the server
   * schedule sync) and MUST be normalized to JS Dates here: the lockout and
   * countdown code does `new Date(value).getTime()` arithmetic, and
   * `new Date(firestoreTimestamp)` is Invalid Date — which silently disabled
   * schedule-based locking and produced "NaNm NaNs" countdowns.
   */
  async fetchRaces(): Promise<Race[]> {
    try {
      const q = query(collection(db, 'races'), orderBy('round', 'asc'));
      const snap = await getDocs(q);
      if (!snap.empty) {
        return snap.docs.map(d => ({
          id: d.id,
          ...d.data(),
          schedule: raceService.parseScheduleDates(d.data().schedule),
        } as Race));
      }
    } catch (err) {
      console.warn('[RemoteConfig] Failed to fetch races:', err);
    }
    return [];
  },

  /**
   * Fetch team colors from Firestore (stored on constructor docs).
   */
  async fetchTeamColors(): Promise<Record<string, { primary: string; secondary: string }>> {
    try {
      const snap = await getDocs(collection(db, 'constructors'));
      if (!snap.empty) {
        const colors: Record<string, { primary: string; secondary: string }> = {};
        snap.docs.forEach(d => {
          const data = d.data();
          if (data.colors) {
            colors[d.id] = data.colors;
          }
        });
        if (Object.keys(colors).length > 0) return colors;
      }
    } catch {
      // Fall through to defaults
    }
    return TEAM_COLORS;
  },

  /**
   * Fetch everything in parallel. Single call on app startup.
   */
  async fetchAll(): Promise<RemoteData> {
    const [config, appConfig, drivers, constructors, races, teamColors] = await Promise.all([
      this.fetchConfig(),
      this.fetchAppConfig(),
      this.fetchDrivers(),
      this.fetchConstructors(),
      this.fetchRaces(),
      this.fetchTeamColors(),
    ]);
    // fetchConfig/fetchAppConfig hand back the default objects themselves when the read fails or the
    // document is missing (both count as not live: the store keeps an earlier good copy). Tested in
    // __tests__/services/remoteConfigLive.test.ts.
    return {
      config: withSeasonShape(config, races, appConfig), appConfig, drivers, constructors, races, teamColors,
      configLive: config !== DEFAULT_CONFIG, appConfigLive: appConfig !== DEFAULT_APP_CONFIG,
    };
  },

  /**
   * Get default config (for offline/fallback).
   */
  getDefaults(): GameConfig {
    return { ...DEFAULT_CONFIG };
  },
};
