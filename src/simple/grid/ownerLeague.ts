/**
 * F-181: the owner's way into league size and Charter from the LEAGUE tab — the pure parts.
 * Which league the manager opens, who sees the owner card, and the count copy on the card and on
 * the manager's LEAGUE SIZE row.
 */
import type { League } from '../../types';
import { approvalCap } from './charter';

/** Approved members: the members loaded for the league, or the league's stored count if that is higher. */
export function approvedCount(members: ReadonlyArray<{ leagueId: string }>, league: Pick<League, 'id' | 'memberCount'>): number {
  return Math.max(members.filter((m) => m.leagueId === league.id).length, league.memberCount || 0);
}

/** The league's effective size: the cap the owner approves against (22 + paid slots while chartered, else maxMembers). */
export function leagueCapacity(league: Parameters<typeof approvalCap>[0], now: number): number {
  return approvalCap(league, now);
}

/** The owner card shows for the league's owner, signed in (not demo), once approved into it. */
export function ownerCardVisible(o: { isOwner: boolean; demo: boolean; pending: boolean }): boolean {
  return o.isOwner && !o.demo && !o.pending;
}

/** `LEAGUE · 7/22 PLAYERS · MANAGE ›` */
export function ownerCardLabel(count: number, max: number): string {
  return `LEAGUE · ${count}/${max} PLAYERS · MANAGE ›`;
}

/** The LEAGUE SIZE row value: `7/22 · +3 · $4.99`. */
export function leagueSizeValue(count: number, max: number, slotsPerPack: number, price: string): string {
  return `${count}/${max} · +${slotsPerPack} · ${price}`;
}

/**
 * The league the manager shows: the one named in the route (the LEAGUE tab's card and header pass
 * it) when the user has it, else the active team's, else the first.
 */
export function managedLeague<L extends { id: string }>(leagues: ReadonlyArray<L>, routeLeagueId: string | null | undefined, teamLeagueId: string | null | undefined): L | null {
  if (routeLeagueId) {
    const routed = leagues.find((l) => l.id === routeLeagueId);
    if (routed) return routed;
  }
  if (teamLeagueId) return leagues.find((l) => l.id === teamLeagueId) ?? null;
  return leagues[0] ?? null;
}
