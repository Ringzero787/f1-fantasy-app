/**
 * The League tab's Copy button (F-192): the free part of the page (standings and the latest round
 * report) as plain text, ready to paste into a group chat. Pure. Paid sections (progression,
 * rivals, ownership, the league's Undercut calls) are never in it, so copying gives away nothing the
 * reader could not already see for free. Team names only, as the report headlines them: no
 * manager names, uids or emails.
 */
import { moveLabel, visibleRows, type StandingRow } from './leagueStandings';
import { signedPoints, type ReportCallout, type RoundReport } from './roundReport';

/** standings rows in the copy: the top ten, plus the viewer's row when it sits below them */
export const COPY_ROWS = 10;
export const COPY_LINK = 'pitwall.humannpc.com/league';

const pts = (n: number) => Math.abs(n).toLocaleString('en-US');
const signed = (n: number) => signedPoints(n).replace('-', '−');
/** the app's calloutNames says "You", which reads wrong once pasted to everyone else: the team, marked (me) */
// never the display name (the tile's headlineOf falls back to it): a result entry with no team name reads "A team"
const who = (p: { team: string; isMe: boolean }) => `${p.team || 'A team'}${p.isMe ? ' (me)' : ''}`;
export function copyNames(c: ReportCallout): string {
  const [a, b] = c.people;
  if (!a) return '';
  if (c.people.length === 1) return who(a);
  if (c.people.length === 2) return `${who(a)} & ${who(b)}`;
  return `${who(a)} & ${c.people.length - 1} others`;
}

export interface CopyInput {
  leagueName: string;
  /** season standings, already in the table's order */
  rows: StandingRow[];
  /** the latest scored round, or null before round 1 */
  report: RoundReport | null;
  /** "RD 25 · ABU DHABI", the report's round label */
  roundLabel: string | null;
  /** false when the league's results read was refused: then nothing is said about round 1 */
  resultsRead?: boolean;
}

export function leagueCopyText({ leagueName, rows, report, roundLabel, resultsRead = true }: CopyInput): string {
  const out: string[] = [];
  out.push(`🏁 ${leagueName}${roundLabel ? ` · standings after ${roundLabel}` : ' · standings'}`);
  const shown = visibleRows(rows, false, COPY_ROWS);
  shown.forEach((r, i) => {
    // "…" only where rows were skipped: the viewer at 11 follows the top ten directly
    const gap = i > 0 && rows.indexOf(r) > rows.indexOf(shown[i - 1]) + 1 ? '…\n' : '';
    const mv = r.move != null && r.move !== 0 ? ` ${moveLabel(r.move)}` : '';
    out.push(`${gap}${r.rank}. ${r.team}${r.me ? ' (me)' : ''} · ${pts(r.points)} pts${mv}`);
  });
  if (rows.length === 0) out.push('No approved members yet.');
  else if (rows.length > shown.length) out.push(`(${rows.length} teams in all)`);

  if (report && roundLabel) {
    out.push('', `Round report · ${roundLabel}`);
    const medal = ['🥇', '🥈', '🥉'];
    for (const p of report.podium) out.push(`${medal[p.rank - 1] ?? `${p.rank}.`} ${who(p)} ${signed(p.points)}`);
    if (!report.podium.length) out.push('Nobody scored above zero, so no podium.');
    const line = (title: string, c: ReportCallout | null, shown: (v: number) => string) => {
      if (c) out.push(`${title}: ${copyNames(c)} ${shown(c.value)}`);
    };
    line('Biggest climb', report.climb, (v) => `▲${pts(v)}`);
    line('Biggest drop', report.drop, (v) => `▼${pts(v)}`);
    line('Low score', report.lowScore, signed);
    line('Best value', report.mostEfficient, (v) => `${v.toFixed(1)} pts per $100`);
    line('Undercut hit', report.moonshotHit, signed);
    if (report.estimated) out.push('(Estimated: this round was rebuilt from race-day points.)');
  } else if (rows.length && resultsRead) {
    out.push('', 'The first round report comes after round 1.');
  }
  out.push('', COPY_LINK);
  return out.join('\n');
}
