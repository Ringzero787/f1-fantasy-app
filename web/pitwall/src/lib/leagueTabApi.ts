/**
 * Reads for the League tab (F-191). Every one is a read the rules already give an approved member
 * of the league (or its owner), in the shape the app uses; nothing here writes. Each answers null
 * (or an empty list) when the rules refuse or the network fails, so a section shows a gentle note
 * instead of an error.
 *
 *   leagues/{id}/raceResults/{raceId}    one document per round in the league's `raceResultIds`, as the
 *                                        app reads them; a league without that field (older documents)
 *                                        is listed newest round first (single-field order, no new index)
 *   leagues/{id}/activity                where raceId == X (report) · orderBy createdAt desc (board)
 *   fantasyTeams/{id}/raceSnapshots/{r}  one document (rule: owner, or a member of the snapshot's league)
 *   pw_leagues/{league}_{season}_{round} one document (rule: member or owner of that league)
 *   moonshotLeagueBoard                  the callable the app's board uses (locked and settled calls only)
 *
 * Caching: what does not change once a round is scored (results, a round's settlements, snapshots)
 * is kept for the session. What can still move is kept briefly: this round's board until every call
 * on it has settled, the season's history per published round. A failure, a refusal or an empty
 * answer is never kept, so the next visit asks again. Everything belongs to one account.
 */
import { firestore } from './firebase';
import { loadLeagueDoc, loadLeagueView, type LeagueView } from './leagueApi';
import { fetchBoard, loadCurrentRace, type CurrentRace } from './moonshotApi';
import { toActivity, toRaceResult, type ActivityEntry, type LeagueRaceResultDoc } from '../data/leagueResults';
import { toRaceSnapshot, type RaceSnapshot } from '../data/leagueRivals';
import type { LeagueDoc } from '../data/league';
import type { BoardCall } from '../data/moonshot';

/** How long a value stays: 0 = not at all, Infinity = the session. */
type Keep<T> = (value: T) => number;
const FOREVER = Number.POSITIVE_INFINITY;
/** what can still change (an open board, the season so far) is asked again after this */
export const SHORT_MS = 60_000;

const stores = new Map<string, Map<string, { p: Promise<unknown>; until: number }>>();
function cached<T>(store: string, key: string, load: () => Promise<T>, keep: Keep<T>): Promise<T | null> {
  let s = stores.get(store);
  if (!s) { s = new Map(); stores.set(store, s); }
  const hit = s.get(key);
  if (hit && hit.until > Date.now()) return hit.p as Promise<T | null>;
  const entry = { p: null as unknown as Promise<T | null>, until: FOREVER };
  const forget = () => { if (s!.get(key) === entry) s!.delete(key); };
  entry.p = load().then((v) => {
    const ms = keep(v);
    if (!(ms > 0)) forget(); else entry.until = Date.now() + ms;
    return v;
  }, () => { forget(); return null; });
  s.set(key, entry);
  return entry.p;
}

let owner: string | null = null;
/**
 * Everything read belongs to the account that read it: a sign-out and a sign-in as someone else in
 * the same tab must not be shown the last account's league from memory. The page calls this while
 * rendering, before any section's effect can read.
 */
export function cacheOwner(uid: string | null): void {
  if (uid !== owner) { stores.clear(); owner = uid; }
}

export const readLeagueView = (leagueId: string, uid: string): Promise<LeagueView | null> =>
  cached('view', `${uid}:${leagueId}`, () => loadLeagueView(leagueId, uid), (v) => (v ? FOREVER : 0));

/**
 * The league's stored results. With the league's `raceResultIds` (what the app reads), one document
 * per id, a missing one dropped; an empty list (after the season rollover) is no rounds and no read.
 * Without the field, the newest 60 by round; the page narrows either to the season.
 */
export function readLeagueResults(leagueId: string, resultIds: string[] | null): Promise<LeagueRaceResultDoc[] | null> {
  if (resultIds && resultIds.length === 0) return Promise.resolve([]);
  return cached('results', `${leagueId}:${resultIds ? [...resultIds].sort().join('|') : '*'}`, async () => {
    const { m, db } = await firestore();
    if (resultIds) {
      const snaps = await Promise.all(resultIds.map((id) => m.getDoc(m.doc(db, 'leagues', leagueId, 'raceResults', id))));
      return snaps.filter((s) => s.exists()).map((s) => toRaceResult(s.id, s.data() as Record<string, unknown>)).filter((r): r is LeagueRaceResultDoc => r !== null);
    }
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'raceResults'), m.orderBy('round', 'desc'), m.limit(60)));
    return snap.docs.map((d) => toRaceResult(d.id, d.data() as Record<string, unknown>)).filter((r): r is LeagueRaceResultDoc => r !== null);
  }, (v) => (v.length ? FOREVER : 0));
}

/** The Undercuts settled on one race (the app's leagueActivityForRace: one equality filter, no composite index). */
export const readRaceActivity = (leagueId: string, raceId: string): Promise<ActivityEntry[] | null> =>
  cached('raceActivity', `${leagueId}:${raceId}`, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'activity'), m.where('raceId', '==', raceId), m.limit(300)));
    return snap.docs.map((d) => toActivity(d.id, d.data() as Record<string, unknown>));
  }, (v) => (v.length ? FOREVER : SHORT_MS));

/** The league's Undercut history, newest first, per league and published round (it grows as rounds settle). */
export const readSeasonActivity = (leagueId: string, round: number): Promise<ActivityEntry[] | null> =>
  cached('seasonActivity', `${leagueId}:${round}`, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'activity'), m.orderBy('createdAt', 'desc'), m.limit(150)));
    return snap.docs.map((d) => toActivity(d.id, d.data() as Record<string, unknown>));
  }, () => SHORT_MS * 5);

/** One team's lineup for one round, as scoring recorded it. Null when there is none (rounds before 17) or the rules refuse. */
export const readSnapshot = (teamId: string, raceId: string): Promise<RaceSnapshot | null> =>
  cached('snapshot', `${teamId}:${raceId}`, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDoc(m.doc(db, 'fantasyTeams', teamId, 'raceSnapshots', raceId));
    return snap.exists() ? toRaceSnapshot(snap.data() as Record<string, unknown>) : null;
  }, (v) => (v ? FOREVER : 0));

/** The league's Pit Wall document for the published round (ownership); null until the worker publishes one. */
export const readOwnership = (leagueId: string, season: string | undefined, round: number): Promise<LeagueDoc | null> =>
  (season ? cached('ownership', `${leagueId}:${season}:${round}`, () => loadLeagueDoc(leagueId, season, round), (v) => (v ? FOREVER : 0)) : Promise.resolve(null));

export interface LeagueBoard { round: number; raceName: string; calls: BoardCall[] }

/** A board stays for the session only once every call on it has settled; until then it is asked again after a minute. */
export const boardKeep = (b: LeagueBoard | null): number => (!b ? 0 : b.calls.length > 0 && b.calls.every((c) => c.result != null) ? FOREVER : SHORT_MS);

/** This round's locked (and, after the race, settled) calls, per league and race, decided on the server clock. */
export async function readBoard(leagueId: string): Promise<LeagueBoard | null> {
  const race = await cached<CurrentRace | null>('race', 'current', () => loadCurrentRace(), (r) => (r ? SHORT_MS : 0));
  if (!race) return null;
  return cached('board', `${leagueId}:${race.raceId}`, async () => ({ round: race.round, raceName: race.name, calls: await fetchBoard(leagueId, race.raceId) }), boardKeep);
}
