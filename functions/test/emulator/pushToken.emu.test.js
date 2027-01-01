// F-223: one phone, two accounts: the token moves to whoever signed in last.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f223-token';
if (!EMU) {
  test('savePushToken on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const fft = require('firebase-functions-test')({ projectId: PROJECT });
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { savePushToken } = require('../../lib/notifications/pushToken.js');
const db = admin.firestore();
const T = 'ExponentPushToken[phone-1]';
const tokenOf = async (uid) => (await db.doc(`users/${uid}`).get()).data()?.pushToken;
const save = (uid, token = T) => savePushToken.run({ token }, { auth: { uid, token: {} } });
test.after(() => fft.cleanup());

test('the token moves to the account that saved it, and only that token moves', async () => {
  await db.doc('users/ann').set({ pushToken: T });
  await db.doc('users/ben').set({ displayName: 'Ben' });
  await db.doc('users/cat').set({ pushToken: 'ExponentPushToken[phone-2]' });
  await save('ben'); await save('ben');
  assert.deepEqual([await tokenOf('ann'), await tokenOf('ben'), await tokenOf('cat')], [null, T, 'ExponentPushToken[phone-2]']);
});

test('signed out, a made-up token and an account with no profile are refused', async () => {
  await assert.rejects(savePushToken.run({ token: T }, {}), { code: 'unauthenticated' });
  for (const bad of [null, 7, 'abc', 'ExponentPushToken[]']) await assert.rejects(save('ben', bad), { code: 'invalid-argument' });
  await assert.rejects(save('ghost'), { code: 'failed-precondition' });
  assert.equal((await db.doc('users/ghost').get()).exists, false);
});
