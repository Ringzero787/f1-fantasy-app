import { holdInvite, inviteCode, landingFor, takeInvite } from '../../src/utils/inviteLink';
import { redirectSystemPath } from '../../app/+native-intent';

const TO = '/(simple)?join=true&code=ABC123';

it.each([
  'theundercut://join/abc123',
  'theundercut:///join/ABC123',
  'theundercut://join?code=ABC123',
  'https://undercut.humannpc.com/join?code=abc123',
  'https://undercut.humannpc.com/join.html?utm=x&code=ABC123#top',
  '/join?code=ABC123',
])('%s opens the join form', (url) => {
  expect(inviteCode(url)).toBe('ABC123');
  expect(landingFor(url)).toBe(TO);
});

it('a join link without a code opens the app, not a missing page', () => {
  expect(landingFor('https://undercut.humannpc.com/join')).toBe('/');
  expect(landingFor('theundercut://join/')).toBe('/');
});

it.each(['theundercut://auth/google?code=secret', 'theundercut://picker', 'theundercut:///(simple)/profile', '/joined?code=ABC123', ''])('%s is left alone', (url) => {
  expect(landingFor(url)).toBe(url);
});

it('the code waits for sign-in and is used once', () => {
  takeInvite();
  expect(redirectSystemPath({ path: 'theundercut://join/abc123', initial: true })).toBe(TO);
  expect(takeInvite()).toBe('ABC123');
  expect(takeInvite()).toBeNull();
});

it('another link does not drop a waiting code', () => {
  holdInvite('ABC123');
  redirectSystemPath({ path: 'theundercut://auth/google?code=x', initial: false });
  expect(takeInvite()).toBe('ABC123');
});
