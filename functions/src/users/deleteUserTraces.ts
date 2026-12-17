/**
 * F-209: the rows a deleted account used to leave behind.
 *
 * `onUserDeleted` (deleteUserData.ts) removed the profile, teams, purchases, notifications and
 * league memberships, but not these, which all carry the account's id:
 *
 *   top level                          below each league the account touched
 *   - moonshots        (userId)        - activity  (userId): its settled calls in the league history
 *   - moonshotQuotes   (uid)           - rankUps   (fromUid): Rank Ups it gave
 *   - moonshotTokens   (userId)        - rankUps   (toUid): Rank Ups it received keep their row,
 *   - pw_handoffs      (uid)             with `toUid` cleared (see RANK_UPS_RECEIVED)
 *   - pw_handoff_limits/uid_{uid}
 *
 * Not `errorLogs`: the privacy policy says those are kept, and changing that is the owner's call.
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

type Db = Pick<admin.firestore.Firestore, 'collection' | 'collectionGroup' | 'batch' | 'doc'>;
type Query = admin.firestore.Query;

/** Under Firestore's 500-write batch limit. */
export const PAGE = 450;

/** [collection, field holding the account id] */
export const USER_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['moonshots', 'userId'],
  ['moonshotQuotes', 'uid'],
  ['moonshotTokens', 'userId'],
  ['pw_handoffs', 'uid'],
];

/** [subcollection of a league, field holding the account id] */
export const LEAGUE_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['activity', 'userId'],
  ['rankUps', 'fromUid'],
];

/**
 * A Rank Up the account RECEIVED is somebody else's row: its id is `{week}_{giver}`, and its
 * existence is what stops that giver giving twice in a week (charter/memberStore.ts). Deleting it
 * would hand the giver their Rank Up back and count the league's week twice. So the row stays and
 * only the deleted account's id is taken out of it.
 */
export const RANK_UPS_RECEIVED = { sub: 'rankUps', field: 'toUid', cleared: { toUid: null } } as const;

const isUid = (uid: unknown): uid is string => typeof uid === 'string' && uid.length > 0 && !uid.includes('/');

/**
 * Apply one write to everything a query matches, a page at a time. The write must take the
 * document out of the query (a delete, or clearing the field it filters on), or this never ends.
 */
async function sweep(db: Pick<Db, 'batch'>, query: Query, write: (batch: admin.firestore.WriteBatch, ref: admin.firestore.DocumentReference) => void): Promise<number> {
  let done = 0;
  for (;;) {
    const snap = await query.limit(PAGE).get();
    if (snap.empty) return done;
    const batch = db.batch();
    snap.docs.forEach((d) => write(batch, d.ref));
    await batch.commit();
    done += snap.size;
    if (snap.size < PAGE) return done;
  }
}

/** Delete everything a query matches. Returns how many documents went. */
export const deleteWhere = (db: Pick<Db, 'batch'>, query: Query): Promise<number> => sweep(db, query, (batch, ref) => batch.delete(ref));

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

/**
 * Delete the rows listed above. `leagueIds` comes from `leagueIdsOf`, read before anything else
 * was deleted. `deleted` counts rows per kind (for a received Rank Up: rows cleared); `failed`
 * names the steps that threw.
 */
export async function deleteUserTraces(db: Db, uid: unknown, leagueIds: readonly unknown[]): Promise<TraceResult> {
  const result: TraceResult = { deleted: {}, failed: [] };
  if (!isUid(uid)) return result;
  const step = async (label: string, work: () => Promise<number>) => {
    try {
      const n = await work();
      if (n > 0) result.deleted[label] = (result.deleted[label] ?? 0) + n;
    } catch (e) {
      result.failed.push(label);
      console.error(`account cleanup: ${label} failed:`, (e as Error)?.message);
    }
  };
  const steps: Promise<void>[] = USER_ROWS.map(([col, field]) => step(col, () => deleteWhere(db, db.collection(col).where(field, '==', uid))));
  // the rate-limit row of the Pit Wall sign-in codes is keyed by the account, not a field
  steps.push(step('pw_handoff_limits', async () => {
    const ref = db.doc(`pw_handoff_limits/uid_${uid}`);
    if (!(await ref.get()).exists) return 0;
    await ref.delete();
    return 1;
  }));
  // the caller's list is filtered again here: a path is built from it
  for (const leagueId of leagueIds.filter(isLeagueId)) {
    for (const [sub, field] of LEAGUE_ROWS) {
      steps.push(step(`leagues/*/${sub}`, () => deleteWhere(db, db.collection(`leagues/${leagueId}/${sub}`).where(field, '==', uid))));
    }
    const got = RANK_UPS_RECEIVED;
    steps.push(step('leagues/*/rankUps received (cleared)', () => sweep(db, db.collection(`leagues/${leagueId}/${got.sub}`).where(got.field, '==', uid), (batch, ref) => batch.update(ref, got.cleared))));
  }
  await Promise.all(steps);
  return result;
}
