/**
 * F-219: the chaser's Undercut. A POINTS call pays more the further the player is behind their
 * league's leader: `1 + maxBoost × min(1, gap / gapPoints)` times the model's own multiplier.
 *
 * It changes what a hit pays and nothing else: the stake at risk, the model's chance, the three
 * calls a season and the season cap are as before. CASH calls are never boosted, and neither is a
 * player who leads, plays without a league, or is not an approved member of it. The single-call cap
 * is checked on the unboosted reward (eligibility.ts), so the same stakes are open to everyone and
 * the boost is on top.
 *
 * The boost is worked out when the call is quoted and frozen with the quote, like every other term.
 * Off (boost 1) until `config/app.moonshot.chaserMaxBoost` is set.
 */
import type { MoonshotConfig, StakeCurrency } from './config';
import { memberSeasonTotal } from '../scoring/standingsFields';
import { isLiveMember } from '../scoring/leagueRaceResultsWriter';

export interface Chaser {
  /** what the multiplier is multiplied by; above 1 */
  boost: number;
  /** points behind the league leader when it was worked out */
  behind: number;
}

type ChaserConfig = Pick<MoonshotConfig, 'chaserMaxBoost' | 'chaserGapPoints'>;
const round2 = (x: number): number => Math.round(x * 100) / 100;

/** The boost for a gap, or null when there is none to give. */
export function chaserFor(cfg: ChaserConfig, behind: number): Chaser | null {
  if (!(cfg.chaserMaxBoost > 0) || !Number.isFinite(behind) || behind <= 0) return null;
  const boost = round2(1 + cfg.chaserMaxBoost * Math.min(1, behind / cfg.chaserGapPoints));
  return boost > 1 ? { boost, behind: Math.round(behind) } : null;
}

/** The multiplier a call is made at: the model's own, or that times the boost for a POINTS call. */
export const chasedMultiplier = (base: number, currency: StakeCurrency, chaser: Chaser | null): number =>
  currency === 'POINTS' && chaser ? round2(base * chaser.boost) : base;

interface MemberLike { id: string; exists?: boolean; data(): any }

/**
 * Points between the player and the best OTHER approved member; 0 when leading, null when the player
 * is not an approved member. `myPoints` comes from the player's teams, never from their member row:
 * a row starts at 0 when somebody joins and stays there until the next race is scored, so leaving
 * and rejoining would otherwise make the leader look like the last of the field.
 */
export function pointsBehindLeader(me: MemberLike, myPoints: number, top: MemberLike[]): number | null {
  const counts = (m: MemberLike): boolean => isLiveMember(m) && m.data()?.status !== 'pending';
  const points = (m: MemberLike): number => { const v = m.data()?.totalPoints; return typeof v === 'number' && Number.isFinite(v) ? v : 0; };
  if (!counts(me)) return null;
  return Math.max(0, ...top.filter((m) => m.id !== me.id && counts(m)).map((m) => points(m) - myPoints));
}

/** How many of the top rows are read: enough to step over a pending or leftover row at the top. */
export const LEADERS_READ = 5;

/** Three small reads, and none when the boost is off or the team is in no league. */
export async function loadChaser(db: FirebaseFirestore.Firestore, cfg: ChaserConfig, leagueId: unknown, uid: string): Promise<Chaser | null> {
  if (!(cfg.chaserMaxBoost > 0) || typeof leagueId !== 'string' || !leagueId || leagueId.includes('/')) return null;
  const members = db.collection('leagues').doc(leagueId).collection('members');
  const [me, top, teams] = await Promise.all([
    members.doc(uid).get(),
    members.orderBy('totalPoints', 'desc').limit(LEADERS_READ).get(),
    db.collection('fantasyTeams').where('userId', '==', uid).get(),
  ]);
  // the league table adds up all of a member's teams in the league
  const mine = teams.docs.map((d) => d.data()).filter((t) => t.leagueId === leagueId).reduce((sum, t) => sum + memberSeasonTotal(t), 0);
  const behind = pointsBehindLeader(me, mine, top.docs);
  return behind === null ? null : chaserFor(cfg, behind);
}
