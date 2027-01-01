/**
 * F-221: the one name other players see.
 *
 * `users/{uid}.profileName` is chosen by the player and written only here. `users/{uid}.displayName`
 * is what the sign-in provider gave (often a real name) until then: only the player and an admin can
 * read that document, and nothing below copies it anywhere. Everything other players read holds a
 * COPY of the profile name, or no name while none is chosen (the team name stands alone):
 *
 *   leagues/{id}.ownerName                   leagues/{id}/announcements/{a}.authorName
 *   leagues/{id}/members/{uid}.displayName   leagues/{id}/announcements/{a}/replies/{uid}.displayName
 *   leagues/{id}/raceResults/{race}.entries  leagues/{id}/messages/{m}.senderName and .replyTo
 *   leagues/{id}/seasons/{season}            (standings and champions of an archived season)
 *
 * Released apps still write their own displayName into those. They are corrected by the triggers
 * (profileNameFunctions.ts, memberCount.ts, notifications/triggers.ts), not refused: a refusal would
 * stop an old app from joining or creating a league.
 *
 * `profileNames/{hash of the name}` holds who has a name, which makes it unique.
 */
import type * as admin from 'firebase-admin';
import { createHash } from 'crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { normalizeDisplayName } from '../teams/teamName';
import { PAGE, QUOTE_PAGE, leagueIdsOf } from './deleteUserTraces';

type Db = admin.firestore.Firestore;
type Doc = Record<string, unknown>;
type Ref = admin.firestore.DocumentReference;
type Snap = admin.firestore.DocumentSnapshot;

export const PROFILE_NAMES = 'profileNames';
/** What stands where an owner's name would, while the owner has not chosen one. */
export const OWNER_UNNAMED = 'The owner';
/** What stands beside a message or a reply of a player with neither a profile name nor a team. */
export const PLAYER_UNNAMED = 'Player';

// ── the rules for a name ────────────────────────────────────────────────────────────────────────

const fold = (name: string): string => name.normalize('NFKC').toLowerCase();
/** Names that would read as the game itself speaking, or as the stand-ins above. */
const RESERVED = new Set(['player', 'owner', 'the owner', 'deleted player', 'former member', 'league member', 'admin', 'moderator', 'support', 'undercut', 'the undercut', 'undercut support']);

/** Two names that differ only in case or in compatibility forms are the same name. */
export const profileNameKey = (name: string): string => createHash('sha256').update(fold(name)).digest('hex');

/** The cleaned name, or null when it cannot be used. `blocked` is `config/nameRules.blockedWords`. */
export function acceptProfileName(raw: unknown, blocked: unknown = []): string | null {
  const name = normalizeDisplayName(raw);
  if (!name || !/[\p{L}\p{N}]/u.test(name)) return null;
  const key = fold(name);
  const words = Array.isArray(blocked) ? blocked.filter((w): w is string => typeof w === 'string' && w.trim().length > 0) : [];
  return RESERVED.has(key) || words.some((w) => key.includes(fold(w.trim()))) ? null : name;
}

/** The chosen name on a users document; '' when there is none. */
export const chosenName = (user: Doc | undefined): string => (typeof user?.profileName === 'string' ? user.profileName : '');

export class NameTaken extends Error {}

/** Give the name to this player and take back the one they had. Throws NameTaken. */
export async function claimProfileName(db: Db, uid: string, name: string): Promise<void> {
  const claims = db.collection(PROFILE_NAMES);
  const claimRef = claims.doc(profileNameKey(name));
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async (tx) => {
    const [claim, user] = await tx.getAll(claimRef, userRef);
    if (claim.exists && claim.data()?.uid !== uid) throw new NameTaken();
    const old = chosenName(user.data());
    if (claim.exists && old === name) return;
    if (old && profileNameKey(old) !== claimRef.id) tx.delete(claims.doc(profileNameKey(old)));
    tx.set(claimRef, { uid, name, updatedAt: FieldValue.serverTimestamp() });
    // displayName too: it is what released apps show and send, and it stops the real name being kept
    tx.set(userRef, { profileName: name, displayName: name, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  });
}

// ── what others see ─────────────────────────────────────────────────────────────────────────────

/** For a sentence about a player (an email, a push, a message): profile name, else team name, else null. */
export async function publicNameOf(db: Db, uid: unknown, leagueId?: string): Promise<string | null> {
  if (typeof uid !== 'string' || !uid || uid.includes('/')) return null;
  const name = chosenName((await db.doc(`users/${uid}`).get()).data());
  if (name) return name;
  const teams = (await db.collection('fantasyTeams').where('userId', '==', uid).get()).docs.map((d) => d.data());
  const team = teams.find((t) => t.leagueId === leagueId) ?? teams[0];
  return typeof team?.name === 'string' && team.name ? team.name : null;
}

/** Put the right name on one membership, and on the league when the player owns it. Writes only what differs. */
export async function publishMemberName(db: Db, leagueId: string, uid: string): Promise<void> {
  const leagueRef = db.doc(`leagues/${leagueId}`);
  await db.runTransaction(async (tx) => {
    const [member, league, user] = await tx.getAll(leagueRef.collection('members').doc(uid), leagueRef, db.doc(`users/${uid}`));
    const name = chosenName(user.data());
    if (member.exists && member.data()?.displayName !== name) tx.update(member.ref, { displayName: name });
    const ownerName = name || OWNER_UNNAMED;
    if (league.data()?.ownerId === uid && league.data()?.ownerName !== ownerName) tx.update(leagueRef, { ownerName });
  });
}

/**
 * Pure: the update that puts names into the rows of a table document. `nameOf` answers undefined for
 * a row to leave alone. Null when nothing changes.
 */
export function renameRows(doc: Doc | undefined, nameOf: (uid: string) => string | null | undefined): Doc | null {
  const patch: Doc = {};
  for (const field of ['entries', 'standings', 'champions', 'secondHalfChampions']) {
    const rows = doc?.[field];
    if (!Array.isArray(rows)) continue;
    let changed = false;
    const next = rows.map((r) => {
      const uid = (r as Doc | null)?.userId;
      const name = typeof uid === 'string' ? nameOf(uid) : undefined;
      if (name === undefined || ((r as Doc).displayName ?? null) === name) return r;
      changed = true;
      return { ...(r as Doc), displayName: name };
    });
    if (changed) patch[field] = next;
  }
  return Object.keys(patch).length ? patch : null;
}

export interface NameCounts { members: number; owners: number; tables: number; messages: number }

/**
 * Make every copied name in one league right: for one player (`only`, after a rename) or for
 * everybody (the clean-up script). Repeating it changes nothing. `names` is uid → chosen name.
 */
export async function syncLeagueNames(db: Db, leagueId: string, names: ReadonlyMap<string, string>, opts: { only?: string; apply: boolean }): Promise<NameCounts> {
  const { only, apply } = opts;
  const counts: NameCounts = { members: 0, owners: 0, tables: 0, messages: 0 };
  const leagueRef = db.doc(`leagues/${leagueId}`);
  const sub = (name: string) => leagueRef.collection(name);
  const of = (name: string, field: string) => (only ? sub(name).where(field, '==', only) : sub(name));

  // members first: scoring copies the name from there into the next table it writes
  const members = only ? [await sub('members').doc(only).get()] : (await sub('members').get()).docs;
  const league = (await leagueRef.get()).data();
  const ownerId = league?.ownerId;
  for (const m of members) {
    const name = names.get(m.id) ?? '';
    const memberOff = m.exists && m.data()?.displayName !== name;
    const ownerOff = ownerId === m.id && league?.ownerName !== (name || OWNER_UNNAMED);
    counts.members += Number(memberOff);
    counts.owners += Number(ownerOff);
    if (apply && (memberOff || ownerOff)) await publishMemberName(db, leagueId, m.id);
  }

  const rowName = (uid: string) => (only && uid !== only ? undefined : uid.startsWith('deleted-') ? undefined : names.get(uid) || null);
  for (const t of [...(await sub('raceResults').get()).docs, ...(await sub('seasons').get()).docs]) {
    if (!renameRows(t.data(), rowName)) continue;
    counts.tables++;
    // read again in a transaction: scoring rewrites this document and must not be undone by a stale copy
    if (apply) await db.runTransaction(async (tx) => {
      const patch = renameRows((await tx.get(t.ref)).data(), rowName);
      if (patch) tx.update(t.ref, patch as FirebaseFirestore.DocumentData);
    });
  }

  const teamNames = new Map<string, string>();
  if (!only) for (const t of (await db.collection('fantasyTeams').where('leagueId', '==', leagueId).get()).docs) {
    const { userId, name } = t.data();
    if (typeof userId === 'string' && typeof name === 'string' && !teamNames.has(userId)) teamNames.set(userId, name);
  }
  const label = (uid: unknown) => (typeof uid === 'string' && (names.get(uid) || teamNames.get(uid))) || PLAYER_UNNAMED;
  const writes: Array<[Ref, Doc]> = [];

  for (const a of (await sub('announcements').get()).docs) {
    const author = a.data().authorId;
    if ((!only || author === only) && a.data().authorName !== label(author)) writes.push([a.ref, { authorName: label(author) }]);
    const replies: Snap[] = only ? [await a.ref.collection('replies').doc(only).get()] : (await a.ref.collection('replies').get()).docs;
    for (const r of replies) if (r.exists && r.data()?.displayName !== label(r.id)) writes.push([r.ref, { displayName: label(r.id) }]);
  }

  const messages = (await of('messages', 'senderId').get()).docs;
  const senderOf = new Map(messages.map((m) => [m.id, m.data().senderId]));
  let quotes: Snap[] = messages;
  if (only) {
    quotes = [];
    const ids = [...senderOf.keys()];
    for (let i = 0; i < ids.length; i += QUOTE_PAGE) quotes.push(...(await sub('messages').where('replyTo.messageId', 'in', ids.slice(i, i + QUOTE_PAGE)).get()).docs);
  }
  for (const m of messages) if (m.data().senderName !== label(m.data().senderId)) writes.push([m.ref, { senderName: label(m.data().senderId) }]);
  for (const q of quotes) {
    const quoted = q.data()?.replyTo as Doc | undefined;
    // an empty id is a deleted player's message (F-212): it already says so
    if (!quoted?.messageId) continue;
    const name = label(senderOf.get(quoted.messageId as string));
    if (quoted.senderName !== name) writes.push([q.ref, { 'replyTo.senderName': name }]);
  }

  counts.messages = writes.length;
  for (let i = 0; apply && i < writes.length; i += PAGE) {
    const batch = db.batch();
    writes.slice(i, i + PAGE).forEach(([ref, patch]) => batch.update(ref, patch as FirebaseFirestore.DocumentData));
    await batch.commit();
  }
  return counts;
}

/**
 * After a rename: every league the player is or was in. One league failing does not stop the others;
 * it throws at the end, so the trigger runs it again. If the name changed while this ran, it goes
 * round again, so a slow run for an older name never has the last word.
 */
export async function publishProfileName(db: Db, uid: string): Promise<void> {
  const read = async () => chosenName((await db.doc(`users/${uid}`).get()).data());
  for (let name = await read(); name;) {
    let failed = 0;
    for (const leagueId of await leagueIdsOf(db, uid)) {
      try {
        await syncLeagueNames(db, leagueId, new Map([[uid, name]]), { only: uid, apply: true });
      } catch (e) {
        failed++;
        console.error('[profileName] league', leagueId, 'not renamed:', (e as Error)?.message);
      }
    }
    if (failed) throw new Error(`profile name not published in ${failed} league(s)`);
    const now = await read();
    if (now === name) return;
    name = now;
  }
}
