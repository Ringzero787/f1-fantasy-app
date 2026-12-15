/**
 * F-195: reads what the expected-points model needs and returns the board for one round.
 * The model itself is pure (expectedPrices.ts); this is the only part that touches Firestore.
 */
import * as admin from 'firebase-admin';
import { GRID_SIZE } from '../scoring/scoringCore';
import { raceSeason } from '../season/current';
import { Board, BoardDriver, HistoryRace, historyBefore, historyRace, priceBoard } from './expectedPrices';

export const EXPECTED_MODEL = 'expected';

/** True when the season is priced by the expected-points model (`seasons/{id}.priceModel`, written by the season wipe). */
export const usesExpectedModel = (season: Record<string, unknown> | undefined): boolean => season?.priceModel === EXPECTED_MODEL;

/** Round 1's driver total, the start of the budget path; null when the season has none yet. */
export function baseTotalOf(season: Record<string, unknown> | undefined): number | null {
  const v = (season?.priceBase as Record<string, unknown> | undefined)?.driverTotal;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

/** The completed races of `season` and the season before it, with corrected classifications where one is on record. */
export async function loadHistory(db: admin.firestore.Firestore, season: string): Promise<HistoryRace[]> {
  const wanted = new Set([season, String(Number(season) - 1)]);
  const snap = await db.collection('races').where('status', '==', 'completed').get();
  const docs = snap.docs.filter((d) => wanted.has(raceSeason(d.id, d.data().seasonId) ?? ''));
  const corrections = new Map<string, unknown>();
  for (let k = 0; k < docs.length; k += 300) {
    const refs = docs.slice(k, k + 300).map((d) => db.collection('raceCorrections').doc(d.id));
    if (!refs.length) continue;
    for (const c of await db.getAll(...refs)) if (c.exists) corrections.set(c.id, c.data()?.raceResults);
  }
  return docs.map((d) => historyRace(d.id, d.data(), corrections.get(d.id))).filter((r): r is HistoryRace => r !== null);
}

export interface Seats { drivers: BoardDriver[]; constructors: string[] }

/**
 * The active drivers with their seats and the active constructors, from documents already read.
 * Active is `isActive === true`, the same test phase 2 writes by: a driver counted in the budget
 * path but never written would leave the board short of its total.
 */
export function seatsOf(drivers: Array<{ id: string; data: Record<string, unknown> }>, constructors: Array<{ id: string; data: Record<string, unknown> }>): Seats {
  return {
    drivers: drivers.filter((d) => d.data.isActive === true && typeof d.data.constructorId === 'string').map((d) => ({ id: d.id, constructorId: d.data.constructorId as string })),
    constructors: constructors.filter((c) => c.data.isActive === true).map((c) => c.id),
  };
}

/**
 * The board for `round` of `season`, or null when the season is not on the expected-points model.
 * A season without a base total is priced as its own base (and says so): the wipe writes the base
 * with the opening board, so this is only the first board or a repair.
 */
export async function loadExpectedBoard(db: admin.firestore.Firestore, season: string, round: number, seats: Seats): Promise<Board | null> {
  const seasonDoc = (await db.collection('seasons').doc(season).get()).data();
  if (!usesExpectedModel(seasonDoc)) return null;
  const baseTotal = baseTotalOf(seasonDoc);
  if (baseTotal === null && round > 1) console.warn(`[Pricing] seasons/${season} has no priceBase; round ${round} is priced on its own total`);
  return priceBoard({ season, round, history: historyBefore(await loadHistory(db, season), season, round), drivers: seats.drivers, constructors: seats.constructors, gridSize: GRID_SIZE, baseTotal });
}
