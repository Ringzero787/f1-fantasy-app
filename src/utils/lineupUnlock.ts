/**
 * F-199: the lineup unlock, as the app sees it.
 *
 * The server decides (functions/src/locks/unlockRules.ts); this mirrors its rules from the one
 * thing the app holds, the team document, so the screens offer the button only when the server
 * would say yes and stop treating an unlocked lineup as locked. Everything a weekend needs is
 * already stamped on the team: `lockStatus.aceLockTime` is the race start, `aceQualiKey` and
 * `aceSprintKey` are the markers that appear in `scoredRaces` once those sessions are scored.
 *
 * Fails shut: a missing or unreadable stamp means no offer and no open lineup.
 */
import { toMillis } from './lockout';

export const UNLOCKS_PER_SEASON_DEFAULT = 3;
export const UNLOCK_CLOSE_LEAD_MS = 60 * 60 * 1000;

type TeamLike = { isLocked?: unknown; lockStatus?: unknown; scoredRaces?: unknown } | null | undefined;
type Lock = {
  canModify?: unknown; isSeasonLocked?: unknown; aceLockTime?: unknown; aceQualiKey?: unknown; aceSprintKey?: unknown;
  unlockedRaceId?: unknown; unlockedUntil?: unknown; unlocks?: unknown;
};
const lockOf = (team: TeamLike): Lock => ((team?.lockStatus ?? {}) as Lock);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** `config/gameRules.lineupUnlocksPerSeason`: a whole number 0..10, else 3. 0 is "off". */
export function unlockLimit(gameRules: unknown): number {
  const v = (gameRules as Record<string, unknown> | null | undefined)?.lineupUnlocksPerSeason;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 10 ? v : UNLOCKS_PER_SEASON_DEFAULT;
}

/** Unlocks left this season; 0 when the stored count cannot be read (the server would refuse). */
export function unlocksLeft(team: TeamLike, season: string, limit: number): number {
  const u = lockOf(team).unlocks as { season?: unknown; used?: unknown } | null | undefined;
  if (u == null) return Math.max(0, limit);
  if (typeof u !== 'object' || typeof u.season !== 'string') return 0;
  if (u.season !== season) return Math.max(0, limit);
  return typeof u.used === 'number' && Number.isInteger(u.used) && u.used >= 0 ? Math.max(0, limit - u.used) : 0;
}

/** This weekend's unlock close (race start - 1h), from the team's stamp. */
function weekendCloseMs(team: TeamLike): number | null {
  const start = toMillis(lockOf(team).aceLockTime);
  return start === null ? null : start - UNLOCK_CLOSE_LEAD_MS;
}

/** Did the team use its unlock on the weekend it is stamped for? */
function usedThisWeekend(team: TeamLike): boolean {
  const ls = lockOf(team);
  const raceId = str(ls.unlockedRaceId);
  return raceId !== '' && str(ls.aceQualiKey) === `quali_${raceId}`;
}

/** When the team's open unlock closes, or null when it has none open. */
export function unlockOpenUntil(team: TeamLike, now: Date): Date | null {
  const ls = lockOf(team);
  if (team?.isLocked === true || ls.canModify === false || !usedThisWeekend(team)) return null;
  const own = toMillis(ls.unlockedUntil);
  const weekend = weekendCloseMs(team);
  if (own === null || weekend === null) return null;
  const closes = Math.min(own, weekend);
  return now.getTime() < closes ? new Date(closes) : null;
}

/**
 * Is the lineup locked on this screen? `calendarLocked` is the schedule's answer (locked from the
 * weekend's first session until the race is done), which knows nothing about one team's unlock.
 * An open unlock overrides it; the server's own hold on the team never is.
 */
export function rosterLocked(calendarLocked: boolean, team: TeamLike, now: Date): boolean {
  if (lockOf(team).canModify === false) return true;
  if (unlockOpenUntil(team, now)) return false;
  return calendarLocked;
}

/** The older My Team screen's banner while an unlock is open. */
export function unlockedBannerText(closesLabel: string): { title: string; hint: string } {
  return { title: `Lineup unlocked until ${closesLabel}`, hint: 'It locks again one hour before the race.' };
}

/**
 * What a screen says when it refuses a change to a locked lineup. With one team the calendar's own
 * reason is the best one ("Teams locked for Bahrain"); with several it would be wrong whenever
 * another of the player's teams has an unlock open, so the message is about this team only.
 */
export function lockedAlertBody(calendarReason: string | null | undefined, teamCount: number): string {
  if (teamCount > 1) return 'That team is locked right now.';
  return calendarReason || 'Your team is locked right now.';
}

/**
 * Of the teams that own a pick, the ones whose lineup may change now. A team the screen does not
 * hold is judged by the calendar alone.
 */
export function openTeams<T extends { teamId: string }>(owning: T[], teams: Array<TeamLike & { id: string }>, calendarLocked: boolean, now: Date): T[] {
  return owning.filter((o) => !rosterLocked(calendarLocked, teams.find((t) => t.id === o.teamId), now));
}

export interface UnlockOffer { left: number; limit: number; closesAt: Date }

/** May this team unlock now? Null when not: the button is not shown at all. */
export function unlockOffer(team: TeamLike, season: string | null, limit: number, now: Date): UnlockOffer | null {
  if (!team || !season || limit <= 0) return null;
  const ls = lockOf(team);
  if (team.isLocked !== true || ls.canModify !== false || ls.isSeasonLocked === true) return null;
  if (usedThisWeekend(team)) return null;
  const closes = weekendCloseMs(team);
  if (closes === null || now.getTime() >= closes) return null;
  const scored = Array.isArray(team.scoredRaces) ? (team.scoredRaces as unknown[]) : [];
  const quali = str(ls.aceQualiKey);
  const sprint = str(ls.aceSprintKey);
  if (quali === '' || !scored.includes(quali)) return null;
  if (sprint !== '' && !scored.includes(sprint)) return null;
  const left = unlocksLeft(team, season, limit);
  return left > 0 ? { left, limit, closesAt: new Date(closes) } : null;
}

/** The confirmation the player reads before spending one. */
export function unlockConfirmText(offer: UnlockOffer, closesLabel: string): { title: string; body: string; confirm: string } {
  const after = offer.left - 1;
  return {
    title: 'Unlock your lineup?',
    body: `You can change your drivers, constructor and ace at current prices until ${closesLabel}, one hour before the race. `
      + 'Points already scored this weekend stay with the picks that earned them; a new pick scores from the race on. '
      + `This uses 1 of your ${offer.limit} unlocks for the season and leaves ${after === 0 ? 'none' : after}. It cannot be undone.`,
    confirm: 'UNLOCK',
  };
}
