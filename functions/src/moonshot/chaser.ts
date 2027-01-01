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

/** Points between `uid` and the best approved member; 0 when leading, null when `uid` is not an approved member. */
export function pointsBehindLeader(me: MemberLike, top: MemberLike[]): number | null {
  const counts = (m: MemberLike): boolean => isLiveMember(m) && m.data()?.status !== 'pending';
  const points = (m: MemberLike): number => { const v = m.data()?.totalPoints; return typeof v === 'number' && Number.isFinite(v) ? v : 0; };
  if (!counts(me)) return null;
  return Math.max(0, ...top.filter(counts).map((m) => points(m) - points(me)));
}

/** How many of the top rows are read: enough to step over a pending or leftover row at the top. */
export const LEADERS_READ = 5;

/** Two small reads, and none when the boost is off or the team is in no league. */
export async function loadChaser(db: FirebaseFirestore.Firestore, cfg: ChaserConfig, leagueId: unknown, uid: string): Promise<Chaser | null> {
  if (!(cfg.chaserMaxBoost > 0) || typeof leagueId !== 'string' || !leagueId || leagueId.includes('/')) return null;
  const members = db.collection('leagues').doc(leagueId).collection('members');
  const [me, top] = await Promise.all([members.doc(uid).get(), members.orderBy('totalPoints', 'desc').limit(LEADERS_READ).get()]);
  const behind = pointsBehindLeader(me, top.docs);
  return behind === null ? null : chaserFor(cfg, behind);
}
