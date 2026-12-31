import type { FantasyTeam } from '../types';
import { readSaved, writeSaved } from '../utils/savedCopy';

/**
 * F-216: the league's lineups as the standings read last saw them, so a member's team opens at once
 * and offline. The standings already download these documents; this keeps them. Firestore rules let
 * only the league's members read them, and signing out, leaving the league or changing account clears them.
 */
const key = (leagueId: string) => `league:${leagueId}:teams`;

export function saveLeagueTeams(leagueId: string, teams: ReadonlyArray<{ id: string; data: Record<string, unknown> }>, since: number): void {
  void writeSaved(key(leagueId), teams.map(({ id, data }) => ({ ...data, id, constructor: data['constructor'] && typeof data['constructor'] === 'object' ? data['constructor'] : null })), since);
}

export async function savedMemberTeam(leagueId: string, userId: string): Promise<FantasyTeam | null> {
  const teams = await readSaved<FantasyTeam[]>(key(leagueId));
  return Array.isArray(teams) ? teams.find((t) => t?.userId === userId) ?? null : null;
}
