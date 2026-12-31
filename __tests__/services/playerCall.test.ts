/** F-218: player calls go through the shared function, and to their own when it cannot take them. */
const calls: Array<[string, unknown, unknown]> = [];
let shared: jest.Mock; let direct: jest.Mock;
jest.mock('../../src/config/firebase', () => ({
  functions: {},
  httpsCallable: (_f: unknown, name: string, options: unknown) => (data: unknown) => { calls.push([name, data, options]); return name === 'playerCall' ? shared(data) : direct(data); },
}));
const load = () => { let m!: typeof import('../../src/services/playerCall'); jest.isolateModules(() => { m = require('../../src/services/playerCall'); }); return m; };
const err = (code: string, message: string, details?: unknown) => Object.assign(new Error(message), { code: `functions/${code}`, details });
const names = () => calls.map((c) => c[0]);

beforeEach(() => { calls.length = 0; shared = jest.fn(async () => ({ data: 'shared' })); direct = jest.fn(async () => ({ data: 'direct' })); });

it('sends the action and its data, with the same options', async () => {
  const save = load().playerCallable('applyLineupSecure', { timeout: 20_000 });
  expect(await save({ teamId: 't' })).toEqual({ data: 'shared' });
  expect(calls).toEqual([['playerCall', { action: 'applyLineupSecure', data: { teamId: 't' } }, { timeout: 20_000 }]]);
});
it('a server without it: the named function answers, and is asked first from then on', async () => {
  shared.mockRejectedValue(err('not-found', 'NOT_FOUND'));
  const m = load();
  expect(await m.playerCallable('a')()).toEqual({ data: 'direct' });
  await m.playerCallable('b')();
  expect(names()).toEqual(['playerCall', 'a', 'b']);
});
it('an action it does not know goes to its own function, that one only', async () => {
  shared.mockRejectedValueOnce(err('unimplemented', 'Unknown action'));
  const m = load();
  await m.playerCallable('a')(); await m.playerCallable('b')();
  expect(names()).toEqual(['playerCall', 'a', 'playerCall']);
});
it.each([['failed-precondition', 'Team is locked'], ['not-found', 'Team not found'], ['internal', 'internal'], ['deadline-exceeded', 'deadline-exceeded'], ['permission-denied', 'Not your team']])(
  'a refusal or a lost answer is passed on, never sent a second way: %s', async (code, message) => {
    const e = err(code, message, { reason: 'prices' });
    shared.mockRejectedValueOnce(e);
    await expect(load().playerCallable('a')()).rejects.toBe(e);
    expect(names()).toEqual(['playerCall']);
  });
it('the switch in config/app sends calls to their own functions; anything else leaves it on', async () => {
  const m = load(); const call = m.playerCallable('a');
  m.setPlayerServer({ enabled: false }); await call();
  for (const v of [undefined, null, {}, 'no', { enabled: true }]) { m.setPlayerServer(v); await call(); }
  expect(names()).toEqual(['a', ...Array(5).fill('playerCall')]);
});
