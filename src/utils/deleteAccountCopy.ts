/**
 * F-213: what the "Delete account?" confirmation says.
 *
 * Since F-212 the server deletes every league an account owns when the account is deleted, for
 * all of its members. So the confirmation names those leagues. When the app knows of none (it may
 * simply not have loaded them), it says so in general terms instead of saying nothing.
 */

export interface OwnedLeague {
  name: string;
  /** undefined when the app holds no usable count */
  members?: number;
}

/** How many leagues the confirmation names before it says "and N more". */
export const DELETE_ACCOUNT_NAMED_LEAGUES = 3;

/** The leagues in the app's list that this account owns. */
export function ownedLeagues(leagues: unknown, userId: string | null | undefined): OwnedLeague[] {
  if (!userId || !Array.isArray(leagues)) return [];
  const out: OwnedLeague[] = [];
  for (const l of leagues) {
    if (typeof l !== 'object' || l === null) continue;
    const { ownerId, name, memberCount } = l as { ownerId?: unknown; name?: unknown; memberCount?: unknown };
    if (ownerId !== userId) continue;
    const label = typeof name === 'string' && name.trim() ? name.trim() : 'Unnamed league';
    const members = typeof memberCount === 'number' && Number.isInteger(memberCount) && memberCount > 0 ? memberCount : undefined;
    out.push({ name: label, members });
  }
  return out;
}

function leagueLabel(l: OwnedLeague): string {
  if (l.members === undefined) return l.name;
  return `${l.name} (${l.members} ${l.members === 1 ? 'member' : 'members'})`;
}

function joined(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The body of the confirmation. */
export function deleteAccountMessage(leagues: unknown, userId: string | null | undefined): string {
  const base = 'This permanently deletes your account, your teams and your chat messages. It cannot be undone.';
  const owned = ownedLeagues(leagues, userId);
  if (owned.length === 0) return `${base}\n\nAny league you own is deleted too, for everyone in it.`;
  if (owned.length === 1) {
    return `${base}\n\nYou own ${leagueLabel(owned[0])}. Deleting your account deletes that league for everyone in it, with its standings and chat.`;
  }
  const named = owned.slice(0, DELETE_ACCOUNT_NAMED_LEAGUES).map(leagueLabel);
  const rest = owned.length - named.length;
  if (rest > 0) named.push(`${rest} more`);
  return `${base}\n\nYou own ${owned.length} leagues: ${joined(named)}. Deleting your account deletes them for everyone in them, with their standings and chat.`;
}

/** Thrown by the app itself when the device holds no sign-in for the account it was asked to delete. */
export const NOT_SIGNED_IN = 'undercut/not-signed-in';

/** What to tell the player when the deletion did not happen. */
export function deleteAccountError(e: unknown): string {
  const code = typeof e === 'object' && e !== null ? (e as { code?: unknown }).code : undefined;
  if (code === NOT_SIGNED_IN || code === 'auth/user-token-expired') {
    return 'This device is no longer signed in to the account. Sign out, sign in again, then delete your account. Nothing was deleted.';
  }
  if (code === 'auth/requires-recent-login') {
    return 'For your security, deleting an account needs a recent sign-in. Sign out, sign in again, then delete your account. Nothing was deleted.';
  }
  if (code === 'auth/network-request-failed') return 'No connection. Nothing was deleted; try again when you are online.';
  return 'The account could not be deleted. Nothing was deleted; please try again.';
}
