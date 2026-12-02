const test = require('node:test');
const assert = require('node:assert/strict');

const { planSoloLinks } = require('../scripts/relinkSoloOwnerTeams.js');

// owner member docs from before join approval have no status; that counts as approved
const solo = (owner, extra = []) => ({ ownerId: owner, members: [{ userId: owner }, ...extra] });

test('links an owner\'s only team to the one-member league they own', () => {
  const { links, skipped } = planSoloLinks(
    [{ id: 't1', userId: 'u1', leagueId: null }],
    new Map([['L1', solo('u1')]]),
    new Map([['t1', new Set()]]),
    new Set(),
  );
  assert.deepEqual(links, [{ teamId: 't1', userId: 'u1', leagueId: 'L1' }]);
  assert.deepEqual(skipped, []);
});

test('skips every ambiguous case instead of guessing', () => {
  const leagues = new Map([
    ['L2', solo('u2')], // u2 has two teams
    ['L3', solo('u3', [{ userId: 'x', status: 'pending' }])], // a second member, even pending
    ['L4', solo('u4')], ['L4b', solo('other', [{ userId: 'u4', status: 'approved' }])], // u4 in two leagues
    ['L5', solo('u5')], // snapshot recorded a league
    ['L6', solo('u6')], // test account
  ]);
  const teams = [
    { id: 't2a', userId: 'u2', leagueId: null }, { id: 't2b', userId: 'u2', leagueId: null },
    { id: 't3', userId: 'u3', leagueId: null },
    { id: 't4', userId: 'u4', leagueId: null },
    { id: 't5', userId: 'u5', leagueId: null },
    { id: 't6', userId: 'u6', leagueId: null },
    { id: 't7', userId: 'u7', leagueId: null }, // owns nothing: not this repair's case, not listed
  ];
  const snaps = new Map([['t5', new Set(['L5'])]]);
  const { links, skipped } = planSoloLinks(teams, leagues, snaps, new Set(['u6']));
  assert.deepEqual(links, []);
  assert.deepEqual(skipped.map((s) => [s.userId, s.reason]), [
    ['u2', 'owner has 2 teams'],
    ['u3', 'league has 2 member docs'],
    ['u4', 'owner is in 2 leagues'],
    ['u5', 'a snapshot recorded a league (F-185 relink case)'],
    ['u6', 'test account'],
  ]);
  // test accounts only with the flag
  assert.equal(planSoloLinks(teams, leagues, snaps, new Set(['u6']), true).links[0].teamId, 't6');
});

test('a linked team and a non-owner are left alone', () => {
  const { links, skipped } = planSoloLinks(
    [{ id: 't1', userId: 'u1', leagueId: 'L1' }, { id: 't9', userId: 'u9', leagueId: null }],
    new Map([['L1', solo('u1')]]),
    new Map(),
    new Set(),
  );
  assert.deepEqual(links, []);
  assert.deepEqual(skipped, []);
});

test('an owner whose own member doc is pending or missing, or who has a linked second team, is listed', () => {
  const leagues = new Map([
    ['P1', { ownerId: 'p1', members: [{ userId: 'p1', status: 'pending' }] }],
    ['P2', { ownerId: 'p2', members: [] }],
    ['P3', solo('p3')],
  ]);
  const teams = [
    { id: 'tp1', userId: 'p1', leagueId: null },
    { id: 'tp2', userId: 'p2', leagueId: null },
    { id: 'tp3a', userId: 'p3', leagueId: 'P3' }, { id: 'tp3b', userId: 'p3', leagueId: null },
  ];
  const { links, skipped } = planSoloLinks(teams, leagues, new Map(), new Set());
  assert.deepEqual(links, []);
  assert.deepEqual(skipped.map((s) => [s.userId, s.reason]), [
    ['p1', "owner's own member doc is missing or pending"],
    ['p2', "owner's own member doc is missing or pending"],
    ['p3', 'owner has 2 teams'],
  ]);
});

test('the apply transaction refuses any change since planning', () => {
  const { linkStillValid } = require('../scripts/relinkSoloOwnerTeams.js');
  const r = { teamId: 't1', userId: 'u1', leagueId: 'L1' };
  const planned = { team: { totalPoints: 10, lockedPoints: 5 }, member: { totalPoints: 0, rank: 1 }, includeTest: false };
  const now = () => ({
    team: { leagueId: null, totalPoints: 10, lockedPoints: 5 },
    league: { ownerId: 'u1' },
    members: [{ userId: 'u1', totalPoints: 0, rank: 1 }],
    userTeams: 1,
    snapshots: [{ leagueId: null }],
    user: {},
  });
  assert.equal(linkStillValid(r, planned, now()), null);
  const cases = [
    [(n) => { n.team = null; }, 'team missing or now linked'],
    [(n) => { n.team.leagueId = 'X'; }, 'team missing or now linked'],
    [(n) => { n.league.ownerId = 'other'; }, 'league missing or owner changed'],
    [(n) => { n.members.push({ userId: 'x', status: 'pending' }); }, 'league membership changed'],
    [(n) => { n.members[0].status = 'pending'; }, 'league membership changed'],
    [(n) => { n.userTeams = 2; }, 'owner team count changed'],
    [(n) => { n.snapshots.push({ leagueId: 'L1' }); }, 'a snapshot now records a league'],
    [(n) => { n.user = { testAccount: { reason: 'x' } }; }, 'owner is now a test account'],
    [(n) => { n.team.moonshotPoints = 25; }, 'team moonshotPoints changed'],
    [(n) => { n.team.totalPoints = 11; }, 'team totalPoints changed'],
    [(n) => { n.members[0].totalPoints = 7; }, 'member totalPoints changed'],
  ];
  for (const [mut, why] of cases) { const n = now(); mut(n); assert.equal(linkStillValid(r, planned, n), why); }
});
