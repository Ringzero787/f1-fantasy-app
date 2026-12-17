/**
 * F-208: deleting a Firestore document leaves its subcollections behind. When a league is deleted
 * the app removes the member rows and the league document, and everything else stayed: invites
 * (which hold the invited email address), chat messages, announcements and their replies, read
 * receipts, activity, rank-ups, race results and the past-season tables. Nothing can read them
 * any more (every rule under a league looks the league up), but they are still stored.
 *
 * This removes the whole tree whenever a league document is deleted, whoever deleted it: the owner
 * in the app, the season wipe, or the store-robot cleanup (F-206).
 */
import { onDocumentDeleted } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';

/**
 * Any id Firestore allows for one document: a single path segment. Wider on purpose than
 * utils/leagueId.ts isUsableLeagueId: the rules do not limit the id a client creates a league
 * under, and an odd one must be cleaned up like any other.
 */
export const isLeagueId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 1500 && !id.includes('/') && id !== '.' && id !== '..';

/**
 * An event older than this is dropped. A run can arrive late (a retry comes back for up to a day),
 * and by then the league may exist again: the rollback of an op restores league documents under
 * their old ids, and this delete would take the restored league with it.
 */
export const MAX_EVENT_AGE_MS = 15 * 60 * 1000;

/** Whether the event is too old to act on. An unreadable time counts as too old. */
export function staleEvent(eventTime: unknown, nowMs: number): boolean {
  const at = typeof eventTime === 'string' ? Date.parse(eventTime) : NaN;
  return !(nowMs - at <= MAX_EVENT_AGE_MS);
}

/** The part of Firestore this needs, so the test can hand in a recorder. */
export type TreeDeleter = Pick<admin.firestore.Firestore, 'doc' | 'recursiveDelete'>;

/**
 * Delete everything below `leagues/{leagueId}`. Safe to repeat: a second run finds nothing.
 * Returns false, and deletes nothing, for an id that is not one path segment.
 */
export async function deleteLeagueTree(db: TreeDeleter, leagueId: unknown): Promise<boolean> {
  if (!isLeagueId(leagueId)) return false;
  await db.recursiveDelete(db.doc(`leagues/${leagueId}`));
  return true;
}

export const onLeagueDeleted = onDocumentDeleted(
  // the longest an event function may run: a league with years of chat is deleted in one pass,
  // and a run that is cut off is retried and carries on from what is left
  { document: 'leagues/{leagueId}', retry: true, timeoutSeconds: 540 },
  async (event) => {
    // returning ends the retries for this event; only a failed delete throws and is retried
    if (staleEvent(event.time, Date.now())) {
      console.error('[leagueCleanup] event older than 15 minutes; nothing deleted, leftovers may remain');
      return;
    }
    const ok = await deleteLeagueTree(admin.firestore(), event.params.leagueId);
    if (!ok) console.error('[leagueCleanup] unexpected league id; nothing deleted');
  },
);
