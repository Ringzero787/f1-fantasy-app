/**
 * Which league a new team joins (F-187). Before this, the simple UI created every team with no
 * league and dropped the LEAGUE CODE field, so a player who made or joined a league before making
 * their team was never in it: their table showed them on 0 all season (F-186 repaired three).
 */

/** A code the player typed, normalised, or null when the field was left empty. */
export function normaliseLeagueCode(code: string | undefined | null): string | null {
  const c = (code ?? '').trim().toUpperCase();
  return c.length ? c : null;
}

/**
 * With no code: the one league the player is an approved member of that none of their teams plays
 * in, else none. Two or more candidates is a choice the player has to make (LEAGUE → JOIN), so
 * nothing is guessed; a league still waiting on the owner's approval is not a candidate.
 */
export function leagueForNewTeam(
  leagueIds: string[],
  pendingLeagueIds: string[],
  teamLeagueIds: Array<string | null | undefined>,
): string | null {
  const taken = new Set(teamLeagueIds.filter((id): id is string => !!id));
  const pending = new Set(pendingLeagueIds);
  const open = [...new Set(leagueIds)].filter((id) => !taken.has(id) && !pending.has(id));
  return open.length === 1 ? open[0] : null;
}
