import {
  onDocumentCreated,
  onDocumentUpdated,
  onDocumentWritten,
} from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { sendPushToLeague, sendPushToUsers, sendPushToUser } from './sendPush';
import { PLAYER_UNNAMED, publicNameOf } from '../users/profileNames';

const db = admin.firestore();

/** F-221: the name on something a player posted comes from the server, whatever the app wrote. Returns it. */
async function stampName(snap: FirebaseFirestore.DocumentSnapshot, field: string, uid: unknown, leagueId: string): Promise<string> {
  const name = (await publicNameOf(db, uid, leagueId)) ?? PLAYER_UNNAMED;
  if (snap.data()?.[field] !== name) await snap.ref.update({ [field]: name });
  return name;
}

/** A reply is set again when the member answers a second time, so every write is checked. */
export const onAnnouncementReplyWritten = onDocumentWritten(
  { document: 'leagues/{leagueId}/announcements/{announcementId}/replies/{userId}', retry: true },
  async (event) => {
    const after = event.data?.after;
    if (after?.exists && event.data?.before.data()?.displayName !== after.data()?.displayName) await stampName(after, 'displayName', event.params.userId, event.params.leagueId);
  },
);

/**
 * When a new chat message is created in a league, send push to all other league members.
 * F-223: chat is retired and the rules refuse new messages, so this no longer fires. It stays
 * until a deploy that deletes it on purpose.
 */
export const onChatMessageCreated = onDocumentCreated(
  'leagues/{leagueId}/messages/{messageId}',
  async (event) => {
    const data = event.data?.data();
    if (!data || data.isDeleted) return;

    const leagueId = event.params.leagueId;
    const senderName = await stampName(event.data!, 'senderName', data.senderId, leagueId);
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
  'leagues/{leagueId}/announcements/{announcementId}',
  async (event) => {
    const data = event.data?.data();
    if (!data) return;

    const leagueId = event.params.leagueId;
    await stampName(event.data!, 'authorName', data.authorId, leagueId);
    if (!data.isActive) return;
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
