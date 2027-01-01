/**
 * F-219: the automatic Ace. A team that reaches the lock without an Ace gets one, as an empty seat
 * already gets a driver (autoFill.ts). In the 2026 races a team with no Ace scored about 15 points
 * a race less than the same team with one, and the players who never set it were the casual ones.
 *
 * A usable Ace always stands, whoever set it. Only a missing one is filled, or one that scoring would
 * ignore: no longer on the roster, or now over the price line. `autoAce` records what was set; once
 * the race is scored, `aceAfterRace` takes that Ace off again, so the next round starts open and an
 * Ace found at the next lock is the player's. The player can change it until the Ace itself locks.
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

  const usable = (kind: AutoAcePlan['kind'], id: unknown): boolean => !!id && all.some((o) => o.kind === kind && o.id === id);
  if (usable('driver', team.aceDriverId) || usable('constructor', team.aceConstructorId)) return null;

  // ties go by id, so that a rerun picks the same one
  const best = all.sort((a, b) => b.expected - a.expected || (a.id < b.id ? -1 : 1))[0];
  return best ? { kind: best.kind, id: best.id } : null;
}

/** The fields that apply a plan: one Ace per team, so the other field is cleared. */
export const autoAceWrite = (plan: AutoAcePlan, raceId: string): { aceDriverId: string | null; aceConstructorId: string | null; autoAce: AutoAcePlan & { raceId: string } } => ({
  aceDriverId: plan.kind === 'driver' ? plan.id : null,
  aceConstructorId: plan.kind === 'constructor' ? plan.id : null,
  autoAce: { kind: plan.kind, id: plan.id, raceId },
});

/**
 * A scored team's Ace going into the next round: an automatic one is taken off, a player's stays.
 * Corrections re-grade from the race snapshot, which keeps the Ace the race was scored with.
 */
export function aceAfterRace(team: { autoAce?: AutoAcePlan | null }, driverId: string | undefined, constructorId: string | undefined): { driverId?: string; constructorId?: string } {
  const auto = team.autoAce;
  return {
    driverId: auto?.kind === 'driver' && auto.id === driverId ? undefined : driverId,
    constructorId: auto?.kind === 'constructor' && auto.id === constructorId ? undefined : constructorId,
  };
}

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
