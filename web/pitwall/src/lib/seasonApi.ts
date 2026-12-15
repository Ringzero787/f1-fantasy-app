/**
 * F-158: the server's season, remembered for ten minutes, and (F-155) whether the payload on screen
 * belongs to a season that is over.
 *
 * `config/app` (signed-in read) names the season; when the field is absent it is read off the race
 * calendar (races are public). A failed read is "unknown" and is asked again next time: callers
 * then run no season query at all, which shows as nothing rather than as last year's data.
 */
import { firestore } from './firebase';
import { offSeason, type OffSeason } from '../data/offseason';
import { pinnedSeason, seasonFromRaces } from '../data/season';

const toMs = (v: unknown): number | null => {
  const t = v as { toMillis?: () => number } | null;
  return t && typeof t.toMillis === 'function' ? t.toMillis() : null;
};

/** A tab left open across the season switch must not count last season's races for ever. */
export const SEASON_KEEP_MS = 10 * 60 * 1000;
let asked: Promise<string | null> | null = null;
let askedAt = 0;

async function readSeason(): Promise<string | null> {
  const { m, db } = await firestore();
  const cfg = await m.getDoc(m.doc(db, 'config', 'app'));
  const pinned = pinnedSeason(cfg.data()?.currentSeason);
  if (pinned) return pinned;
  const snap = await m.getDocs(m.collection(db, 'races'));
  return seasonFromRaces(snap.docs.map((d) => { const r = d.data() as Record<string, unknown>; return { seasonId: r.seasonId, status: r.status, raceMs: toMs((r.schedule as Record<string, unknown> | undefined)?.race) }; }));
}

/** The season the server is in; null when it cannot be read (not remembered, so the next call asks again). */
export function currentSeason(nowMs: number = Date.now()): Promise<string | null> {
  if (!asked || nowMs - askedAt > SEASON_KEEP_MS) {
    const p = readSeason().catch(() => null);
    asked = p;
    askedAt = nowMs;
    void p.then((s) => { if (s === null && asked === p) asked = null; });
  }
  return asked;
}

/** For tests: forget the season that was read. */
export function forgetSeason(): void { asked = null; }

/**
 * Is the payload on screen for a season that is over? `shown` is the season the payload names. The
 * opener is round 1 of the server's season. A failed read is "not off-season": the round on screen
 * stays, as before this check existed.
 */
export async function loadOffSeason(shown: string | null): Promise<OffSeason | null> {
  try {
    if (!shown) return null;
    const state = offSeason(await currentSeason(), shown);
    if (!state) return null;
    const { m, db } = await firestore();
    // equality only (no composite index needed); a season is ~24 documents
    const snap = await m.getDocs(m.query(m.collection(db, 'races'), m.where('seasonId', '==', state.next))).catch(() => null);
    const races = (snap?.docs ?? []).map((d) => d.data() as Record<string, unknown>).filter((x) => typeof x.round === 'number');
    const r = races.sort((x, y) => (x.round as number) - (y.round as number))[0];
    const schedule = (r?.schedule ?? {}) as Record<string, unknown>;
    return r ? { ...state, opener: { name: String(r.name ?? r.country ?? r.city ?? ''), raceMs: toMs(schedule.race) } } : state;
  } catch {
    return null;
  }
}
