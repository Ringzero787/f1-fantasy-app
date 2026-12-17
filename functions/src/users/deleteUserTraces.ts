/**
 * F-209: the rows a deleted account used to leave behind.
 *
 * `onUserDeleted` (deleteUserData.ts) removed the profile, teams, purchases, notifications and
 * league memberships, but not these, which all carry the account's id:
 *
 *   top level                          below each league the account touched
 *   - moonshots        (userId)        - activity  (userId): its settled calls in the league history
 *   - moonshotQuotes   (uid)           - rankUps   (fromUid, toUid): Rank Ups it gave or received
 *   - moonshotTokens   (userId)
 *   - pw_handoffs      (uid): unspent Pit Wall sign-in codes
 *   - errorLogs        (userId)
 *
 * The league rows are found league by league, not by a collection-group query, so no new index is
 * needed. The leagues are the ones the account is a member of, plus any league named by its teams
 * or its calls: a player who left a league still has history rows there. They must be read BEFORE
 * the memberships, teams and calls are deleted.
 *
 * Every step is independent: one that fails is logged and the rest still run.
 */
import type * as admin from 'firebase-admin';
import { isLeagueId } from '../leagues/leagueCleanup';

type Db = Pick<admin.firestore.Firestore, 'collection' | 'collectionGroup' | 'batch'>;
type Query = admin.firestore.Query;

/** Under Firestore's 500-write batch limit. */
export const PAGE = 450;

/** [collection, field holding the account id] */
export const USER_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['moonshots', 'userId'],
  ['moonshotQuotes', 'uid'],
  ['moonshotTokens', 'userId'],
  ['pw_handoffs', 'uid'],
  ['errorLogs', 'userId'],
];

/** [subcollection of a league, field holding the account id] */
export const LEAGUE_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['activity', 'userId'],
  ['rankUps', 'fromUid'],
  ['rankUps', 'toUid'],
];

const isUid = (uid: unknown): uid is string => typeof uid === 'string' && uid.length > 0 && !uid.includes('/');

/** Delete everything a query matches, a page at a time. Returns how many documents went. */
export async function deleteWhere(db: Db, query: Query): Promise<number> {
  let deleted = 0;
  for (;;) {
    const snap = await query.limit(PAGE).get();
    if (snap.empty) return deleted;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    deleted += snap.size;
    if (snap.size < PAGE) return deleted;
  }
}

/** The leagues this account has rows in: its memberships, and any league its teams or calls name. */
export async function leagueIdsOf(db: Db, uid: unknown): Promise<string[]> {
  if (!isUid(uid)) return [];
  const [members, calls, teams] = await Promise.all([
    db.collectionGroup('members').where('userId', '==', uid).get(),
    db.collection('moonshots').where('userId', '==', uid).get(),
    db.collection('fantasyTeams').where('userId', '==', uid).get(),
  ]);
  const ids = new Set<unknown>();
  // a tl_leagues membership also matches the collection group: only Undercut's `leagues` count
  members.docs.forEach((d) => { const league = d.ref.parent.parent; if (league && league.parent.id === 'leagues') ids.add(league.id); });
  calls.docs.forEach((d) => ids.add(d.data().leagueId));
  teams.docs.forEach((d) => ids.add(d.data().leagueId));
  return [...ids].filter(isLeagueId);
}

export interface TraceResult { deleted: Record<string, number>; failed: string[] }

/** Delete the rows listed above. `leagueIds` comes from `leagueIdsOf`, read before anything else was deleted. */
export async function deleteUserTraces(db: Db, uid: unknown, leagueIds: readonly unknown[]): Promise<TraceResult> {
  const result: TraceResult = { deleted: {}, failed: [] };
  if (!isUid(uid)) return result;
  const step = async (label: string, query: Query) => {
    try {
      const n = await deleteWhere(db, query);
      if (n > 0) result.deleted[label] = (result.deleted[label] ?? 0) + n;
    } catch (e) {
      result.failed.push(label);
      console.error(`account cleanup: ${label} failed:`, (e as Error)?.message);
    }
  };
  const steps: Promise<void>[] = USER_ROWS.map(([col, field]) => step(col, db.collection(col).where(field, '==', uid)));
  for (const leagueId of leagueIds.filter(isLeagueId)) {
    for (const [sub, field] of LEAGUE_ROWS) {
      steps.push(step(`leagues/*/${sub}`, db.collection(`leagues/${leagueId}/${sub}`).where(field, '==', uid)));
    }
  }
  await Promise.all(steps);
  return result;
}
