import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A fake Firestore module: every call is recorded, and each test decides what a read answers.
const calls: string[] = [];
let getDocImpl: (path: string) => Promise<unknown> = async () => ({ exists: () => false, id: 'x', data: () => ({}) });
let getDocsImpl: (q: unknown) => Promise<unknown> = async () => ({ docs: [] });
const m = {
  doc: (_db: unknown, ...path: string[]) => path.join('/'),
  collection: (_db: unknown, ...path: string[]) => ({ path: path.join('/') }),
  query: (c: { path: string }, ...parts: string[]) => ({ path: c.path, parts }),
  orderBy: (f: string, d = 'asc') => `orderBy(${f},${d})`,
  where: (f: string, op: string, v: unknown) => `where(${f}${op}${String(v)})`,
  limit: (n: number) => `limit(${n})`,
  getDoc: (path: string) => { calls.push(`getDoc ${path}`); return getDocImpl(path); },
  getDocs: (q: { path: string; parts: string[] }) => { calls.push(`getDocs ${q.path} ${q.parts.join(' ')}`); return getDocsImpl(q); },
};
vi.mock('./firebase', () => ({ firestore: async () => ({ m, db: {} }), callable: async () => () => ({}) }));
vi.mock('./env', () => ({ SEASON: '2026' }));
const fetchBoard = vi.fn();
const loadCurrentRace = vi.fn();
vi.mock('./moonshotApi', () => ({ fetchBoard: (...a: unknown[]) => fetchBoard(...a), loadCurrentRace: () => loadCurrentRace() }));
vi.mock('./leagueApi', () => ({ loadLeagueDoc: async () => null, loadLeagueView: async () => null }));

const api = await import('./leagueTabApi');
const snapDoc = (raceId: string) => ({ exists: () => true, id: raceId, data: () => ({ raceId, round: 19, roster: { drivers: [{ driverId: 'drv_a' }] }, phases: {} }) });

beforeEach(() => { calls.length = 0; api.cacheOwner(`u-${Math.random()}`); fetchBoard.mockReset(); loadCurrentRace.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('the session cache', () => {
  it('reads a snapshot once per account, and again for another account', async () => {
    getDocImpl = async () => snapDoc('r19_2026');
    api.cacheOwner('u-one');
    await api.readSnapshot('t1', 'r19_2026');
    await api.readSnapshot('t1', 'r19_2026');
    expect(calls).toHaveLength(1);
    api.cacheOwner('u-one');                 // the same account again changes nothing
    await api.readSnapshot('t1', 'r19_2026');
    expect(calls).toHaveLength(1);
    api.cacheOwner('u-two');                 // another account: nothing from the last one is served
    await api.readSnapshot('t1', 'r19_2026');
    expect(calls).toHaveLength(2);
  });
  it('a refused or failed read answers null and is not kept', async () => {
    getDocImpl = async () => { throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); };
    expect(await api.readSnapshot('t1', 'r19_2026')).toBeNull();
    getDocImpl = async () => snapDoc('r19_2026');
    expect(await api.readSnapshot('t1', 'r19_2026')).not.toBeNull();
    expect(calls).toHaveLength(2);
  });
  it('a missing document is not kept either (the round may be scored minutes later)', async () => {
    getDocImpl = async () => ({ exists: () => false });
    expect(await api.readSnapshot('t1', 'r19_2026')).toBeNull();
    await api.readSnapshot('t1', 'r19_2026');
    expect(calls).toHaveLength(2);
  });
});

describe('readLeagueResults', () => {
  it('an empty raceResultIds (after the rollover) is no rounds, with no read at all', async () => {
    expect(await api.readLeagueResults('L1', [])).toEqual([]);
    expect(calls).toEqual([]);
  });
  it('reads the listed rounds by id, as the app does, and drops a missing one', async () => {
    getDocImpl = async (path) => (path.endsWith('gone') ? { exists: () => false } : { exists: () => true, id: path.split('/').pop(), data: () => ({ round: 19, entries: [{ userId: 'u1', points: 10, rank: 1 }] }) });
    const out = await api.readLeagueResults('L1', ['r19_2026', 'gone']);
    expect(out?.map((r) => r.raceId)).toEqual(['r19_2026']);
    expect(calls).toEqual(['getDoc leagues/L1/raceResults/r19_2026', 'getDoc leagues/L1/raceResults/gone']);
  });
  it('without the field, lists the newest rounds first (a single-field order needs no new index)', async () => {
    getDocsImpl = async () => ({ docs: [] });
    await api.readLeagueResults('L1', null);
    expect(calls).toEqual(['getDocs leagues/L1/raceResults orderBy(round,desc) limit(60)']);
  });
});

describe('readBoard', () => {
  const race = { raceId: 'r20_2026', round: 20, name: 'Example', status: 'upcoming' };
  const call = (result: 'HIT' | null) => ({ id: 'c1', result });
  it('an open board is asked again after a minute; a settled one is kept', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.UTC(2026, 11, 11));
    loadCurrentRace.mockResolvedValue(race);
    fetchBoard.mockResolvedValue([call(null)]);
    await api.readBoard('L1');
    await api.readBoard('L1');
    expect(fetchBoard).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.UTC(2026, 11, 11) + api.SHORT_MS + 1);
    fetchBoard.mockResolvedValue([call('HIT')]);
    await api.readBoard('L1');
    expect(fetchBoard).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.UTC(2026, 11, 11) + api.SHORT_MS * 10);
    loadCurrentRace.mockResolvedValue(race);
    await api.readBoard('L1');
    expect(fetchBoard).toHaveBeenCalledTimes(2);   // settled: kept for the session
  });
  it('is per league and race, and an empty board is never kept for long', () => {
    expect(api.boardKeep(null)).toBe(0);
    expect(api.boardKeep({ round: 1, raceName: '', calls: [] })).toBe(api.SHORT_MS);
    expect(api.boardKeep({ round: 1, raceName: '', calls: [call(null)] as never })).toBe(api.SHORT_MS);
    expect(api.boardKeep({ round: 1, raceName: '', calls: [call('HIT')] as never })).toBe(Number.POSITIVE_INFINITY);
  });
  it('a refused callable answers null and is not kept', async () => {
    loadCurrentRace.mockResolvedValue(race);
    fetchBoard.mockRejectedValueOnce(new Error('permission-denied')).mockResolvedValueOnce([]);
    expect(await api.readBoard('L2')).toBeNull();
    expect(await api.readBoard('L2')).toMatchObject({ round: 20, calls: [] });
  });
});

describe('readSeasonActivity', () => {
  it('is kept per league and published round', async () => {
    getDocsImpl = async () => ({ docs: [] });
    await api.readSeasonActivity('L1', 19);
    await api.readSeasonActivity('L1', 19);
    await api.readSeasonActivity('L1', 20);
    expect(calls).toEqual(['getDocs leagues/L1/activity orderBy(createdAt,desc) limit(150)', 'getDocs leagues/L1/activity orderBy(createdAt,desc) limit(150)']);
  });
});
