import { create } from 'zustand';
import { raceScoresService, type RaceScore } from '../services/raceScores.service';
import { useRemoteConfigStore } from './remoteConfig.store';
import { readSaved, writeSaved } from '../utils/savedCopy';

// Re-fetching on every Team-screen mount is wasted reads; scores only change
// when a race is scored, and pull-to-refresh forces it.
const FRESH_MS = 60 * 1000;

type LastTwo = Pick<RaceScoresState, 'lastRaceScores' | 'prevRaceScores' | 'lastRaceId' | 'prevRaceId'>;
const SAVED_KEY = 'raceScores';

interface RaceScoresState {
  /** Last race scores keyed by entityId (driver/constructor) */
  lastRaceScores: Record<string, RaceScore>;
  /** The race before the last one, keyed by entityId (for ▲/▼ trends) */
  prevRaceScores: Record<string, RaceScore>;
  /** All scores keyed by entityId for trending */
  entityHistory: Record<string, RaceScore[]>;
  /** F-157: the season entityHistory was read for; a different season empties it so screens refetch */
  entityHistorySeason: string | null;
  /** The raceId of the last scored race of the current season (F-157) */
  lastRaceId: string | null;
  prevRaceId: string | null;
  lastFetched: number | null;
  /** Loading state */
  isLoading: boolean;

  /** Fetch last two races' scores (for the Team grid). `force` skips the freshness window. */
  fetchLastRaceScores: (force?: boolean) => Promise<void>;
  /** Fetch full history for an entity (for trending charts) */
  fetchEntityHistory: (entityId: string) => Promise<RaceScore[]>;
  /** Get last race score for a specific entity */
  getLastRaceScore: (entityId: string) => RaceScore | null;
}

/**
 * F-157: the season every read here is scoped to, and each live race's season (for score rows written
 * before F-168, which carry no seasonId). Read at call time so a season rollover takes effect on the
 * next fetch.
 */
function seasonScope(): { seasonId: string; raceSeasons: Map<string, string> } {
  const rc = useRemoteConfigStore.getState();
  const raceSeasons = new Map<string, string>();
  if (rc.racesLive) for (const r of rc.races) if (r.id && r.seasonId) raceSeasons.set(r.id, String(r.seasonId));
  return { seasonId: rc.getCurrentSeasonId(), raceSeasons };
}

function byEntity(scores: RaceScore[]): Record<string, RaceScore> {
  const map: Record<string, RaceScore> = {};
  for (const s of scores) map[s.entityId] = s;
  return map;
}

export const useRaceScoresStore = create<RaceScoresState>((set, get) => ({
  lastRaceScores: {},
  prevRaceScores: {},
  entityHistory: {},
  entityHistorySeason: null,
  lastRaceId: null,
  prevRaceId: null,
  lastFetched: null,
  isLoading: false,

  fetchLastRaceScores: async (force = false) => {
    const { isLoading, lastFetched } = get();
    if (isLoading) return;
    if (!force && lastFetched && Date.now() - lastFetched < FRESH_MS) return;
    set({ isLoading: true });
    const { seasonId, raceSeasons } = seasonScope();
    try {
      if (!get().lastRaceId) {
        // F-216: last race's points from the phone first, and only for the season on screen
        const saved = await readSaved<LastTwo & { seasonId: string }>(SAVED_KEY);
        if (saved?.seasonId === seasonId && saved.lastRaceScores) set({ lastRaceScores: saved.lastRaceScores, prevRaceScores: saved.prevRaceScores ?? {}, lastRaceId: saved.lastRaceId, prevRaceId: saved.prevRaceId });
      }
      const latest = await raceScoresService.getLatestRound(seasonId, raceSeasons);
      if (!latest && seasonScope().seasonId === seasonId) {
        set({ lastRaceScores: {}, prevRaceScores: {}, lastRaceId: null, prevRaceId: null, lastFetched: Date.now(), isLoading: false });
        return;
      }
      const [last, prev] = !latest ? [[], []] : await Promise.all([
        raceScoresService.getScoresForRace(latest.raceId),
        raceScoresService.getPreviousRaceScores(latest.round, seasonId, raceSeasons),
      ]);
      if (seasonScope().seasonId !== seasonId) { // the season turned while this was read
        set({ isLoading: false });
        return get().fetchLastRaceScores(true);
      }
      const two: LastTwo = { lastRaceScores: byEntity(last), prevRaceScores: byEntity(prev), lastRaceId: latest?.raceId ?? null, prevRaceId: prev[0]?.raceId ?? null };
      void writeSaved(SAVED_KEY, { ...two, seasonId });
      set({
        ...two,
        lastFetched: Date.now(),
        isLoading: false,
      });
    } catch (e) {
      console.warn('[RaceScores] Failed to fetch last race scores:', e);
      set({ isLoading: false });
      if (seasonScope().seasonId !== seasonId) return get().fetchLastRaceScores(true);
    }
  },

  fetchEntityHistory: async (entityId: string) => {
    try {
      const { seasonId, raceSeasons } = seasonScope();
      const scores = await raceScoresService.getScoresForEntity(entityId, seasonId, raceSeasons);
      set(state => ({
        entityHistory: { ...(state.entityHistorySeason === seasonId ? state.entityHistory : {}), [entityId]: scores },
        entityHistorySeason: seasonId,
      }));
      return scores;
    } catch (e) {
      console.warn('[RaceScores] Failed to fetch entity history:', e);
      // Record the miss so callers stop showing a loading state.
      set(state => ({ entityHistory: { ...state.entityHistory, [entityId]: state.entityHistory[entityId] ?? [] } }));
      return [];
    }
  },

  getLastRaceScore: (entityId: string) => {
    return get().lastRaceScores[entityId] ?? null;
  },
}));
