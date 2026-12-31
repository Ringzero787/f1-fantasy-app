import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { adoptServer, clearDirty, markDirty } from '../utils/syncDirty';
import { teamsServerLacks } from '../utils/teamReconcile';
import { confirmGoneLeagues, suspectLeagueIds } from '../utils/orphanLeagues';
import type { FantasyTeam, FantasyDriver, FantasyConstructor, Driver, Constructor, TeamSelectionState, LockStatus } from '../types';
import { teamService, isMissingCallable, type LineupPlanInput } from '../services/team.service';
import { isRefusal } from '../utils/callableErrors';
import { isUnreachable, useConnectionStore } from './connection.store';
import { useAuthStore } from './auth.store';
import { accountGuard } from './accountGuard';
import { BUDGET, TEAM_SIZE, SALE_COMMISSION_RATE } from '../config/constants';
import { PRICING_CONFIG } from '../config/pricing.config';
import { useAdminStore } from './admin.store';
import { errorLogService } from '../services/errorLog.service';
import { computeLockoutStatus, serverAceLocked } from '../utils/lockout';

// Calculate sale value after commission
const calculateSaleValue = (currentPrice: number): number => {
  return Math.floor(currentPrice * (1 - SALE_COMMISSION_RATE));
};

// V5: Lockout helpers — pure functions for checking driver lockout after contract expiry
export function isDriverLockedOut(
  driverLockouts: Record<string, number> | undefined,
  driverId: string,
  completedRaceCount: number
): boolean {
  if (!driverLockouts) return false;
  const expiresAt = driverLockouts[driverId];
  if (expiresAt === undefined) return false;
  return completedRaceCount < expiresAt;
}

export function getLockedOutDriverIds(
  driverLockouts: Record<string, number> | undefined,
  completedRaceCount: number
): string[] {
  if (!driverLockouts) return [];
  return Object.entries(driverLockouts)
    .filter(([_, expiresAt]) => completedRaceCount < expiresAt)
    .map(([driverId]) => driverId);
}
// calculateEarlyTerminationFee and estimateSaleQuote live in src/utils/saleQuote
// (pure, jest-safe — the Picker's planner imports them without pulling in this store).
import { calculateEarlyTerminationFee, estimateSaleQuote } from '../utils/saleQuote';
export { calculateEarlyTerminationFee, estimateSaleQuote };

import { demoDrivers, demoConstructors } from '../data/demoData';
import { useRemoteConfigStore } from './remoteConfig.store';
import { aceMaxPrice } from '../utils/aceLine';

// The race calendar comes from the remote-config store, which prefers the
// `races` collection Firestore ingestion writes and falls back to the bundled
// demoData only when that fetch is empty or fails. Reading the bundled list
// directly here was a real bug: the 2026 season renumber (Bahrain reinstated at
// Sepang as round 18, the tail shifted up one) never reached demoData, so this
// file disagreed with the server about which race was next and about every
// round number from 18 on. Worse, it disagreed with useLockoutStatus, which has
// always read the store — so the screens and the guard below answered the same
// question from two different calendars.
const racesFromConfig = () => useRemoteConfigStore.getState().races;

// Calculate fantasy points for a team based on race results
// V3: Uses ace system (2x points) and stale roster penalty
// Built per call, not at module load: the remote calendar arrives asynchronously
// and a module-scope snapshot would freeze whatever was bundled at build time.
const buildRaceRoundLookup = (): Record<string, number> => {
  const lookup: Record<string, number> = {};
  racesFromConfig().forEach(r => { lookup[r.id] = r.round; });
  return lookup;
};

// `lookup` is optional so a caller scoring several teams can build it once and
// pass it in. That is not just to save work: the calendar lives in a mutable
// store, so a fetch landing mid-loop would otherwise score some teams against
// the old calendar and the rest against the new one.
const calculateTeamPointsFromRaces = (team: FantasyTeam, lookup?: Record<string, number>): {
  totalPoints: number;
  driverPoints: Record<string, number>;
  constructorPoints: number;
  perRacePoints: { round: number; points: number }[];
} => {
  const { raceResults } = useAdminStore.getState();
  const raceRoundLookup = lookup ?? buildRaceRoundLookup();
  let totalPoints = 0;
  const driverPoints: Record<string, number> = {};
  let constructorPoints = 0;

  // Only count races after the team was created
  const joinedAtRace = team.joinedAtRace || 0;

  // Collect completed race rounds relevant to this team
  const completedRaces: { raceId: string; round: number; result: typeof raceResults[string] }[] = [];
  Object.entries(raceResults).forEach(([raceId, result]) => {
    if (!result.isComplete) return;
    const round = raceRoundLookup[raceId] || 0;
    if (round <= joinedAtRace) return;
    completedRaces.push({ raceId, round, result });
  });
  completedRaces.sort((a, b) => a.round - b.round);

  // Track per-race point totals
  const perRacePoints: { round: number; points: number }[] = [];

  // Calculate points for each driver (only for races during their tenure)
  team.drivers.forEach(driver => {
    let driverTotal = 0;
    const driverAddedAt = driver.addedAtRace ?? (team.joinedAtRace || 0);
    completedRaces.forEach(({ round, result }) => {
      if (round <= driverAddedAt) return; // Skip races before driver joined
      const driverResult = result.driverResults.find(dr => dr.driverId === driver.driverId);
      if (driverResult) {
        let points = driverResult.points;
        if (team.aceDriverId === driver.driverId) {
          points = points * PRICING_CONFIG.ACE_MULTIPLIER;
        }
        driverTotal += points;
      }
      const sprintResult = result.sprintResults?.find(sr => sr.driverId === driver.driverId);
      if (sprintResult) {
        let points = sprintResult.points;
        if (team.aceDriverId === driver.driverId) {
          points = points * PRICING_CONFIG.ACE_MULTIPLIER;
        }
        driverTotal += points;
      }
    });
    driverPoints[driver.driverId] = driverTotal;
    totalPoints += driverTotal;
  });

  // Calculate points for constructor (ace bonus if aceConstructorId matches)
  if (team.constructor) {
    const isAceConstructor = team.aceConstructorId === team.constructor.constructorId;
    completedRaces.forEach(({ result }) => {
      const constructorResult = result.constructorResults.find(
        cr => cr.constructorId === team.constructor!.constructorId
      );
      if (constructorResult) {
        let points = constructorResult.points;
        if (isAceConstructor) points *= PRICING_CONFIG.ACE_MULTIPLIER;
        constructorPoints += points;
      }
      const sprintConstructorResult = result.sprintConstructorResults?.find(
        scr => scr.constructorId === team.constructor!.constructorId
      );
      if (sprintConstructorResult) {
        let points = sprintConstructorResult.points;
        if (isAceConstructor) points *= PRICING_CONFIG.ACE_MULTIPLIER;
        constructorPoints += points;
      }
    });
    totalPoints += constructorPoints;
  }

  // Build per-race totals (drivers + constructor for each race, filtered by tenure)
  completedRaces.forEach(({ round, result }) => {
    let raceTotal = 0;
    team.drivers.forEach(driver => {
      const driverAddedAt = driver.addedAtRace ?? (team.joinedAtRace || 0);
      if (round <= driverAddedAt) return; // Skip races before driver joined
      const driverResult = result.driverResults.find(dr => dr.driverId === driver.driverId);
      if (driverResult) {
        let points = driverResult.points;
        if (team.aceDriverId === driver.driverId) points *= PRICING_CONFIG.ACE_MULTIPLIER;
        raceTotal += points;
      }
      const sprintResult = result.sprintResults?.find(sr => sr.driverId === driver.driverId);
      if (sprintResult) {
        let points = sprintResult.points;
        if (team.aceDriverId === driver.driverId) points *= PRICING_CONFIG.ACE_MULTIPLIER;
        raceTotal += points;
      }
    });
    if (team.constructor) {
      const isAceCon = team.aceConstructorId === team.constructor.constructorId;
      const cr = result.constructorResults.find(c => c.constructorId === team.constructor!.constructorId);
      if (cr) raceTotal += isAceCon ? cr.points * PRICING_CONFIG.ACE_MULTIPLIER : cr.points;
      const scr = result.sprintConstructorResults?.find(c => c.constructorId === team.constructor!.constructorId);
      if (scr) raceTotal += isAceCon ? scr.points * PRICING_CONFIG.ACE_MULTIPLIER : scr.points;
    }
    perRacePoints.push({ round, points: raceTotal });
  });

  // V3: Apply stale roster penalty
  const racesSinceTransfer = team.racesSinceTransfer || 0;
  if (racesSinceTransfer > PRICING_CONFIG.STALE_ROSTER_THRESHOLD) {
    const racesOverThreshold = racesSinceTransfer - PRICING_CONFIG.STALE_ROSTER_THRESHOLD;
    const penalty = racesOverThreshold * PRICING_CONFIG.STALE_ROSTER_PENALTY;
    totalPoints -= penalty;
  }

  // V4: Late joiner catch-up points for missed races
  const missedRaces = team.joinedAtRace || 0;
  if (missedRaces > 0) {
    totalPoints += missedRaces * PRICING_CONFIG.LATE_JOINER_POINTS_PER_RACE;
  }

  // V7: Add banked points from departed drivers
  totalPoints += team.lockedPoints || 0;

  return { totalPoints, driverPoints, constructorPoints, perRacePoints };
};

// Demo team counter - use timestamp to avoid ID collisions across sessions
let demoTeamIdCounter = Date.now();

// Periodic sync interval (60 seconds)
const SYNC_INTERVAL_MS = 60 * 1000;
let syncIntervalId: ReturnType<typeof setInterval> | null = null;

interface TeamState {
  currentTeam: FantasyTeam | null;
  userTeams: FantasyTeam[]; // All teams for the user
  isLoading: boolean;
  // A transfer is in flight. Distinct from isLoading (which the My Team
  // screen treats as "nothing to show" and replaces with a spinner).
  isSavingRoster: boolean;
  error: string | null;
  hasHydrated: boolean; // Track if persist has rehydrated
  lastSyncTime: number | null; // Timestamp of last successful sync
  isSyncing: boolean; // Track if sync is in progress

  // Selection state for building team
  selectedDrivers: Driver[];
  selectedConstructor: Constructor | null;
  selectionState: TeamSelectionState;

  // Actions
  setCurrentTeam: (team: FantasyTeam | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  setHasHydrated: (hasHydrated: boolean) => void;

  // Sync actions
  syncToFirebase: () => Promise<void>;
  fullSyncToFirebase: () => Promise<void>;
  /**
   * F-136: re-read the current team from the server when the stored copy says it is locked.
   * The store is local-first and `loadUserTeams` is skipped on focus once teams exist, so a
   * copy taken during a race weekend kept `canModify: false` until a cold start, a
   * pull-to-refresh or a roster write — none of which a player with dead rows can do. One
   * read, only while locked, and never through `isLoading` (My Team renders that as a
   * full-screen spinner). Resolves without a write when the team is open or in demo mode.
   */
  refreshTeamIfLocked: () => Promise<void>;
  /** F-199: spend an unlock; resolves when the lineup is open, throws the server's refusal otherwise */
  unlockLineup: () => Promise<void>;
  startPeriodicSync: () => void;
  stopPeriodicSync: () => void;

  // Selection actions
  addDriverToSelection: (driver: Driver) => void;
  removeDriverFromSelection: (driverId: string) => void;
  setSelectedConstructor: (constructor: Constructor | null) => void;
  clearSelection: () => void;
  validateSelection: () => TeamSelectionState;

  // Multi-team actions
  loadUserTeams: (userId: string) => Promise<void>;
  selectTeam: (teamId: string) => void;

  // Team actions
  loadTeam: (teamId: string) => Promise<void>;
  loadUserTeamInLeague: (userId: string, leagueId: string) => Promise<void>;
  createTeam: (userId: string, leagueId: string | null, name: string) => Promise<FantasyTeam>;
  assignTeamToLeague: (teamId: string, leagueId: string) => Promise<void>;
  addDriver: (
    driverId: string,
    contractLength?: number,
    // Market metadata for the optimistic row. The caller (market panel) already
    // holds the full Driver; passing it lets the roster paint before the server
    // answers. Omit it and the call still works, just without the optimistic step.
    meta?: { id: string; name: string; shortName: string; constructorId: string; price: number },
  ) => Promise<void>;
  removeDriver: (driverId: string) => Promise<void>;
  swapDriver: (oldDriverId: string, newDriverId: string) => Promise<void>;
  setConstructor: (
    constructorId: string,
    contractLength?: number,
    meta?: { id: string; name: string; price: number },
  ) => Promise<void>;
  // V3: Ace system (replaces star driver) — one of driver or constructor
  setAce: (driverId: string) => Promise<void>;
  setAceConstructor: (constructorId: string) => Promise<void>;
  clearAce: () => Promise<void>;
  confirmSelection: () => Promise<void>;
  updateTeamName: (name: string) => Promise<void>;
  removeConstructor: () => Promise<void>;
  /**
   * F-176: a whole lineup change in one server call. Resolves 'done', 'unavailable' (the callable is
   * not deployed: use the single moves), or throws with the refusal, having changed nothing.
   */
  applyLineup: (plan: LineupPlanInput) => Promise<'done' | 'unavailable'>;
  deleteTeam: () => Promise<void>;

  // Points calculation
  recalculateTeamPoints: () => void;
  recalculateAllTeamsPoints: () => void;
  getTeamPointsBreakdown: () => { totalPoints: number; driverPoints: Record<string, number>; constructorPoints: number } | null;

  // Reset all team prices to base values (after admin price reset)
  resetAllTeamPricesToBase: () => void;

  clearError: () => void;
  resetTeamState: () => void;
}

const initialSelectionState: TeamSelectionState = {
  selectedDrivers: [],
  selectedConstructor: null,
  totalCost: 0,
  remainingBudget: BUDGET,
  isValid: false,
  validationErrors: [],
};

const defaultLockStatus: LockStatus = {
  isSeasonLocked: false,
  seasonLockRacesRemaining: 0,
  canModify: true,
};

// Local validation function for demo mode
function validateTeamSelectionLocal(
  drivers: Driver[],
  constructor: Constructor | null,
  budget: number
): TeamSelectionState {
  const driversCost = drivers.reduce((sum, d) => sum + d.price, 0);
  const constructorCost = constructor?.price || 0;
  const totalCost = driversCost + constructorCost;
  const remainingBudget = budget - totalCost;

  const errors: string[] = [];

  if (drivers.length !== TEAM_SIZE) {
    errors.push(`Select ${TEAM_SIZE} drivers (currently ${drivers.length})`);
  }

  if (!constructor) {
    errors.push('Select a constructor');
  }

  if (remainingBudget < 0) {
    errors.push(`Over budget by ${Math.abs(remainingBudget)} points`);
  }

  return {
    selectedDrivers: drivers.map(d => d.id),
    selectedConstructor: constructor?.id || null,
    totalCost,
    remainingBudget,
    isValid: errors.length === 0,
    validationErrors: errors,
  };
}

// After a push, the keys it carried are no longer pending on that team (F-101).
// `snapshots` are the teams as they were pushed: a key is forgotten only where the store still
// holds the pushed value, so an edit made during the push stays pending.
const forgetPushed = (results: Array<{ id: string; pushed: string[]; refused?: boolean }>, snapshots: FantasyTeam[]) => {
  const { userTeams, currentTeam } = useTeamStore.getState();
  const byId = new Map(results.filter((r) => r.pushed.length).map((r) => [r.id, r.pushed]));
  // a refused push drops every pending key on that team and takes the server's copy
  const refused = new Set(results.filter((r) => r.refused).map((r) => r.id));
  if (byId.size === 0 && refused.size === 0) return;
  const values = (id: string) => snapshots.find((t) => t.id === id) as unknown as Record<string, unknown> | undefined;
  const settle = (t: FantasyTeam): FantasyTeam => (refused.has(t.id) ? { ...t, dirtyKeys: undefined } : byId.has(t.id) ? clearDirty(t, byId.get(t.id)!, values(t.id)) : t);
  useTeamStore.setState({
    userTeams: userTeams.map(settle),
    currentTeam: currentTeam ? settle(currentTeam) : currentTeam,
  });
  for (const id of refused) void refreshTeamFromServer(useTeamStore.getState, useTeamStore.setState, id).catch(() => undefined);
};

// Helper to sync team to Firebase and update lastSyncTime
const syncTeamToFirebase = (team: FantasyTeam, context: string) => {
  const isDemoMode = useAuthStore.getState().isDemoMode;
  if (isDemoMode) return;

  teamService.syncTeam(team).then((r) => {
    forgetPushed([{ id: team.id, ...r }], [team]);
    useTeamStore.setState({ lastSyncTime: Date.now() });
    console.log(`${context}: Firebase sync successful`);
  }).catch((firebaseError) => {
    errorLogService.logError(context, firebaseError);
  });
};

// Helper to update currentTeam and sync to userTeams
// Roster mutations in flight, keyed `${op}:${teamId}:${entityId}`. Prevents a
// double-tap from firing two callables while the first is still resolving.
const inFlightRosterOps = new Set<string>();

const updateTeamAndSync = (
  get: () => TeamState,
  set: (state: Partial<TeamState>) => void,
  updatedTeam: FantasyTeam,
  additionalState: Partial<TeamState> = {}
) => {
  const { userTeams } = get();
  const updatedUserTeams = userTeams.map(t => t.id === updatedTeam.id ? updatedTeam : t);
  set({ currentTeam: updatedTeam, userTeams: updatedUserTeams, ...additionalState });
};

// Refresh a team from the server after a roster callable. The server is the
// source of truth for roster/budget/points — local state adopts it wholesale.
const refreshTeamFromServer = async (
  get: () => TeamState,
  set: (state: Partial<TeamState>) => void,
  teamId: string,
): Promise<void> => {
  const fetched = await teamService.getTeamById(teamId);
  if (!fetched) return;
  const { userTeams, currentTeam } = get();
  const local = userTeams.find(t => t.id === teamId) ?? (currentTeam?.id === teamId ? currentTeam : undefined);
  const fresh = local ? adoptServer(local, fetched) : fetched;
  const updatedUserTeams = userTeams.map(t => (t.id === teamId ? fresh : t));
  set({
    userTeams: updatedUserTeams,
    ...(currentTeam?.id === teamId ? { currentTeam: fresh } : {}),
  });
};

export const useTeamStore = create<TeamState>()(
  persist(
    (set, get) => ({
  currentTeam: null,
  userTeams: [],
  isLoading: false,
  isSavingRoster: false,
  error: null,
  hasHydrated: false,
  lastSyncTime: null,
  isSyncing: false,
  selectedDrivers: [],
  selectedConstructor: null,
  selectionState: initialSelectionState,

  setHasHydrated: (hasHydrated) => set({ hasHydrated }),

  // Periodic sync — writes metadata only (name, avatar, ace). Safe for background use.
  refreshTeamIfLocked: async () => {
    const { currentTeam } = get();
    if (!currentTeam) return;
    // F-199: a team that used an unlock this weekend is re-read too. The server locks it again an
    // hour before the race, and without this the local copy would go on saying it is open.
    const usedUnlock = !!currentTeam.lockStatus?.unlockedRaceId;
    if (!currentTeam.isLocked && currentTeam.lockStatus?.canModify !== false && !usedUnlock) return;
    // a season lock is the player's own and no sweep lifts it, so there is nothing to re-read
    if (currentTeam.lockStatus?.isSeasonLocked) return;
    if (useAuthStore.getState().isDemoMode) return;
    try {
      await refreshTeamFromServer(get, set, currentTeam.id);
    } catch (error) {
      errorLogService.logError('refreshTeamIfLocked', error, { teamId: currentTeam.id });
    }
  },

  syncToFirebase: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    if (isDemoMode) return;

    const { userTeams, isSyncing } = get();
    if (isSyncing || userTeams.length === 0) return;

    set({ isSyncing: true });
    try {
      forgetPushed(await teamService.syncTeams(userTeams), userTeams);
      set({ lastSyncTime: Date.now(), isSyncing: false });
      console.log('syncToFirebase: Sync successful at', new Date().toISOString());
    } catch (error) {
      set({ isSyncing: false });
      errorLogService.logError('syncToFirebase', error);
    }
  },

  // Roster writes now go exclusively through the secure callables
  // (addDriverSecure etc.) — the old "full sync" replaced the whole drivers
  // array with scoring fields stripped, DELETING pointsScored/racesHeld
  // server-side on every buy. Kept as a metadata-only sync for callers.
  fullSyncToFirebase: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    if (isDemoMode) return;

    const { currentTeam } = get();
    if (!currentTeam) return;

    try {
      forgetPushed([{ id: currentTeam.id, ...(await teamService.syncTeam(currentTeam)) }], [currentTeam]);
      console.log('fullSyncToFirebase: metadata sync for', currentTeam.name);
    } catch (error) {
      errorLogService.logError('fullSyncToFirebase', error);
    }
  },

  // Start periodic sync every 60 seconds
  startPeriodicSync: () => {
    try {
      const isDemoMode = useAuthStore.getState().isDemoMode;
      if (isDemoMode) return; // No sync in demo mode

      // Clear any existing interval
      if (syncIntervalId) {
        clearInterval(syncIntervalId);
      }

      // Start new interval
      syncIntervalId = setInterval(() => {
        try {
          const state = useTeamStore.getState();
          const now = Date.now();
          // Only sync if it's been at least 60 seconds since last sync
          if (!state.lastSyncTime || (now - state.lastSyncTime) >= SYNC_INTERVAL_MS) {
            state.syncToFirebase();
          }
        } catch (e) {
          errorLogService.logError('periodicSync', e);
        }
      }, SYNC_INTERVAL_MS);

      console.log('startPeriodicSync: Started periodic sync every 60 seconds');
    } catch (e) {
      console.log('Failed to start periodic sync:', e);
    }
  },

  // Stop periodic sync
  stopPeriodicSync: () => {
    if (syncIntervalId) {
      clearInterval(syncIntervalId);
      syncIntervalId = null;
      console.log('stopPeriodicSync: Stopped periodic sync');
    }
  },
  setCurrentTeam: (team) => {
    // Also update the team in userTeams array if it exists
    if (team) {
      const { userTeams } = get();
      const updatedUserTeams = userTeams.map(t => t.id === team.id ? team : t);
      set({ currentTeam: team, userTeams: updatedUserTeams });
    } else {
      set({ currentTeam: team });
    }
  },
  setLoading: (isLoading) => set({ isLoading }),
  setError: (error) => set({ error, isLoading: false }),
  clearError: () => set({ error: null }),
  resetTeamState: () => set({
    currentTeam: null,
    userTeams: [],
    selectedDrivers: [],
    selectedConstructor: null,
    selectionState: initialSelectionState,
  }),

  addDriverToSelection: (driver) => {
    const { selectedDrivers } = get();
    if (selectedDrivers.length >= TEAM_SIZE) {
      set({ error: `Maximum ${TEAM_SIZE} drivers allowed` });
      return;
    }
    if (selectedDrivers.some((d) => d.id === driver.id)) {
      set({ error: 'Driver already selected' });
      return;
    }
    const newDrivers = [...selectedDrivers, driver];
    set({ selectedDrivers: newDrivers, error: null });
    get().validateSelection();
  },

  removeDriverFromSelection: (driverId) => {
    const { selectedDrivers } = get();
    const newDrivers = selectedDrivers.filter((d) => d.id !== driverId);
    set({ selectedDrivers: newDrivers });
    get().validateSelection();
  },

  setSelectedConstructor: (constructor) => {
    set({ selectedConstructor: constructor });
    get().validateSelection();
  },

  clearSelection: () => {
    set({
      selectedDrivers: [],
      selectedConstructor: null,
      selectionState: initialSelectionState,
    });
  },

  validateSelection: () => {
    const { selectedDrivers, selectedConstructor } = get();
    const isDemoMode = useAuthStore.getState().isDemoMode;

    let selectionState: TeamSelectionState;
    if (isDemoMode) {
      selectionState = validateTeamSelectionLocal(selectedDrivers, selectedConstructor, BUDGET);
    } else {
      selectionState = teamService.validateTeamSelection(
        selectedDrivers,
        selectedConstructor,
        BUDGET
      );
    }
    set({ selectionState });
    return selectionState;
  },

  // Load all teams for a user
  loadUserTeams: async (userId) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { isLoading: alreadyLoading } = get();
    if (alreadyLoading) return; // Prevent concurrent calls from disrupting state

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, userTeams are stored locally in state
        // Filter by userId and deduplicate teams by ID (keep the latest by updatedAt)
        const { userTeams, currentTeam } = get();
        const userFilteredTeams = userTeams.filter(t => t.userId === userId);
        const uniqueTeams = userFilteredTeams.reduce((acc, team) => {
          const existing = acc.find(t => t.id === team.id);
          if (!existing) {
            acc.push(team);
          } else if (team.updatedAt > existing.updatedAt) {
            // Replace with newer version
            const index = acc.indexOf(existing);
            acc[index] = team;
          }
          return acc;
        }, [] as FantasyTeam[]);

        // Update state if duplicates were found
        if (uniqueTeams.length !== userTeams.length) {
          set({ userTeams: uniqueTeams });
        }

        // Auto-select first team if no current team, OR refresh currentTeam from userTeams
        if (uniqueTeams.length > 0) {
          if (!currentTeam) {
            set({ currentTeam: uniqueTeams[0], isLoading: false });
          } else {
            // Ensure currentTeam is synced with the latest from userTeams
            const latestTeam = uniqueTeams.find(t => t.id === currentTeam.id);
            if (latestTeam) {
              set({ currentTeam: latestTeam, isLoading: false });
            } else {
              // Current team not found in userTeams, select first available
              set({ currentTeam: uniqueTeams[0], isLoading: false });
            }
          }
        } else {
          set({ isLoading: false });
        }
        return;
      }

      // Use local-first pattern - local state is the source of truth
      // Filter by userId and deduplicate teams by ID
      const { userTeams, currentTeam } = get();
      const userFilteredTeams = userTeams.filter(t => t.userId === userId);
      const uniqueTeams = userFilteredTeams.reduce((acc, team) => {
        const existing = acc.find(t => t.id === team.id);
        if (!existing) {
          acc.push(team);
        } else if (team.updatedAt > existing.updatedAt) {
          const index = acc.indexOf(existing);
          acc[index] = team;
        }
        return acc;
      }, [] as FantasyTeam[]);

      if (uniqueTeams.length !== userTeams.length) {
        set({ userTeams: uniqueTeams });
      }

      if (uniqueTeams.length > 0) {
        if (!currentTeam) {
          set({ currentTeam: uniqueTeams[0], isLoading: false });
        } else {
          const latestTeam = uniqueTeams.find(t => t.id === currentTeam.id);
          if (latestTeam) {
            set({ currentTeam: latestTeam, isLoading: false });
          } else {
            set({ currentTeam: uniqueTeams[0], isLoading: false });
          }
        }
      } else {
        set({ isLoading: false });
      }

      // Always check Firebase for teams (recover missing or merge server-scored points)
      const isDemoMode2 = useAuthStore.getState().isDemoMode;
      if (!isDemoMode2) {
        try {
          // F-204: the server's own answer (never the cache), and the ids held before asking, so a
          // team created while the read was in flight is not mistaken for one the server dropped.
          // The current team is persisted beside the list and can be held without being in it.
          const held = () => { const { userTeams: l, currentTeam: c } = get(); return c && !l.some(t => t.id === c.id) ? [...l, c] : l; };
          const heldBefore = new Set(held().map(t => t.id));
          const accountGone = accountGuard();
          const firebaseTeams = await teamService.getUserTeamsFromServer(userId);
          if (accountGone()) return; // F-216: another account's teams must not come back after sign-out
          useConnectionStore.getState().reached();
          const gone = new Set(teamsServerLacks(held(), firebaseTeams, userId, heldBefore).map(t => t.id));
          if (gone.size > 0) {
            // Every team is created by the server, so one it does not hold no longer exists (the
            // season wipe, a deletion on another device). Keeping the copy showed a team that
            // no save could reach.
            const kept = get().userTeams.filter(t => !gone.has(t.id));
            const ct = get().currentTeam;
            // the next current team is one of this player's, never another account's held copy
            set({ userTeams: kept, currentTeam: ct && gone.has(ct.id) ? (kept.find(t => t.userId === userId) ?? null) : ct });
            console.log(`loadUserTeams: dropped ${gone.size} team(s) the server no longer has`);
          }
          if (firebaseTeams.length > 0) {
            const { userTeams: currentLocal } = get();
            const localMap = new Map(currentLocal.map(t => [t.id, t]));
            const newFromFirebase = firebaseTeams.filter(t => !localMap.has(t.id));

            // Server is authoritative for roster, budget, points, and locks —
            // every mutation goes through Cloud Functions now, so the server
            // doc is adopted wholesale. (The old field-by-field merge kept
            // stale local rosters and budgets alive across devices and
            // reinstalls, which is how budgets diverged permanently.)
            const mergedLocal = currentLocal.map(localTeam => {
              const fbTeam = firebaseTeams.find(t => t.id === localTeam.id);
              // a key edited here and not yet pushed keeps its local value and stays pending (F-101)
              return fbTeam ? adoptServer(localTeam, fbTeam) : localTeam;
            });

            if (newFromFirebase.length > 0) {
              const merged = [...mergedLocal, ...newFromFirebase];
              console.log(`loadUserTeams: Merged ${newFromFirebase.length} new team(s) + server points from Firebase`);
              set({ userTeams: merged });
              if (!get().currentTeam) {
                set({ currentTeam: merged[0] });
              }
            } else if (mergedLocal.length > 0) {
              // Update with server-scored points
              set({ userTeams: mergedLocal });
              // Also update currentTeam if it was updated
              const { currentTeam: ct } = get();
              if (ct) {
                const updatedCt = mergedLocal.find(t => t.id === ct.id);
                if (updatedCt) set({ currentTeam: updatedCt });
              }
              console.log('loadUserTeams: Merged server-scored points from Firebase');
            } else if (currentLocal.length === 0 && firebaseTeams.length > 0) {
              console.log(`loadUserTeams: Recovered ${firebaseTeams.length} team(s) from Firebase`);
              set({ userTeams: firebaseTeams, currentTeam: firebaseTeams[0] });
            }
          }
          // Sync local teams to Firebase (now with merged points, won't overwrite)
          const { userTeams: latestLocal } = get();
          if (latestLocal.length > 0) {
            teamService.syncTeams(latestLocal).then((results) => {
              forgetPushed(results, latestLocal);
              set({ lastSyncTime: Date.now() });
              console.log('loadUserTeams: Firebase sync successful');
            }).catch((firebaseError) => {
              errorLogService.logError('loadUserTeams.sync', firebaseError);
            });
          }
        } catch (fetchError) {
          if (isUnreachable(fetchError)) useConnectionStore.getState().unreachable(); // F-216: the saved team stays
          else errorLogService.logError('loadUserTeams', fetchError);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load teams';
      set({ error: message, isLoading: false });
    }
  },

  // Select a team from userTeams as the current team
  selectTeam: (teamId) => {
    const { userTeams } = get();
    const team = userTeams.find(t => t.id === teamId);
    if (team) {
      set({ currentTeam: team });
    }
  },

  loadTeam: async (teamId) => {
    set({ isLoading: true, error: null });
    try {
      // Use local-first pattern - check userTeams first
      const { currentTeam, userTeams } = get();

      // If already the current team, just return
      if (currentTeam?.id === teamId) {
        set({ isLoading: false });
        return;
      }

      // Try to find in local userTeams
      const localTeam = userTeams.find(t => t.id === teamId);
      if (localTeam) {
        set({ currentTeam: localTeam, isLoading: false });
        return;
      }

      // Team not found locally, set to null
      set({ currentTeam: null, isLoading: false });

      // Try Firebase in background (fire-and-forget)
      const isDemoMode = useAuthStore.getState().isDemoMode;
      if (!isDemoMode) {
        teamService.getTeamById(teamId).catch((firebaseError) => {
          errorLogService.logError('loadTeam', firebaseError, { teamId });
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load team';
      set({ error: message, isLoading: false });
    }
  },

  loadUserTeamInLeague: async (userId, leagueId) => {
    set({ isLoading: true, error: null });
    try {
      // Use local-first pattern - check local state first
      const { currentTeam, userTeams } = get();

      // If current team already matches, just return
      if (currentTeam?.leagueId === leagueId && currentTeam?.userId === userId) {
        set({ isLoading: false });
        return;
      }

      // Try to find in local userTeams
      const localTeam = userTeams.find(t => t.leagueId === leagueId && t.userId === userId);
      if (localTeam) {
        set({ currentTeam: localTeam, isLoading: false });
        return;
      }

      // Team not found locally, set to null
      set({ currentTeam: null, isLoading: false });

      // Try Firebase in background (fire-and-forget)
      const isDemoMode = useAuthStore.getState().isDemoMode;
      if (!isDemoMode) {
        teamService.getUserTeamInLeague(userId, leagueId).catch((firebaseError) => {
          errorLogService.logError('loadUserTeamInLeague', firebaseError, { leagueId });
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to load team';
      set({ error: message, isLoading: false });
    }
  },

  createTeam: async (userId, leagueId, name) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, create team locally
        // Check for duplicate team name
        if (get().userTeams.some(t => t.name === name)) {
          throw new Error('A team with this name already exists');
        }
        const teamId = `demo-team-${demoTeamIdCounter++}`;
        // Get current race number from admin store for late joiner tracking
        const completedRaces = Object.values(useAdminStore.getState().raceResults).filter(r => r.isComplete).length;
        const team: FantasyTeam = {
          id: teamId,
          userId,
          leagueId: leagueId || null, // Support solo teams with null leagueId
          name,
          drivers: [],
          constructor: null,
          budget: BUDGET,
          totalSpent: 0,
          totalPoints: 0,
          isLocked: false,
          lockStatus: defaultLockStatus,
          createdAt: new Date(),
          updatedAt: new Date(),
          // V3: Initialize transfer tracking
          racesSinceTransfer: 0,
          // V4: Late joiner support
          racesPlayed: 0,
          pointsHistory: [],
          joinedAtRace: completedRaces, // Track which race they joined at
          raceWins: 0,
        };
        // Add to userTeams array and set as current (filter out any duplicates first)
        const { userTeams } = get();
        const filteredTeams = userTeams.filter(t => t.id !== team.id);
        set({
          currentTeam: team,
          userTeams: [...filteredTeams, team],
          isLoading: false,
          hasHydrated: true, // Data is now in store
        });
        return team;
      }

      const team = await teamService.createTeam(userId, leagueId, name);
      // Add to userTeams array and set as current (filter out any duplicates first)
      const { userTeams } = get();
      const filteredTeams = userTeams.filter(t => t.id !== team.id);
      set({
        currentTeam: team,
        userTeams: [...filteredTeams, team],
        isLoading: false,
        hasHydrated: true, // Data is now in store
      });
      return team;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to create team';
      set({ error: message, isLoading: false });
      throw error;
    }
  },

  assignTeamToLeague: async (teamId, leagueId) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;

    set({ isLoading: true, error: null });
    try {
      const { userTeams, currentTeam } = get();

      if (isDemoMode) {
        // In demo mode, update team locally
        const updatedTeams = userTeams.map(team =>
          team.id === teamId ? markDirty({ ...team, leagueId, updatedAt: new Date() }, ['leagueId']) : team
        );
        const updatedCurrentTeam = currentTeam?.id === teamId
          ? markDirty({ ...currentTeam, leagueId, updatedAt: new Date() }, ['leagueId'])
          : currentTeam;

        set({
          userTeams: updatedTeams,
          currentTeam: updatedCurrentTeam,
          isLoading: false
        });
        return;
      }

      // In real mode, call the service
      await teamService.updateTeam(teamId, { leagueId });

      // Update local state
      const updatedTeams = userTeams.map(team =>
        team.id === teamId ? markDirty({ ...team, leagueId, updatedAt: new Date() }, ['leagueId']) : team
      );
      const updatedCurrentTeam = currentTeam?.id === teamId
        ? markDirty({ ...currentTeam, leagueId, updatedAt: new Date() }, ['leagueId'])
        : currentTeam;

      set({
        userTeams: updatedTeams,
        currentTeam: updatedCurrentTeam,
        isLoading: false
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to assign team to league';
      set({ error: message, isLoading: false });
      throw error;
    }
  },

  addDriver: async (driverId, contractLength, meta) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam, selectedDrivers } = get();

    console.log('addDriver called:', { driverId, isDemoMode, hasCurrentTeam: !!currentTeam, currentDriverCount: currentTeam?.drivers?.length });

    if (!currentTeam) {
      console.log('addDriver: No team loaded, returning early');
      set({ error: 'No team loaded' });
      return;
    }

    // Check if team already has max drivers
    if (currentTeam.drivers.length >= TEAM_SIZE) {
      set({ error: `Maximum ${TEAM_SIZE} drivers allowed` });
      return;
    }

    // Check if driver is already on the team
    if (currentTeam.drivers.some(d => d.driverId === driverId)) {
      set({ error: 'Driver already on team' });
      return;
    }

    // V5: Check if driver is locked out after contract expiry (1 race lockout)
    const { raceResults: lockoutRaceResults } = useAdminStore.getState();
    const lockoutCompletedRaces = Object.values(lockoutRaceResults).filter(r => r.isComplete).length;
    if (isDriverLockedOut(currentTeam.driverLockouts, driverId, lockoutCompletedRaces)) {
      set({ error: 'Driver is locked out for 1 race after contract expiry' });
      return;
    }

    // Without a visible disabled state on the market rows, a double-tap used to
    // fire two buys. Cheap in-flight guard keyed to the team + driver.
    const rosterOpKey = `add:${currentTeam.id}:${driverId}`;
    if (inFlightRosterOps.has(rosterOpKey)) return;
    inFlightRosterOps.add(rosterOpKey);

    let rolledBackTeam: FantasyTeam | null = null;

    set({ isSavingRoster: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, update team locally
        // First check selectedDrivers (from build screen), then check demoDrivers
        let driver = selectedDrivers.find(d => d.id === driverId);
        console.log('addDriver: Found in selectedDrivers?', !!driver);
        if (!driver) {
          driver = demoDrivers.find(d => d.id === driverId);
          console.log('addDriver: Found in demoDrivers?', !!driver);
        }
        if (!driver) {
          console.log('addDriver: Driver not found!');
          throw new Error('Driver not found');
        }

        // Get current market price from admin store (for dynamic pricing)
        const { driverPrices } = useAdminStore.getState();
        const priceUpdate = driverPrices[driverId];
        const currentMarketPrice = priceUpdate?.currentPrice ?? driver.price;
        console.log('Adding driver:', { driverId, basePrice: driver.price, marketPrice: currentMarketPrice });

        // Check if adding this driver would exceed budget
        if (currentMarketPrice > currentTeam.budget) {
          set({ error: `Cannot afford this driver (need $${currentMarketPrice}, have $${currentTeam.budget})`, isSavingRoster: false });
          return;
        }

        const currentCompletedRaces = useAdminStore.getState().getCompletedRaceCount();

        const fantasyDriver: FantasyDriver = {
          driverId: driver.id,
          name: driver.name,
          shortName: driver.shortName,
          constructorId: driver.constructorId,
          purchasePrice: currentMarketPrice,
          currentPrice: currentMarketPrice,
          pointsScored: 0,
          racesHeld: 0,
          contractLength: contractLength ?? PRICING_CONFIG.CONTRACT_LENGTH,
          addedAtRace: currentCompletedRaces,
        };

        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          drivers: [...currentTeam.drivers, fantasyDriver],
          totalSpent: currentTeam.totalSpent + currentMarketPrice,
          budget: currentTeam.budget - currentMarketPrice,
          // V3: Reset stale roster counter on transfer
          racesSinceTransfer: 0,
          updatedAt: new Date(),
        };
        console.log('addDriver: Updating team, new driver count:', updatedTeam.drivers.length);
        updateTeamAndSync(get, set, updatedTeam, { isSavingRoster: false });
        return;
      }

      // Server-authoritative: addDriverSecure validates price, budget, lock
      // state and lockouts in a transaction, then we adopt the server result.
      //
      // Optimistic first. The call below is two sequential round-trips (the
      // callable, then a fresh read of the team) and nothing on screen moved
      // for the 2-3s they took, which reads as a failure. This optimistic team
      // is local only — refreshTeamFromServer replaces it wholesale a moment
      // later — so it cannot put a wrong roster or budget on the server.
      if (meta) {
        const optimisticPrice =
          useAdminStore.getState().driverPrices[driverId]?.currentPrice ?? meta.price;
        const optimisticTeam: FantasyTeam = {
          ...currentTeam,
          drivers: [
            ...currentTeam.drivers,
            {
              driverId: meta.id,
              name: meta.name,
              shortName: meta.shortName,
              constructorId: meta.constructorId,
              purchasePrice: optimisticPrice,
              currentPrice: optimisticPrice,
              pointsScored: 0,
              racesHeld: 0,
              contractLength: contractLength ?? PRICING_CONFIG.CONTRACT_LENGTH,
              addedAtRace: useAdminStore.getState().getCompletedRaceCount(),
            },
          ],
          totalSpent: currentTeam.totalSpent + optimisticPrice,
          budget: currentTeam.budget - optimisticPrice,
          racesSinceTransfer: 0,
          updatedAt: new Date(),
        };
        rolledBackTeam = currentTeam;
        updateTeamAndSync(get, set, optimisticTeam, { isSavingRoster: false });
      }

      console.log('addDriver: calling addDriverSecure');
      const fresh = await teamService.addDriver(currentTeam.id, driverId, contractLength ?? PRICING_CONFIG.CONTRACT_LENGTH);
      updateTeamAndSync(get, set, fresh, { isSavingRoster: false });
    } catch (error) {
      errorLogService.logError('addDriver', error);
      const message = error instanceof Error ? error.message : 'Failed to add driver';
      // Put the pre-optimistic roster back so a rejected buy (budget, lockout,
      // locked team) doesn't leave a driver on screen the server never accepted.
      if (rolledBackTeam) updateTeamAndSync(get, set, rolledBackTeam);
      set({ error: message, isSavingRoster: false });
    } finally {
      inFlightRosterOps.delete(rosterOpKey);
    }
  },

  removeDriver: async (driverId) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    const rosterOpKey = `remove:${currentTeam.id}:${driverId}`;
    if (inFlightRosterOps.has(rosterOpKey)) return;
    inFlightRosterOps.add(rosterOpKey);

    let rolledBackTeam: FantasyTeam | null = null;

    set({ isSavingRoster: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, update team locally
        const driverToRemove = currentTeam.drivers.find(d => d.driverId === driverId);
        if (!driverToRemove) {
          throw new Error('Driver not found in team');
        }

        // Get current market price from admin store (for dynamic pricing)
        // Fall back to stored price if no price update exists
        const { driverPrices } = useAdminStore.getState();
        const priceUpdate = driverPrices[driverId];
        const currentMarketPrice = priceUpdate?.currentPrice ?? driverToRemove.currentPrice;

        // V6: Early termination fee — waived for reserve picks and grace period (no races completed since addition)
        const contractLen = driverToRemove.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
        const inGracePeriod = (driverToRemove.racesHeld || 0) === 0;
        const earlyTermFee = (driverToRemove.isReservePick || inGracePeriod) ? 0 : calculateEarlyTerminationFee(currentMarketPrice, contractLen, driverToRemove.racesHeld || 0);
        const saleValue = Math.max(0, currentMarketPrice - earlyTermFee);
        console.log('Selling driver:', { driverId, marketPrice: currentMarketPrice, earlyTermFee, saleValue, isReserve: !!driverToRemove.isReservePick, inGracePeriod });

        // V3: Clear ace if removed driver was ace
        const newAceId = currentTeam.aceDriverId === driverId ? undefined : currentTeam.aceDriverId;

        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          drivers: currentTeam.drivers.filter(d => d.driverId !== driverId),
          totalSpent: currentTeam.totalSpent - driverToRemove.purchasePrice,
          budget: currentTeam.budget + saleValue,
          // V3: Update ace and transfer tracking
          aceDriverId: newAceId,
          racesSinceTransfer: 0,
          // V7: Bank departing driver's points
          lockedPoints: (currentTeam.lockedPoints || 0) + (driverToRemove.pointsScored || 0),
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isSavingRoster: false });
        return;
      }

      // Server-authoritative: removeDriverSecure computes the sale return with
      // the single fee implementation and banks the driver's points correctly
      // (lockedPoints += pts, totalPoints -= pts) in a transaction.
      //
      // Optimistic: drop the row now so the tap registers immediately. Budget
      // is deliberately NOT adjusted here — the sale return depends on the
      // early-termination fee, which only the server computes. Showing a
      // guessed figure that then jumps is worse than showing the old one for
      // the moment it takes refreshTeamFromServer to land.
      rolledBackTeam = currentTeam;
      updateTeamAndSync(get, set, {
        ...currentTeam,
        drivers: currentTeam.drivers.filter(d => d.driverId !== driverId),
        racesSinceTransfer: 0,
        updatedAt: new Date(),
      }, { isSavingRoster: false });

      console.log('removeDriver: calling removeDriverSecure');
      const fresh = await teamService.removeDriver(currentTeam.id, driverId);
      updateTeamAndSync(get, set, fresh, { isSavingRoster: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove driver';
      // Restore the driver the server refused to sell (locked team, etc.).
      if (rolledBackTeam) updateTeamAndSync(get, set, rolledBackTeam);
      set({ error: message, isSavingRoster: false });
    } finally {
      inFlightRosterOps.delete(rosterOpKey);
    }
  },

  swapDriver: async (oldDriverId, newDriverId) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam, selectedDrivers } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    // V5: Check if new driver is locked out after contract expiry (1 race lockout)
    const { raceResults: swapLockoutRaceResults } = useAdminStore.getState();
    const swapLockoutCompletedRaces = Object.values(swapLockoutRaceResults).filter(r => r.isComplete).length;
    if (isDriverLockedOut(currentTeam.driverLockouts, newDriverId, swapLockoutCompletedRaces)) {
      set({ error: 'Driver is locked out for 1 race after contract expiry' });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, swap drivers locally
        const oldDriver = currentTeam.drivers.find(d => d.driverId === oldDriverId);
        let newDriver = selectedDrivers.find(d => d.id === newDriverId);
        if (!newDriver) {
          newDriver = demoDrivers.find(d => d.id === newDriverId);
        }

        if (!oldDriver || !newDriver) {
          throw new Error('Driver not found');
        }

        // Get current market prices from admin store
        const { driverPrices } = useAdminStore.getState();
        const oldDriverPriceUpdate = driverPrices[oldDriverId];
        const newDriverPriceUpdate = driverPrices[newDriverId];
        const oldDriverMarketPrice = oldDriverPriceUpdate?.currentPrice ?? oldDriver.currentPrice;
        const newDriverMarketPrice = newDriverPriceUpdate?.currentPrice ?? newDriver.price;

        const { raceResults: swapRaceResults } = useAdminStore.getState();
        const swapCompletedRaces = Object.values(swapRaceResults).filter(r => r.isComplete).length;

        const fantasyDriver: FantasyDriver = {
          driverId: newDriver.id,
          name: newDriver.name,
          shortName: newDriver.shortName,
          constructorId: newDriver.constructorId,
          purchasePrice: newDriverMarketPrice,
          currentPrice: newDriverMarketPrice,
          pointsScored: 0,
          racesHeld: 0,
          contractLength: PRICING_CONFIG.CONTRACT_LENGTH,
          addedAtRace: swapCompletedRaces,
        };

        // V6: Early termination fee — waived for reserve picks and grace period
        const oldContractLen = oldDriver.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
        const oldInGracePeriod = (oldDriver.racesHeld || 0) === 0;
        const oldEarlyTermFee = (oldDriver.isReservePick || oldInGracePeriod) ? 0 : calculateEarlyTerminationFee(oldDriverMarketPrice, oldContractLen, oldDriver.racesHeld || 0);
        const saleValue = Math.max(0, oldDriverMarketPrice - oldEarlyTermFee);
        const purchaseCost = newDriverMarketPrice;
        const netCostChange = purchaseCost - saleValue;

        // Check if swap would exceed budget
        if (netCostChange > currentTeam.budget) {
          set({ error: `Cannot afford this swap (need $${netCostChange} more, have $${currentTeam.budget})`, isLoading: false });
          return;
        }

        // V3: If swapped driver was ace, clear ace
        const newAceId = currentTeam.aceDriverId === oldDriverId ? undefined : currentTeam.aceDriverId;

        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          drivers: currentTeam.drivers.map(d =>
            d.driverId === oldDriverId ? fantasyDriver : d
          ),
          totalSpent: currentTeam.totalSpent - oldDriver.purchasePrice + purchaseCost,
          budget: currentTeam.budget - netCostChange,
          // V3: Reset stale roster counter and update ace
          racesSinceTransfer: 0,
          aceDriverId: newAceId,
          // V7: Bank departing driver's points
          lockedPoints: (currentTeam.lockedPoints || 0) + (oldDriver.pointsScored || 0),
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isLoading: false });
        return;
      }

      // Server-authoritative: sell + buy as two server transactions. If the
      // buy fails after the sell, the proceeds stay in budget (honest state) —
      // refresh from server either way so local state never diverges.
      console.log('swapDriver: calling removeDriverSecure + addDriverSecure');
      try {
        await teamService.swapDriver(currentTeam.id, oldDriverId, newDriverId);
      } finally {
        await refreshTeamFromServer(get, set, currentTeam.id);
      }
      set({ isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to swap driver';
      set({ error: message, isLoading: false });
    }
  },

  setConstructor: async (constructorId, contractLength, meta) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam, selectedConstructor } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    const rosterOpKey = `ctor:${currentTeam.id}`;
    if (inFlightRosterOps.has(rosterOpKey)) return;
    inFlightRosterOps.add(rosterOpKey);
    let rolledBackTeam: FantasyTeam | null = null;
    set({ isSavingRoster: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, set constructor locally
        // First check selectedConstructor, then check demoConstructors
        let constructor = selectedConstructor?.id === constructorId ? selectedConstructor : null;
        if (!constructor) {
          constructor = demoConstructors.find(c => c.id === constructorId) || null;
        }
        if (!constructor) {
          throw new Error('Constructor not found');
        }

        const oldConstructorPrice = currentTeam.constructor?.purchasePrice || 0;
        const priceDiff = constructor.price - oldConstructorPrice;

        // Check if setting this constructor would exceed budget
        if (priceDiff > currentTeam.budget) {
          set({ error: `Cannot afford this constructor (need $${priceDiff} more, have $${currentTeam.budget})`, isSavingRoster: false });
          return;
        }

        const currentCompletedRaces = useAdminStore.getState().getCompletedRaceCount();

        // V8: Bank departing constructor's points before replacement
        const bankedPoints = currentTeam.constructor ? (currentTeam.constructor.pointsScored || 0) : 0;

        const clampedContractLength = Math.min(
          PRICING_CONFIG.MAX_CONTRACT_LENGTH,
          Math.max(PRICING_CONFIG.MIN_CONTRACT_LENGTH, contractLength ?? PRICING_CONFIG.CONTRACT_LENGTH)
        );

        const fantasyConstructor: FantasyConstructor = {
          constructorId: constructor.id,
          name: constructor.name,
          purchasePrice: constructor.price,
          currentPrice: constructor.price,
          pointsScored: 0,
          racesHeld: 0,
          contractLength: clampedContractLength,
          addedAtRace: currentCompletedRaces,
        };

        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          constructor: fantasyConstructor,
          totalSpent: currentTeam.totalSpent + priceDiff,
          budget: currentTeam.budget - priceDiff,
          lockedPoints: (currentTeam.lockedPoints || 0) + bankedPoints,
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isSavingRoster: false });
        return;
      }

      // Server-authoritative: setConstructorSecure sells the current
      // constructor (standard sale quote, points banked correctly) and buys
      // the new one in a single transaction at server prices.
      console.log('setConstructor: calling setConstructorSecure');
      if (meta) {
        // Paint the swap immediately; the bank is left to the server because
        // the old constructor's sale return depends on its termination fee.
        rolledBackTeam = currentTeam;
        updateTeamAndSync(get, set, {
          ...currentTeam,
          constructor: {
            constructorId: meta.id,
            name: meta.name,
            purchasePrice: meta.price,
            currentPrice: meta.price,
            pointsScored: 0,
            racesHeld: 0,
            contractLength: contractLength ?? PRICING_CONFIG.CONTRACT_LENGTH,
            addedAtRace: useAdminStore.getState().getCompletedRaceCount(),
          },
          racesSinceTransfer: 0,
          updatedAt: new Date(),
        }, { isSavingRoster: false });
      }
      const fresh = await teamService.setConstructor(currentTeam.id, constructorId, contractLength);
      updateTeamAndSync(get, set, fresh, { isSavingRoster: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to set constructor';
      if (rolledBackTeam) updateTeamAndSync(get, set, rolledBackTeam);
      set({ error: message, isSavingRoster: false });
    } finally {
      inFlightRosterOps.delete(rosterOpKey);
    }
  },

  unlockLineup: async () => {
    const { currentTeam } = get();
    if (!currentTeam) throw new Error('No team loaded');
    if (useAuthStore.getState().isDemoMode) throw new Error('Unlocks are not available in the demo.');
    try {
      const fresh = await teamService.unlockLineup(currentTeam.id);
      updateTeamAndSync(get, set, fresh, {});
    } catch (error) {
      if (isMissingCallable(error)) throw new Error('Unlocks are not available yet. Try again later.');
      if (!isRefusal(error)) errorLogService.logError('unlockLineup', error);
      throw error instanceof Error ? error : new Error('Could not unlock your lineup');
    }
  },

  applyLineup: async (plan) => {
    const { currentTeam } = get();
    if (!currentTeam) throw new Error('No team loaded');
    set({ isSavingRoster: true, error: null });
    try {
      const fresh = await teamService.applyLineup(currentTeam.id, plan);
      updateTeamAndSync(get, set, fresh, { isSavingRoster: false });
      return 'done';
    } catch (error) {
      set({ isSavingRoster: false });
      if (isMissingCallable(error)) return 'unavailable';
      // A refusal (budget, lock, lockout) is the game working, not a fault: log only the rest.
      if (!isRefusal(error)) errorLogService.logError('applyLineup', error);
      throw error instanceof Error ? error : new Error('Could not save your lineup');
    }
  },

  removeConstructor: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    if (!currentTeam.constructor) {
      set({ error: 'No constructor to remove' });
      return;
    }

    const rosterOpKey = `ctor:${currentTeam.id}`;
    if (inFlightRosterOps.has(rosterOpKey)) return;
    inFlightRosterOps.add(rosterOpKey);
    let rolledBackTeam: FantasyTeam | null = null;
    set({ isSavingRoster: true, error: null });
    try {
      // Get live market price from admin store
      const { constructorPrices } = useAdminStore.getState();
      const cPriceUpdate = constructorPrices[currentTeam.constructor!.constructorId];
      const currentMarketPrice = cPriceUpdate?.currentPrice ?? currentTeam.constructor!.currentPrice;

      if (isDemoMode) {
        // V8: Early termination fee — waived for reserve picks and grace period (no races completed since addition)
        const contractLen = currentTeam.constructor.contractLength || PRICING_CONFIG.CONTRACT_LENGTH;
        const cInGracePeriod = (currentTeam.constructor.racesHeld || 0) === 0;
        const earlyTermFee = (currentTeam.constructor.isReservePick || cInGracePeriod) ? 0 : calculateEarlyTerminationFee(currentMarketPrice, contractLen, currentTeam.constructor.racesHeld || 0);
        const saleValue = Math.max(0, currentMarketPrice - earlyTermFee);
        console.log('Selling constructor:', { constructorId: currentTeam.constructor.constructorId, marketPrice: currentMarketPrice, earlyTermFee, saleValue, inGracePeriod: cInGracePeriod });

        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          constructor: null,
          aceConstructorId: undefined, // Clear ace if removed constructor was ace
          totalSpent: currentTeam.totalSpent - currentTeam.constructor.purchasePrice,
          budget: currentTeam.budget + saleValue,
          // V8: Bank departing constructor's points
          lockedPoints: (currentTeam.lockedPoints || 0) + (currentTeam.constructor.pointsScored || 0),
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isSavingRoster: false });
        return;
      }

      // Server-authoritative: removeConstructorSecure computes the sale quote
      // and banks the constructor's points correctly in a transaction.
      console.log('removeConstructor: calling removeConstructorSecure');
      rolledBackTeam = currentTeam;
      updateTeamAndSync(get, set, {
        ...currentTeam,
        constructor: null,
        racesSinceTransfer: 0,
        updatedAt: new Date(),
      }, { isSavingRoster: false });
      const fresh = await teamService.removeConstructor(currentTeam.id);
      updateTeamAndSync(get, set, fresh, { isSavingRoster: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to remove constructor';
      if (rolledBackTeam) updateTeamAndSync(get, set, rolledBackTeam);
      set({ error: message, isSavingRoster: false });
    } finally {
      inFlightRosterOps.delete(rosterOpKey);
    }
  },

  // V3: Set ace driver (any driver on the team with price <= ACE_MAX_PRICE, gets 2x points)
  setAce: async (driverId) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    // Validate driver is on the team
    const driver = currentTeam.drivers.find(d => d.driverId === driverId);
    if (!driver) {
      set({ error: 'Driver not in team' });
      return;
    }

    // Block ace changes after race start
    const { raceResults: aceRaceResults, adminLockOverride } = useAdminStore.getState();
    const aceCompletedRaceIds = new Set<string>();
    Object.entries(aceRaceResults).forEach(([raceId, result]) => {
      if (result.isComplete) aceCompletedRaceIds.add(raceId);
    });
    const lockoutStatus = computeLockoutStatus(racesFromConfig(), aceCompletedRaceIds, new Date(), adminLockOverride);
    // F-095: and the deadline the server stamped on the team, which is the one the rules
    // enforce. Without it a write made after the race starts is refused by Firestore and
    // then swallowed — syncTeamToFirebase only logs — leaving an ace on screen that the
    // scorer will never see.
    if (lockoutStatus.aceLocked || serverAceLocked(currentTeam, new Date())) {
      set({ error: 'Ace selection is locked while a scoring session is running' });
      return;
    }

    // V3 Rule: Drivers with price over ACE_MAX_PRICE cannot be ace
    // Use live market price from admin store (not stale team price)
    const { driverPrices } = useAdminStore.getState();
    const livePrice = driverPrices[driverId]?.currentPrice ?? driver.currentPrice;
    if (livePrice > aceMaxPrice()) {
      set({ error: `Drivers over $${aceMaxPrice()} cannot be your Ace` });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      // Always update locally first to preserve current team state
      const updatedTeam: FantasyTeam = markDirty({
        ...currentTeam,
        aceDriverId: driverId,
        aceConstructorId: undefined, // Mutual exclusion: clear constructor ace
        updatedAt: new Date(),
      }, ['aceDriverId', 'aceConstructorId']);
      console.log('setAce: Setting ace locally to:', driverId, 'Driver count:', updatedTeam.drivers.length);
      updateTeamAndSync(get, set, updatedTeam, { isLoading: false });

      // Sync updated team to Firebase in background
      syncTeamToFirebase(updatedTeam, 'setAce');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to set Ace';
      set({ error: message, isLoading: false });
    }
  },

  // V9: Set ace constructor (constructor on the team with price <= ACE_MAX_PRICE, gets 2x points)
  setAceConstructor: async (constructorId) => {
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    // Validate constructor is on the team
    if (!currentTeam.constructor || currentTeam.constructor.constructorId !== constructorId) {
      set({ error: 'Constructor not in team' });
      return;
    }

    // Block ace changes after race start
    const { raceResults: aceCRaceResults, adminLockOverride: aceCLockOverride } = useAdminStore.getState();
    const aceCCompletedRaceIds = new Set<string>();
    Object.entries(aceCRaceResults).forEach(([raceId, result]) => {
      if (result.isComplete) aceCCompletedRaceIds.add(raceId);
    });
    const aceCLockoutStatus = computeLockoutStatus(racesFromConfig(), aceCCompletedRaceIds, new Date(), aceCLockOverride);
    if (aceCLockoutStatus.aceLocked || serverAceLocked(currentTeam, new Date())) {
      set({ error: 'Ace selection is locked while a scoring session is running' });
      return;
    }

    // Price check - use live market price from admin store
    const { constructorPrices } = useAdminStore.getState();
    const liveCPrice = constructorPrices[constructorId]?.currentPrice ?? currentTeam.constructor.currentPrice;
    if (liveCPrice > aceMaxPrice()) {
      set({ error: `Constructors over $${aceMaxPrice()} cannot be your Ace` });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      const updatedTeam: FantasyTeam = markDirty({
        ...currentTeam,
        aceConstructorId: constructorId,
        aceDriverId: undefined, // Mutual exclusion: clear driver ace
        updatedAt: new Date(),
      }, ['aceDriverId', 'aceConstructorId']);
      console.log('setAceConstructor: Setting ace constructor to:', constructorId);
      updateTeamAndSync(get, set, updatedTeam, { isLoading: false });

      // Sync updated team to Firebase in background
      syncTeamToFirebase(updatedTeam, 'setAceConstructor');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to set Ace Constructor';
      set({ error: message, isLoading: false });
    }
  },

  // V3: Clear ace selection
  clearAce: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    // F-095: clearing is a change like any other and the rules refuse it after lights out.
    // Demo mode never reaches Firestore, so it keeps working.
    if (!isDemoMode && serverAceLocked(currentTeam, new Date())) {
      set({ error: 'Ace selection is locked while a scoring session is running' });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, clear ace locally
        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          aceDriverId: undefined,
          aceConstructorId: undefined,
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isLoading: false });
        return;
      }

      // Use local-first update pattern
      const updatedTeam: FantasyTeam = markDirty({
        ...currentTeam,
        aceDriverId: undefined,
        aceConstructorId: undefined,
        updatedAt: new Date(),
      }, ['aceDriverId', 'aceConstructorId']);
      console.log('clearAce: Local update successful');
      updateTeamAndSync(get, set, updatedTeam, { isLoading: false });

      // Sync updated team to Firebase in background
      syncTeamToFirebase(updatedTeam, 'clearAce');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to clear Ace';
      set({ error: message, isLoading: false });
    }
  },

  confirmSelection: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam, selectedDrivers, selectedConstructor, selectionState } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    if (!selectionState.isValid) {
      set({ error: selectionState.validationErrors.join(', ') });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // V3: Build team without star driver - user will select ace each race
        const confirmCompletedRaces = Object.values(useAdminStore.getState().raceResults).filter(r => r.isComplete).length;
        const fantasyDrivers: FantasyDriver[] = selectedDrivers.map((driver) => ({
          driverId: driver.id,
          name: driver.name,
          shortName: driver.shortName,
          constructorId: driver.constructorId,
          purchasePrice: driver.price,
          currentPrice: driver.price,
          pointsScored: 0,
          racesHeld: 0,
          contractLength: PRICING_CONFIG.CONTRACT_LENGTH,
          addedAtRace: confirmCompletedRaces,
        }));

        const fantasyConstructor: FantasyConstructor | null = selectedConstructor ? {
          constructorId: selectedConstructor.id,
          name: selectedConstructor.name,
          purchasePrice: selectedConstructor.price,
          currentPrice: selectedConstructor.price,
          pointsScored: 0,
          racesHeld: 0,
          contractLength: PRICING_CONFIG.CONTRACT_LENGTH,
          addedAtRace: Object.values(useAdminStore.getState().raceResults).filter(r => r.isComplete).length,
        } : null;

        const totalSpent = selectionState.totalCost;
        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          drivers: fantasyDrivers,
          constructor: fantasyConstructor,
          totalSpent,
          budget: BUDGET - totalSpent,
          // V3: Initialize transfer tracking
          racesSinceTransfer: 0,
          updatedAt: new Date(),
        };

        updateTeamAndSync(get, set, updatedTeam, {
          selectedDrivers: [],
          selectedConstructor: null,
          selectionState: initialSelectionState,
          isLoading: false,
        });
        return;
      }

      // Server-authoritative: buildTeamSecure buys the whole roster atomically
      // at server prices (only valid while the roster is empty).
      console.log('confirmSelection: calling buildTeamSecure');
      await teamService.buildTeam(
        currentTeam.id,
        selectedDrivers.map((d) => d.id),
        selectedConstructor?.id || null,
      );
      await refreshTeamFromServer(get, set, currentTeam.id);
      set({
        selectedDrivers: [],
        selectedConstructor: null,
        selectionState: initialSelectionState,
        isLoading: false,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to build team';
      set({ error: message, isLoading: false });
      throw error;
    }
  },

  updateTeamName: async (name) => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    if (!name.trim()) {
      set({ error: 'Team name cannot be empty' });
      return;
    }

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, update team name locally
        // Check for duplicate team name (exclude current team)
        const { userTeams } = get();
        if (userTeams.some(t => t.name === name.trim() && t.id !== currentTeam.id)) {
          throw new Error('A team with this name already exists');
        }
        const updatedTeam: FantasyTeam = {
          ...currentTeam,
          name: name.trim(),
          updatedAt: new Date(),
        };
        updateTeamAndSync(get, set, updatedTeam, { isLoading: false });
        return;
      }

      const renamed = await teamService.updateTeamName(currentTeam.id, name.trim());
      updateTeamAndSync(get, set, adoptServer(get().userTeams.find(t => t.id === renamed.id) ?? currentTeam, renamed), { isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to update team name';
      set({ error: message, isLoading: false });
      throw error;
    }
  },

  deleteTeam: async () => {
    const isDemoMode = useAuthStore.getState().isDemoMode;
    const { currentTeam, userTeams } = get();

    if (!currentTeam) {
      set({ error: 'No team loaded' });
      return;
    }

    // Preserve league scores before deletion
    if (currentTeam.leagueId) {
      try {
        const { useLeagueStore } = require('./league.store');
        const user = useAuthStore.getState().user;
        useLeagueStore.getState().addRetiredMember({
          id: currentTeam.id,
          leagueId: currentTeam.leagueId,
          userId: currentTeam.userId,
          displayName: user?.displayName || 'Former Member',
          teamName: currentTeam.name,
          teamAvatarUrl: currentTeam.avatarUrl,
          role: 'member' as const,
          totalPoints: currentTeam.totalPoints || 0,
          rank: 0,
          joinedAt: currentTeam.createdAt,
          racesPlayed: currentTeam.racesPlayed || 0,
          pprAverage: currentTeam.racesPlayed && currentTeam.racesPlayed > 0
            ? Math.round((currentTeam.totalPoints / currentTeam.racesPlayed) * 10) / 10
            : 0,
          recentFormPoints: (currentTeam.pointsHistory || []).slice(-5).reduce((a: number, b: number) => a + b, 0),
          raceWins: currentTeam.raceWins || 0,
          isWithdrawn: true,
        });
      } catch {
        // Non-critical: proceed with deletion even if score preservation fails
      }
    }

    set({ isLoading: true, error: null });
    try {
      if (isDemoMode) {
        // In demo mode, remove from userTeams and clear currentTeam
        const updatedUserTeams = userTeams.filter(t => t.id !== currentTeam.id);
        // Select another team if available
        const nextTeam = updatedUserTeams.length > 0 ? updatedUserTeams[0] : null;
        set({ currentTeam: nextTeam, userTeams: updatedUserTeams, isLoading: false });
        return;
      }

      await teamService.deleteTeam(currentTeam.id);
      const updatedUserTeams = userTeams.filter(t => t.id !== currentTeam.id);
      const nextTeam = updatedUserTeams.length > 0 ? updatedUserTeams[0] : null;
      set({ currentTeam: nextTeam, userTeams: updatedUserTeams, isLoading: false });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Failed to delete team';
      set({ error: message, isLoading: false });
      throw error;
    }
  },

  // Recalculate points for the current team based on race results
  recalculateTeamPoints: () => {
    const { currentTeam, userTeams } = get();
    if (!currentTeam) return;

    const { driverPrices, constructorPrices } = useAdminStore.getState();
    const { totalPoints, driverPoints, constructorPoints } = calculateTeamPointsFromRaces(currentTeam);

    // Update driver points scored and sync current prices
    // Preserve server-scored points if local calculation returns less
    const updatedDrivers = currentTeam.drivers.map(driver => {
      const priceUpdate = driverPrices[driver.driverId];
      const localPts = driverPoints[driver.driverId] || 0;
      const serverPts = driver.pointsScored || 0;
      return {
        ...driver,
        pointsScored: Math.max(localPts, serverPts),
        currentPrice: priceUpdate?.currentPrice ?? driver.currentPrice,
      };
    });

    // Update constructor points scored and sync current price
    const updatedConstructor = currentTeam.constructor ? {
      ...currentTeam.constructor,
      pointsScored: Math.max(constructorPoints, currentTeam.constructor.pointsScored || 0),
      currentPrice: constructorPrices[currentTeam.constructor.constructorId]?.currentPrice ?? currentTeam.constructor.currentPrice,
    } : null;

    // Auto-clear ace if driver/constructor price exceeded threshold
    let aceDriverId = currentTeam.aceDriverId;
    let aceConstructorId = currentTeam.aceConstructorId;
    const aceLine = aceMaxPrice();
    if (aceDriverId) {
      const aceDriver = updatedDrivers.find(d => d.driverId === aceDriverId);
      if (aceDriver && aceDriver.currentPrice > aceLine) {
        console.log(`Auto-clearing ace: ${aceDriverId} price $${aceDriver.currentPrice} exceeds $${aceLine}`);
        aceDriverId = undefined;
      }
    }
    if (aceConstructorId && updatedConstructor) {
      if (updatedConstructor.currentPrice > aceLine) {
        console.log(`Auto-clearing ace constructor: ${aceConstructorId} price $${updatedConstructor.currentPrice} exceeds $${aceLine}`);
        aceConstructorId = undefined;
      }
    }

    // Preserve server-scored totalPoints if local calculation returns less
    const finalPoints = Math.max(totalPoints, currentTeam.totalPoints || 0);

    const updatedTeam: FantasyTeam = {
      ...currentTeam,
      drivers: updatedDrivers,
      constructor: updatedConstructor,
      aceDriverId,
      aceConstructorId,
      totalPoints: finalPoints,
      updatedAt: new Date(),
    };

    // Update in userTeams as well
    const updatedUserTeams = userTeams.map(t =>
      t.id === updatedTeam.id ? updatedTeam : t
    );

    set({ currentTeam: updatedTeam, userTeams: updatedUserTeams });
  },

  // Recalculate points for all teams
  recalculateAllTeamsPoints: () => {
    const { userTeams, currentTeam } = get();
    const { driverPrices, constructorPrices } = useAdminStore.getState();

    // Count total completed races
    const completedRaceCount = useAdminStore.getState().getCompletedRaceCount();

    const perRaceCache = new Map<string, { round: number; points: number }[]>();

    // One calendar for the whole batch, so every team is scored against the
    // same rounds even if a remote-config fetch lands while this runs.
    const batchRaceRounds = buildRaceRoundLookup();

    const updatedUserTeams = userTeams.map(team => {
      const { totalPoints, driverPoints, constructorPoints, perRacePoints } = calculateTeamPointsFromRaces(team, batchRaceRounds);

      // Cache per-race points so we don't recompute for league race-wins
      perRaceCache.set(team.id, perRacePoints);

      // Update driver points, sync current prices, and update racesHeld
      // Preserve server-scored points if local calculation returns less
      let updatedDrivers: FantasyDriver[] = team.drivers.map(driver => {
        const priceUpdate = driverPrices[driver.driverId];
        const basePrice = demoDrivers.find(d => d.id === driver.driverId)?.price;
        // racesHeld = completed races since this driver was added
        // If addedAtRace is missing (legacy data), treat as added now to prevent premature expiry
        const driverAddedAt = driver.addedAtRace ?? completedRaceCount;
        const driverRacesHeld = Math.max(0, completedRaceCount - driverAddedAt);
        const localPts = driverPoints[driver.driverId] || 0;
        const serverPts = driver.pointsScored || 0;
        return {
          ...driver,
          pointsScored: Math.max(localPts, serverPts),
          currentPrice: priceUpdate?.currentPrice ?? basePrice ?? driver.currentPrice,
          racesHeld: driverRacesHeld,
          // Backfill addedAtRace for legacy drivers so it persists
          addedAtRace: driver.addedAtRace ?? completedRaceCount,
        };
      });

      // Update constructor points, sync current price, and update racesHeld
      // Use constructor's own addedAtRace for accurate racesHeld calculation
      // If addedAtRace is missing (legacy data), treat as added now to prevent premature expiry
      const updatedConstructor = team.constructor ? (() => {
        const cAddedAt = team.constructor!.addedAtRace ?? completedRaceCount;
        const cRacesHeld = Math.max(0, completedRaceCount - cAddedAt);
        return {
          ...team.constructor!,
          pointsScored: Math.max(constructorPoints, team.constructor!.pointsScored || 0),
          currentPrice: constructorPrices[team.constructor!.constructorId]?.currentPrice ?? demoConstructors.find(c => c.id === team.constructor!.constructorId)?.price ?? team.constructor!.currentPrice,
          racesHeld: cRacesHeld,
          addedAtRace: team.constructor!.addedAtRace ?? completedRaceCount,
        };
      })() : null;

      // Auto-clear ace if price exceeded threshold (display consistency)
      let aceId = team.aceDriverId;
      let aceConstructorId = team.aceConstructorId;
      const aceLine = aceMaxPrice();
      if (aceId) {
        const aceDriver = updatedDrivers.find(d => d.driverId === aceId);
        if (aceDriver && aceDriver.currentPrice > aceLine) {
          console.log(`Auto-clearing ace: ${aceId} price $${aceDriver.currentPrice} exceeds $${aceLine}`);
          aceId = undefined;
        }
      }
      if (aceConstructorId && updatedConstructor) {
        if (updatedConstructor.currentPrice > aceLine) {
          console.log(`Auto-clearing ace constructor: ${aceConstructorId} price $${updatedConstructor.currentPrice} exceeds $${aceLine}`);
          aceConstructorId = undefined;
        }
      }

      // Preserve server-scored totalPoints if local calculation returns less
      const finalPoints = Math.max(totalPoints, team.totalPoints || 0);

      return {
        ...team,
        drivers: updatedDrivers,
        constructor: updatedConstructor,
        totalPoints: finalPoints,
        aceDriverId: aceId,
        aceConstructorId,
        racesPlayed: perRacePoints.length,
        pointsHistory: perRacePoints.map(r => r.points),
        updatedAt: new Date(),
      };
    });

    // Calculate raceWins per league: for each race, the team with the highest
    // points in its league wins that race
    const leagueTeams: Record<string, typeof updatedUserTeams> = {};
    updatedUserTeams.forEach(team => {
      team.raceWins = 0;
      const lid = team.leagueId || 'solo';
      if (!leagueTeams[lid]) leagueTeams[lid] = [];
      leagueTeams[lid].push(team);
    });

    Object.values(leagueTeams).forEach(teams => {
      if (teams.length <= 1) return;

      // Build per-team per-race data
      const teamRaceData = teams.map(team => {
        const prp = perRaceCache.get(team.id) || [];
        const map = new Map<number, number>();
        prp.forEach(r => map.set(r.round, r.points));
        return { team, perRace: map };
      });

      // Get all rounds across all teams
      const allRounds = new Set<number>();
      teamRaceData.forEach(td => td.perRace.forEach((_, round) => allRounds.add(round)));

      allRounds.forEach(round => {
        let bestPoints = -1;
        let winnerIdx = -1;
        teamRaceData.forEach((td, idx) => {
          const pts = td.perRace.get(round) || 0;
          if (pts > bestPoints) {
            bestPoints = pts;
            winnerIdx = idx;
          }
        });
        if (winnerIdx >= 0 && bestPoints > 0) {
          teamRaceData[winnerIdx].team.raceWins += 1;
        }
      });
    });

    // Update currentTeam if it exists
    const updatedCurrentTeam = currentTeam
      ? updatedUserTeams.find(t => t.id === currentTeam.id) || null
      : null;

    set({ userTeams: updatedUserTeams, currentTeam: updatedCurrentTeam });
  },

  // Get breakdown of points for current team
  getTeamPointsBreakdown: () => {
    const { currentTeam } = get();
    if (!currentTeam) return null;
    return calculateTeamPointsFromRaces(currentTeam);
  },

  // Reset all team driver/constructor prices to base demoData values and recalculate budget
  resetAllTeamPricesToBase: () => {
    const { userTeams, currentTeam } = get();
    if (userTeams.length === 0) return;

    // Build lookup maps for base prices
    const baseDriverPrices = new Map<string, number>();
    demoDrivers.forEach(d => baseDriverPrices.set(d.id, d.price));
    const baseConstructorPrices = new Map<string, number>();
    demoConstructors.forEach(c => baseConstructorPrices.set(c.id, c.price));

    const updatedUserTeams = userTeams.map(team => {
      // Reset each driver's purchasePrice and currentPrice to base
      const updatedDrivers = team.drivers.map(driver => {
        const basePrice = baseDriverPrices.get(driver.driverId) ?? driver.currentPrice;
        return {
          ...driver,
          purchasePrice: basePrice,
          currentPrice: basePrice,
          pointsScored: 0,
          racesHeld: 0,
        };
      });

      // Reset constructor price to base
      let updatedConstructor = team.constructor;
      if (updatedConstructor) {
        const basePrice = baseConstructorPrices.get(updatedConstructor.constructorId) ?? updatedConstructor.currentPrice;
        updatedConstructor = {
          ...updatedConstructor,
          purchasePrice: basePrice,
          currentPrice: basePrice,
          pointsScored: 0,
          racesHeld: 0,
        };
      }

      // Drop most expensive drivers while over budget
      let trimmedDrivers = [...updatedDrivers];
      const constructorSpent = updatedConstructor?.purchasePrice ?? 0;
      while (trimmedDrivers.length > 0) {
        const driverSpent = trimmedDrivers.reduce((sum, d) => sum + d.purchasePrice, 0);
        if (driverSpent + constructorSpent <= BUDGET) break;
        // Remove the most expensive driver
        const maxIdx = trimmedDrivers.reduce((mi, d, i) =>
          d.purchasePrice > trimmedDrivers[mi].purchasePrice ? i : mi, 0);
        console.log(`resetAllTeamPricesToBase: Dropping ${trimmedDrivers[maxIdx].driverId} ($${trimmedDrivers[maxIdx].purchasePrice}) from ${team.name} — over budget`);
        trimmedDrivers.splice(maxIdx, 1);
      }

      const driverSpent = trimmedDrivers.reduce((sum, d) => sum + d.purchasePrice, 0);
      const totalSpent = driverSpent + constructorSpent;

      // Clear ace if the ace driver was removed
      const aceDriverId = trimmedDrivers.some(d => d.driverId === team.aceDriverId)
        ? team.aceDriverId : undefined;
      const aceConstructorId = updatedConstructor ? team.aceConstructorId : undefined;

      return {
        ...team,
        drivers: trimmedDrivers,
        constructor: updatedConstructor,
        totalSpent,
        budget: BUDGET - totalSpent,
        totalPoints: 0,
        lockedPoints: 0,
        racesPlayed: 0,
        pointsHistory: [],
        raceWins: 0,
        racesSinceTransfer: 0,
        driverLockouts: undefined,
        aceDriverId,
        aceConstructorId,
        updatedAt: new Date(),
      };
    });

    const updatedCurrentTeam = currentTeam
      ? updatedUserTeams.find(t => t.id === currentTeam.id) || null
      : null;

    console.log('Reset all team prices to base values');
    set({ userTeams: updatedUserTeams, currentTeam: updatedCurrentTeam });
  },
    }),
    {
      name: 'team-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        currentTeam: state.currentTeam,
        userTeams: state.userTeams,
      }),
      // Convert Date objects when deserializing
      onRehydrateStorage: () => (state, error) => {
        if (state) {
          // Safe date converter - falls back to current time if invalid
          const toValidDate = (val: unknown): Date => {
            if (val instanceof Date && !isNaN(val.getTime())) return val;
            if (typeof val === 'string' || typeof val === 'number') {
              const d = new Date(val);
              if (!isNaN(d.getTime())) return d;
            }
            return new Date();
          };

          // Convert date strings back to Date objects
          if (state.currentTeam) {
            state.currentTeam.createdAt = toValidDate(state.currentTeam.createdAt);
            state.currentTeam.updatedAt = toValidDate(state.currentTeam.updatedAt);
          }
          state.userTeams = state.userTeams.map(team => ({
            ...team,
            createdAt: toValidDate(team.createdAt),
            updatedAt: toValidDate(team.updatedAt),
          }));

          // Deduplicate teams by ID (keep the latest by updatedAt)
          const uniqueTeams = state.userTeams.reduce((acc, team) => {
            const existing = acc.find(t => t.id === team.id);
            if (!existing) {
              acc.push(team);
            } else if (team.updatedAt > existing.updatedAt) {
              const index = acc.indexOf(existing);
              acc[index] = team;
            }
            return acc;
          }, [] as FantasyTeam[]);
          state.userTeams = uniqueTeams;
          state.hasHydrated = true;
        }
        // Always mark as hydrated after rehydration attempt (even if no data)
        setTimeout(() => {
          useTeamStore.setState({ hasHydrated: true });
        }, 0);
        // Start periodic sync after a delay to ensure app is fully loaded
        setTimeout(() => {
          try {
            useTeamStore.getState().startPeriodicSync();
          } catch (e) {
            console.log('Failed to start periodic sync:', e);
          }
        }, 2000);
        // Prune orphan league references (clear leagueId) for teams whose leagues no longer exist.
        // Runs after a delay so the league store has time to hydrate. Only clears the leagueId,
        // never deletes the team.
        // F-185: the league store missing a league is only a hint. A partly loaded or stale list
        // used to clear a live link, the dirty sync wrote it, and the member's league total froze.
        // Now the link is cleared only when the SERVER says the league document does not exist;
        // an error, offline, or a permission refusal leaves it alone.
        setTimeout(() => {
          (async () => {
            // Lazy import to avoid circular dependency (league.store imports team.store)
            const { useLeagueStore } = require('./league.store');
            const { leagues } = useLeagueStore.getState();
            // Skip pruning if leagues haven't loaded yet (empty array could mean still loading)
            if (leagues.length === 0) return;
            const known = new Set<string>(leagues.map((l: { id: string }) => l.id));
            const now = useTeamStore.getState();
            const suspects = suspectLeagueIds([...now.userTeams, now.currentTeam], known);
            if (suspects.length === 0) return;
            const { doc, getDocFromServer } = require('firebase/firestore');
            const { db } = require('../config/firebase');
            const gone = await confirmGoneLeagues(suspects, async (id) =>
              (await getDocFromServer(doc(db, 'leagues', id))).exists());
            if (gone.size === 0) return;
            const { userTeams, currentTeam } = useTeamStore.getState();
            const cleaned = userTeams.map(t => {
              if (t.leagueId && gone.has(t.leagueId)) {
                console.log(`Cleared orphan leagueId on team "${t.name}"`);
                return markDirty({ ...t, leagueId: null, updatedAt: new Date() }, ['leagueId']);
              }
              return t;
            });
            const updatedCurrent = currentTeam && currentTeam.leagueId && gone.has(currentTeam.leagueId)
              ? markDirty({ ...currentTeam, leagueId: null, updatedAt: new Date() }, ['leagueId'])
              : currentTeam;
            useTeamStore.setState({ userTeams: cleaned, currentTeam: updatedCurrent });
          })().catch((e) => console.log('Failed to prune orphan league refs:', e));
        }, 3000);
      },
    }
  )
);
