/**
 * F-208: deleting a Firestore document leaves its subcollections behind. When a league is deleted
 * the app removes the member rows and the league document, and everything else stayed: invites
 * (which hold the invited email address), chat messages, announcements and their replies, read
 * receipts, activity, rank-ups, race results and the past-season tables. Nothing can read them
 * any more (every rule under a league looks the league up), but they are still stored.
 *
 * This removes the whole tree whenever a league document is deleted, whoever deleted it: the owner
 * in the app, the season wipe, or the store-robot cleanup (F-206).
 *
 * F-212: the league's chat photos go too. They are files, not documents: `chat/{leagueId}/...` in
 * Storage, readable by any signed-in account that has the link.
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

/** The part of a Storage bucket this needs. */
export interface FileLister { getFiles(q: { prefix: string }): Promise<[Array<{ delete(): Promise<unknown> }>, ...unknown[]]> }

/**
 * F-212: delete the chat photos stored under one prefix. Returns how many went; throws when
 * listing fails or any file could not be deleted, so the caller can log or retry.
 */
export async function deleteFilesUnder(bucket: FileLister, prefix: string): Promise<number> {
  const [files] = await bucket.getFiles({ prefix });
  const results = await Promise.allSettled(files.map((f) => f.delete()));
  const failed = results.filter((r) => r.status === 'rejected').length;
  if (failed) throw new Error(`${failed} of ${files.length} files under ${prefix} were not deleted`);
  return files.length;
}

/** Where a league's chat photos are stored. The trailing slash keeps `L1` from matching `L10`. */
export const chatFilesPrefix = (leagueId: string): string => `chat/${leagueId}/`;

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
    if (!ok) { console.error('[leagueCleanup] unexpected league id; nothing deleted'); return; }
    // F-212: a failure here throws, and the retry finds the documents gone and tries the files
    // again, for as long as the event is younger than MAX_EVENT_AGE_MS; after that they are left
    await deleteFilesUnder(admin.storage().bucket(), chatFilesPrefix(event.params.leagueId));
  },
);
