// F-199: the lineup unlock against the Firestore emulator (`npm run test:rules`): the real
// transaction, the real write, and the real roster guard reading what it wrote.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('needs FIRESTORE_EMULATOR_HOST (run via npm run test:rules)');
if (!admin.apps.length) admin.initializeApp({ projectId: 'demo-uc-lineup' });
const db = admin.firestore();
const { unlockLineupTx } = require('../functions/lib/locks/lineupUnlock.js');
const { applyLineupTx } = require('../functions/lib/teams/teamOperations.js');
const { liveLockState } = require('../functions/lib/locks/lockState.js');

const T = (ms) => admin.firestore.Timestamp.fromMillis(ms);
const HOUR = 3600 * 1000;
const RACE_ID = 'opener_2027';
const marker = (session) => `${session}_${RACE_ID}`;
const clock = { completedRaceCount: 0, racesLeft: 24 };
const held = (id) => ({ driverId: id, name: id, shortName: id.toUpperCase(), constructorId: 'mcl', purchasePrice: 100, currentPrice: 100, pointsScored: 12, racesHeld: 0, contractLength: 3, addedAtRace: 0 });

/** A weekend whose race starts `startsIn` from now, with qualifying (and the sprint) scored. */
async function weekend(startsIn, race = {}) {
  const start = Date.now() + startsIn;
  await db.doc('config/lockState').set({
    raceId: RACE_ID, aceFreezeFrom: T(start - 27 * HOUR), aceLockTime: T(start), aceLockUntil: T(start + 24 * HOUR),
    aceQualiKey: marker('quali'), aceSprintKey: marker('sprint'),
  });
  await db.doc(`races/${RACE_ID}`).set({ seasonId: '2027', round: 1, name: 'Opener', status: 'in_progress', hasSprint: true, qualifyingScored: true, sprintScored: true, schedule: { race: T(start) }, ...race });
  await db.doc('config/gameRules').set({ aceMaxPrice: 149 });
  for (const id of ['aaa', 'bbb', 'ccc']) await db.doc(`drivers/${id}`).set({ id, name: id, price: 100, constructorId: 'mcl' });
  return start;
}
async function team(id, start, extra = {}, lock = {}) {
  await db.doc(`fantasyTeams/${id}`).set({
    userId: 'u1', name: 'Team', isLocked: true, drivers: [held('aaa'), held('bbb')], budget: 500, totalSpent: 200, totalPoints: 24, lockedPoints: 0,
    scoredRaces: [marker('sprint'), marker('quali')],
    lockStatus: { canModify: false, isSeasonLocked: false, seasonLockRacesRemaining: 0, lockReason: 'Locked for Opener', nextUnlockTime: T(start + 24 * HOUR),
      aceFreezeFrom: T(start - 27 * HOUR), aceLockTime: T(start), aceLockUntil: T(start + 24 * HOUR), aceQualiKey: marker('quali'), aceSprintKey: marker('sprint'), ...lock },
    ...extra,
  });
}
const data = async (p) => (await db.doc(p).get()).data();

test('unlock, change the lineup, and the points already scored stay with the pick that earned them', async () => {
  const start = await weekend(20 * HOUR);
  await team('U1', start);
  const live = await liveLockState(db);
  await assert.rejects(applyLineupTx('U1', 'u1', { sellDrivers: ['aaa'], sellConstructor: false, buyConstructor: null, buyDrivers: [] }, clock, live), /Team is locked/);

  const r = await unlockLineupTx('U1', 'u1', '2027');
  assert.deepEqual({ used: r.used, limit: r.limit, raceId: r.raceId, closesAt: r.closesAt }, { used: 1, limit: 3, raceId: RACE_ID, closesAt: start - HOUR });
  let t = await data('fantasyTeams/U1');
  assert.equal(t.isLocked, false);
  assert.equal(t.lockStatus.canModify, true);
  assert.equal(t.lockStatus.unlockedUntil.toMillis(), start - HOUR);
  assert.deepEqual(t.lockStatus.unlocks, { season: '2027', used: 1, raceIds: [RACE_ID] });
  assert.equal(t.lockStatus.aceLockTime.toMillis(), start, 'the weekend stamp is untouched');
  assert.equal(t.lockStatus.nextUnlockTime.toMillis(), start + 24 * HOUR);

  // the roster guard, with the live weekend it reads in production, now lets the save through
  await applyLineupTx('U1', 'u1', { sellDrivers: ['aaa'], sellConstructor: false, buyConstructor: null, buyDrivers: [{ id: 'ccc', contractLength: 3 }] }, clock, live);
  t = await data('fantasyTeams/U1');
  assert.deepEqual(t.drivers.map((d) => d.driverId), ['bbb', 'ccc']);
  assert.equal(t.lockedPoints, 12, 'the sold pick keeps its qualifying points, banked');
  assert.equal(t.drivers.find((d) => d.driverId === 'ccc').pointsScored, 0, 'the new pick starts at zero');
  assert.deepEqual(t.scoredRaces, [marker('sprint'), marker('quali')], 'so the race run will not fold qualifying in again');

  // one a weekend: an open unlock is not charged twice
  await assert.rejects(unlockLineupTx('U1', 'u1', '2027'), /already open/);
  assert.equal((await data('fantasyTeams/U1')).lockStatus.unlocks.used, 1);
});

test('it closes one hour before the race on the clock, with no sweep having run', async () => {
  const start = await weekend(20 * HOUR);
  await team('U2', start);
  await unlockLineupTx('U2', 'u1', '2027');
  // the race start is brought forward to 30 minutes from now: the unlock is past its close
  const soon = Date.now() + HOUR / 2;
  await db.doc('config/lockState').update({ aceLockTime: T(soon) });
  await db.doc('fantasyTeams/U2').update({ 'lockStatus.aceLockTime': T(soon) });
  const live = await liveLockState(db);
  assert.equal((await data('fantasyTeams/U2')).isLocked, false, 'nothing has locked it again yet');
  await assert.rejects(applyLineupTx('U2', 'u1', { sellDrivers: ['aaa'], sellConstructor: false, buyConstructor: null, buyDrivers: [] }, clock, live), /unlock closed one hour before the race/);
  await assert.rejects(unlockLineupTx('U2', 'u1', '2027'), /already used an unlock this weekend/);
});

test('refused: too late, not scored yet, someone else, a team that joined after the lock, none left', async () => {
  let start = await weekend(HOUR / 2);
  await team('U3', start);
  await assert.rejects(unlockLineupTx('U3', 'u1', '2027'), /close one hour before the race/);

  start = await weekend(20 * HOUR, { qualifyingScored: false });
  await team('U4', start);
  await assert.rejects(unlockLineupTx('U4', 'u1', '2027'), /once qualifying has been scored/);

  start = await weekend(20 * HOUR);
  await team('U5', start);
  await assert.rejects(unlockLineupTx('U5', 'someone-else', '2027'), /Not your team/);
  await assert.rejects(unlockLineupTx('nope', 'u1', '2027'), /Team not found/);
  await team('U6', start, { scoredRaces: [] });
  await assert.rejects(unlockLineupTx('U6', 'u1', '2027'), /once qualifying has been scored/);
  await team('U7', start, {}, { unlocks: { season: '2027', used: 3, raceIds: ['a', 'b', 'c'] } });
  await assert.rejects(unlockLineupTx('U7', 'u1', '2027'), /used all 3 of your lineup unlocks/);
  await team('U8', start, {}, { unlocks: { season: '2026', used: 3, raceIds: [] } });
  assert.equal((await unlockLineupTx('U8', 'u1', '2027')).used, 1, 'last season does not count');
  for (const id of ['U3', 'U4', 'U5', 'U6', 'U7']) assert.equal((await data(`fantasyTeams/${id}`)).isLocked, true, id);

  // the switch: 0 in config/gameRules turns it off without a deploy
  await db.doc('config/gameRules').set({ lineupUnlocksPerSeason: 0 });
  await team('U9', start);
  await assert.rejects(unlockLineupTx('U9', 'u1', '2027'), /not available/);
  await db.doc('config/lockState').delete();
  await db.doc('config/gameRules').set({});
  await assert.rejects(unlockLineupTx('U9', 'u1', '2027'), /not locked for a race/);
});

test('two unlocks sent at once spend one', async () => {
  const start = await weekend(20 * HOUR);
  await team('U10', start);
  const results = await Promise.allSettled([unlockLineupTx('U10', 'u1', '2027'), unlockLineupTx('U10', 'u1', '2027')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await data('fantasyTeams/U10')).lockStatus.unlocks.used, 1);
});
