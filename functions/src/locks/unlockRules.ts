/**
 * F-199: the lineup unlock, as pure rules.
 *
 * A team locked for a race weekend may reopen its whole lineup (drivers, constructor, and through
 * them the ace) a limited number of times a season. The window is narrow on purpose:
 *
 *   opens   when the weekend's real qualifying has been SCORED for this team (and the sprint too
 *           on a sprint weekend). Sprint qualifying and the sprint never open it by themselves.
 *   closes  one hour before the race start, for every team at the same instant.
 *
 * "Scored for this team" is the team's own marker in `scoredRaces`, not the clock. That is what
 * makes a reopened lineup safe to score: the sessions already run have been credited to the picks
 * that were held for them (a sold pick's points are banked, a new pick starts at zero), and
 * `onRaceCompleted` will not fold those sessions in again against the new roster.
 *
 * State lives in the team's `lockStatus`, which firestore.rules already keeps server-only and the
 * owner can already read, so the feature needs no rules change:
 *
 *   lockStatus.unlocks        { season, used, raceIds }   the season's count
 *   lockStatus.unlockedRaceId the weekend the lineup is open for
 *   lockStatus.unlockedUntil  when it closes (race start - 1h)
 *
 * Nothing here reads a clock or a database: the callable, the roster guard and the re-lock sweep
 * all ask these functions, so there is one definition of the window.
 */
import type { LockState } from './lockState';

export const UNLOCKS_PER_SEASON_DEFAULT = 3;
/** The most a config value may grant; a larger or malformed value is the default. */
export const UNLOCKS_PER_SEASON_MAX = 10;
export const UNLOCK_CLOSE_LEAD_MS = 60 * 60 * 1000;

export interface Refusal { code: 'failed-precondition' | 'resource-exhausted' | 'permission-denied' | 'not-found'; message: string }

const millis = (v: unknown): number | null => {
  const f = (v as { toMillis?: () => number } | null | undefined)?.toMillis;
  if (typeof f !== 'function') return null;
  const ms = f.call(v);
  return Number.isFinite(ms) ? ms : null;
};

/** `config/gameRules.lineupUnlocksPerSeason`: a whole number 0..10. 0 switches the feature off. */
export function unlocksPerSeason(gameRules: unknown): number {
  const v = (gameRules as Record<string, unknown> | null | undefined)?.lineupUnlocksPerSeason;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= UNLOCKS_PER_SEASON_MAX ? v : UNLOCKS_PER_SEASON_DEFAULT;
}

/**
 * Unlocks this team has used in `season`. A count kept for another season is 0. Null means the
 * stored value cannot be trusted (not a whole number >= 0), and the caller must refuse: `allow
 * create` does not constrain `lockStatus`, so a forged count must never read as "none used yet"
 * unless it honestly says so.
 */
export function unlocksUsed(team: Record<string, any> | null | undefined, season: string): number | null {
  const u = team?.lockStatus?.unlocks;
  if (u == null) return 0;
  if (typeof u !== 'object' || u.season !== season) return u && typeof u === 'object' && typeof u.season === 'string' ? 0 : null;
  return typeof u.used === 'number' && Number.isInteger(u.used) && u.used >= 0 ? u.used : null;
}

/** When this weekend's unlock window closes, or null when the weekend has no usable race start. */
export function unlockClosesAtMs(live: Pick<LockState, 'aceLockTime'> | null | undefined): number | null {
  const start = millis(live?.aceLockTime);
  return start === null ? null : start - UNLOCK_CLOSE_LEAD_MS;
}

/** Did this team use an unlock on the live weekend (whether or not it is still open)? */
export function unlockedForWeekend(team: Record<string, any> | null | undefined, live: LockState | null): boolean {
  return !!live && typeof team?.lockStatus?.unlockedRaceId === 'string' && team.lockStatus.unlockedRaceId === live.raceId;
}

/**
 * Is the team's unlock for the live weekend still open? Closed by whichever comes first: the
 * moment stamped on the team, or the weekend's own close computed from the race start. Reading
 * both means a moved race start closes an unlock early but can never extend one.
 */
export function unlockOpen(team: Record<string, any> | null | undefined, live: LockState | null, nowMs: number): boolean {
  if (!unlockedForWeekend(team, live)) return false;
  const own = millis(team?.lockStatus?.unlockedUntil);
  const weekend = unlockClosesAtMs(live);
  if (own === null || weekend === null) return false;
  return nowMs < Math.min(own, weekend);
}

/** Used on this weekend and now past its close: the roster guard refuses it, the sweep re-locks it. */
export function unlockExpired(team: Record<string, any> | null | undefined, live: LockState | null, nowMs: number): boolean {
  return unlockedForWeekend(team, live) && !unlockOpen(team, live, nowMs);
}

export interface UnlockInputs {
  /** the caller */
  userId: string;
  /** the team document, or null when there is none */
  team: Record<string, any> | null;
  /** config/lockState, already judged live or null */
  live: LockState | null;
  /** the live weekend's race document */
  race: Record<string, any> | null;
  /** is that race in the season the server is in */
  raceInSeason: boolean;
  season: string | null;
  limit: number;
  nowMs: number;
  /** does the team carry this weekend's stamp (lockState.stampedForWeekend) */
  stamped: boolean;
}

/** Why this team may not unlock now, or null when it may. */
export function unlockRefusal(i: UnlockInputs): Refusal | null {
  if (!i.team) return { code: 'not-found', message: 'Team not found' };
  if (i.team.userId !== i.userId) return { code: 'permission-denied', message: 'Not your team' };
  if (i.limit <= 0) return { code: 'failed-precondition', message: 'Lineup unlocks are not available.' };
  if (!i.season) return { code: 'failed-precondition', message: 'The season is not set, so unlocks are not available.' };
  if (!i.live || !i.race) return { code: 'failed-precondition', message: 'Your lineup is not locked for a race.' };
  if (!i.raceInSeason) return { code: 'failed-precondition', message: 'This race is not in the current season.' };
  if (i.team.lockStatus?.isSeasonLocked) return { code: 'failed-precondition', message: 'This team is locked for the season.' };
  if (unlockOpen(i.team, i.live, i.nowMs)) return { code: 'failed-precondition', message: 'Your lineup is already open.' };
  if (unlockedForWeekend(i.team, i.live)) return { code: 'failed-precondition', message: 'You already used an unlock this weekend, and it has closed.' };
  // A team the sweep never stamped, or stamped for another weekend, joined after the lock: it
  // fielded nothing in qualifying, so there is no lineup to reopen.
  if (i.team.isLocked !== true || !i.stamped) return { code: 'failed-precondition', message: 'Your lineup is not locked for this race.' };

  const closes = unlockClosesAtMs(i.live);
  if (closes === null) return { code: 'failed-precondition', message: 'This race has no start time yet.' };
  if (i.nowMs >= closes) return { code: 'failed-precondition', message: 'Unlocks close one hour before the race.' };

  // Real qualifying, scored on its own AND credited to this team. The race flag is the session's;
  // the team marker is what guarantees these picks already hold their qualifying points.
  const scored: unknown[] = Array.isArray(i.team.scoredRaces) ? i.team.scoredRaces : [];
  const qualiKey = i.live.aceQualiKey;
  if (i.race.qualifyingScored !== true || !qualiKey || !scored.includes(qualiKey)) {
    return { code: 'failed-precondition', message: 'Unlocks open once qualifying has been scored.' };
  }
  // On a sprint weekend the sprint has been run by now. If it missed its own scoring run it would
  // be folded in at race time against whatever roster is held then, so the window stays shut.
  if (i.live.aceSprintKey && (i.race.sprintScored !== true || !scored.includes(i.live.aceSprintKey))) {
    return { code: 'failed-precondition', message: 'Unlocks open once the sprint and qualifying have been scored.' };
  }

  const used = unlocksUsed(i.team, i.season);
  if (used === null) return { code: 'failed-precondition', message: 'This team\'s unlock count could not be read.' };
  if (used >= i.limit) return { code: 'resource-exhausted', message: `You have used all ${i.limit} of your lineup unlocks this season.` };
  return null;
}

/**
 * The team update that opens the lineup: dotted paths for `update()`. The weekend's stamp (the ace
 * window and the failsafe `nextUnlockTime`) is left exactly as it is: the roster callables only
 * accept a team that still carries it, and the re-lock needs it.
 */
export function unlockUpdate<T>(
  team: Record<string, any>,
  live: LockState,
  season: string,
  used: number,
  stamp: (ms: number) => T,
): Record<string, unknown> {
  const before = team.lockStatus?.unlocks;
  const raceIds: string[] = before && before.season === season && Array.isArray(before.raceIds)
    ? before.raceIds.filter((r: unknown): r is string => typeof r === 'string') : [];
  return {
    isLocked: false,
    'lockStatus.canModify': true,
    'lockStatus.lockReason': null,
    'lockStatus.unlockedRaceId': live.raceId,
    'lockStatus.unlockedUntil': stamp(unlockClosesAtMs(live)!),
    'lockStatus.unlocks': { season, used: used + 1, raceIds: [...raceIds, live.raceId] },
  };
}
