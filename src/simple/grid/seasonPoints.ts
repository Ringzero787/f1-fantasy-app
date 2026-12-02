/**
 * A team's season total as the league table ranks it: active points + banked points + Moonshot
 * points. The same definition as the server's memberSeasonTotal (functions/src/scoring/
 * standingsFields.ts), which every member-total sync uses. moonshotPoints is a separate column
 * on the team (F-107), so a sum of totalPoints and lockedPoints alone left Moonshot results out
 * of SEASON PTS while the league table had them in.
 */
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function teamSeasonPoints(team: { totalPoints?: unknown; lockedPoints?: unknown; moonshotPoints?: unknown }): number {
  return num(team.totalPoints) + num(team.lockedPoints) + num(team.moonshotPoints);
}
