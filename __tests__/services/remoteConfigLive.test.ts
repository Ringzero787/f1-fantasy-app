/**
 * F-179: fetchAll reports whether config/gameRules and config/app were really read. The store keeps
 * the last good copy only when these flags are false, so a refactor that returned a copy of the
 * defaults on failure must fail here.
 */
const getDoc = jest.fn();
const getDocs = jest.fn();
jest.mock('firebase/firestore', () => ({
  doc: jest.fn((_db, ...path: string[]) => path.join('/')),
  getDoc: (...a: unknown[]) => getDoc(...a),
  collection: jest.fn(),
  getDocs: (...a: unknown[]) => getDocs(...a),
  orderBy: jest.fn(),
  query: jest.fn(),
}));
jest.mock('../../src/config/firebase', () => ({ db: {} }));

const setPlayerServer = jest.fn();
jest.mock('../../src/services/playerCall', () => ({ setPlayerServer: (v: unknown) => setPlayerServer(v) }));

import { remoteConfigService } from '../../src/services/remoteConfig.service';

const snap = (data: Record<string, unknown> | null) => ({ exists: () => data !== null, data: () => data });

describe('fetchAll liveness flags', () => {
  beforeEach(() => {
    getDoc.mockReset();
    getDocs.mockReset();
    getDocs.mockResolvedValue({ empty: true, docs: [] });
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('both documents read: live', async () => {
    getDoc.mockResolvedValue(snap({ minVersion: '2.3.2' }));
    const d = await remoteConfigService.fetchAll();
    expect(d.configLive).toBe(true);
    expect(d.appConfigLive).toBe(true);
  });

  it('config/app sets the player-server switch; a failed read leaves it as it was (F-218)', async () => {
    setPlayerServer.mockClear();
    getDoc.mockResolvedValue(snap({ playerServer: { enabled: false } }));
    await remoteConfigService.fetchAll();
    expect(setPlayerServer.mock.calls).toEqual([[{ enabled: false }]]);
    getDoc.mockRejectedValue(new Error('permission-denied'));
    await remoteConfigService.fetchAll();
    expect(setPlayerServer).toHaveBeenCalledTimes(1);
  });

  it('reads refused (signed out / offline): not live', async () => {
    getDoc.mockRejectedValue(new Error('permission-denied'));
    const d = await remoteConfigService.fetchAll();
    expect(d.configLive).toBe(false);
    expect(d.appConfigLive).toBe(false);
  });

  it('documents missing: not live', async () => {
    getDoc.mockResolvedValue(snap(null));
    const d = await remoteConfigService.fetchAll();
    expect(d.configLive).toBe(false);
    expect(d.appConfigLive).toBe(false);
  });
});
