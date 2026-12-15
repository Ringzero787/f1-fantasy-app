/**
 * F-158: which season the portal is in, with no year written into the build.
 *
 * The answer is the server's (`config/app.currentSeason`, the field every scoring path pins itself
 * to). When the field is absent the season is read off the race calendar by the server's own rule
 * (functions/src/season/current.ts): the season of the most recent race, not cancelled, whose start
 * has passed, else of the earliest one to come.
 */
export interface DatedRace { seasonId: unknown; status: unknown; raceMs: number | null }

/** The server's seasonId(): a four-digit year as a string or integer, else null. */
export function pinnedSeason(v: unknown): string | null {
  const s = typeof v === 'number' && Number.isInteger(v) ? String(v) : v;
  return typeof s === 'string' && /^\d{4}$/.test(s) ? s : null;
}

export function seasonFromRaces(races: ReadonlyArray<DatedRace>, nowMs: number = Date.now()): string | null {
  const dated = races
    .map((r) => ({ season: pinnedSeason(r.seasonId), status: r.status, at: r.raceMs }))
    .filter((r): r is { season: string; status: unknown; at: number } => r.season !== null && r.status !== 'cancelled' && typeof r.at === 'number' && Number.isFinite(r.at));
  const started = dated.filter((r) => r.at <= nowMs).sort((a, b) => b.at - a.at);
  if (started.length) return started[0].season;
  const coming = [...dated].sort((a, b) => a.at - b.at);
  return coming.length ? coming[0].season : null;
}

/** The season a published payload is for: the one it names, else the one in its document id ("2026_25"). */
export function payloadSeason(named: unknown, docId: string): string | null {
  return pinnedSeason(named) ?? pinnedSeason(/^(\d{4})_/.exec(docId)?.[1]);
}

/** Which seasons the numbers on the page come from (the worker's model/carry.ts). */
export interface Basis { season: string; races: number; carriedSeason: string | null; carriedRaces: number; pagesIncludeCarried: boolean }

export function toBasis(raw: unknown): Basis | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  const season = pinnedSeason(b.season);
  if (!season) return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return { season, races: n(b.races), carriedSeason: pinnedSeason(b.carriedSeason), carriedRaces: n(b.carriedRaces), pagesIncludeCarried: b.pagesIncludeCarried === true };
}

/** The line the page prints while a season is still running on the one before; null when it is not. */
export function basisLine(b: Basis | null | undefined): string | null {
  if (!b || !b.carriedSeason || b.carriedRaces <= 0) return null;
  if (b.races === 0) return `No ${b.season} race has been run yet: these projections are built from ${b.carriedSeason} results, so new cars and new seats are not in them.`;
  if (b.pagesIncludeCarried) return `${b.races} of ${b.season}'s races ${b.races === 1 ? 'has' : 'have'} been run: form, splits and pace still include ${b.carriedSeason} results, at half weight in the projections.`;
  return null;
}
