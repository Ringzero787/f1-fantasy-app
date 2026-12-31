/**
 * F-183: teamService.warmLineup sends `{ warmup: true }` to applyLineupSecure without waiting for
 * it, swallows its failure, and sends at most once every five minutes per app session.
 */
const callables: Record<string, jest.Mock> = {};

jest.mock('../../src/config/firebase', () => ({
  db: {},
  functions: {},
  // F-218: the shared function runs the action of that name
  httpsCallable: (_f: unknown, name: string) => (...args: unknown[]) => (name === 'playerCall'
    ? callables[(args[0] as { action: string }).action]((args[0] as { data?: unknown }).data) : callables[name](...args)),
}));
jest.mock('firebase/firestore', () => ({
  collection: jest.fn(), doc: jest.fn(), query: jest.fn(), where: jest.fn(), limit: jest.fn(), orderBy: jest.fn(),
  getDocs: jest.fn(), getDoc: jest.fn(), addDoc: jest.fn(), updateDoc: jest.fn(), setDoc: jest.fn(), deleteDoc: jest.fn(),
  serverTimestamp: jest.fn(), increment: jest.fn(), arrayUnion: jest.fn(), Timestamp: class {},
}));

import { teamService } from '../../src/services/team.service';

const flush = () => new Promise((r) => setImmediate(r));

describe('teamService.warmLineup', () => {
  it('sends one warm-up, then none for five minutes, and survives a refusal', async () => {
    callables.applyLineupSecure = jest.fn().mockRejectedValue(Object.assign(new Error('teamId required'), { code: 'functions/invalid-argument' }));
    const t0 = 10_000_000;

    expect(teamService.warmLineup(t0)).toBe(true);
    await flush();
    expect(callables.applyLineupSecure).toHaveBeenCalledTimes(1);
    expect(callables.applyLineupSecure).toHaveBeenCalledWith({ warmup: true });

    expect(teamService.warmLineup(t0 + 60_000)).toBe(false);
    expect(teamService.warmLineup(t0 + 5 * 60_000 - 1)).toBe(false);
    await flush();
    expect(callables.applyLineupSecure).toHaveBeenCalledTimes(1);

    expect(teamService.warmLineup(t0 + 5 * 60_000)).toBe(true);
    await flush();
    expect(callables.applyLineupSecure).toHaveBeenCalledTimes(2);
  });

  it('a save passes the client tag through with the plan', async () => {
    callables.applyLineupSecure = jest.fn().mockResolvedValue({ data: { team: { id: 't1', userId: 'u1', drivers: [] }, sales: [] } });
    await teamService.applyLineup('t1', { sellDrivers: ['ver'], sellConstructor: false, buyConstructor: null, buyDrivers: [], client: { version: '2.10.1', platform: 'android' } }).catch(() => { /* team projection is not under test */ });
    expect(callables.applyLineupSecure).toHaveBeenCalledWith(expect.objectContaining({ teamId: 't1', client: { version: '2.10.1', platform: 'android' } }));
  });
});
