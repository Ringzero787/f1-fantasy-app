/**
 * Real team reads and saves (F-073). Reads use the same documents the app reads. A roster save is
 * one applyLineupSecure call (F-176/F-189), all or nothing; the sole direct write is the Ace field,
 * which the rules already let an owner set (the app does the same), and the best-effort
 * `transactions` log the app also writes.
 */
import { callable, firestore } from './firebase';
import { currentSeason } from './seasonApi';
import { pinnedSeason } from '../data/season';
import type { MarketPrices, Plan, RealTeam, RosterConstructor, RosterDriver, Step } from '../data/team';

const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** F-098: the markers the session scorers write into `scoredRaces`, which open the gap. */
const aceMarkerOf = (lockStatus: unknown, field: 'aceQualiKey' | 'aceSprintKey'): string | null => {
  const k = (lockStatus as Record<string, unknown> | null | undefined)?.[field];
  return typeof k === 'string' && k !== '' ? k : null;
};

/**
 * F-095: one end of `lockStatus`'s ace window as epoch ms. A Firestore Timestamp while
 * the weekend is locked, null the rest of the time, and absent on teams written before
 * the fields existed — all three mean "no window the portal should enforce".
 */
const stampMs = (lockStatus: unknown, field: 'aceFreezeFrom' | 'aceLockTime' | 'aceLockUntil'): number | null => {
  const t = (lockStatus as Record<string, { toMillis?: () => number } | undefined> | null | undefined)?.[field];
  return t && typeof t.toMillis === 'function' ? t.toMillis() : null;
};

export async function loadTeams(uid: string): Promise<RealTeam[]> {
  const { m, db } = await firestore();
  const snap = await m.getDocs(m.query(m.collection(db, 'fantasyTeams'), m.where('userId', '==', uid), m.limit(3)));
  return snap.docs.map((d) => teamFromDoc(d.id, d.data()));
}

/**
 * The owner's teams, live. A sale or buy made in the app lands here within a second or two, so the
 * bank the recommendations rank against follows the server instead of the first load. Same query
 * as `loadTeams`, which the rules' owner-list branch already allows. Returns the unsubscribe.
 */
export function watchTeams(uid: string, onTeams: (teams: RealTeam[]) => void, onError?: (e: unknown) => void): () => void {
  let stop: (() => void) | null = null;
  let cancelled = false;
  void firestore().then(({ m, db }) => {
    if (cancelled) return;
    stop = m.onSnapshot(
      m.query(m.collection(db, 'fantasyTeams'), m.where('userId', '==', uid), m.limit(3)),
      (snap) => { if (!cancelled) onTeams(snap.docs.map((d) => teamFromDoc(d.id, d.data()))); },
      (e) => { if (!cancelled) onError?.(e); },
    );
  }).catch((e) => { if (!cancelled) onError?.(e); });
  return () => { cancelled = true; stop?.(); };
}

export function teamFromDoc(id: string, t: Record<string, unknown>): RealTeam {
  const ctor = Object.prototype.hasOwnProperty.call(t, 'constructor') && t.constructor && typeof t.constructor === 'object' ? (t.constructor as RosterConstructor) : null;
  return {
    id, name: typeof t.name === 'string' ? t.name : 'Team', leagueId: typeof t.leagueId === 'string' ? t.leagueId : null,
    drivers: Array.isArray(t.drivers) ? (t.drivers as RosterDriver[]).filter((x) => x && typeof x.driverId === 'string') : [],
    constructor: ctor && typeof ctor.constructorId === 'string' ? ctor : null,
    budget: num(t.budget, 0), isLocked: t.isLocked === true, aceFreezeFrom: stampMs(t.lockStatus, 'aceFreezeFrom'), aceLockTime: stampMs(t.lockStatus, 'aceLockTime'),
    aceLockUntil: stampMs(t.lockStatus, 'aceLockUntil'), aceQualiKey: aceMarkerOf(t.lockStatus, 'aceQualiKey'), aceSprintKey: aceMarkerOf(t.lockStatus, 'aceSprintKey'),
    scoredRaces: Array.isArray(t.scoredRaces) ? (t.scoredRaces as unknown[]).filter((x): x is string => typeof x === 'string') : [], aceDriverId: typeof t.aceDriverId === 'string' ? t.aceDriverId : null,
    totalPoints: num(t.totalPoints), lockedPoints: num(t.lockedPoints),
    moonshotPoints: num(t.moonshotPoints), moonshotStats: t.moonshotStats && typeof t.moonshotStats === 'object' ? (t.moonshotStats as RealTeam['moonshotStats']) : null, driverLockouts: (t.driverLockouts && typeof t.driverLockouts === 'object' ? t.driverLockouts : {}) as Record<string, number>,
    driverStreaks: (t.driverStreaks && typeof t.driverStreaks === 'object' ? t.driverStreaks : {}) as Record<string, { held: number; atRace: number }>,
    aceConstructorId: typeof t.aceConstructorId === 'string' && t.aceConstructorId ? t.aceConstructorId : null,
  };
}

/**
 * Prices, and the season clock the server stamps purchases on: completed races (lockouts and streaks
 * are counted in them) and the races still to run, which no contract may outlast (F-169). The season
 * is the one the server scores (lib/seasonApi.ts `currentSeason`, F-158); then one equality query on it — about 24 public documents — instead of a status filter.
 */
export async function loadMarket(): Promise<MarketPrices & { completedRaces: number }> {
  const { m, db } = await firestore();
  const season = await currentSeason();
  const [drivers, ctors, races] = await Promise.all([
    m.getDocs(m.collection(db, 'drivers')), m.getDocs(m.collection(db, 'constructors')),
    // no season (unreadable): no races, which seasonClock reads as no cap; the server still enforces its own
    season ? m.getDocs(m.query(m.collection(db, 'races'), m.where('seasonId', '==', season))) : Promise.resolve({ docs: [] as Array<{ data(): Record<string, unknown> }> }),
  ]);
  const out: MarketPrices = { drivers: {}, constructors: {} };
  drivers.forEach((d) => { const x = d.data(); out.drivers[d.id] = { price: num(x.price), name: typeof x.name === 'string' ? x.name : d.id, isActive: x.isActive !== false }; });
  ctors.forEach((d) => { const x = d.data(); out.constructors[d.id] = { price: num(x.price), name: typeof x.name === 'string' ? x.name : d.id }; });
  return { ...out, ...seasonClock(races.docs.map((d) => d.data())) };
}

export { pinnedSeason };

/** Pure: the server's getSeasonClock over one season's race documents. No races: no cap. */
export function seasonClock(races: ReadonlyArray<{ status?: unknown; round?: unknown }>): { completedRaces: number; racesLeft: number | null; nextRound: number | null } {
  if (races.length === 0) return { completedRaces: 0, racesLeft: null, nextRound: null };
  const open = races.filter((r) => r.status !== 'completed' && r.status !== 'cancelled');
  const rounds = open.map((r) => Number(r.round)).filter((n) => n > 0);
  return {
    completedRaces: races.filter((r) => r.status === 'completed').length,
    racesLeft: open.length,
    nextRound: rounds.length ? Math.min(...rounds) : null,
  };
}

/** The plan as applyLineupSecure takes it (functions/src/teams/lineupSteps.ts parsePlan). */
export function lineupRequest(teamId: string, plan: Plan): {
  teamId: string; sellDrivers: string[]; sellConstructor: boolean;
  buyConstructor: { id: string; contractLength: number } | null; buyDrivers: Array<{ id: string; contractLength: number }>; client: { version: string; platform: string };
} {
  const buyCtor = plan.steps.find((s): s is Extract<Step, { op: 'setConstructor' }> => s.op === 'setConstructor');
  return {
    teamId,
    sellDrivers: plan.steps.filter((s) => s.op === 'sellDriver').map((s) => s.id),
    // a constructor buy sells the held one itself; a sale on its own is the drop
    sellConstructor: !buyCtor && plan.steps.some((s) => s.op === 'removeConstructor'),
    buyConstructor: buyCtor ? { id: buyCtor.id, contractLength: buyCtor.contractLength } : null,
    buyDrivers: plan.steps.filter((s): s is Extract<Step, { op: 'addDriver' }> => s.op === 'addDriver').map((s) => ({ id: s.id, contractLength: s.contractLength })),
    // F-183's log tag: says the save came from the portal (both fields are needed for it to be kept)
    client: { version: 'pitwall', platform: 'web' },
  };
}

/** F-183: start the save function's instance before the first save, as the app's picker does. Best-effort. */
export function warmSave(): void {
  void callable<{ warmup: true }, unknown>('applyLineupSecure').then((fn) => fn({ warmup: true })).catch(() => { /* a warm-up that fails changes nothing */ });
}

export interface SaveProgress { done: number; total: number; step: Step | 'ace' | null }

interface ApplyResult {
  sales?: Array<{ kind: 'driver' | 'constructor'; id: string; saleReturn?: number }>;
  boughtDrivers?: Array<{ driverId: string; name?: string; purchasePrice?: number }>;
  boughtConstructor?: { constructorId: string; name?: string; purchasePrice?: number } | null;
}

/**
 * A roster plan in ONE applyLineupSecure call: the server applies every move or none (F-176), so a
 * refused buy no longer leaves a sale behind. The ace follows as its own direct write, as in the app.
 */
export async function executePlan(team: Pick<RealTeam, 'id' | 'leagueId'>, uid: string, plan: Plan, ace: string | null, onProgress?: (p: SaveProgress) => void): Promise<void> {
  const teamId = team.id;
  const roster = plan.steps.length > 0;
  const total = (roster ? 1 : 0) + (ace !== null ? 1 : 0);
  let done = 0;
  const tick = (step: Step | 'ace' | null) => onProgress?.({ done, total, step });
  if (roster) {
    tick(plan.steps[0]);
    const res = await (await callable<ReturnType<typeof lineupRequest>, ApplyResult>('applyLineupSecure'))(lineupRequest(teamId, plan));
    done++;
    void logTransactions(team, uid, (res as { data?: ApplyResult })?.data ?? {}, plan);
  }
  if (ace !== null) {
    tick('ace');
    // The Ace is the one field the app itself writes directly: the rules let an owner set
    // aceDriverId and deny every field that carries money or points, and scoring re-checks the
    // price cap when it counts the weekend, so a forged Ace earns nothing. There is no
    // setAceSecure callable to route through.
    
    const { m, db } = await firestore();
    try {
      // aceConstructorId goes too. The portal has no constructor-ace UI, but the app does,
      // and the two are meant to be exclusive — writing only the driver half left a team
      // with both set, and calculatePoints doubles them independently.
      await m.updateDoc(m.doc(db, 'fantasyTeams', teamId), { aceDriverId: ace || null, aceConstructorId: null, updatedAt: m.serverTimestamp() });
    } catch (e) {
      // F-095: the ace is the one step that is not a callable, so a refusal arrives as a
      // bare permission-denied with no sentence in it. Say what it means HERE, where we
      // know which write was refused — reading every permission-denied as a race-start
      // lock would mislabel a revoked session or a rules regression on any other step.
      const saved = roster ? 'Your lineup was saved, but the ace was not: ' : '';
      if ((e as { code?: string }).code?.endsWith('permission-denied')) {
        throw new Error(`${saved}${saved ? 'the' : 'The'} race has started, so your ace is set for this round.`);
      }
      if (saved) throw new Error(`${saved}${(e as Error).message || 'the write failed'}. Try the ace again.`);
      throw e;
    }
    done++;
  }
  tick(null);
}

/**
 * The player's transaction history, as the app writes it after a save: best-effort, one document per
 * sale and buy, under the rules' own-userId create. A failure here never fails the save.
 */
async function logTransactions(team: Pick<RealTeam, 'id' | 'leagueId'>, uid: string, res: ApplyResult, plan: Plan): Promise<void> {
  try {
    const { m, db } = await firestore();
    const nameOf = new Map(plan.steps.map((s) => [s.id, s.name]));
    const rows: Array<{ type: 'buy' | 'sell'; entityType: 'driver' | 'constructor'; entityId: string; entityName: string; price: number }> = [
      ...(res.sales ?? []).map((x) => ({ type: 'sell' as const, entityType: x.kind, entityId: x.id, entityName: nameOf.get(x.id) ?? x.id, price: num(x.saleReturn) })),
      ...(res.boughtConstructor ? [{ type: 'buy' as const, entityType: 'constructor' as const, entityId: res.boughtConstructor.constructorId, entityName: res.boughtConstructor.name || res.boughtConstructor.constructorId, price: num(res.boughtConstructor.purchasePrice) }] : []),
      ...(res.boughtDrivers ?? []).map((d) => ({ type: 'buy' as const, entityType: 'driver' as const, entityId: d.driverId, entityName: d.name || d.driverId, price: num(d.purchasePrice) })),
    ];
    await Promise.all(rows.map((r) => m.addDoc(m.collection(db, 'transactions'), { userId: uid, leagueId: team.leagueId, teamId: team.id, ...r, timestamp: m.serverTimestamp() }).catch(() => undefined)));
  } catch { /* best-effort, as in the app */ }
}

/** Server error to a sentence a player understands. */
export function saveErrorText(e: unknown): string {
  const code = (e as { code?: string }).code ?? '';
  const msg = (e as { message?: string }).message ?? '';
  // F-095 translates the ace refusal at the write itself (executePlan), where it is clear
  // WHICH step was refused; a blanket permission-denied branch here would report a revoked
  // session or a rules regression on any other step as a race-start lock.
  if (/your ace is set for this round|^Your lineup was saved/.test(msg)) return msg;
  // A driver's own lockout says "locked out"; it has to be read before the weekend lock's "locked".
  if (/in a row/i.test(msg)) return `${msg} Nothing was changed.`;
  if (/locked out|lockout|cannot be re-added|re-bought/i.test(msg)) return 'That driver sits out until after the next race: a contract ran out, or six races in a row. Nothing was changed.';
  if (/locked/i.test(msg) || code.endsWith('failed-precondition') && /lock/i.test(msg)) return 'Your team is locked for this weekend. Nothing was changed.';
  if (/Insufficient budget|budget|Cannot afford/i.test(msg)) return 'The server found the bank short after fees. Nothing was changed.';
  if (code.endsWith('unauthenticated')) return 'You are signed out. Sign in again and retry.';
  // also the rename fallback (profileApi), so it names no save
  return msg ? `The server refused this step: ${msg}` : 'Saving did not finish. Check your team in the app.';
}
