// F-223: a league's messages go to approved members only: no push and no in-app copy for somebody
// whose join still waits for the owner.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f223-push';
if (!EMU) {
  test('league push on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { sendPushToLeague } = require('../../lib/notifications/sendPush.js');
const db = admin.firestore();

test('a pending member gets neither the push nor the in-app copy; approved and older members do', async (t) => {
  const members = { owner: 'approved', ann: 'approved', old: undefined, pete: 'pending' };
  for (const [uid, status] of Object.entries(members)) {
    await db.doc(`leagues/L1/members/${uid}`).set({ userId: uid, ...(status ? { status } : {}) });
    await db.doc(`users/${uid}`).set({ pushToken: `ExponentPushToken[${uid}]` });
  }
  const pushed = [];
  t.mock.method(global, 'fetch', async (_url, init) => { pushed.push(JSON.parse(init.body).to); return { ok: true }; });
  await sendPushToLeague('L1', 'Paddock Pals', 'Lineups by Friday', { type: 'announcement', leagueId: 'L1' }, 'owner');
  assert.deepEqual(pushed.sort(), ['ExponentPushToken[ann]', 'ExponentPushToken[old]']);
  const copies = (await db.collection('notifications').get()).docs.map((d) => d.data().userId);
  assert.deepEqual(copies.sort(), ['ann', 'old']);
});

test('the push is titled with the league\'s own name, not the one in the announcement', async (t) => {
  await db.doc('leagues/L2').set({ name: 'Paddock Pals', ownerId: 'owner' });
  await db.doc('leagues/L2/members/ann').set({ userId: 'ann', status: 'approved' });
  await db.doc('users/ann').set({ pushToken: 'ExponentPushToken[ann]' });
  const ref = db.doc('leagues/L2/announcements/a1');
  await ref.set({ leagueId: 'L2', leagueName: 'You have won a prize', authorId: 'owner', authorName: 'Olive', message: 'Lineups by Friday', isActive: true });
  const titles = [];
  t.mock.method(global, 'fetch', async (_url, init) => { titles.push(JSON.parse(init.body).title); return { ok: true }; });
  const { onAnnouncementCreated } = require('../../lib/notifications/triggers.js');
  await onAnnouncementCreated.run({ data: await ref.get(), params: { leagueId: 'L2', announcementId: 'a1' } });
  assert.deepEqual(titles, ['Paddock Pals']);
});
