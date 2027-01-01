/**
 * F-219: the one-tap starter team. A new player faces 22 prices and $1,000; this fills the six
 * seats with a balanced team they can then change, pick by pick, before saving. Pure: it only
 * suggests. The picker holds the picks as unsaved ones and the server checks the save as usual.
 *
 * Prices carry the whole judgement: from 2027 a price is the points a driver is expected to score
 * (F-195), so the best team is the one that puts the bank to work, with no seat thrown away and no
 * star eating the rest. A constructor is priced at the average of its two drivers and scores the
 * sum of both, so it counts double, and the best pick the Ace line allows counts twice.
 * Like all advice it puts at most two picks on one team (F-222).
 */
import { teamHasRoom } from '../../pitwall/strategies';

export interface StarterEntry { id: string; price: number; team: string }
export interface StarterTeam { driverIds: string[]; constructorId: string; cost: number }

/** A pick's price, driver or constructor, must sit within these shares of an even split of the bank. */
export const STARTER_BAND = { min: 0.45, max: 1.45 };
/** Each further suggestion changes at least this many of the six picks. */
export const STARTER_MIN_CHANGES = 2;
/** How many different teams the button steps through before it starts again. */
export const STARTER_OPTIONS = 5;

interface Scored extends StarterTeam { worth: number }

/** Up to STARTER_OPTIONS different balanced teams, best first. Empty when none fits the bank. */
export function starterTeams(drivers: StarterEntry[], constructors: StarterEntry[], bank: number, aceLine: number, seats = 5): StarterTeam[] {
  if (!(bank > 0) || seats < 1) return [];
  const share = bank / (seats + 1);
  const ok = (e: StarterEntry) => Number.isFinite(e.price) && e.price > 0;
  const byPrice = (a: StarterEntry, b: StarterEntry) => b.price - a.price || (a.id < b.id ? -1 : 1);
  const inBand = (e: StarterEntry) => ok(e) && e.price >= share * STARTER_BAND.min && e.price <= share * STARTER_BAND.max;
  const pool = drivers.filter(inBand).sort(byPrice);
  const ctors = constructors.filter(inBand).sort(byPrice);
  if (pool.length < seats || ctors.length === 0) return [];

  // the best team for every set of drivers that fits: about 26,000 sets on a full grid
  const found: Scored[] = [];
  const pick: StarterEntry[] = [];
  const cheapestCtor = ctors[ctors.length - 1].price;
  const walk = (from: number, cost: number, ace: number) => {
    if (cost + cheapestCtor > bank) return;
    const teams = pick.map((p) => p.team);
    if (pick.length === seats) {
      let best: { c: StarterEntry; worth: number } | null = null;
      for (const c of ctors) {
        if (cost + c.price > bank || !teamHasRoom(teams, c.team)) continue;
        const worth = cost + c.price * 2 + Math.max(ace, c.price <= aceLine ? c.price * 2 : 0);
        if (!best || worth > best.worth) best = { c, worth };
      }
      if (best) found.push({ driverIds: pick.map((p) => p.id), constructorId: best.c.id, cost: cost + best.c.price, worth: best.worth });
      return;
    }
    for (let i = from; i <= pool.length - (seats - pick.length); i++) {
      const d = pool[i];
      if (!teamHasRoom(teams, d.team)) continue;
      pick.push(d);
      walk(i + 1, cost + d.price, d.price <= aceLine ? Math.max(ace, d.price) : ace);
      pick.pop();
    }
  };
  walk(0, 0, 0);
  found.sort((a, b) => b.worth - a.worth || b.cost - a.cost);

  const changes = (a: StarterTeam, b: StarterTeam) =>
    a.driverIds.filter((id) => !b.driverIds.includes(id)).length + (a.constructorId === b.constructorId ? 0 : 1);
  const out: StarterTeam[] = [];
  for (const t of found) {
    if (out.length === STARTER_OPTIONS) break;
    if (out.every((o) => changes(t, o) >= STARTER_MIN_CHANGES)) out.push({ driverIds: t.driverIds, constructorId: t.constructorId, cost: t.cost });
  }
  return out;
}
