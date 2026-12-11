/**
 * Rivals on the League tab (F-191): a league team's lineup for a round as scoring recorded it
 * (`fantasyTeams/{id}/raceSnapshots/{raceId}`, F-029), its lineup now, and the league's ownership
 * per driver and constructor from the per-league Pit Wall document. Pure.
 *
 * The snapshot reading is the app's (src/simple/grid/weekendRecap.ts toRaceSnapshot and
 * rosterFromSnapshot), so a pick's points here are the points the app's recap shows for it.
 * Snapshots began at round 17 of 2026: an earlier round has none, and says so.
 */

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export type SnapshotPhase = 'qualifying' | 'sprint' | 'race';
const PHASES: SnapshotPhase[] = ['qualifying', 'sprint', 'race'];

export interface SnapshotPick { id: string; racesHeld: number; isReservePick: boolean }

export interface RaceSnapshot {
  raceId: string;
  round: number | null;
  drivers: SnapshotPick[];
  constructor: SnapshotPick | null;
  aceDriverId: string | null;
  aceConstructorId: string | null;
  phases: Partial<Record<SnapshotPhase, { points: number; entities: Record<string, number>; adjustment: number }>>;
}

/** A stored snapshot, or null for anything that is not one (a missing document, an older shape). */
export function toRaceSnapshot(d: Record<string, unknown> | null | undefined): RaceSnapshot | null {
  if (!d || typeof d !== 'object' || typeof d.raceId !== 'string') return null;
  const roster = d.roster && typeof d.roster === 'object' ? (d.roster as Record<string, unknown>) : null;
  const pick = (v: unknown, key: 'driverId' | 'constructorId'): SnapshotPick | null => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    return typeof o[key] === 'string' ? { id: o[key] as string, racesHeld: num(o.racesHeld), isReservePick: o.isReservePick === true } : null;
  };
  const drivers = roster && Array.isArray(roster.drivers) ? roster.drivers.map((v) => pick(v, 'driverId')).filter((p): p is SnapshotPick => p !== null) : [];
  // `constructor` is a real key on the stored document; on a bare object it is Object's own function
  const ctorRaw = roster && Object.prototype.hasOwnProperty.call(roster, 'constructor') ? roster.constructor : null;
  const phases: RaceSnapshot['phases'] = {};
  const stored = d.phases && typeof d.phases === 'object' ? (d.phases as Record<string, unknown>) : {};
  for (const name of PHASES) {
    const p = stored[name];
    if (!p || typeof p !== 'object') continue;
    const o = p as Record<string, unknown>;
    const entities: Record<string, number> = {};
    if (o.entities && typeof o.entities === 'object') {
      for (const [id, v] of Object.entries(o.entities as Record<string, unknown>)) if (typeof v === 'number' && Number.isFinite(v)) entities[id] = v;
    }
    phases[name] = { points: num(o.points), entities, adjustment: num(o.adjustment) };
  }
  return {
    raceId: d.raceId,
    round: typeof d.round === 'number' ? d.round : null,
    drivers,
    constructor: pick(ctorRaw, 'constructorId'),
    aceDriverId: roster && typeof roster.aceDriverId === 'string' ? roster.aceDriverId : null,
    aceConstructorId: roster && typeof roster.aceConstructorId === 'string' ? roster.aceConstructorId : null,
    phases,
  };
}

export interface LineupPick {
  id: string;
  name: string;
  /** what this pick earned the team over the weekend (ace doubling included); null for a lineup with no score yet */
  points: number | null;
  isConstructor: boolean;
  isAce: boolean;
  /** auto-filled at lock (F-044), not chosen by the player */
  isReserve: boolean;
}

export interface RoundLineup { picks: LineupPick[]; total: number; adjustment: number; open: number }

export interface EntityNames { driver: (id: string) => string; constructor: (id: string) => string }
const DRIVER_SLOTS = 5;

/** The weekend as the server scored it (the app's rosterFromSnapshot): picks high to low, the weekend total, any penalty. */
export function lineupFromSnapshot(snap: RaceSnapshot, names: EntityNames): RoundLineup {
  const pointsOf = (id: string) => PHASES.reduce((s, p) => s + num(snap.phases[p]?.entities[id]), 0);
  const picks: LineupPick[] = snap.drivers.map((d) => ({ id: d.id, name: names.driver(d.id), points: pointsOf(d.id), isConstructor: false, isAce: snap.aceDriverId === d.id, isReserve: d.isReservePick }));
  if (snap.constructor) {
    const c = snap.constructor;
    picks.push({ id: c.id, name: names.constructor(c.id), points: pointsOf(c.id), isConstructor: true, isAce: snap.aceConstructorId === c.id, isReserve: c.isReservePick });
  }
  picks.sort((a, b) => (b.points ?? 0) - (a.points ?? 0) || a.name.localeCompare(b.name));
  return {
    picks,
    total: PHASES.reduce((s, p) => s + num(snap.phases[p]?.points), 0),
    adjustment: PHASES.reduce((s, p) => s + num(snap.phases[p]?.adjustment), 0),
    open: Math.max(0, DRIVER_SLOTS - snap.drivers.length) + (snap.constructor ? 0 : 1),
  };
}

/** A league team as the F-112 list read returns it, with the lineup it holds now. */
export interface LeagueTeam {
  id: string;
  userId: string;
  name: string;
  drivers: Array<{ id: string; name: string }>;
  ctor: { id: string; name: string } | null;
  aceDriverId: string | null;
  aceConstructorId: string | null;
  /** active + banked + Undercut points, the server's memberSeasonTotal */
  seasonPoints: number;
}

/** A team's season total as the league table ranks it: active + banked + Undercut points (app's teamSeasonPoints). */
export function teamSeasonPoints(team: { totalPoints?: unknown; lockedPoints?: unknown; moonshotPoints?: unknown }): number {
  return num(team.totalPoints) + num(team.lockedPoints) + num(team.moonshotPoints);
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** A `fantasyTeams` document as the League tab reads it; null for one with no owner. */
export function toLeagueTeam(id: string, d: Record<string, unknown>): LeagueTeam | null {
  const userId = str(d.userId);
  if (!userId) return null;
  const drivers = (Array.isArray(d.drivers) ? d.drivers : [])
    .filter((x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as Record<string, unknown>).driverId === 'string')
    .map((x) => ({ id: x.driverId as string, name: str(x.name) || str(x.shortName) }));
  // read as a data field: TypeScript reads `.constructor` as the object's class
  const c = Object.getOwnPropertyDescriptor(d, 'constructor')?.value as Record<string, unknown> | null | undefined;
  const ctor = c && typeof c === 'object' && typeof c.constructorId === 'string' ? { id: c.constructorId, name: str(c.name) } : null;
  return {
    id, userId, name: str(d.name) || 'Team', drivers, ctor,
    aceDriverId: typeof d.aceDriverId === 'string' ? d.aceDriverId : null,
    aceConstructorId: typeof d.aceConstructorId === 'string' ? d.aceConstructorId : null,
    seasonPoints: teamSeasonPoints(d),
  };
}

/** The lineup a team holds now, named from the payload first and the team's own roster second. */
export function currentLineup(team: LeagueTeam, names: EntityNames): LineupPick[] {
  const nm = (id: string, own: string, ctor: boolean) => { const n = ctor ? names.constructor(id) : names.driver(id); return n !== id ? n : own || id; };
  const picks: LineupPick[] = team.drivers.map((d) => ({ id: d.id, name: nm(d.id, d.name, false), points: null, isConstructor: false, isAce: team.aceDriverId === d.id, isReserve: false }));
  if (team.ctor) picks.push({ id: team.ctor.id, name: nm(team.ctor.id, team.ctor.name, true), points: null, isConstructor: true, isAce: team.aceConstructorId === team.ctor.id, isReserve: false });
  return picks;
}

// ── ownership ───────────────────────────────────────────────────────────────

export interface OwnershipCell { id: string; name: string; pct: number; isConstructor: boolean; mine: boolean; theirs: boolean }

/**
 * League ownership per driver and constructor, from the per-league document's `ownership` (whole
 * percentages of the league's teams). Every entity the payload knows is listed, 0% included, so a
 * pick nobody holds is visible as such; one the payload does not know is listed under its id.
 * Highest first, drivers before constructors at the same share.
 */
export function ownershipCells(
  ownership: Record<string, number>,
  entities: { drivers: Array<{ id: string; name: string }>; constructors: Array<{ id: string; name: string }> },
  mine: Iterable<string> = [],
  theirs: Iterable<string> = [],
): OwnershipCell[] {
  const m = new Set(mine), t = new Set(theirs);
  const pct = (id: string) => Math.max(0, Math.min(100, Math.round(num(ownership[id]))));
  const cells: OwnershipCell[] = [
    ...entities.drivers.map((d) => ({ id: d.id, name: d.name, isConstructor: false })),
    ...entities.constructors.map((c) => ({ id: c.id, name: c.name, isConstructor: true })),
  ].map((e) => ({ ...e, pct: pct(e.id), mine: m.has(e.id), theirs: t.has(e.id) }));
  const known = new Set(cells.map((c) => c.id));
  for (const id of Object.keys(ownership)) if (!known.has(id) && pct(id) > 0) cells.push({ id, name: id, pct: pct(id), isConstructor: false, mine: m.has(id), theirs: t.has(id) });
  return cells.sort((a, b) => b.pct - a.pct || Number(a.isConstructor) - Number(b.isConstructor) || a.name.localeCompare(b.name));
}
