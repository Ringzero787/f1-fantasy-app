/**
 * Reads for the League tab (F-191). Every one is a read the rules already give an approved member
 * of the league (or its owner), in the shape the app uses; nothing here writes. Each answers null
 * (or an empty list) when the rules refuse or the network fails, so a section shows a gentle note
 * instead of an error. Results, settlements and snapshots do not change once a round is scored, so
 * each is read once per session; a failure or an empty answer is not remembered, so the next visit
 * asks again.
 *
 *   leagues/{id}/raceResults            one list read (rule: approved member or owner, no field condition)
 *   leagues/{id}/activity               where raceId == X (report) · orderBy createdAt desc (board)
 *   fantasyTeams/{id}/raceSnapshots/{r} one document (rule: owner, or a member of the snapshot's league)
 *   pw_leagues/{league}_{season}_{round} one document (rule: member or owner of that league)
 *   moonshotLeagueBoard                 the callable the app's board uses (locked and settled calls only)
 */
import { firestore } from './firebase';
import { SEASON } from './env';
import { loadLeagueDoc, loadLeagueView, type LeagueView } from './leagueApi';
import { fetchBoard, loadCurrentRace } from './moonshotApi';
import { toActivity, toRaceResult, type ActivityEntry, type LeagueRaceResultDoc } from '../data/leagueResults';
import { toRaceSnapshot, type RaceSnapshot } from '../data/leagueRivals';
import type { LeagueDoc } from '../data/league';
import type { BoardCall } from '../data/moonshot';

const stores = new Map<string, Map<string, Promise<unknown>>>();
function cached<T>(store: string, key: string, load: () => Promise<T>, keep: (v: T) => boolean): Promise<T | null> {
  let s = stores.get(store);
  if (!s) { s = new Map(); stores.set(store, s); }
  const hit = s.get(key) as Promise<T | null> | undefined;
  if (hit) return hit;
  const forget = () => { if (s!.get(key) === p) s!.delete(key); };
  const p: Promise<T | null> = load().then((v) => { if (!keep(v)) forget(); return v; }, () => { forget(); return null; });
  s.set(key, p);
  return p;
}
let owner: string | null = null;
/**
 * Everything read belongs to the account that read it: a sign-out and a sign-in as someone else in
 * the same tab must not be shown the last account's league from memory. The page calls this with
 * the current uid before any read.
 */
export function cacheOwner(uid: string | null): void {
  if (uid !== owner) { stores.clear(); owner = uid; }
}

export const readLeagueView = (leagueId: string, uid: string): Promise<LeagueView | null> =>
  cached('view', `${uid}:${leagueId}`, () => loadLeagueView(leagueId, uid), (v) => v !== null);

/** Every stored result of the league, in any order; the page narrows them to the season (data/leagueResults seasonResults). */
export const readLeagueResults = (leagueId: string): Promise<LeagueRaceResultDoc[] | null> =>
  cached('results', leagueId, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'raceResults'), m.limit(60)));
    return snap.docs.map((d) => toRaceResult(d.id, d.data() as Record<string, unknown>)).filter((r): r is LeagueRaceResultDoc => r !== null);
  }, (v) => v.length > 0);

/** The Undercuts settled on one race (the app's leagueActivityForRace: one equality filter, no composite index). */
export const readRaceActivity = (leagueId: string, raceId: string): Promise<ActivityEntry[] | null> =>
  cached('raceActivity', `${leagueId}:${raceId}`, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'activity'), m.where('raceId', '==', raceId), m.limit(300)));
    return snap.docs.map((d) => toActivity(d.id, d.data() as Record<string, unknown>));
  }, () => true);

/** The league's Undercut history, newest first (the app's leagueActivity: 150 covers a full league's season). */
export const readSeasonActivity = (leagueId: string): Promise<ActivityEntry[] | null> =>
  cached('seasonActivity', leagueId, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDocs(m.query(m.collection(db, 'leagues', leagueId, 'activity'), m.orderBy('createdAt', 'desc'), m.limit(150)));
    return snap.docs.map((d) => toActivity(d.id, d.data() as Record<string, unknown>));
  }, () => true);

/** One team's lineup for one round, as scoring recorded it. Null when there is none (rounds before 17) or the rules refuse. */
export const readSnapshot = (teamId: string, raceId: string): Promise<RaceSnapshot | null> =>
  cached('snapshot', `${teamId}:${raceId}`, async () => {
    const { m, db } = await firestore();
    const snap = await m.getDoc(m.doc(db, 'fantasyTeams', teamId, 'raceSnapshots', raceId));
    return snap.exists() ? toRaceSnapshot(snap.data() as Record<string, unknown>) : null;
  }, (v) => v !== null);

/** The league's Pit Wall document for the published round (ownership); null until the worker publishes one. */
export const readOwnership = (leagueId: string, round: number): Promise<LeagueDoc | null> =>
  cached('ownership', `${leagueId}:${round}`, () => loadLeagueDoc(leagueId, SEASON, round), (v) => v !== null);

export interface LeagueBoard { round: number; raceName: string; calls: BoardCall[] }

/** This round's locked (and, after the race, settled) calls, decided on the server clock. Null when there is no round or the callable refuses. */
export const readBoard = (leagueId: string): Promise<LeagueBoard | null> =>
  cached('board', leagueId, async () => {
    const race = await loadCurrentRace();
    if (!race) return null;
    return { round: race.round, raceName: race.name, calls: await fetchBoard(leagueId, race.raceId) };
  }, (v) => v !== null);
