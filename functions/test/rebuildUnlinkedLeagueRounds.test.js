// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeLeagueRaceResult } = require('../lib/scoring/leagueRaceResultsWriter.js');
const { isUnlinkedSnapshot, resultKey, sameManagers } = require('../scripts/rebuildUnlinkedLeagueRounds.js');

const doc = (data, id) => ({ id, exists: true, data: () => data });
const none = { exists: false, data: () => undefined };
const snap = (points, leagueId, extra = {}) => doc({ leagueId, phases: { race: { points } }, ...extra });
const member = (id, extra = {}) => doc({ displayName: id.toUpperCase(), ...extra }, id);

test('a two-team manager scores both snapshots; a pending member is left out', () => {
  const teams = [doc({ userId: 'a', name: 'Alpha' }), doc({ userId: 'a', name: 'Alpha Two' }), doc({ userId: 'b', name: 'Bravo' }), doc({ userId: 'p', name: 'Pending' })];
  const snaps = [snap(100, 'L'), snap(50, null), snap(120, 'L'), snap(500, 'L')];
  const r = computeLeagueRaceResult(teams, snaps, [member('a'), member('b'), member('p', { status: 'pending' })], new Map());
  assert.deepEqual(r.entries.map((e) => [e.userId, e.points, e.rank, e.teamName]), [['a', 150, 1, 'Alpha'], ['b', 120, 2, 'Bravo']]);
  assert.deepEqual(r.winners, ['a']);
  assert.equal(r.topPoints, 150);
});

test('points Moonshots sit beside the race points; the race-day fallback applies only without a snapshot', () => {
  const teams = [doc({ userId: 'a', name: 'Alpha' }), doc({ userId: 'b', name: 'Bravo' })];
  const snaps = [snap(100, 'L', { moonshots: { m1: { stakeCurrency: 'POINTS', adjustmentAmount: -50 }, m2: { stakeCurrency: 'CASH', adjustmentAmount: 9 } } }), none];
  const r = computeLeagueRaceResult(teams, snaps, [member('a'), member('b')], new Map([['a', 999], ['b', 40]]));
  const a = r.entries.find((e) => e.userId === 'a');
  assert.deepEqual([a.points, a.moonshotPoints, a.raceTotal], [100, -50, 50]);
  assert.equal(r.entries.find((e) => e.userId === 'b').points, 40);
});

test('only a snapshot scored in no league is a reason to rebuild, never one from another league', () => {
  assert.equal(isUnlinkedSnapshot(snap(10, null)), true);
  assert.equal(isUnlinkedSnapshot(snap(10, 'OTHER')), false);
  assert.equal(isUnlinkedSnapshot(snap(10, undefined)), false);
  assert.equal(isUnlinkedSnapshot(none), false);
  assert.equal(isUnlinkedSnapshot(undefined), false);
});

test('a round whose managers changed is refused; the comparison covers winners and top score', () => {
  const e = (userId, points, rank) => ({ userId, displayName: null, teamName: null, points, racePoints: points, moonshotPoints: 0, raceTotal: points, rank, rosterValue: null });
  const stored = { entries: [e('a', 0, 2), e('b', 10, 1)], winners: ['b'], topPoints: 10 };
  assert.equal(sameManagers(stored, { entries: [e('b', 10, 2), e('a', 20, 1)] }), true);
  assert.equal(sameManagers(stored, { entries: [e('a', 20, 1), e('b', 10, 2), e('c', 0, 3)] }), false);
  assert.notEqual(resultKey(stored), resultKey({ ...stored, winners: ['a'] }));
  assert.notEqual(resultKey(stored), resultKey({ ...stored, topPoints: 20 }));
  assert.equal(resultKey(stored), resultKey({ ...stored, winners: ['b'] }));
});
