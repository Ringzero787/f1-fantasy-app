/**
 * The LEAGUE tab's one SUMMARY row and the SUMMARY page's round-report row (owner request
 * 2026-11-30). Pure, so the labels are tested without React.
 */

/** `SUMMARY · RD 24 · QATAR`, or just `SUMMARY` before any round has a recorded leaderboard. */
export function summaryRowLabel(prefix: string, raceLabel: string | null | undefined): string {
  return raceLabel ? `${prefix} · ${raceLabel}` : prefix;
}

/** Whether the tab shows the owner's MANAGE link: the owner, outside demo mode, once approved. */
export function manageLinkVisible(o: { isOwner: boolean; demo: boolean; pending: boolean }): boolean {
  return o.isOwner && !o.demo && !o.pending;
}
