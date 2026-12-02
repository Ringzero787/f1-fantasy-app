import { useMemo } from 'react';
import { useTeamStore } from '../../store/team.store';
import { useAuthStore } from '../../store/auth.store';
import { useLeagueStore } from '../../store/league.store';
import { leagueForNewTeam, normaliseLeagueCode } from '../grid/newTeamLeague';
import { BUDGET, TEAM_SIZE } from '../../config/constants';
import type { FantasyTeam } from '../../types';

const MAX_TEAMS = 2;

/**
 * Simplified team hook for Undercut Simple.
 * Supports up to 2 teams with a toggle.
 */
export function useSimpleTeam() {
  const user = useAuthStore((s) => s.user);
  const userTeams = useTeamStore((s) => s.userTeams);
  const currentTeam = useTeamStore((s) => s.currentTeam);
  const selectTeam = useTeamStore((s) => s.selectTeam);
  const createTeamStore = useTeamStore((s) => s.createTeam);
  const addDriver = useTeamStore((s) => s.addDriver);
  const removeDriver = useTeamStore((s) => s.removeDriver);
  const setConstructor = useTeamStore((s) => s.setConstructor);
  const removeConstructor = useTeamStore((s) => s.removeConstructor);
  const setAce = useTeamStore((s) => s.setAce);
  const setAceConstructor = useTeamStore((s) => s.setAceConstructor);
  const clearAce = useTeamStore((s) => s.clearAce);
  const loadUserTeams = useTeamStore((s) => s.loadUserTeams);
  const syncToFirebase = useTeamStore((s) => s.syncToFirebase);
  const fullSyncToFirebase = useTeamStore((s) => s.fullSyncToFirebase);
  const assignTeamToLeague = useTeamStore((s) => s.assignTeamToLeague);
  const updateTeamName = useTeamStore((s) => s.updateTeamName);

  // Always use the current team, or fall back to first team
  const team: FantasyTeam | null = useMemo(() => {
    if (currentTeam) return currentTeam;
    if (userTeams.length > 0) {
      selectTeam(userTeams[0].id);
      return userTeams[0];
    }
    return null;
  }, [currentTeam, userTeams]);

  const teamConstructor = useMemo(() => {
    if (!team) return null;
    const c = (team as Record<string, any>)['constructor'];
    return typeof c === 'object' && c !== null ? c : null;
  }, [team]);

  const driversCount = team?.drivers?.length ?? 0;
  const isFull = driversCount === TEAM_SIZE && !!teamConstructor;
  const budget = team?.budget ?? BUDGET;

  // Multi-team support (max 2) — deduplicate by league so toggle switches between leagues
  const leagueTeams = useMemo(() => {
    const seen = new Set<string>();
    const result: typeof userTeams = [];
    for (const t of userTeams) {
      const key = t.leagueId || t.id; // solo teams use their own id as key
      if (!seen.has(key)) {
        seen.add(key);
        result.push(t);
      }
    }
    return result.slice(0, MAX_TEAMS);
  }, [userTeams]);

  const teamCount = leagueTeams.length;
  const canCreateSecondTeam = leagueTeams.length < MAX_TEAMS;
  const activeTeamIndex = useMemo(() => {
    if (!team) return 0;
    const idx = leagueTeams.findIndex(t => t.id === team.id);
    return idx >= 0 ? idx : 0;
  }, [team, leagueTeams]);

  return {
    team,
    teamConstructor,
    /** the switcher's teams in order (one per league, two at most) */
    leagueTeams,
    driversCount,
    isFull,
    budget,
    hasTeam: !!team,
    userId: user?.id ?? null,

    // Multi-team
    teamCount,
    activeTeamIndex,
    canCreateSecondTeam,
    maxTeams: MAX_TEAMS,
    switchTeam: (index: number) => {
      if (index >= 0 && index < leagueTeams.length) {
        selectTeam(leagueTeams[index].id);
      }
    },

    // Team creation
    // F-187: the new team joins a league. With a LEAGUE CODE, that league (joined first, so a wrong
    // code creates nothing); without one, the one league the player is in that none of their teams
    // plays in. The league list is read fresh: a stale list only means no link, as before.
    createTeam: async (name: string, leagueCode?: string) => {
      if (!user) throw new Error('Not authenticated');
      if (userTeams.length >= MAX_TEAMS) throw new Error('Maximum 2 teams');
      const leagues = useLeagueStore.getState();
      const code = normaliseLeagueCode(leagueCode);
      let leagueId: string | null = null;
      if (code) {
        const known = leagues.leagues.find((l) => (l.inviteCode ?? '').toUpperCase() === code);
        if (known) leagueId = known.id;
        else {
          await leagues.joinLeagueByCode(code, user.id, user.displayName ?? 'Player');
          leagueId = useLeagueStore.getState().currentLeague?.id ?? null;
        }
        if (leagueId && userTeams.some((t) => t.leagueId === leagueId)) throw new Error('You already have a team in that league');
      } else if (!useAuthStore.getState().isDemoMode) {
        await leagues.loadUserLeagues(user.id).catch(() => {});
        const fresh = useLeagueStore.getState();
        leagueId = leagueForNewTeam(fresh.leagues.map((l) => l.id), fresh.pendingLeagueIds, userTeams.map((t) => t.leagueId));
      }
      const newTeam = await createTeamStore(user.id, leagueId, name);
      await syncToFirebase();
      return newTeam;
    },

    // Driver management
    addDriver,
    removeDriver,
    setConstructor,
    removeConstructor,

    // Ace management
    setAce,
    setAceConstructor,
    clearAce,

    // Team management
    updateTeamName,

    // League
    assignTeamToLeague,

    // Sync
    loadUserTeams: () => user ? loadUserTeams(user.id) : Promise.resolve(),
    syncToFirebase,
    fullSyncToFirebase,
  };
}
