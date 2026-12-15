/**
 * F-158: what a new season starts from.
 *
 * Round 1 has no race of its own season behind it. Rather than project a grid of equals, the model
 * carries the previous season's classifications forward at a reduced weight (`seasonCarry` in
 * strength.ts) under the same per-race decay, so they fade as the new season's races arrive. The
 * descriptive pages (form, splits, circuit report, pace) include them only until the new season has
 * `CARRY_UNTIL` races of its own; the season table never does. The payload says which seasons its
 * numbers come from (`basis`) and the portal prints it.
 *
 * A carried race is scored here with today's rules from its classification (`scoreWeekend`), not
 * read from `raceScores`: the 2027 reset deletes that collection, and a 2026 race scored under the
 * rules of its day would not describe what the same result is worth now.
 */
import { scoreWeekend } from './scoreRace';
import { bySeasonThenRound } from './strength';
import type { HistRace, HistScore } from './types';

/** Races of its own a season needs before the descriptive pages stop including the one before. */
export const CARRY_UNTIL = 5;

export interface Basis {
  /** the season being projected */
  season: string;
  /** races of that season already scored */
  races: number;
  /** the earlier season whose races the model still weighs in, or null when there are none */
  carriedSeason: string | null;
  carriedRaces: number;
  /** whether form, splits, the circuit report and pace include the carried races */
  pagesIncludeCarried: boolean;
}

/** The season before, as the races store it; null for anything that is not a four-digit year. */
export function previousSeason(season: string): string | null {
  return /^\d{4}$/.test(season) ? String(Number(season) - 1) : null;
}

export interface Window { model: HistRace[]; pages: HistRace[]; basis: Basis }

/** Which races the model weighs and which the descriptive pages show, oldest first. */
export function carryWindow(season: string, current: HistRace[], carried: HistRace[]): Window {
  const own = [...current].sort(bySeasonThenRound);
  const before = [...carried].sort(bySeasonThenRound);
  const pagesIncludeCarried = before.length > 0 && own.length < CARRY_UNTIL;
  return {
    model: [...before, ...own],
    pages: pagesIncludeCarried ? [...before, ...own] : own,
    basis: { season, races: own.length, carriedSeason: before.length ? before[before.length - 1].season : null, carriedRaces: before.length, pagesIncludeCarried },
  };
}

/**
 * Neutral points per entity per race: the stored `raceScores` rows where a race has them, else the
 * classification scored with today's rules. Oldest race first.
 */
export function scoresFor(races: HistRace[], stored: HistScore[]): HistScore[] {
  const byRace = new Map<string, HistScore[]>();
  for (const s of stored) (byRace.get(s.raceId) ?? byRace.set(s.raceId, []).get(s.raceId)!).push(s);
  const out: HistScore[] = [];
  for (const race of [...races].sort(bySeasonThenRound)) {
    const have = byRace.get(race.id);
    if (have && have.length) { out.push(...have); continue; }
    const drivers = new Set(race.raceResults.map((r) => r.driverId));
    const scored = scoreWeekend(race.raceResults, race.qualifyingResults, race.sprintResults, { totalLaps: race.totalLaps, round: race.round, seasonId: race.season });
    for (const [entityId, totalPoints] of scored.points) out.push({ raceId: race.id, round: race.round, entityId, entityType: drivers.has(entityId) ? 'driver' : 'constructor', totalPoints });
  }
  return out;
}
