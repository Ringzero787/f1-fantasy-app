/**
 * F-187: createTeamSecure writes with the Admin SDK, so no rule stops a caller naming any league id
 * it knows. A new team may go into a league only when that league exists and the caller owns it or
 * has a member doc there. A member waiting on approval counts: joining by code with a team has
 * always linked the team while the owner decides (src/simple/grid/joinLeague.ts), and a team left
 * unlinked then would never be linked after approval.
 */
export function mayCreateTeamInLeague(
  uid: string,
  league: { exists: boolean; ownerId?: unknown },
  member: { exists: boolean },
): boolean {
  if (!league.exists) return false;
  return league.ownerId === uid || member.exists;
}
