// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mayCreateTeamInLeague } = require('../lib/teams/teamLeagueAccess.js');

test('a new team goes only into a league the caller owns or is a member of (F-187)', () => {
  assert.equal(mayCreateTeamInLeague('u1', { exists: true, ownerId: 'u1' }, { exists: false }), true);
  assert.equal(mayCreateTeamInLeague('u1', { exists: true, ownerId: 'o' }, { exists: true }), true);
  assert.equal(mayCreateTeamInLeague('u1', { exists: true, ownerId: 'o' }, { exists: false }), false);
  assert.equal(mayCreateTeamInLeague('u1', { exists: false, ownerId: 'u1' }, { exists: true }), false);
});
