import type { LeagueAnnouncement } from '../../types';

/** The limit the older owner screen has always used. */
export const ANNOUNCEMENT_MAX = 500;

export const announcementReady = (text: string): boolean => text.trim().length > 0 && text.trim().length <= ANNOUNCEMENT_MAX;

/** The one announcement to show for a league: a member's stays hidden once put away, the owner always sees theirs. */
export function announcementFor(active: LeagueAnnouncement[], dismissedIds: string[], leagueId: string, isOwner: boolean): LeagueAnnouncement | null {
  return active.find((a) => a.leagueId === leagueId && a.isActive && (isOwner || !dismissedIds.includes(a.id))) ?? null;
}

/** The league a tapped notification is about, when the LEAGUE tab is where it belongs; else null. */
export function leagueToOpen(data: unknown): string | null {
  const d = (data ?? {}) as { type?: unknown; leagueId?: unknown };
  return (d.type === 'announcement' || d.type === 'join_request') && typeof d.leagueId === 'string' && d.leagueId ? d.leagueId : null;
}
