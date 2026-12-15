/**
 * F-158: the season the worker runs, read from the server instead of written here.
 *
 * `config/app.currentSeason` is what every scoring path pins itself to (functions/src/season/
 * current.ts, F-151), and the season switch writes it. When the field is absent the season is read
 * off the race calendar by the same rule the server uses, so a year never has to be edited here or
 * in the unit's environment. An unreadable document is an error, not a guess: the tick fails and
 * the worker's own alarm says so. Null only when there is no race at all.
 */
import { seasonFromRaces, seasonId } from '../../../../functions/src/season/current';

interface Doc { data(): Record<string, unknown> | undefined }
export interface SeasonDb {
  collection(name: string): { doc(id: string): { get(): Promise<Doc> }; get(): Promise<{ docs: Array<{ data(): Record<string, unknown> }> }> };
}

export async function resolveSeason(db: SeasonDb, nowMs: number = Date.now()): Promise<string | null> {
  const cfg = (await db.collection('config').doc('app').get()).data();
  const pinned = seasonId(cfg?.currentSeason);
  if (pinned) return pinned;
  const races = await db.collection('races').get();
  return seasonFromRaces(races.docs.map((d) => d.data()), nowMs);
}
