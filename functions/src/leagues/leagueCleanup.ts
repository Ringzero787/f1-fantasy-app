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

/** A league id as the app and the server create them: one plain path segment. */
export const isLeagueId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);

/** The part of Firestore this needs, so the test can hand in a recorder. */
export interface TreeDeleter {
  doc(path: string): unknown;
  recursiveDelete(ref: never): Promise<void>;
}

/**
 * Delete everything below `leagues/{leagueId}`. Safe to repeat: a second run finds nothing.
 * Returns false, and deletes nothing, for an id that is not a plain segment.
 */
export async function deleteLeagueTree(db: TreeDeleter, leagueId: unknown): Promise<boolean> {
  if (!isLeagueId(leagueId)) return false;
  await db.recursiveDelete(db.doc(`leagues/${leagueId}`) as never);
  return true;
}

export const onLeagueDeleted = onDocumentDeleted(
  { document: 'leagues/{leagueId}', retry: true },
  async (event) => {
    const ok = await deleteLeagueTree(admin.firestore() as unknown as TreeDeleter, event.params.leagueId);
    // a refused id is not retried: the same event would be refused again
    if (!ok) console.error('[leagueCleanup] unexpected league id; nothing deleted');
  },
);
