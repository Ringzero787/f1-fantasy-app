/**
 * Join a league by its code and put the player's team in it: one path for the League Manager's
 * code entry and public search (F-175), so the two cannot drift. A join into a league that needs
 * approval leaves the player pending; the team is attached either way, as the manager always did.
 * F-223: the server does both at once; `attach` is for a server that cannot yet, and demo mode.
 */
import { useLeagueStore } from '../../store/league.store';
import { useTeamStore } from '../../store/team.store';

export async function joinByCodeAndAttach(code: string, userId: string, userName: string, teamId: string | undefined, attach: (leagueId: string) => Promise<void>): Promise<void> {
  const done = await useLeagueStore.getState().joinLeagueByCode(code, userId, userName, teamId);
  if (done) {
    const linked = <T extends { id: string }>(t: T): T => (done.teamLinked && t.id === teamId ? { ...t, leagueId: done.leagueId } : t);
    useTeamStore.setState((s) => ({ userTeams: s.userTeams.map(linked), currentTeam: s.currentTeam ? linked(s.currentTeam) : null }));
    return;
  }
  const joined = useLeagueStore.getState().currentLeague;
  if (joined) await attach(joined.id);
}
