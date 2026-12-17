import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { anonymiseLeagueArchive } from '../season/rollover';
import { deleteUserTraces, leagueIdsOf } from './deleteUserTraces';

const db = admin.firestore();
const bucket = admin.storage().bucket();

/**
 * Triggered when a Firebase Auth user is deleted.
 * Cascade-deletes all associated data across Firestore collections and Storage.
 *
 * Collections cleaned:
 * - users/{userId}
 * - fantasyTeams where userId == uid, with their subcollections (raceSnapshots, F-150 seasons archives)
 * - transactions where userId == uid
 * - notifications where userId == uid
 * - purchases where userId == uid
 * - leagues/{leagueId}/members/{userId} (all leagues)
 * - leagues/{leagueId}/chatReadReceipts/{userId}
 * - avatarRateLimits/{userId}
 * - leagues/{leagueId}/seasons/{season} (F-150): the user's standings row and champion entry lose their id and name
 * - F-209: moonshots, moonshotQuotes, moonshotTokens, pw_handoffs, errorLogs, and the account's
 *   activity and rankUps rows in every league it touched (deleteUserTraces.ts)
 * - Storage: avatars/{userId}/**
 */
export const onUserDeleted = functions.auth.user().onDelete(async (user) => {
  const userId = user.uid;
  console.log(`Cleaning up data for deleted user: ${userId}`);

  // F-209: which leagues hold rows of this account. Read first: the steps below delete the
  // memberships, teams and calls it is worked out from.
  const leagueIds = await leagueIdsOf(db, userId).catch((err) => { console.error('account cleanup: league lookup failed:', err?.message); return [] as string[]; });

  const deletions: Promise<any>[] = [];

  // 1. Delete user profile
  deletions.push(
    db.collection('users').doc(userId).delete().catch(logAndIgnore('users'))
  );

  // 2. Delete avatar rate limit doc
  deletions.push(
    db.collection('avatarRateLimits').doc(userId).delete().catch(logAndIgnore('avatarRateLimits'))
  );

  // 3. Delete fantasyTeams owned by user, with their history: a plain doc delete leaves the
  // raceSnapshots and the F-150 season archives (team name, league) behind
  deletions.push(
    deleteTeamsWithHistory(userId)
  );

  // 4. Delete transactions
  deletions.push(
    batchDeleteByField('transactions', 'userId', userId)
  );

  // 5. Delete notifications
  deletions.push(
    batchDeleteByField('notifications', 'userId', userId)
  );

  // 6. Delete purchases
  deletions.push(
    batchDeleteByField('purchases', 'userId', userId)
  );

  // 7. Remove from all league memberships + chat read receipts
  deletions.push(removeFromAllLeagues(userId));

  // 8. Delete Storage avatars
  deletions.push(deleteStorageFolder(`avatars/${userId}/`));

  // 9. F-150: past-season league tables keep the row (rank and points) but not who it was
  deletions.push(anonymiseLeagueArchives(userId).catch(logAndIgnore('leagues/*/seasons')));

  // 10. F-209: calls, tokens, sign-in codes, error reports, and its league history rows
  deletions.push(
    deleteUserTraces(db, userId, leagueIds).then((r) => {
      if (Object.keys(r.deleted).length) console.log('Deleted account traces:', JSON.stringify(r.deleted));
    })
  );

  await Promise.all(deletions);

  console.log(`Cleanup complete for user: ${userId}`);
});

/** Every team the user owns, recursively: the team document and every subcollection under it. */
async function deleteTeamsWithHistory(userId: string): Promise<void> {
  const teams = await db.collection('fantasyTeams').where('userId', '==', userId).get();
  for (const t of teams.docs) await db.recursiveDelete(t.ref);
  if (!teams.empty) console.log(`Deleted ${teams.size} fantasyTeams with their subcollections`);
}

/** The user's entries in archived league tables (leagues/{id}/seasons/{season}), found by memberUserIds. */
async function anonymiseLeagueArchives(userId: string): Promise<void> {
  const archives = await db.collectionGroup('seasons').where('memberUserIds', 'array-contains', userId).get();
  for (const a of archives.docs) {
    // read and rewrite in one transaction: two league-mates deleted at once must not undo each other
    await db.runTransaction(async (tx) => {
      const fresh = await tx.get(a.ref);
      const patch = fresh.exists ? anonymiseLeagueArchive(fresh.data()!, userId) : null;
      if (patch) tx.update(a.ref, patch as FirebaseFirestore.DocumentData);
    });
  }
  if (!archives.empty) console.log(`Anonymised ${archives.size} league season archives`);
}

/**
 * Batch-delete all documents in a collection where a field matches a value.
 */
async function batchDeleteByField(
  collectionName: string,
  fieldName: string,
  value: string
): Promise<void> {
  const BATCH_SIZE = 450; // Stay under Firestore's 500-write batch limit

  let query = db.collection(collectionName)
    .where(fieldName, '==', value)
    .limit(BATCH_SIZE);

  let deleted = 0;
  let snapshot = await query.get();

  while (!snapshot.empty) {
    const batch = db.batch();
    snapshot.docs.forEach((doc) => batch.delete(doc.ref));
    await batch.commit();
    deleted += snapshot.size;

    if (snapshot.size < BATCH_SIZE) break;
    snapshot = await query.get();
  }

  if (deleted > 0) {
    console.log(`Deleted ${deleted} docs from ${collectionName}`);
  }
}

/**
 * Remove user from all league memberships and chat read receipts.
 * Uses a collection group query on 'members' subcollection.
 */
async function removeFromAllLeagues(userId: string): Promise<void> {
  // Find all league membership docs for this user
  const memberDocs = await db.collectionGroup('members')
    .where('userId', '==', userId)
    .get();

  if (memberDocs.empty) return;

  const batch = db.batch();
  let count = 0;

  for (const memberDoc of memberDocs.docs) {
    // Delete the membership doc
    batch.delete(memberDoc.ref);
    count++;

    // Also delete chat read receipt in the same league
    // Path: leagues/{leagueId}/members/{memberId} -> leagues/{leagueId}/chatReadReceipts/{userId}
    const leagueRef = memberDoc.ref.parent.parent;
    if (leagueRef) {
      const receiptRef = leagueRef.collection('chatReadReceipts').doc(userId);
      batch.delete(receiptRef);
      count++;
    }

    // Firestore batch limit
    if (count >= 450) {
      await batch.commit();
      count = 0;
    }
  }

  if (count > 0) {
    await batch.commit();
  }

  console.log(`Removed user from ${memberDocs.size} league(s)`);
}

/**
 * Delete all files under a Storage folder prefix.
 */
async function deleteStorageFolder(prefix: string): Promise<void> {
  try {
    const [files] = await bucket.getFiles({ prefix });
    if (files.length === 0) return;

    await Promise.all(files.map((file) => file.delete().catch(() => {})));
    console.log(`Deleted ${files.length} files from Storage: ${prefix}`);
  } catch (err) {
    // Storage folder may not exist — that's fine
    console.log(`No Storage files found at ${prefix}`);
  }
}

function logAndIgnore(label: string) {
  return (err: any) => {
    console.log(`Failed to delete ${label} (may not exist):`, err.message);
  };
}

/**
 * Admin-only callable: delete a user by UID.
 * Deletes the Firebase Auth account, which triggers onUserDeleted for cascade cleanup.
 */
export const adminDeleteUser = functions.https.onCall(async (data, context) => {
  if (!context.auth?.token.admin) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required');
  }

  const { uid } = data;
  if (!uid || typeof uid !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'UID is required');
  }

  // Don't allow deleting yourself
  if (uid === context.auth.uid) {
    throw new functions.https.HttpsError('failed-precondition', 'Cannot delete your own account');
  }

  try {
    const userRecord = await admin.auth().getUser(uid);
    await admin.auth().deleteUser(uid);
    console.log(`Admin deleted user: ${uid} (${userRecord.email || 'no email'})`);
    return { success: true, deletedEmail: userRecord.email || null };
  } catch (err: any) {
    if (err.code === 'auth/user-not-found') {
      throw new functions.https.HttpsError('not-found', 'User not found');
    }
    throw new functions.https.HttpsError('internal', err.message);
  }
});
