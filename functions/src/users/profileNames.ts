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
import { chosenName, chosenNow } from './chosenName';
import { PAGE, QUOTE_PAGE, leagueIdsOf } from './deleteUserTraces';

export { chosenName, chosenNow };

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

/** Characters that show as nothing, or as a blank: the name without them is the name people see. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u2800]/gu;
/** Letters that look like a Latin one (lower case), by the Latin letter they stand for. */
const LOOKALIKES: Record<string, string> = {
  a: 'аαɑᴀ', b: 'вьβʙ', c: 'сϲᴄ', d: 'ԁᴅ', e: 'еεєᴇ', g: 'ɡɢ', h: 'нһʜ', i: 'іιıɩӏlᴊɪʟ1|', j: 'јϳ', k: 'кκᴋ', m: 'мᴍ', n: 'пηոɴ', o: 'оοօσᴏ0',
  p: 'рρᴘ', q: 'ԛ', r: 'гʀ', s: 'ѕꜱ', t: 'тτᴛ', u: 'υսᴜ', v: 'ѵνᴠ', w: 'ԝωᴡ', x: 'хχ', y: 'уүγʏ', z: 'ᴢζ',
};
const LATIN_FOR = new Map(Object.entries(LOOKALIKES).flatMap(([latin, like]) => [...like].map((c) => [c, latin] as const)));
/** The name with case, accents, punctuation and look-alike letters taken out. Spaces stay. Never shown. */
const fold = (name: string): string => [...name.replace(INVISIBLE, '').normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')]
  .map((c) => LATIN_FOR.get(c) ?? c).join('').replace(/[^\p{L}\p{M}\p{N}\s]/gu, '');
const squash = (name: string): string => fold(name).replace(/\s+/g, '');
/** One word that mixes Latin letters with an alphabet that resembles them. Japanese beside Latin is ordinary. */
const mixesAlphabets = (name: string): boolean => (name.match(/[\p{L}\p{M}]+/gu) ?? []).some((word) =>
  [/\p{Script=Latin}/u, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Armenian}/u, /\p{Script=Cherokee}/u].filter((s) => s.test(word)).length > 1);
/** Names that would read as the game itself speaking, or as the stand-ins above. */
const RESERVED = new Set(['player', 'owner', 'the owner', 'deleted player', 'former member', 'league member', 'admin', 'moderator', 'support', 'undercut', 'the undercut', 'undercut support'].map(squash));

/** Two names that read alike are the same name: see `fold`. */
export const profileNameKey = (name: string): string => createHash('sha256').update(squash(name)).digest('hex');

/** The cleaned name, or null when it cannot be used. `blocked` is `config/nameRules.blockedWords`. */
export function acceptProfileName(raw: unknown, blocked: unknown = []): string | null {
  const name = normalizeDisplayName(typeof raw === 'string' ? raw.replace(INVISIBLE, '') : raw);
  if (!name || !/[\p{L}\p{N}]/u.test(name) || mixesAlphabets(name.normalize('NFKC'))) return null;
  const read = fold(name);
  const words = Array.isArray(blocked) ? blocked.map((w) => (typeof w === 'string' ? fold(w).trim() : '')).filter(Boolean) : [];
  return RESERVED.has(squash(name)) || words.some((w) => read.includes(w)) ? null : name;
}

export class NameTaken extends Error {}

/**
 * Give the name to this player and take back every other one they hold: found by account, not through
 * the users document, which its owner can delete. Throws NameTaken. Saving the same name again writes
 * the claim again, so the trigger goes over every league once more and repairs what was missed.
 */
export async function claimProfileName(db: Db, uid: string, name: string): Promise<void> {
  const claims = db.collection(PROFILE_NAMES);
  const claimRef = claims.doc(profileNameKey(name));
  const userRef = db.doc(`users/${uid}`);
  await db.runTransaction(async (tx) => {
    const [claim, held] = await Promise.all([tx.get(claimRef), tx.get(claims.where('uid', '==', uid))]);
    if (claim.exists && claim.data()?.uid !== uid) throw new NameTaken();
    for (const d of held.docs) if (d.id !== claimRef.id) tx.delete(d.ref);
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

const rowUids = (doc: Doc | undefined): unknown[] => ['entries', 'standings', 'champions', 'secondHalfChampions']
  .flatMap((f) => (Array.isArray(doc?.[f]) ? (doc![f] as Array<Doc | null>).map((r) => r?.userId) : []));

export interface NameCounts { members: number; owners: number; tables: number; messages: number }

/**
 * Make every copied name in one league right: for one player (`only`, after a rename) or for
 * everybody (the clean-up script). Repeating it changes nothing. `names` is uid → chosen name, and
 * only finds what is wrong: each write reads the names again, so one chosen meanwhile is kept.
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
      const table = (await tx.get(t.ref)).data();
      const now = await chosenNow(db, tx, only ? [only] : rowUids(table));
      const patch = renameRows(table, (uid) => (rowName(uid) === undefined ? undefined : now.get(uid) || null));
      if (patch) tx.update(t.ref, patch as FirebaseFirestore.DocumentData);
    });
  }

  const teamNames = new Map<string, string>();
  if (!only) for (const t of (await db.collection('fantasyTeams').where('leagueId', '==', leagueId).get()).docs) {
    const { userId, name } = t.data();
    if (typeof userId === 'string' && typeof name === 'string' && !teamNames.has(userId)) teamNames.set(userId, name);
  }
  const label = (uid: unknown) => (typeof uid === 'string' && (names.get(uid) || teamNames.get(uid))) || PLAYER_UNNAMED;
  // [document, field, whose name, the message it quotes]
  const writes: Array<[Ref, string, unknown, unknown?]> = [];

  for (const a of (await sub('announcements').get()).docs) {
    const author = a.data().authorId;
    if ((!only || author === only) && a.data().authorName !== label(author)) writes.push([a.ref, 'authorName', author]);
    const replies: Snap[] = only ? [await a.ref.collection('replies').doc(only).get()] : (await a.ref.collection('replies').get()).docs;
    for (const r of replies) if (r.exists && r.data()?.displayName !== label(r.id)) writes.push([r.ref, 'displayName', r.id]);
  }

  const messages = (await of('messages', 'senderId').get()).docs;
  const senderOf = new Map(messages.map((m) => [m.id, m.data().senderId]));
  let quotes: Snap[] = messages;
  if (only) {
    quotes = [];
    const ids = [...senderOf.keys()];
    for (let i = 0; i < ids.length; i += QUOTE_PAGE) quotes.push(...(await sub('messages').where('replyTo.messageId', 'in', ids.slice(i, i + QUOTE_PAGE)).get()).docs);
  }
  for (const m of messages) if (m.data().senderName !== label(m.data().senderId)) writes.push([m.ref, 'senderName', m.data().senderId]);
  for (const q of quotes) {
    const quoted = q.data()?.replyTo as Doc | undefined;
    // an empty id is a deleted player's message (F-212): it already says so
    if (!quoted?.messageId) continue;
    const sender = senderOf.get(quoted.messageId as string);
    if (quoted.senderName !== label(sender)) writes.push([q.ref, 'replyTo.senderName', sender, quoted.messageId]);
  }

  counts.messages = writes.length;
  for (let i = 0; apply && i < writes.length; i += PAGE) {
    const page = writes.slice(i, i + PAGE);
    await db.runTransaction(async (tx) => {
      const docs = await tx.getAll(...page.map(([ref]) => ref));
      const now = await chosenNow(db, tx, page.map(([, , uid]) => uid));
      page.forEach(([ref, field, uid, quotedId], k) => {
        // taken down, or its quote cleared, since it was listed
        if (!docs[k].exists || (quotedId && docs[k].get('replyTo.messageId') !== quotedId)) return;
        const name = now.get(uid as string) || teamNames.get(uid as string) || PLAYER_UNNAMED;
        if (docs[k].get(field) !== name) tx.update(ref, { [field]: name });
      });
    });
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
