/**
 * F-219: the automatic Ace. A team that reaches the lock without an Ace gets one, as an empty seat
 * already gets a driver (autoFill.ts). In the 2026 races a team with no Ace scored about 15 points
 * a race less than the same team with one, and the players who never set it were the casual ones.
 *
 * The player's own choice always stands. Only three cases are filled: no Ace at all, an Ace that is
 * no longer on the roster or is now over the price line (scoring would ignore it), and an Ace this
 * module set at an earlier round, which is chosen again for the new one. The player can still
 * change it until the Ace itself locks.
 *
 * The pick is the highest expected score by price, because from 2027 a price IS the expected score
 * (F-195). A constructor is priced at the average of its two drivers and scores the sum of both, so
 * it counts double. On only when `config/gameRules.autoAce` is true.
 */
import * as admin from 'firebase-admin';
import { getTeamCtor, rosterDrivers } from './autoFill';

export interface AutoAcePlan { kind: 'driver' | 'constructor'; id: string }

export const autoAceEnabled = (gameRules: unknown): boolean =>
  (gameRules as Record<string, unknown> | null | undefined)?.autoAce === true;

const priceOf = (e: Record<string, any>): number => {
  const p = typeof e.currentPrice === 'number' ? e.currentPrice : e.purchasePrice;
  return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : 0;
};

/** The Ace to set, or null when the player's own stands or nothing on the roster can be one. */
export function planAutoAce(team: Record<string, any>, maxPrice: number): AutoAcePlan | null {
  const options = rosterDrivers(team).map((d) => ({ kind: 'driver' as const, id: d.driverId as string, price: priceOf(d), expected: priceOf(d) }));
  const ctor = getTeamCtor(team);
  const all: Array<AutoAcePlan & { price: number; expected: number }> = [
    ...options,
    ...(ctor ? [{ kind: 'constructor' as const, id: ctor.constructorId as string, price: priceOf(ctor), expected: priceOf(ctor) * 2 }] : []),
  ].filter((o) => o.price > 0 && o.price <= maxPrice);

  const set: AutoAcePlan | null = team.aceDriverId ? { kind: 'driver', id: team.aceDriverId }
    : team.aceConstructorId ? { kind: 'constructor', id: team.aceConstructorId } : null;
  const same = (a: AutoAcePlan, b: AutoAcePlan): boolean => a.kind === b.kind && a.id === b.id;
  const automatic = !!set && !!team.autoAce && same(set, team.autoAce);
  if (set && !automatic && all.some((o) => same(o, set))) return null;

  // ties go by id, so that a rerun picks the same one
  const best = all.sort((a, b) => b.expected - a.expected || (a.id < b.id ? -1 : 1))[0];
  if (!best || (set && same(best, set))) return null;
  return { kind: best.kind, id: best.id };
}

/** The fields that apply a plan: one Ace per team, so the other field is cleared. */
export const autoAceWrite = (plan: AutoAcePlan, raceId: string): { aceDriverId: string | null; aceConstructorId: string | null; autoAce: AutoAcePlan & { raceId: string } } => ({
  aceDriverId: plan.kind === 'driver' ? plan.id : null,
  aceConstructorId: plan.kind === 'constructor' ? plan.id : null,
  autoAce: { kind: plan.kind, id: plan.id, raceId },
});

/**
 * Re-reads the team inside the transaction, so an Ace the player sets in the last minute wins.
 * `untilMs` is when this weekend's Ace freezes; past it nothing is set, by anyone.
 */
export async function autoAceTeamTx(
  db: admin.firestore.Firestore,
  ref: FirebaseFirestore.DocumentReference,
  maxPrice: number,
  raceId: string,
  untilMs: number,
): Promise<AutoAcePlan | null> {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || Date.now() >= untilMs) return null;
    const team = snap.data() as Record<string, any>;
    if (team.isLocked) return null;
    const plan = planAutoAce(team, maxPrice);
    if (plan) tx.update(ref, autoAceWrite(plan, raceId));
    return plan;
  });
}
