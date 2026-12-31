/**
 * F-059: team-name uniqueness is asked of the server (checkTeamNameAvailable),
 * never answered with a global fantasyTeams query from the client.
 */
const callables: Record<string, jest.Mock> = {};
const getDocs = jest.fn();
const addDoc = jest.fn();
const updateDoc = jest.fn();
const getDoc = jest.fn();

// team.service takes httpsCallable from the app's firebase config module.
jest.mock('../../src/config/firebase', () => ({
  db: {},
  functions: {},
  // F-218: the shared function runs the action of that name
  httpsCallable: (_f: unknown, name: string) => (...args: unknown[]) => (name === 'playerCall'
    ? callables[(args[0] as { action: string }).action]((args[0] as { data?: unknown }).data) : callables[name](...args)),
}));
jest.mock('firebase/firestore', () => ({
  collection: jest.fn(() => ({})),
  doc: jest.fn(() => ({})),
  query: jest.fn((...a: unknown[]) => ({ q: a })),
  where: jest.fn((...a: unknown[]) => ({ where: a })),
  limit: jest.fn((n: number) => ({ limit: n })),
  orderBy: jest.fn(),
  getDocs: (...a: unknown[]) => getDocs(...a),
  getDoc: (...a: unknown[]) => getDoc(...a),
  addDoc: (...a: unknown[]) => addDoc(...a),
  updateDoc: (...a: unknown[]) => updateDoc(...a),
  setDoc: jest.fn(),
  deleteDoc: jest.fn(),
  serverTimestamp: jest.fn(() => 'ts'),
  increment: jest.fn(),
  arrayUnion: jest.fn(),
  Timestamp: class {},
}));

import { teamService } from '../../src/services/team.service';

beforeEach(() => {
  jest.clearAllMocks();
  callables.checkTeamNameAvailable = jest.fn();
  callables.createTeamSecure = jest.fn();
});

describe('team name availability', () => {
  it('createTeam makes one server call and shows its refusal of a taken name (F-215)', async () => {
    callables.createTeamSecure.mockRejectedValue(new Error('A team with this name already exists'));
    await expect(teamService.createTeam('u1', 'L1', 'Apex')).rejects.toThrow('A team with this name already exists');
    expect(callables.createTeamSecure).toHaveBeenCalledTimes(1);
    expect(callables.checkTeamNameAvailable).not.toHaveBeenCalled();
    expect(getDocs).not.toHaveBeenCalled();
    expect(addDoc).not.toHaveBeenCalled();
  });

  it('createTeam returns the team the server made', async () => {
    callables.createTeamSecure.mockResolvedValue({
      data: { id: 'new-team', teamId: 'new-team', drivers: [], userId: 'u1', name: 'Apex', leagueId: null },
    });
    const team = await teamService.createTeam('u1', null, 'Apex');
    expect(team.id).toBe('new-team');
    expect(callables.createTeamSecure).toHaveBeenCalledWith({ name: 'Apex', leagueId: null });
    expect(addDoc).not.toHaveBeenCalled();
    expect(getDocs).not.toHaveBeenCalled();
  });

  it('F-215: the team carries the name the server saved, not the one typed', async () => {
    callables.createTeamSecure.mockResolvedValue({ data: { teamId: 't9', name: 'Apex X', drivers: [] } });
    expect((await teamService.createTeam('u1', null, 'Apex   X')).name).toBe('Apex X');
  });

  it('the naming screen warms the server at most once in five minutes and never throws', async () => {
    callables.createTeamSecure.mockRejectedValue(new Error('offline'));
    expect(teamService.warmCreateTeam(10_000_000)).toBe(true);
    expect(teamService.warmCreateTeam(10_060_000)).toBe(false);
    expect(teamService.warmCreateTeam(10_301_000)).toBe(true);
    await new Promise((r) => setTimeout(r, 0));
    expect(callables.createTeamSecure).toHaveBeenCalledTimes(2);
    expect(callables.createTeamSecure).toHaveBeenCalledWith({ warmup: true });
  });

  it('updateTeamName excludes the team being renamed', async () => {
    getDoc.mockResolvedValue({ exists: () => true, id: 't1', data: () => ({ name: 'Old', userId: 'u1', drivers: [] }) });
    callables.checkTeamNameAvailable.mockResolvedValue({ data: { available: true } });
    await teamService.updateTeamName('t1', 'New Name');
    expect(callables.checkTeamNameAvailable).toHaveBeenCalledWith({ name: 'New Name', excludeTeamId: 't1' });
    expect(updateDoc).toHaveBeenCalled();
    expect(getDocs).not.toHaveBeenCalled();
  });
});
