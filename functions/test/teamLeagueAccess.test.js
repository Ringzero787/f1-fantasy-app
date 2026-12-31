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

test('createTeamSecure runs the check for any leagueId, reading the league and the caller\'s member doc', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'src/teams/teamOperations.ts'), 'utf8');
  const i = src.indexOf('export const createTeamSecure');
  const body = src.slice(i, src.indexOf('fantasyTeams\').doc()', i));
  assert.match(body, /leagueId \? db\.collection\('leagues'\)\.doc\(leagueId\)\.get\(\) : null/);
  assert.match(body, /if \(leagueSnap && memberSnap\) \{\s*if \(!mayCreateTeamInLeague/);
  assert.match(body, /collection\('members'\)\.doc\(userId\)\.get\(\)/);
  assert.match(body, /mayCreateTeamInLeague\(userId, \{ exists: leagueSnap\.exists, ownerId: leagueSnap\.data\(\)\?\.ownerId \}, \{ exists: memberSnap\.exists \}\)/);
  assert.match(body, /HttpsError\('permission-denied'/);
});
