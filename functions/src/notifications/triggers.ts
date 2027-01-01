import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentWritten,
} from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { sendPushToLeague, sendPushToUsers, sendPushToUser } from './sendPush';
import { PLAYER_UNNAMED, chosenNow, publicNameOf } from '../users/profileNames';

const db = admin.firestore();

interface Post { ref: FirebaseFirestore.DocumentReference; field: string; uid: unknown; leagueId: string }

/**
 * F-221: the names on something a player posted come from the server, whatever the app wrote: the
 * author's, and that of the message it quotes. Safe to run again. With `notify`, the same write marks
 * the post as notified; only the run that made the mark gets the name back and may send the push, so a
 * retry never sends a second one. Null: nothing to send, or the post is gone.
 */
async function stampName({ ref, field, uid, leagueId }: Post, notify = false): Promise<string | null> {
  const nameOf = async (who: unknown) => ({ who, name: (await publicNameOf(db, who, leagueId)) ?? PLAYER_UNNAMED });
  const author = await nameOf(uid);
  const quoted = (await ref.get()).data()?.replyTo;
  const quotedId = typeof quoted?.messageId === 'string' && quoted.messageId && !quoted.messageId.includes('/') ? quoted.messageId : null;
  const sender = quoted ? await nameOf(quotedId && (await ref.parent.doc(quotedId).get()).data()?.senderId) : null;
  return db.runTransaction(async (tx) => {
    const post = await tx.get(ref);
    if (!post.exists) return null;
    // a name chosen since the reads above wins
    const now = await chosenNow(db, tx, [uid, sender?.who]);
    const right = (p: { who: unknown; name: string }) => now.get(p.who as string) || p.name;
    const name = right(author);
    const patch: Record<string, string | FirebaseFirestore.FieldValue> = {};
    if (post.get(field) !== name) patch[field] = name;
    if (sender && post.get('replyTo.messageId') === quoted.messageId && post.get('replyTo.senderName') !== right(sender)) patch['replyTo.senderName'] = right(sender);
    const first = notify && !post.get('notifiedAt');
    if (first) patch.notifiedAt = admin.firestore.FieldValue.serverTimestamp();
    if (Object.keys(patch).length) tx.update(ref, patch);
    return first ? name : null;
  });
}

/** A reply is set again when the member answers a second time, so every write is checked. */
export const onAnnouncementReplyWritten = onDocumentWritten(
  { document: 'leagues/{leagueId}/announcements/{announcementId}/replies/{userId}', retry: true },
  async (event) => {
    const after = event.data?.after;
    if (after?.exists && event.data?.before.data()?.displayName !== after.data()?.displayName) await stampName({ ref: after.ref, field: 'displayName', uid: event.params.userId, leagueId: event.params.leagueId });
  },
);

/**
 * When a new chat message is created in a league, send push to all other league members.
 * F-223: chat is retired and the rules refuse new messages, so this no longer fires. It stays
 * until a deploy that deletes it on purpose.
 */
export const onChatMessageCreated = onDocumentCreated(
  { document: 'leagues/{leagueId}/messages/{messageId}', retry: true },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;

    const leagueId = event.params.leagueId;
    const senderName = await stampName({ ref: event.data!.ref, field: 'senderName', uid: data.senderId, leagueId }, !data.isDeleted);
    if (!senderName) return;
    const text = (data.text as string) || '';
    const preview = data.imageUrl
      ? `${senderName} sent a photo`
      : text.length > 80 ? `${senderName}: ${text.slice(0, 80)}...` : `${senderName}: ${text}`;

    // Get league name
    const leagueDoc = await db.doc(`leagues/${leagueId}`).get();
    const leagueName = leagueDoc.data()?.name || 'League Chat';

    await sendPushToLeague(
      leagueId,
      leagueName,
      preview,
      { type: 'chat_message', leagueId, messageId: event.params.messageId },
      data.senderId, // Don't notify the sender
    );
  },
);

/**
 * When a new announcement is created in a league, send push to all league members.
 */
export const onAnnouncementCreated = onDocumentCreated(
  { document: 'leagues/{leagueId}/announcements/{announcementId}', retry: true },
  async (event) => {
    const data = event.data?.data();
    if (!data) return;

    const leagueId = event.params.leagueId;
    if (!(await stampName({ ref: event.data!.ref, field: 'authorName', uid: data.authorId, leagueId }, !!data.isActive))) return;
    const leagueName = (await db.doc(`leagues/${leagueId}`).get()).data()?.name || 'Your league'; // F-223: not the name the phone sent
    const message = (data.message as string) || '';
    const preview = message.length > 80 ? message.slice(0, 80) + '...' : message;

    await sendPushToLeague(
      leagueId,
      `${leagueName}`,
      preview,
      { type: 'announcement', leagueId, announcementId: event.params.announcementId },
      data.authorId, // Don't notify the author
    );
  },
);

/**
 * When an article status changes to 'approved', notify all users.
 */
export const onArticleApproved = onDocumentUpdated(
  'articles/{articleId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    // Only trigger when status changes to approved
    if (before.status === after.status || after.status !== 'approved') return;

    const title = (after.title as string) || 'New Story';
    const summary = (after.summary as string) || '';
    const preview = summary.length > 100 ? summary.slice(0, 100) + '...' : summary;

    // Get all user IDs
    const usersSnap = await db.collection('users').select().get();
    const userIds = usersSnap.docs.map((doc) => doc.id);

    await sendPushToUsers(
      userIds,
      `New Story: ${title}`,
      preview,
      { type: 'new_story', articleId: event.params.articleId },
    );
  },
);

/**
 * When a new member document is created with status 'pending', notify the league owner.
 */
export const onJoinRequestCreated = onDocumentCreated(
  'leagues/{leagueId}/members/{memberId}',
  async (event) => {
    const data = event.data?.data();
    if (!data || data.status !== 'pending') return;

    const leagueId = event.params.leagueId;
    const requesterName = (await publicNameOf(db, event.params.memberId, leagueId)) ?? 'Someone';

    // Fetch league to get owner and name
    const leagueDoc = await db.doc(`leagues/${leagueId}`).get();
    const leagueData = leagueDoc.data();
    if (!leagueData) return;

    const ownerId = leagueData.ownerId as string;
    const leagueName = (leagueData.name as string) || 'Your league';

    await sendPushToUser(
      ownerId,
      `Join Request: ${leagueName}`,
      `${requesterName} wants to join your league`,
      { type: 'join_request', leagueId },
    );
  },
);

/**
 * When a race status changes to 'completed', notify all users.
 */
export const onRaceCompletedNotify = onDocumentUpdated(
  'races/{raceId}',
  async (event) => {
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (!before || !after) return;

    // Only trigger when status changes to completed
    if (before.status === after.status || after.status !== 'completed') return;

    const raceName = (after.name as string) || 'Race';

    // Get all user IDs
    const usersSnap = await db.collection('users').select().get();
    const userIds = usersSnap.docs.map((doc) => doc.id);

    await sendPushToUsers(
      userIds,
      'Race Results',
      `${raceName} scores are in! Check your standings.`,
      { type: 'results_available', raceId: event.params.raceId },
    );
  },
);
