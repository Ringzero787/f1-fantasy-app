/**
 * F-217: what lets the app close the Save screen at once and send the lineup later, safely.
 *
 * - `saveId`: made by the app once per Save. The team keeps the last one applied, so a retry whose
 *   first reply was lost is answered with the team, not applied twice or refused.
 * - `expect`: what the player was looking at. The held roster, the prices, and the lock. A save that
 *   waited on the phone is refused, with the reason, when any of them no longer holds, and the app
 *   asks the player. Older apps send neither and are served exactly as before.
 *
 * Pure: no Firestore.
 */
import { LineupError } from './lineupSteps';

export interface SaveGuard {
  saveId: string | null;
  roster: string[] | null;
  prices: Record<string, number> | null;
  /** epoch ms of the lock the player was saving for */
  before: number | null;
}
export const NO_GUARD: SaveGuard = { saveId: null, roster: null, prices: null, before: null };

const SAVE_ID = /^[A-Za-z0-9-]{8,64}$/;
const isId = (x: unknown): x is string => typeof x === 'string' && !!x && x.length <= 100;
const bad = (what: string) => new LineupError('invalid-argument', `${what} is not valid`);

export function parseGuard(data: unknown): SaveGuard {
  const d = (data ?? {}) as { saveId?: unknown; expect?: unknown };
  let saveId: string | null = null;
  if (d.saveId != null) {
    if (typeof d.saveId !== 'string' || !SAVE_ID.test(d.saveId)) throw bad('saveId');
    saveId = d.saveId;
  }
  if (d.expect == null) return { ...NO_GUARD, saveId };
  if (typeof d.expect !== 'object') throw bad('expect');
  const e = d.expect as { roster?: unknown; prices?: unknown; before?: unknown };
  if (e.roster != null && (!Array.isArray(e.roster) || e.roster.length > 12 || !e.roster.every(isId))) throw bad('expect.roster');
  let prices: Record<string, number> | null = null;
  if (e.prices != null) {
    const entries = typeof e.prices === 'object' && !Array.isArray(e.prices) ? Object.entries(e.prices) : null;
    if (!entries || entries.length > 24 || !entries.every(([k, v]) => isId(k) && typeof v === 'number' && Number.isFinite(v))) throw bad('expect.prices');
    prices = Object.fromEntries(entries) as Record<string, number>;
  }
  if (e.before != null && (typeof e.before !== 'number' || !Number.isFinite(e.before))) throw bad('expect.before');
  return { saveId, roster: (e.roster as string[] | undefined) ?? null, prices, before: (e.before as number | undefined) ?? null };
}

/** Has this very save already been applied? */
export const alreadyApplied = (team: { lastSaveId?: unknown }, g: SaveGuard): boolean => g.saveId !== null && team.lastSaveId === g.saveId;

/** Throws the first expectation that no longer holds; `details.reason` tells the app which. */
export function checkGuard(g: SaveGuard, now: { ms: number; roster: string[]; priceOf: (id: string) => number | null }): void {
  if (g.before !== null && now.ms >= g.before) {
    throw new LineupError('failed-precondition', 'The lineup locked before this reached us, so it was not counted.', { reason: 'deadline' });
  }
  if (g.roster && [...g.roster].sort().join('\n') !== [...now.roster].sort().join('\n')) {
    throw new LineupError('failed-precondition', 'Your lineup has changed since you made this one.', { reason: 'roster' });
  }
  if (g.prices) {
    const changed: Record<string, number> = {};
    for (const [id, was] of Object.entries(g.prices)) {
      const is = now.priceOf(id);
      if (is !== null && is !== was) changed[id] = is;
    }
    if (Object.keys(changed).length) throw new LineupError('failed-precondition', 'Prices have changed since you made this lineup.', { reason: 'prices', prices: changed });
  }
}
