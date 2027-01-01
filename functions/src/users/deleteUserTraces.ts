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
 *   - pw_handoff_limits/uid_{uid}       - raceResults (F-210): its row in each past race's table
 *   - profileNames     (uid; F-221)       keeps its place and points and loses its id and names
 *
 *   - messages (F-212, senderId): the chat messages it sent; a message of somebody else that
 *     quotes one keeps its own text and loses the quoted name and words (deleteChatOf)
 *   - announcements/{id}/replies/{uid} (F-212): its reply to each announcement
 *
 * F-212: a league the account OWNS is deleted whole, before any of the above (deleteOwnedLeagues).
 *
 * Not `errorLogs`: the privacy policy says those are kept (owner, 2026-12-17: "error logs keep").
 *
 * The league rows are found league by league, not by a collection-group query, so no new index is
 * needed. The leagues are the ones the account is a member of, plus any league named by its teams
 * or its calls: a player who left a league still has history rows there. They must be read BEFORE
 * the memberships, teams and calls are deleted.
 *
 * Every step is independent: one that fails is logged and the rest still run.
 */
import type * as admin from 'firebase-admin';
import { randomBytes } from 'crypto';
import { isLeagueId } from '../leagues/leagueCleanup';
import { FieldValue } from 'firebase-admin/firestore';
import { DELETED_PLAYER } from '../season/rollover';

type Db = Pick<admin.firestore.Firestore, 'collection' | 'collectionGroup' | 'batch' | 'doc' | 'runTransaction'>;
type LeagueDb = Pick<admin.firestore.Firestore, 'collection'>;
type Query = admin.firestore.Query;

/** Under Firestore's 500-write batch limit. */
export const PAGE = 450;
/** Announcements per batch when replies are deleted: two writes each. */
export const REPLY_PAGE = 200;

/** [collection, field holding the account id] */
export const USER_ROWS: ReadonlyArray<readonly [string, string]> = [
  ['moonshots', 'userId'],
  ['moonshotQuotes', 'uid'],
  ['moonshotTokens', 'userId'],
  ['pw_handoffs', 'uid'],
  ['profileNames', 'uid'],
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

/**
 * F-210: what stands in for a deleted account's id in a league's race tables. Random, so it says
 * nothing about the account, and a string, because the apps in the stores key rows and winners on
 * this field: a null would make two deleted players in one table the same row. One value is used
 * for all of a league's tables in a run, so the round report still follows the row from race to race.
 */
export const DELETED_ID_PREFIX = 'deleted-';
export const newDeletedId = (): string => `${DELETED_ID_PREFIX}${randomBytes(8).toString('hex')}`;

type Doc = Record<string, unknown>;

/**
 * F-210, pure: the update that takes an account out of one `leagues/{id}/raceResults/{raceId}`
 * document. Its entry keeps its rank and points; its id becomes `standIn`, its display name
 * "Deleted player" and its team name null. A win stays a win, under the stand-in. Null when the
 * document does not name the account.
 */
export function anonymiseRaceResult(result: Doc | undefined, uid: string, standIn: string): Doc | null {
  if (!result) return null;
  const entries = Array.isArray(result.entries) ? (result.entries as unknown[]) : [];
  const winners = Array.isArray(result.winners) ? (result.winners as unknown[]) : [];
  const named = (r: unknown) => !!r && typeof r === 'object' && (r as Doc).userId === uid;
  if (!entries.some(named) && !winners.includes(uid)) return null;
  // only a field that is the list it should be is rewritten: a malformed one is left as it was
  return {
    ...(Array.isArray(result.entries) ? { entries: entries.map((r) => (named(r) ? { ...(r as Doc), userId: standIn, displayName: DELETED_PLAYER, teamName: null } : r)) } : {}),
    ...(Array.isArray(result.winners) ? { winners: winners.map((w) => (w === uid ? standIn : w)) } : {}),
  };
}

/** Anonymise the account in every race table of one league. Returns how many tables changed. */
export async function anonymiseLeagueRaceResults(db: Pick<Db, 'collection' | 'runTransaction'>, leagueId: string, uid: string, standIn = newDeletedId()): Promise<number> {
  const tables = await db.collection(`leagues/${leagueId}/raceResults`).get();
  let changed = 0;
  for (const t of tables.docs) {
    if (!anonymiseRaceResult(t.data(), uid, standIn)) continue;
    // read again inside a transaction: scoring rewrites this document, and must not be undone by a stale copy
    changed += await db.runTransaction(async (tx) => {
      const fresh = await tx.get(t.ref);
      const patch = fresh.exists ? anonymiseRaceResult(fresh.data(), uid, standIn) : null;
      if (patch) tx.update(t.ref, patch as FirebaseFirestore.DocumentData);
      return patch ? 1 : 0;
    });
  }
  return changed;
}

/**
 * F-210: anonymise the account in the race tables of every listed league. Returns the tables
 * changed and the leagues whose step threw; one league failing does not stop the others.
 *
 * The trigger runs this AFTER the memberships and teams are gone. Scoring builds a table from the
 * members it read and writes it whole, so a scoring run that read the member before it was removed
 * can still write the names back after this ran; going last makes that window as small as it can
 * be made from this side.
 */
export async function anonymiseRaceTables(db: Pick<Db, 'collection' | 'runTransaction'>, uid: unknown, leagueIds: readonly unknown[]): Promise<{ changed: number; failed: string[] }> {
  const out = { changed: 0, failed: [] as string[] };
  if (!isUid(uid)) return out;
  // the caller's list is filtered again here: a path is built from it
  await Promise.all(leagueIds.filter(isLeagueId).map(async (leagueId) => {
    try {
      out.changed += await anonymiseLeagueRaceResults(db, leagueId, uid);
    } catch (e) {
      out.failed.push(leagueId);
      console.error('account cleanup: a league\'s race tables failed:', (e as Error)?.message);
    }
  }));
  return out;
}

/**
 * F-212: delete every league the account owns, with everything below it. The owner's decision of
 * 2026-12-17 ("delete leagues with no owners"): a league cannot be run without its owner, and
 * nothing in the game hands one over. The other members lose the league; their teams stay theirs.
 *
 * Only the league DOCUMENT is deleted here. Everything below it, and its chat photos, are removed
 * by `onLeagueDeleted` (leagueCleanup.ts), which fires on that delete, has its own time limit and
 * is retried. Deleting the tree here instead could use up this trigger's one run, which nothing
 * retries, before the account's own data was reached. Once the document is gone no rule lets a
 * client read what is below it.
 *
 * Only `leagues`, by `ownerId`. Returns the ids deleted and the ids whose delete threw; a lookup
 * that fails rejects, so the trigger can say the cleanup is incomplete.
 */
export async function deleteOwnedLeagues(db: LeagueDb, uid: unknown): Promise<{ deleted: string[]; failed: string[] }> {
  const out = { deleted: [] as string[], failed: [] as string[] };
  if (!isUid(uid)) return out;
  const owned = await db.collection('leagues').where('ownerId', '==', uid).get();
  for (const league of owned.docs) {
    if (!isLeagueId(league.id)) continue;
    try {
      await league.ref.delete();
      out.deleted.push(league.id);
    } catch (e) {
      out.failed.push(league.id);
      console.error('account cleanup: an owned league was not deleted:', (e as Error)?.message);
    }
  }
  return out;
}

/** What a quote of a deleted player's message becomes. The empty id also takes it out of the query that found it. */
export const QUOTE_OF_DELETED = { messageId: '', senderName: DELETED_PLAYER, text: '' } as const;

/**
 * F-212: every chat message also left a copy in each other member's inbox (`notifications`, written
 * by onChatMessageCreated): the sender's name and the first 80 characters. Those go with the
 * message. Found by the message id the notice carries; the league is checked in code, because a
 * client chooses a message's id and two leagues could hold the same one.
 */
export async function deleteChatNotices(db: Pick<Db, 'collection' | 'batch'>, leagueId: string, messageIds: readonly string[]): Promise<number> {
  if (messageIds.length === 0) return 0;
  const found = await db.collection('notifications').where('data.messageId', 'in', [...messageIds]).get();
  const mine = found.docs.filter((d) => { const n = d.data(); return n.type === CHAT_NOTICE && n.data?.leagueId === leagueId; });
  for (let i = 0; i < mine.length; i += PAGE) {
    const batch = db.batch();
    mine.slice(i, i + PAGE).forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
  return mine.length;
}

/** The `type` onChatMessageCreated gives the inbox copy of a chat message. */
export const CHAT_NOTICE = 'chat_message';

/** Firestore's limit on the values of one `in` filter. */
export const QUOTE_PAGE = 30;

/**
 * F-212 (owner, 2026-12-17: "delete chat for users gone"): the chat messages the account sent in
 * one league. A reply to one of them carries a copy of it (`replyTo`: the message id, the sender's
 * name and the text), in somebody else's message. That message stays; the copy is emptied first,
 * so a run that stops half way never leaves a quote of a message that is already gone. The copies
 * in other members' inboxes go the same way (deleteChatNotices).
 * Returns the messages deleted.
 */
export async function deleteChatOf(db: Pick<Db, 'collection' | 'batch'>, leagueId: string, uid: string): Promise<number> {
  const messages = db.collection(`leagues/${leagueId}/messages`);
  let done = 0;
  for (;;) {
    const page = await messages.where('senderId', '==', uid).limit(PAGE).get();
    if (page.empty) return done;
    const ids = page.docs.map((d) => d.id);
    for (let i = 0; i < ids.length; i += QUOTE_PAGE) {
      const chunk = ids.slice(i, i + QUOTE_PAGE);
      await sweep(db, messages.where('replyTo.messageId', 'in', chunk), (batch, ref) => batch.update(ref, { replyTo: QUOTE_OF_DELETED }));
      await deleteChatNotices(db, leagueId, chunk);
    }
    const batch = db.batch();
    page.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
    done += page.size;
    if (page.size < PAGE) return done;
  }
}

/**
 * F-212: the account's reply to each announcement of one league. A reply's document id is the
 * account id (one reply per member per announcement), so it is found by path, announcement by
 * announcement. The announcement's reply count goes down with it.
 */
export async function deleteAnnouncementReplies(db: Pick<Db, 'collection' | 'doc' | 'batch'>, leagueId: string, uid: string): Promise<number> {
  const announcements = await db.collection(`leagues/${leagueId}/announcements`).get();
  let done = 0;
  for (let i = 0; i < announcements.docs.length; i += REPLY_PAGE) {
    const page = announcements.docs.slice(i, i + REPLY_PAGE);
    const replies = await Promise.all(page.map((a) => db.doc(`${a.ref.path}/replies/${uid}`).get()));
    const batch = db.batch();
    let n = 0;
    page.forEach((a, k) => {
      if (!replies[k].exists) return;
      batch.delete(replies[k].ref);
      const count = a.data().replyCount;
      // an increment, not the value read: a reply arriving at the same moment must not be lost
      if (typeof count === 'number' && count > 0) batch.update(a.ref, { replyCount: FieldValue.increment(-1) });
      n++;
    });
    if (n > 0) await batch.commit();
    done += n;
  }
  return done;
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
    steps.push(step('leagues/*/messages', () => deleteChatOf(db, leagueId, uid)));
    steps.push(step('leagues/*/announcements/*/replies', () => deleteAnnouncementReplies(db, leagueId, uid)));
    const got = RANK_UPS_RECEIVED;
    steps.push(step('leagues/*/rankUps received (cleared)', () => sweep(db, db.collection(`leagues/${leagueId}/${got.sub}`).where(got.field, '==', uid), (batch, ref) => batch.update(ref, got.cleared))));
  }
  await Promise.all(steps);
  return result;
}
