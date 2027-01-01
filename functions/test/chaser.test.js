// F-219: the chaser's Undercut boost.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chaserFor, chasedMultiplier, pointsBehindLeader, loadChaser } = require('../lib/moonshot/chaser.js');
const { DEFAULT_CONFIG, mergeConfig } = require('../lib/moonshot/config.js');
const ON = { chaserMaxBoost: 1, chaserGapPoints: 300 };
const row = (id, totalPoints, extra = {}) => ({ id, exists: true, data: () => ({ userId: id, totalPoints, status: 'approved', ...extra }) });

test('the boost grows with the gap and stops at double', () => {
  assert.equal(chaserFor(ON, 0), null);
  assert.equal(chaserFor(ON, -40), null);
  assert.equal(chaserFor(ON, NaN), null);
  assert.deepEqual(chaserFor(ON, 150), { boost: 1.5, behind: 150 });
  assert.deepEqual(chaserFor(ON, 300), { boost: 2, behind: 300 });
  assert.deepEqual(chaserFor(ON, 4000), { boost: 2, behind: 4000 });
});

test('off by default, and a gap too small to change the multiplier is no boost', () => {
  assert.equal(DEFAULT_CONFIG.chaserMaxBoost, 0);
  assert.equal(chaserFor({ ...ON, chaserMaxBoost: 0 }, 500), null);
  assert.equal(chaserFor(ON, 1), null);
});

test('config: bad numbers fall back or are held to the limits', () => {
  assert.equal(mergeConfig({ chaserMaxBoost: 'x' }).chaserMaxBoost, 0);
  assert.equal(mergeConfig({ chaserMaxBoost: 99 }).chaserMaxBoost, 2);
  assert.equal(mergeConfig({ chaserMaxBoost: -1 }).chaserMaxBoost, 0);
  assert.equal(mergeConfig({ chaserGapPoints: 0 }).chaserGapPoints, 50);
  assert.equal(mergeConfig({}).chaserGapPoints, 300);
});

test('only a POINTS call is boosted', () => {
  const c = { boost: 1.5, behind: 150 };
  assert.equal(chasedMultiplier(3.1, 'POINTS', c), 4.65);
  assert.equal(chasedMultiplier(3.1, 'CASH', c), 3.1);
  assert.equal(chasedMultiplier(3.1, 'POINTS', null), 3.1);
});

test('the leader is the best approved member; pending and leftover rows do not count', () => {
  const leftover = { id: 'gone', exists: true, data: () => ({ totalPoints: 9000 }) };
  assert.equal(pointsBehindLeader(row('me', 100), [leftover, row('p', 5000, { status: 'pending' }), row('a', 400), row('me', 100)]), 300);
  assert.equal(pointsBehindLeader(row('me', 400), [row('me', 400), row('a', 100)]), 0);
  assert.equal(pointsBehindLeader(row('me', 0, { status: 'pending' }), [row('a', 400)]), null);
  assert.equal(pointsBehindLeader({ id: 'me', exists: false, data: () => undefined }, [row('a', 400)]), null);
  assert.equal(pointsBehindLeader(row('me', -20), [row('a', 30)]), 50);
});

test('nothing is read when the boost is off or the team has no league', async () => {
  const db = { collection() { throw new Error('read'); } };
  assert.equal(await loadChaser(db, { ...ON, chaserMaxBoost: 0 }, 'L', 'me'), null);
  for (const id of [null, undefined, '', 'a/b']) assert.equal(await loadChaser(db, ON, id, 'me'), null);
});
