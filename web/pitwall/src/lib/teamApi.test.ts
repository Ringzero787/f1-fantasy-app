import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Plan } from '../data/team';

/**
 * The Ace is the one step `executePlan` writes directly rather than through a callable,
 * so what that write contains is worth pinning (F-095):
 *
 *  - `aceConstructorId` goes with it. The portal has no constructor-ace UI, the app does,
 *    and the two are meant to be exclusive — writing only the driver half left teams with
 *    both set and `calculatePoints` doubling each.
 *  - a bare `permission-denied` becomes a sentence HERE, where it is clear which step was
 *    refused. A blanket branch in `saveErrorText` would have reported a revoked session on
 *    any other step as a race-start lock.
 */
let emit: ((snap: { docs: { id: string; data: () => Record<string, unknown> }[] }) => void) | null = null;
const unsub = vi.fn();
const onSnapshot = vi.fn((_q: unknown, next: typeof emit) => { emit = next; return unsub; });
const updateDoc = vi.fn(async (..._args: unknown[]) => undefined);
const addDoc = vi.fn(async (..._args: unknown[]) => undefined);
let configDoc: Record<string, unknown> | undefined = {};
let raceDocs: Array<Record<string, unknown>> = [];
const getDoc = vi.fn(async () => ({ data: () => configDoc }));
const getDocs = vi.fn(async (q: unknown) => {
  const isRaces = JSON.stringify(q).includes('races');
  const rows = isRaces ? raceDocs : [];
  return { size: rows.length, docs: rows.map((r, i) => ({ id: String(i), data: () => r })), forEach: (f: (d: { id: string; data: () => Record<string, unknown> }) => void) => rows.forEach((r, i) => f({ id: String(i), data: () => r })) };
});
const calls: Array<{ name: string; data: unknown }> = [];
let respond: (name: string, data: unknown) => Promise<unknown> = async () => ({ data: {} });
vi.mock('./firebase', () => ({
  callable: vi.fn(async (name: string) => async (data: unknown) => { calls.push({ name, data }); return respond(name, data); }),
  firestore: async () => ({
    db: {},
    m: { updateDoc, addDoc, getDoc, getDocs, doc: (...a: unknown[]) => a, serverTimestamp: () => 'TS', collection: (...a: unknown[]) => a, where: (...a: unknown[]) => a, limit: (n: number) => n, query: (...a: unknown[]) => a, onSnapshot },
  }),
}));

const { executePlan, lineupRequest, loadMarket, saveErrorText, seasonClock, warmSave, watchTeams } = await import('./teamApi');
const { loadRewardCap } = await import('./moonshotApi');
const emptyPlan: Plan = { steps: [], bankAfter: 0, blocked: null, changed: false };
const T1 = { id: 'T1', leagueId: 'L1' };

beforeEach(() => { updateDoc.mockReset(); updateDoc.mockResolvedValue(undefined); addDoc.mockClear(); calls.length = 0; respond = async () => ({ data: {} }); });

describe('the portal ace write (F-095)', () => {
  it('clears the constructor ace alongside, so the two can never both be set', async () => {
    await executePlan(T1, 'u1', emptyPlan, 'norris');
    expect(updateDoc).toHaveBeenCalledTimes(1);
    expect(updateDoc.mock.calls[0][1]).toMatchObject({ aceDriverId: 'norris', aceConstructorId: null });
  });

  it('clears both when the ace is cleared', async () => {
    await executePlan(T1, 'u1', emptyPlan, '');
    expect(updateDoc.mock.calls[0][1]).toMatchObject({ aceDriverId: null, aceConstructorId: null });
  });

  it('turns the rules refusal into a sentence, and leaves every other refusal alone', async () => {
    updateDoc.mockRejectedValueOnce(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }));
    await expect(executePlan(T1, 'u1', emptyPlan, 'norris')).rejects.toThrow(/your ace is set for this round/);

    updateDoc.mockRejectedValueOnce(Object.assign(new Error('unavailable'), { code: 'unavailable' }));
    await expect(executePlan(T1, 'u1', emptyPlan, 'norris')).rejects.toThrow(/unavailable/);
  });

  it('saveErrorText passes the ace sentence through and does not invent one for other denials', () => {
    expect(saveErrorText(new Error('The race has started, so your ace is set for this round. Nothing more was changed.')))
      .toMatch(/your ace is set for this round/);
    expect(saveErrorText(Object.assign(new Error('Not your team'), { code: 'permission-denied' })))
      .not.toMatch(/race has started/);
  });
});

const swap: Plan = {
  steps: [
    { op: 'sellDriver', id: 'a', name: 'A', returns: 100, fee: 0 },
    { op: 'removeConstructor', id: 'c1', name: 'C1', returns: 50, fee: 0 },
    { op: 'setConstructor', id: 'c2', name: 'C2', cost: 60, contractLength: 1 },
    { op: 'addDriver', id: 'b', name: 'B', cost: 90, contractLength: 1 },
  ],
  bankAfter: 0, blocked: null, changed: true,
};

describe('the roster save is one applyLineupSecure call (F-189)', () => {
  it('sends the whole plan once, with each buy\'s contract length, then writes the ace', async () => {
    await executePlan(T1, 'u1', swap, 'b');
    expect(calls.map((c) => c.name)).toEqual(['applyLineupSecure']);
    expect(calls[0].data).toEqual({
      teamId: 'T1', sellDrivers: ['a'], sellConstructor: false,
      buyConstructor: { id: 'c2', contractLength: 1 }, buyDrivers: [{ id: 'b', contractLength: 1 }],
      client: { version: 'pitwall', platform: 'web' },
    });
    expect(updateDoc).toHaveBeenCalledTimes(1);
  });

  it('a constructor dropped without a buy is sellConstructor', () => {
    const drop: Plan = { ...swap, steps: [swap.steps[1]] };
    expect(lineupRequest('T1', drop)).toMatchObject({ sellConstructor: true, buyConstructor: null, sellDrivers: [], buyDrivers: [] });
  });

  it('a refused save throws before the ace and writes nothing else', async () => {
    respond = async () => { throw Object.assign(new Error('Cannot afford B ($90). Budget: $10'), { code: 'functions/failed-precondition' }); };
    await expect(executePlan(T1, 'u1', swap, 'b')).rejects.toThrow(/Cannot afford/);
    expect(updateDoc).not.toHaveBeenCalled();
    expect(addDoc).not.toHaveBeenCalled();
  });

  it('logs each sale and buy to the player\'s transactions, best-effort', async () => {
    respond = async () => ({ data: { sales: [{ kind: 'driver', id: 'a', saleReturn: 100 }], boughtDrivers: [{ driverId: 'b', name: 'B', purchasePrice: 90 }], boughtConstructor: null } });
    await executePlan(T1, 'u1', swap, null);
    await vi.waitFor(() => expect(addDoc).toHaveBeenCalledTimes(2));
    expect(addDoc.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ userId: 'u1', leagueId: 'L1', teamId: 'T1', type: 'sell', entityType: 'driver', entityId: 'a', entityName: 'A', price: 100 }),
      expect.objectContaining({ type: 'buy', entityType: 'driver', entityId: 'b', entityName: 'B', price: 90 }),
    ]);
  });

  it('an ace refused after a saved roster says the roster was saved', async () => {
    updateDoc.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'permission-denied' }));
    await expect(executePlan(T1, 'u1', swap, 'b')).rejects.toThrow(/^Your lineup was saved, but the ace was not/);
  });
});

describe('constructor swaps, warm-up and loaders (F-189)', () => {
  it('logs a constructor swap: the held one sold under its name, the new one bought', async () => {
    const ctorSwap: Plan = { ...swap, steps: [swap.steps[1], swap.steps[2]] };
    expect(lineupRequest('T1', ctorSwap)).toMatchObject({ sellConstructor: false, buyConstructor: { id: 'c2', contractLength: 1 } });
    respond = async () => ({ data: { sales: [{ kind: 'constructor', id: 'c1', saleReturn: 50 }], boughtDrivers: [], boughtConstructor: { constructorId: 'c2', name: 'C2', purchasePrice: 60 } } });
    await executePlan(T1, 'u1', ctorSwap, null);
    await vi.waitFor(() => expect(addDoc).toHaveBeenCalledTimes(2));
    expect(addDoc.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({ type: 'sell', entityType: 'constructor', entityId: 'c1', entityName: 'C1', price: 50 }),
      expect.objectContaining({ type: 'buy', entityType: 'constructor', entityId: 'c2', entityName: 'C2', price: 60 }),
    ]);
  });

  it('warms the save function with the app\'s warm-up call', async () => {
    warmSave();
    await vi.waitFor(() => expect(calls).toEqual([{ name: 'applyLineupSecure', data: { warmup: true } }]));
  });

  it('counts the season the server pins, else the one read off the calendar, and nothing when neither can be read', async () => {
    const { forgetSeason } = await import('./seasonApi');
    raceDocs = [{ status: 'completed' }, { status: 'completed' }, { status: 'upcoming' }];
    configDoc = { currentSeason: 2027 };
    forgetSeason();
    const pinned = await loadMarket();
    expect(pinned).toMatchObject({ completedRaces: 2, racesLeft: 1 });
    expect(JSON.stringify(getDocs.mock.calls.at(-1)![0])).toContain('"seasonId","==","2027"');
    // nothing pinned: the season of the last race that has started (F-158; there is no year in the build)
    const stamp = (iso: string) => ({ toMillis: () => Date.parse(iso) });
    raceDocs = [{ seasonId: '2026', status: 'completed', schedule: { race: stamp('2026-12-06T13:00:00Z') } }, { seasonId: '2027', status: 'upcoming', schedule: { race: stamp('2999-03-14T15:00:00Z') } }];
    configDoc = {};
    forgetSeason();
    await loadMarket();
    expect(JSON.stringify(getDocs.mock.calls.at(-1)![0])).toContain('"seasonId","==","2026"');
    // no calendar either: no season query is made, and the clock has no cap
    raceDocs = [];
    forgetSeason();
    const before = getDocs.mock.calls.length;
    const none = await loadMarket();
    expect(none.racesLeft).toBeNull();
    expect(getDocs.mock.calls.slice(before).map((c) => JSON.stringify(c[0])).filter((q) => q.includes('seasonId'))).toEqual([]);
    forgetSeason();
  });

  it('asks again after an unreadable season, and again once the remembered one is ten minutes old (F-158)', async () => {
    const { currentSeason, forgetSeason, SEASON_KEEP_MS } = await import('./seasonApi');
    forgetSeason();
    raceDocs = [];
    configDoc = { currentSeason: '2026' };
    getDoc.mockRejectedValueOnce(new Error('unavailable'));
    expect(await currentSeason(1000)).toBeNull();            // unreadable: unknown, and not remembered
    expect(await currentSeason(2000)).toBe('2026');           // the next call asks again
    configDoc = { currentSeason: '2027' };                    // the season is switched while the tab is open
    expect(await currentSeason(2000 + SEASON_KEEP_MS)).toBe('2026');
    expect(await currentSeason(2001 + SEASON_KEEP_MS)).toBe('2027');
    forgetSeason();
  });

  it('reads the Moonshot reward cap; missing is the server default, unreadable greys nothing', async () => {
    configDoc = { moonshot: { maxSingleRewardPoints: 300 } };
    expect(await loadRewardCap()).toBe(300);
    configDoc = {};
    expect(await loadRewardCap()).toBe(1000);
    getDoc.mockRejectedValueOnce(new Error('offline'));
    expect(await loadRewardCap()).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('saveErrorText (F-189)', () => {
  it('reads a driver lockout as a lockout, not the weekend lock', () => {
    expect(saveErrorText(new Error('Driver is locked out after contract expiry'))).toMatch(/sits out until after the next race/);
    expect(saveErrorText(new Error('Max has been on this team for 6 races in a row, so is locked out until after the next race.'))).toMatch(/6 races in a row/);
    expect(saveErrorText(Object.assign(new Error('Team is locked for this race weekend'), { code: 'functions/failed-precondition' }))).toMatch(/locked for this weekend/);
  });
  it('says a refused save changed nothing, and passes a roster-saved ace failure through', () => {
    expect(saveErrorText(new Error('Cannot afford B ($90). Budget: $10'))).toMatch(/bank short.*Nothing was changed/);
    expect(saveErrorText(new Error('Your lineup was saved, but the ace was not: x'))).toBe('Your lineup was saved, but the ace was not: x');
  });
});

describe('seasonClock (F-169 contracts)', () => {
  it('counts completed and still-to-run races; cancelled is neither', () => {
    expect(seasonClock([{ status: 'completed', round: 1 }, { status: 'cancelled', round: 2 }, { status: 'upcoming', round: 4 }, { status: 'upcoming', round: 3 }])).toEqual({ completedRaces: 1, racesLeft: 2, nextRound: 3 });
    expect(seasonClock([{ status: 'upcoming' }])).toMatchObject({ racesLeft: 1, nextRound: null });
    expect(seasonClock([])).toEqual({ completedRaces: 0, racesLeft: null, nextRound: null });
  });
});

describe('the live team listener', () => {
  it('maps every snapshot like a load, filtered to the owner, and stops on unsubscribe', async () => {
    const got: unknown[] = [];
    const stop = watchTeams('u1', (teams) => got.push(teams));
    await vi.waitFor(() => expect(onSnapshot).toHaveBeenCalledTimes(1));
    expect(JSON.stringify(onSnapshot.mock.calls[0][0])).toContain('"userId","==","u1"');
    emit!({ docs: [{ id: 'T1', data: () => ({ name: 'Mine', budget: 420, drivers: [{ driverId: 'a' }, null] }) }] });
    expect(got[0]).toMatchObject([{ id: 'T1', name: 'Mine', budget: 420, drivers: [{ driverId: 'a' }] }]);
    stop();
    expect(unsub).toHaveBeenCalledTimes(1);
    emit!({ docs: [] });
    expect(got).toHaveLength(1);
  });

  it('never subscribes when cancelled before Firestore loads', async () => {
    onSnapshot.mockClear();
    watchTeams('u1', () => undefined)();
    await new Promise((r) => setTimeout(r, 0));
    expect(onSnapshot).not.toHaveBeenCalled();
  });
});
