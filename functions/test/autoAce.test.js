// F-219: the automatic Ace.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planAutoAce, autoAceWrite, autoAceEnabled, autoAceTeamTx } = require('../lib/teams/autoAce.js');
const d = (driverId, currentPrice) => ({ driverId, name: driverId, constructorId: 'x', currentPrice, purchasePrice: currentPrice });
const team = (over = {}) => ({ drivers: [d('star', 320), d('mid', 148), d('low', 90)], constructor: { constructorId: 'works', currentPrice: 160, purchasePrice: 160 }, ...over });
const MAX = 149;

test('a team with no Ace gets its best pick under the price line', () => {
  assert.deepEqual(planAutoAce(team(), MAX), { kind: 'driver', id: 'mid' });
});
test('a constructor scores both its cars, so it counts double its price', () => {
  assert.deepEqual(planAutoAce(team({ constructor: { constructorId: 'works', currentPrice: 80 } }), MAX), { kind: 'constructor', id: 'works' });
  assert.deepEqual(planAutoAce(team({ constructor: { constructorId: 'works', currentPrice: 70 } }), MAX), { kind: 'driver', id: 'mid' });
});
test("the player's own Ace stands, even when another pick looks better", () => {
  assert.equal(planAutoAce(team({ aceDriverId: 'low' }), MAX), null);
  assert.equal(planAutoAce(team({ constructor: { constructorId: 'works', currentPrice: 20 }, aceConstructorId: 'works' }), MAX), null);
  // chosen by the player after an earlier round's automatic one
  assert.equal(planAutoAce(team({ aceDriverId: 'low', autoAce: { kind: 'driver', id: 'mid', raceId: 'r1' } }), MAX), null);
});
test('an Ace that scoring would ignore is replaced: sold, or over the line', () => {
  assert.deepEqual(planAutoAce(team({ aceDriverId: 'sold' }), MAX), { kind: 'driver', id: 'mid' });
  assert.deepEqual(planAutoAce(team({ aceDriverId: 'star' }), MAX), { kind: 'driver', id: 'mid' });
});
test('an automatic Ace is chosen again next round; a rerun changes nothing', () => {
  const auto = { kind: 'driver', id: 'low', raceId: 'r1' };
  assert.deepEqual(planAutoAce(team({ aceDriverId: 'low', autoAce: auto }), MAX), { kind: 'driver', id: 'mid' });
  const after = { ...team(), ...autoAceWrite({ kind: 'driver', id: 'mid' }, 'r2') };
  assert.equal(planAutoAce(after, MAX), null);
  assert.equal(after.aceConstructorId, null);
});
test('nothing eligible, or an empty roster, sets nothing', () => {
  assert.equal(planAutoAce({ drivers: [d('star', 320)], constructor: null }, MAX), null);
  assert.equal(planAutoAce({ drivers: [] }, MAX), null);
  assert.equal(planAutoAce({}, MAX), null);
});
test('on only when the server says exactly true', () => {
  assert.equal(autoAceEnabled({ autoAce: true }), true);
  for (const v of [undefined, null, {}, { autoAce: 'true' }, { autoAce: 1 }]) assert.equal(autoAceEnabled(v), false);
});

const fake = (data) => {
  const writes = [];
  return { writes, runTransaction: (fn) => fn({ get: async () => ({ exists: !!data, data: () => data }), update: (_r, w) => writes.push(w) }) };
};
test('the transaction respects a lock, the Ace deadline and an Ace set meanwhile', async () => {
  const later = Date.now() + 60_000;
  const ok = fake(team());
  assert.deepEqual(await autoAceTeamTx(ok, {}, MAX, 'r1', later), { kind: 'driver', id: 'mid' });
  assert.deepEqual(ok.writes, [{ aceDriverId: 'mid', aceConstructorId: null, autoAce: { kind: 'driver', id: 'mid', raceId: 'r1' } }]);
  for (const [t, until] of [[team({ isLocked: true }), later], [team(), Date.now() - 1], [team({ aceDriverId: 'low' }), later], [null, later]]) {
    const db = fake(t);
    assert.equal(await autoAceTeamTx(db, {}, MAX, 'r1', until), null);
    assert.equal(db.writes.length, 0);
  }
});
