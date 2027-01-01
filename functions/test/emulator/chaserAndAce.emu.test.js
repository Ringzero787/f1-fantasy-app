// F-219 on a real (emulated) Firestore: the chaser boost from menu to confirmed call, and the automatic Ace's transaction.
const test = require('node:test');
const assert = require('node:assert/strict');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f219-chaser';
if (!EMU) {
  test('chaser boost and automatic Ace on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}
if (!/^(127\.0\.0\.1|localhost|\[::1\]):\d+$/.test(EMU)) throw new Error(`refusing to run: ${EMU} is not a loopback address`);

const fft = require('firebase-functions-test')({ projectId: PROJECT });
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: PROJECT });
if (admin.app().options.projectId !== PROJECT) throw new Error('refusing to run: not the demo project');
const { moonshotQuote, moonshotMenu, moonshotConfirm } = require('../../lib/moonshot/calls.js');
const { autoAceTeamTx } = require('../../lib/teams/autoAce.js');
const db = admin.firestore();
const RACE = 'r14_2027';
const auth = { auth: { uid: 'me', token: {} } };
const ask = (over = {}) => ({ teamId: 't1', raceId: RACE, driverId: 'd1', predictionType: 'TOP_5', stakeCurrency: 'POINTS', stakeAmount: 100, ...over });
const config = (chaserMaxBoost) => db.doc('config/app').set({ moonshot: { enabled: true, unlockRound: 13, pricing: { mode: 'continuous', minMultiplier: 0.1, maxMultiplier: 6 }, maxSingleRewardPoints: 300, chaserMaxBoost, chaserGapPoints: 300 } });
const member = (uid, totalPoints, extra = {}) => db.doc(`leagues/L/members/${uid}`).set({ userId: uid, status: 'approved', totalPoints, ...extra });

test.beforeEach(async () => {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
  const soon = admin.firestore.Timestamp.fromMillis(Date.now() + 3 * 86400000);
  await Promise.all([
    config(1),
    db.doc(`races/${RACE}`).set({ seasonId: '2027', round: 14, name: 'Round 14', status: 'upcoming', schedule: { qualifying: soon, race: admin.firestore.Timestamp.fromMillis(Date.now() + 4 * 86400000) } }),
    db.doc(`moonshotModels/${RACE}`).set({ raceId: RACE, seasonId: '2027', round: 14, source: 'fixture', modelVersion: 'v1', positionsCount: 20, drivers: { d1: { predicted: 6, sigma: 3, positions: Array(20).fill(0.05) } } }),
    db.doc('fantasyTeams/t1').set({ userId: 'me', leagueId: 'L', seasonId: '2027', totalPoints: 1000, lockedPoints: 0, moonshotPoints: 0, budget: 400, isLocked: false, drivers: [{ driverId: 'x1', currentPrice: 120 }, { driverId: 'x2', currentPrice: 300 }], constructor: null }),
    db.doc('leagues/L').set({ name: 'L' }),
    member('me', 1000), member('top', 1150), member('wait', 9000, { status: 'pending' }),
  ]);
});
test.after(() => fft.cleanup());

test('150 behind: the menu states 1.5×, the quote pays it, and the confirmed call keeps it', async () => {
  const menu = await moonshotMenu.run(ask(), auth);
  assert.deepEqual(menu.chaser, { boost: 1.5, behind: 150 });
  const base = menu.predictions.find((p) => p.type === 'TOP_5').multiplier;
  const quote = await moonshotQuote.run(ask(), auth);
  assert.equal(quote.baseMultiplier, base);
  assert.equal(quote.multiplier, Math.round(base * 1.5 * 100) / 100);
  assert.equal(quote.potentialReward, Math.round(100 * quote.multiplier));
  // the leader pulls away before the confirm: the quoted terms stand
  await member('top', 5000);
  await moonshotConfirm.run({ quoteId: quote.quoteId }, auth);
  const call = (await db.collection('moonshots').get()).docs[0].data();
  assert.deepEqual([call.multiplier, call.baseMultiplier, call.potentialReward, call.stakeAmount, call.chaser], [quote.multiplier, base, quote.potentialReward, 100, { boost: 1.5, behind: 150 }]);
});

test('a reward at the cap before the boost is allowed, and pays past it; over the cap before the boost is refused', async () => {
  await member('top', 1300);
  const base = (await moonshotMenu.run(ask(), auth)).predictions.find((p) => p.type === 'TOP_5').multiplier;
  const stakes = (await moonshotMenu.run(ask(), auth)).stakes.POINTS;
  const fits = Math.max(...stakes.filter((s) => Math.round(s * base) <= 300));
  const over = stakes.find((s) => Math.round(s * base) > 300);
  const q = await moonshotQuote.run(ask({ stakeAmount: fits }), auth);
  assert.equal(q.potentialReward, Math.round(fits * Math.round(base * 2 * 100) / 100));
  await moonshotConfirm.run({ quoteId: q.quoteId }, auth);
  if (over) await assert.rejects(moonshotQuote.run(ask({ raceId: RACE, stakeAmount: over }), auth));
});

test('no boost for cash, for the leader, without a league, or when it is switched off', async () => {
  const points = async () => { const q = await moonshotQuote.run(ask(), auth); return [q.chaser, q.multiplier === q.baseMultiplier]; };
  const cash = await moonshotQuote.run(ask({ stakeCurrency: 'CASH', stakeAmount: 50 }), auth);
  assert.deepEqual([cash.chaser, cash.multiplier === cash.baseMultiplier], [null, true]);
  await db.doc('fantasyTeams/t1').update({ totalPoints: 2000 });
  assert.deepEqual(await points(), [null, true]);
  // left and rejoined: the member row is back at 0, the team is not
  await member('me', 0);
  assert.deepEqual(await points(), [null, true]);
  await member('me', 1000);
  await db.doc('fantasyTeams/t1').update({ totalPoints: 1000 });
  await config(0);
  assert.deepEqual(await points(), [null, true]);
  await config(1);
  await db.doc('fantasyTeams/t1').update({ leagueId: null });
  assert.deepEqual(await points(), [null, true]);
});

test('the automatic Ace is written once, and never over the player\'s own', async () => {
  const ref = db.doc('fantasyTeams/t1'), later = Date.now() + 60000;
  assert.deepEqual(await autoAceTeamTx(db, ref, 149, RACE, later), { kind: 'driver', id: 'x1' });
  assert.equal(await autoAceTeamTx(db, ref, 149, RACE, later), null);
  const t = (await ref.get()).data();
  assert.deepEqual([t.aceDriverId, t.aceConstructorId, t.autoAce], ['x1', null, { kind: 'driver', id: 'x1', raceId: RACE }]);
});
