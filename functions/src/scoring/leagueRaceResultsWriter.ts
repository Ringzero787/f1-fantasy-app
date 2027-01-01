/**
 * Writes the per-race league leaderboard and syncs race wins (F-062).
 * Firestore side of leagueRaceResults.ts; called by calculatePoints Phase 4.
 */
import * as admin from 'firebase-admin';
import { rankRaceEntries, countRaceWins, memberResultWrites, rosterValuesByUser, secondHalfFromRound, secondHalfTotals, type StoredRaceResult } from './leagueRaceResults';
import { snapshotWeekendPoints } from './raceSnapshots';
import { chosenNow } from '../users/chosenName';

/** Names come from client-written documents: keep them short, single-line strings in a server-owned document. */
export function cleanName(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 60);
  return s.length > 0 ? s : undefined;
}

export interface RaceMeta {
  raceId: string;
  season: string | number | null | undefined;
  round: number | null | undefined;
  name?: string | null;
}

/** Member rows written per transaction when race wins are synced: under Firestore's 500 writes. */
export const RACE_WINS_PAGE = 400;

/** A member document as scoring read it: the writer needs its ref to read it again. */
export interface MemberDoc { id: string; ref: FirebaseFirestore.DocumentReference; data(): any }

/**
 * F-211: whether a member document is a real membership. Existing is not enough: scoring's other
 * writes (season totals, ranks) are merge-sets from an earlier read, and one landing just after an
 * account was deleted brings the member document back as a bare row of points. A membership is
 * only ever created by its own account with `userId` equal to the document id (firestore.rules,
 * F-056), and the server never writes that field, so a row without it is such a leftover.
 */
export function isLiveMember(m: { id: string; exists?: boolean; data(): any }): boolean {
  return m.exists === true && m.data()?.userId === m.id;
}

/** Minimal document shapes, so the rebuild script and tests can pass plain objects. */
interface DocLike { id?: string; data(): any; exists?: boolean }

function snapDataAt(snaps: Array<DocLike | undefined>, i: number): never | null {
  const s = snaps[i];
  return s && s.exists ? (s.data() as never) : null;
}

/**
 * The league's leaderboard for one race, from its teams, each team's snapshot for that race (same
 * order, missing ones absent or `exists: false`) and its members. Pure: the writer below and
 * functions/scripts/rebuildUnlinkedLeagueRounds.js both use it.
 */
export function computeLeagueRaceResult(
  teams: DocLike[],
  snaps: Array<DocLike | undefined>,
  members: Array<DocLike & { id: string }>,
  racePhasePointsByUser: Map<string, number>,
): ReturnType<typeof rankRaceEntries> {
  const pointsByUser = new Map<string, number>();
  const moonshotByUser = new Map<string, number>();
  const teamNameByUser = new Map<string, string>();
  const usersWithSnapshot = new Set<string>();
  teams.forEach((teamDoc, i) => {
    const team = teamDoc.data();
    const userId = team.userId as string | undefined;
    if (!userId) return;
    if (typeof team.name === 'string' && !teamNameByUser.has(userId)) teamNameByUser.set(userId, team.name);
    const snap = snaps[i];
    if (snap && snap.exists) {
      usersWithSnapshot.add(userId);
      pointsByUser.set(userId, (pointsByUser.get(userId) ?? 0) + snapshotWeekendPoints(snap.data() as never));
      // F-107: settled points Moonshots sit beside the phases (keyed by call), never inside them
      const calls = (snap.data() as { moonshots?: Record<string, { stakeCurrency?: string; adjustmentAmount?: unknown }> }).moonshots;
      for (const ms of Object.values(calls ?? {})) {
        if (ms && ms.stakeCurrency === 'POINTS' && typeof ms.adjustmentAmount === 'number') moonshotByUser.set(userId, (moonshotByUser.get(userId) ?? 0) + ms.adjustmentAmount);
      }
    }
  });
  for (const [userId, pts] of racePhasePointsByUser) {
    if (!usersWithSnapshot.has(userId)) pointsByUser.set(userId, (pointsByUser.get(userId) ?? 0) + pts);
  }

  // F-120: what each manager's fielded roster was worth at lock, for points per dollar in the round report
  const rosterValueByUser = rosterValuesByUser(teams.map((teamDoc, i) => ({ userId: teamDoc.data().userId as string | undefined, snapshot: snapDataAt(snaps, i) })));

  // Only approved members appear; a member with no team this weekend scores 0.
  const approved = members.filter((m) => m.data().status !== 'pending');
  return rankRaceEntries(approved.map((m) => ({
    userId: m.id,
    points: pointsByUser.get(m.id) ?? 0,
    moonshotPoints: moonshotByUser.get(m.id) ?? 0,
    displayName: cleanName(m.data().displayName),
    teamName: cleanName(teamNameByUser.get(m.id)),
    rosterValue: rosterValueByUser.get(m.id) ?? null,
  })));
}

/**
 * @param leagueTeams the league's team docs (already read by Phase 4)
 * @param members the league's member docs (already read by Phase 4)
 * @param racePhasePointsByUser fallback for teams with no snapshot (scored before F-029 deployed mid-weekend)
 *
 * F-211: `members` was read earlier in the scoring run, and an account deleted since then must not
 * be written into the table (its names would stay there: the deletion's own clean-up of race
 * tables, F-210, has already run or is about to). So the members are read again inside the
 * transaction that writes the table, and only live memberships (isLiveMember) get a row. Nothing is written for
 * a league that is itself gone. A deletion landing
 * during the transaction either waits for it or makes it run again; either way the deletion's
 * clean-up, which runs after the membership is gone, sees the table this wrote.
 *
 * F-221: the names come from the players' own documents, read in that transaction too. The member row
 * can hold, for a moment, the real name a released app wrote.
 */
export async function writeLeagueRaceResult(
  db: FirebaseFirestore.Firestore,
  leagueId: string,
  race: RaceMeta,
  leagueTeams: FirebaseFirestore.QueryDocumentSnapshot[],
  members: MemberDoc[],
  racePhasePointsByUser: Map<string, number>,
): Promise<void> {
  const season = race.season == null ? null : String(race.season);
  const snapRefs = leagueTeams.map((t) => t.ref.collection('raceSnapshots').doc(race.raceId));
  const snaps = snapRefs.length > 0 ? await db.getAll(...snapRefs) : [];

  const leagueRef = db.collection('leagues').doc(leagueId);
  const present = await db.runTransaction(async (tx) => {
    // the league itself may have been deleted since scoring read it: writing would bring it back
    // as a bare document with one table, after its clean-up (F-208) already ran
    const [league, ...fresh] = await tx.getAll(leagueRef, ...members.map((m) => m.ref));
    if (!league.exists) return null;
    const here = fresh.filter(isLiveMember);
    const names = await chosenNow(db, tx, here.map((m) => m.id));
    const named = here.map((m) => ({ id: m.id, data: () => ({ ...m.data(), displayName: names.get(m.id) }) }));
    const result = computeLeagueRaceResult(leagueTeams, snaps, named, racePhasePointsByUser);
    // One atomic commit: the result, and its id on the league doc the app already reads
    // (the selector lists only races that have a leaderboard).
    tx.set(leagueRef, { raceResultIds: admin.firestore.FieldValue.arrayUnion(race.raceId) }, { merge: true });
    tx.set(leagueRef.collection('raceResults').doc(race.raceId), {
      raceId: race.raceId,
      season,
      round: typeof race.round === 'number' ? race.round : null,
      raceName: race.name ?? null,
      entries: result.entries,
      winners: result.winners,
      topPoints: result.topPoints,
      estimated: false,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return here;
  });

  if (present) await syncRaceWins(db, leagueId, season, present);
}

/**
 * SET every member's raceWins, and since F-219 their second-half points, from the stored results of
 * `season` (idempotent).
 *
 * F-211: only on a live membership (isLiveMember). A merge-set on a member whose account was
 * deleted a moment ago would bring the document back as an empty row under the deleted account's id.
 */
export async function syncRaceWins(
  db: FirebaseFirestore.Firestore,
  leagueId: string,
  season: string | null,
  members: Array<{ id: string; data(): any }>,
): Promise<number> {
  const leagueRef = db.collection('leagues').doc(leagueId);
  const [resultsSnap, rules] = await Promise.all([leagueRef.collection('raceResults').get(), db.collection('config').doc('gameRules').get().catch((err) => {
    // race wins must not wait on a setting: the second half is left as stored until the next run
    console.error('config/gameRules could not be read; second-half points not updated', err);
    return null;
  })]);
  const results = resultsSnap.docs.map((d) => d.data() as StoredRaceResult);
  const writes = memberResultWrites(members, countRaceWins(results, season), rules ? secondHalfTotals(results, season, secondHalfFromRound(rules.data())) : undefined);
  if (writes.length === 0) return 0;
  let written = 0;
  for (let i = 0; i < writes.length; i += RACE_WINS_PAGE) {
    const page = writes.slice(i, i + RACE_WINS_PAGE);
    const refs = page.map((w) => leagueRef.collection('members').doc(w.id));
    written += await db.runTransaction(async (tx) => {
      const now = await tx.getAll(...refs);
      let n = 0;
      page.forEach((w, k) => { if (isLiveMember(now[k])) { tx.update(refs[k], { raceWins: w.raceWins, ...(w.half === undefined ? {} : { secondHalfPoints: w.half === 'remove' ? admin.firestore.FieldValue.delete() : w.half }) }); n++; } });
      return n;
    });
  }
  return written;
}
