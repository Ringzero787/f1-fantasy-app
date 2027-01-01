import type * as Invite from '../../src/utils/inviteLink';

let inv: typeof Invite;
let intent: { redirectSystemPath: (e: { path: string; initial: boolean }) => string };
beforeEach(() => {
  jest.resetModules(); // a fresh run of the app
  inv = require('../../src/utils/inviteLink');
  intent = require('../../app/+native-intent');
});

it.each([
  'theundercut://join/abc123',
  'theundercut:///join/ABC123',
  'theundercut://join?code=ABC123',
  'https://undercut.humannpc.com/join?code=abc123',
  'https://undercut.humannpc.com/join.html?utm=x&code=ABC123#top',
  '/join?code=ABC123',
])('%s is held and names no screen', (url) => {
  expect(intent.redirectSystemPath({ path: url, initial: true })).toBe('/');
  expect(inv.takeInvite()).toBe('ABC123');
  expect(intent.redirectSystemPath({ path: url, initial: false })).toBe('');
  expect(inv.takeInvite()).toBe('ABC123');
});

it('a join link without a code opens the app, not a missing page', () => {
  expect(intent.redirectSystemPath({ path: 'https://undercut.humannpc.com/join', initial: true })).toBe('/');
  expect(intent.redirectSystemPath({ path: 'theundercut://join/', initial: false })).toBe('');
  expect(inv.heldInvite()).toBeNull();
});

it.each(['theundercut://auth/google?code=secret', 'theundercut://picker', 'theundercut:///(simple)/profile', '/joined?code=ABC123', ''])('%s is left alone', (url) => {
  expect(intent.redirectSystemPath({ path: url, initial: false })).toBe(url);
  expect(inv.heldInvite()).toBeNull();
});

it('the link that started the app counts once, whoever reports it first', () => {
  inv.holdInvite('theundercut://join/ABC123', true);
  expect(inv.takeInvite()).toBe('ABC123');
  inv.holdInvite('theundercut://join/ABC123', true);
  expect(inv.takeInvite()).toBeNull();
});

it('the same invite tapped again is a new one; each is handed over once', () => {
  const heard = jest.fn();
  const off = inv.onInvite(heard);
  for (let i = 0; i < 2; i++) {
    inv.holdInvite('theundercut://join/ABC123', false);
    expect(inv.takeInvite()).toBe('ABC123');
    expect(inv.takeInvite()).toBeNull();
  }
  off();
  expect(heard).toHaveBeenCalledTimes(4);
});
