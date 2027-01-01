/** F-223: the push token follows the signed-in account, and the phone's prompt only follows a button. */
const calls: string[] = [];
let permission = { status: 'granted', canAskAgain: true };
const unregister = jest.fn(async () => undefined);
const getExpo = jest.fn(async (_o: unknown) => ({ data: 'ExponentPushToken[new]' }));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-notifications', () => ({
  setNotificationHandler: () => undefined,
  getPermissionsAsync: async () => permission,
  requestPermissionsAsync: async () => { calls.push('prompt'); return permission; },
  setNotificationChannelAsync: async () => { calls.push('channel'); },
  getExpoPushTokenAsync: (o: unknown) => getExpo(o),
  unregisterForNotificationsAsync: () => unregister(),
  AndroidImportance: { HIGH: 4 },
}));
const server = jest.fn(async (_d: unknown) => ({ data: { ok: true } }));
jest.mock('../../src/config/firebase', () => ({ db: {}, functions: {}, collections: {}, doc: (_d: unknown, ...p: string[]) => p.join('/'), httpsCallable: (_f: unknown, name: string) => (d: unknown) => { calls.push(name); return server(d); } }));
const updateDoc = jest.fn((_ref: unknown, _d: unknown): Promise<void> => Promise.resolve());
jest.mock('firebase/firestore', () => ({ updateDoc: (r: unknown, d: unknown) => updateDoc(r, d) }));

import { askPushPermission, getPushPermission, registerPushToken, removePushToken } from '../../src/services/notification.service';
import { offerPush } from '../../src/simple/grid/pushOffer';

beforeEach(() => {
  calls.length = 0; permission = { status: 'granted', canAskAgain: true };
  jest.clearAllMocks();
});
afterEach(() => jest.useRealTimers());

it('registering never prompts: nothing happens until notifications are allowed', async () => {
  permission = { status: 'undetermined', canAskAgain: true };
  expect(await registerPushToken('u1')).toBeNull();
  expect(calls).toEqual([]);
  expect(await getPushPermission()).toBe('undetermined');
  permission = { status: 'denied', canAskAgain: false };
  expect(await getPushPermission()).toBe('denied');
});

it('the channel exists before the prompt, which Android 13 needs', async () => {
  await askPushPermission();
  expect(calls).toEqual(['channel', 'prompt']);
});

it('saves through the server, and on the account itself when the server cannot', async () => {
  expect(await registerPushToken('u1')).toBe('ExponentPushToken[new]');
  expect(server).toHaveBeenCalledWith({ token: 'ExponentPushToken[new]' });
  expect(updateDoc).not.toHaveBeenCalled();
  server.mockRejectedValueOnce(Object.assign(new Error('NOT_FOUND'), { code: 'functions/not-found' }));
  await registerPushToken('u1');
  expect(updateDoc).toHaveBeenCalledWith('users/u1', { pushToken: 'ExponentPushToken[new]' });
});

it('a refresh uses the token the phone handed over, and writes only when it changed something', async () => {
  const device = { type: 'android', data: 'abc' } as never;
  await registerPushToken('u1', device, 'ExponentPushToken[new]');
  expect(getExpo).toHaveBeenCalledWith(expect.objectContaining({ devicePushToken: device }));
  expect(server).not.toHaveBeenCalled();
  await registerPushToken('u1', device, 'ExponentPushToken[old]');
  expect(server).toHaveBeenCalledTimes(1);
});

it('sign-out takes the token off the account; with no signal it gives up after 3 s and silences the phone', async () => {
  await removePushToken('u1');
  expect(updateDoc).toHaveBeenCalledWith('users/u1', { pushToken: null });
  expect(unregister).not.toHaveBeenCalled();
  jest.useFakeTimers();
  updateDoc.mockReturnValueOnce(new Promise(() => undefined));
  const gone = removePushToken('u1');
  await jest.advanceTimersByTimeAsync(3000);
  await gone;
  expect(unregister).toHaveBeenCalledTimes(1);
});

it('the card shows only while the phone would still ask, and never after NOT NOW', () => {
  const base = { permission: 'undetermined' as const, declined: false, demo: false, amazon: false, web: false };
  expect(offerPush(base)).toBe(true);
  for (const no of [{ permission: null }, { permission: 'granted' as const }, { permission: 'denied' as const }, { declined: true }, { demo: true }, { amazon: true }, { web: true }]) expect(offerPush({ ...base, ...no })).toBe(false);
});
