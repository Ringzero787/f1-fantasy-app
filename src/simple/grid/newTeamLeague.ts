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

export interface LeagueRef { id: string; inviteCode?: string | null }

export interface ChooseDeps {
  /** a LEAGUE CODE as typed, or nothing */
  code: string | undefined | null;
  demo: boolean;
  /** leagueId of each team the player already has */
  teamLeagueIds: Array<string | null | undefined>;
  /** a fresh read of the player's leagues; ok is false when the read failed (the list is then stale) */
  loadLeagues: () => Promise<{ ok: boolean; leagues: LeagueRef[]; pendingLeagueIds: string[] }>;
  /** joins by code and returns the league joined (approved or waiting on approval) */
  joinByCode: (code: string) => Promise<string | null>;
  /** the league a code belongs to, for a player the server already counts as a member */
  findByCode: (code: string) => Promise<LeagueRef | null>;
}

const ALREADY_MEMBER = /already a member/i;

/**
 * The league a new team is created in, or null (F-187). Throws, before any team exists, on a wrong
 * code or a code for a league one of the player's teams already plays in.
 *
 * A typed code is the player's own choice, so its league is used even while the owner has still to
 * approve them (the same as joining from LEAGUE with a team); without a code nothing is guessed:
 * only a fresh, successful read with exactly one open approved league links. Demo mode links nothing.
 */
export async function chooseNewTeamLeague(d: ChooseDeps): Promise<string | null> {
  if (d.demo) return null;
  const code = normaliseLeagueCode(d.code);
  const fresh = await d.loadLeagues();
  if (!code) return fresh.ok ? leagueForNewTeam(fresh.leagues.map((l) => l.id), fresh.pendingLeagueIds, d.teamLeagueIds) : null;

  let leagueId = fresh.leagues.find((l) => (l.inviteCode ?? '').toUpperCase() === code)?.id ?? null;
  if (!leagueId) {
    try {
      leagueId = await d.joinByCode(code);
    } catch (e) {
      // the list was stale or did not load, but the server already has them in that league
      if (!(e instanceof Error && ALREADY_MEMBER.test(e.message))) throw e;
      leagueId = (await d.findByCode(code))?.id ?? null;
      if (!leagueId) throw e;
    }
  }
  if (leagueId && d.teamLeagueIds.includes(leagueId)) throw new Error('You already have a team in that league');
  return leagueId;
}
