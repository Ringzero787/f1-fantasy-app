// F-185: decide which league links the start-up prune may clear. The local league list missing a
// league is only a hint; a link is cleared only when the server says the league document is gone.

type Linked = { leagueId?: string | null } | null | undefined;

/** League ids that teams link to but the local league list does not know. */
export function suspectLeagueIds(teams: Linked[], known: Set<string>): string[] {
  const ids = new Set<string>();
  for (const t of teams) {
    const id = t?.leagueId;
    if (id && !known.has(id)) ids.add(id);
  }
  return Array.from(ids);
}

/**
 * The suspects the server confirms do not exist. `exists` must read from the server; a throw
 * (offline, refused, timeout) keeps the link.
 */
export async function confirmGoneLeagues(
  ids: string[],
  exists: (id: string) => Promise<boolean>,
): Promise<Set<string>> {
  const gone = new Set<string>();
  for (const id of ids) {
    try {
      if (!(await exists(id))) gone.add(id);
    } catch {
      // unknown: keep the link
    }
  }
  return gone;
}
