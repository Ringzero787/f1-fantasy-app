// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planRelinks, memberTotals } = require('../scripts/relinkDetachedTeams.js');
const { memberSeasonTotal, moonshotShare } = require('../lib/scoring/standingsFields.js');

const snaps = (o) => new Map(Object.entries(o).map(([k, v]) => [k, new Set(v)]));

test('relinks the one detached team that played in the league its owner is still a member of', () => {
  const teams = [{ id: 'tA', userId: 'u1', leagueId: 'L2' }, { id: 'tB', userId: 'u1', leagueId: null }];
  const members = [{ leagueId: 'L1', userId: 'u1' }, { leagueId: 'L2', userId: 'u1' }];
  const r = planRelinks(teams, members, snaps({ tB: ['L1'] }));
  assert.deepEqual(r.relinks, [{ teamId: 'tB', userId: 'u1', leagueId: 'L1' }]);
  assert.deepEqual(r.skipped, []);
});

test('never relinks without snapshot evidence', () => {
  const r = planRelinks([{ id: 'tB', userId: 'u1', leagueId: null }], [{ leagueId: 'L1', userId: 'u1' }], snaps({ tB: [] }));
  assert.deepEqual(r.relinks, []);
  assert.equal(r.skipped.length, 1);
});

test('skips when two detached teams both played in the league', () => {
  const teams = [{ id: 'tA', userId: 'u1', leagueId: null }, { id: 'tB', userId: 'u1', leagueId: null }];
  const r = planRelinks(teams, [{ leagueId: 'L1', userId: 'u1' }], snaps({ tA: ['L1'], tB: ['L1'] }));
  assert.deepEqual(r.relinks, []);
  assert.match(r.skipped[0].reason, /2 detached/);
});

test('skips a team that matches two missing leagues', () => {
  const r = planRelinks([{ id: 'tA', userId: 'u1', leagueId: null }],
    [{ leagueId: 'L1', userId: 'u1' }, { leagueId: 'L2', userId: 'u1' }], snaps({ tA: ['L1', 'L2'] }));
  assert.deepEqual(r.relinks, []);
  assert.equal(r.skipped.filter((s) => s.reason.includes('more than one')).length, 2);
});

test('leaves alone users whose leagues are all linked, and non-members', () => {
  const teams = [{ id: 'tA', userId: 'u1', leagueId: 'L1' }, { id: 'tB', userId: 'u1', leagueId: null }, { id: 'tC', userId: 'u2', leagueId: null }];
  const r = planRelinks(teams, [{ leagueId: 'L1', userId: 'u1' }], snaps({ tB: ['L1'], tC: ['L1'] }));
  assert.deepEqual(r, { relinks: [], skipped: [] });
});

test('member totals use the scoring definition and sum a user\'s teams', () => {
  const t = memberTotals([
    { userId: 'u1', totalPoints: 169, lockedPoints: 4822 },
    { userId: 'u2', totalPoints: 10, lockedPoints: 5, moonshotPoints: -50 },
    { userId: 'u2', totalPoints: 1, lockedPoints: 0, moonshotPoints: 20 },
  ], memberSeasonTotal, moonshotShare);
  assert.deepEqual(t.get('u1'), { totalPoints: 4991, moonshotPoints: 0 });
  assert.deepEqual(t.get('u2'), { totalPoints: -14, moonshotPoints: -30 });
});

test('a member doc with no status counts as approved; only pending does not', () => {
  const { isApprovedMember } = require('../scripts/relinkDetachedTeams.js');
  assert.equal(isApprovedMember({}), true);
  assert.equal(isApprovedMember({ status: 'approved' }), true);
  assert.equal(isApprovedMember({ status: 'pending' }), false);
  assert.equal(isApprovedMember(undefined), false);
});
