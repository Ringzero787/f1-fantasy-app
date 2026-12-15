// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-199. A locked lineup may be reopened a limited number of times a season, from the moment the
// weekend's real qualifying has been scored for that team until one hour before the race. The
// callable, the roster guard and the re-lock sweep all ask unlockRules.ts, so the window is pinned
// here once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../lib/locks/unlockRules.js');
const { stampedForWeekend } = require('../lib/locks/lockState.js');

const ts = (iso) => ({ toMillis: () => Date.parse(iso) });
const at = (iso) => Date.parse(iso);
const RACE_ID = 'bahrain_2027';
// derived, not spelled out: a long literal beside a name ending in Key reads to gitleaks as a secret
const marker = (session) => `${session}_${RACE_ID}`;
const START = '2027-03-14T15:00:00Z';
const live = (over = {}) => ({
  raceId: RACE_ID, aceFreezeFrom: ts('2027-03-13T12:00:00Z'), aceLockTime: ts(START),
  aceLockUntil: ts('2027-03-15T15:00:00Z'), aceQualiKey: marker('quali'), aceSprintKey: marker('sprint'), ...over,
});
const lockedTeam = (over = {}, lock = {}) => ({
  userId: 'u1', isLocked: true, scoredRaces: [marker('sprint'), marker('quali')],
  lockStatus: { canModify: false, aceLockTime: ts(START), ...lock }, ...over,
});
const scoredRace = { seasonId: '2027', qualifyingScored: true, sprintScored: true };
const ask = (over = {}) => {
  const i = { userId: 'u1', team: lockedTeam(), live: live(), race: scoredRace, raceInSeason: true, season: '2027', limit: 3, nowMs: at('2027-03-13T18:00:00Z'), ...over };
  return R.unlockRefusal({ stamped: !!i.team && stampedForWeekend(i.team, i.live), ...i });
};

test('a locked team may unlock once qualifying is scored for it, until an hour before the race', () => {
  assert.equal(ask(), null);
  assert.equal(ask({ nowMs: at('2027-03-14T13:59:59Z') }), null);
  assert.match(ask({ nowMs: at('2027-03-14T14:00:00Z') }).message, /close one hour before the race/);
  assert.match(ask({ nowMs: at('2027-03-14T16:00:00Z') }).message, /close one hour before the race/);
});

test('sprint qualifying and the sprint never open it: only real qualifying, scored for this team', () => {
  // Friday night of a sprint weekend: sprint qualifying run, the team locked, nothing scored
  assert.match(ask({ team: lockedTeam({ scoredRaces: [] }), race: { seasonId: '2027' } }).message, /once the sprint and qualifying|once qualifying/);
  // Saturday after the sprint: the sprint is scored, qualifying is not
  const afterSprint = { team: lockedTeam({ scoredRaces: [marker('sprint')] }), race: { seasonId: '2027', sprintScored: true } };
  assert.match(ask(afterSprint).message, /once qualifying has been scored/);
  // qualifying scored for the race but not credited to this team (it joined after the session)
  assert.match(ask({ team: lockedTeam({ scoredRaces: [marker('sprint')] }) }).message, /once qualifying has been scored/);
  // credited to the team by a marker, but the race never scored it on its own: it would be folded in at race time
  assert.match(ask({ race: { seasonId: '2027', sprintScored: true } }).message, /once qualifying has been scored/);
  // a sprint that missed its own scoring run keeps the window shut
  assert.match(ask({ race: { seasonId: '2027', qualifyingScored: true } }).message, /sprint and qualifying/);
  assert.match(ask({ team: lockedTeam({ scoredRaces: [marker('quali')] }) }).message, /sprint and qualifying/);
  // an ordinary weekend has no sprint marker to wait for
  assert.equal(ask({ live: live({ aceSprintKey: null }), team: lockedTeam({ scoredRaces: [marker('quali')] }), race: { seasonId: '2027', qualifyingScored: true } }), null);
});

test('three a season: the count is per season and a count that cannot be trusted refuses', () => {
  const used = (unlocks) => lockedTeam({}, { unlocks });
  assert.equal(ask({ team: used({ season: '2027', used: 2, raceIds: ['a', 'b'] }) }), null);
  const out = ask({ team: used({ season: '2027', used: 3 }) });
  assert.equal(out.code, 'resource-exhausted');
  assert.match(out.message, /all 3 of your lineup unlocks/);
  assert.equal(ask({ team: used({ season: '2026', used: 3 }) }), null, 'last season does not count');
  for (const junk of [{ season: '2027', used: -5 }, { season: '2027', used: 1.5 }, { season: '2027', used: '0' }, { season: '2027' }, 'x', 7, { used: 0 }]) {
    assert.match(ask({ team: used(junk) }).message, /could not be read/, JSON.stringify(junk));
  }
  assert.equal(R.unlocksUsed({ lockStatus: {} }, '2027'), 0);
  assert.equal(R.unlocksUsed(null, '2027'), 0);
});

test('the limit comes from config/gameRules, bounded, and 0 switches the feature off', () => {
  assert.equal(R.unlocksPerSeason(undefined), 3);
  assert.equal(R.unlocksPerSeason({ lineupUnlocksPerSeason: 5 }), 5);
  assert.equal(R.unlocksPerSeason({ lineupUnlocksPerSeason: 0 }), 0);
  for (const junk of [-1, 11, 2.5, '3', null, NaN]) assert.equal(R.unlocksPerSeason({ lineupUnlocksPerSeason: junk }), 3, String(junk));
  assert.match(ask({ limit: 0 }).message, /not available/);
});

test('who and what is refused outright', () => {
  assert.equal(ask({ team: null }).code, 'not-found');
  assert.equal(ask({ userId: 'someone-else' }).code, 'permission-denied');
  assert.match(ask({ live: null }).message, /not locked for a race/);
  assert.match(ask({ race: null }).message, /not locked for a race/);
  assert.match(ask({ raceInSeason: false }).message, /not in the current season/);
  assert.match(ask({ season: null }).message, /season is not set/);
  assert.match(ask({ team: lockedTeam({}, { isSeasonLocked: true }) }).message, /locked for the season/);
  // a team that is not locked: a league without the qualifying deadline, or one the sweep has not reached
  assert.match(ask({ team: lockedTeam({ isLocked: false }) }).message, /not locked for this race/);
  // locked, but stamped for another weekend or with a forged stamp: it joined after the lock
  assert.match(ask({ team: lockedTeam({}, { aceLockTime: ts('2027-03-07T15:00:00Z') }) }).message, /not locked for this race/);
  assert.match(ask({ team: lockedTeam({}, { aceLockTime: 'x' }) }).message, /not locked for this race/);
  assert.match(ask({ live: live({ aceLockTime: null }), team: lockedTeam() }).message, /not locked for this race|no start time/);
});

test('one unlock a weekend: an open one is not charged twice and a closed one is not reopened', () => {
  const open = lockedTeam({ isLocked: false }, { canModify: true, unlockedRaceId: RACE_ID, unlockedUntil: ts('2027-03-14T14:00:00Z'), unlocks: { season: '2027', used: 1, raceIds: [RACE_ID] } });
  assert.match(ask({ team: open }).message, /already open/);
  // after the sweep locked it again
  const closed = lockedTeam({}, { unlockedRaceId: RACE_ID, unlockedUntil: null, unlocks: { season: '2027', used: 1, raceIds: [RACE_ID] } });
  assert.match(ask({ team: closed }).message, /already used an unlock this weekend/);
  // last weekend's marker, left behind, does not block this weekend
  const stale = lockedTeam({}, { unlockedRaceId: 'elsewhere_2027', unlockedUntil: ts('2027-03-07T14:00:00Z'), unlocks: { season: '2027', used: 1, raceIds: ['elsewhere_2027'] } });
  assert.equal(ask({ team: stale }), null);
});

test('open, expired, and neither: what the roster guard and the sweep read', () => {
  const team = { isLocked: false, lockStatus: { unlockedRaceId: RACE_ID, unlockedUntil: ts('2027-03-14T14:00:00Z') } };
  const before = at('2027-03-14T13:59:59Z');
  const after = at('2027-03-14T14:00:00Z');
  assert.equal(R.unlockOpen(team, live(), before), true);
  assert.equal(R.unlockExpired(team, live(), before), false);
  assert.equal(R.unlockOpen(team, live(), after), false);
  assert.equal(R.unlockExpired(team, live(), after), true, 'closed on the clock, before any sweep runs');
  // a race start moved earlier closes it early; one moved later does not extend it
  assert.equal(R.unlockOpen(team, live({ aceLockTime: ts('2027-03-14T14:30:00Z') }), at('2027-03-14T13:45:00Z')), false);
  assert.equal(R.unlockOpen(team, live({ aceLockTime: ts('2027-03-14T17:00:00Z') }), at('2027-03-14T14:30:00Z')), false);
  // a forged or missing close is not open
  for (const until of [undefined, null, 'x', { toMillis: () => NaN }]) {
    const t = { lockStatus: { unlockedRaceId: RACE_ID, unlockedUntil: until } };
    assert.equal(R.unlockOpen(t, live(), before), false);
    assert.equal(R.unlockExpired(t, live(), before), true);
  }
  // no live weekend, or a marker from another weekend: neither open nor expired, so nothing is refused or re-locked for it
  for (const [t, l] of [[team, null], [{ lockStatus: { unlockedRaceId: 'elsewhere_2027', unlockedUntil: ts('2027-03-07T14:00:00Z') } }, live()], [{ lockStatus: {} }, live()], [null, live()]]) {
    assert.equal(R.unlockOpen(t, l, before), false);
    assert.equal(R.unlockExpired(t, l, before), false);
  }
});

test('the write opens the lineup, counts it, and leaves the weekend stamp alone', () => {
  const team = lockedTeam({}, { unlocks: { season: '2027', used: 1, raceIds: ['elsewhere_2027', 7] }, nextUnlockTime: ts('2027-03-15T15:00:00Z') });
  const w = R.unlockUpdate(team, live(), '2027', 1, (ms) => ({ ms }));
  assert.deepEqual(w, {
    isLocked: false,
    'lockStatus.canModify': true,
    'lockStatus.lockReason': null,
    'lockStatus.unlockedRaceId': RACE_ID,
    'lockStatus.unlockedUntil': { ms: at('2027-03-14T14:00:00Z') },
    'lockStatus.unlocks': { season: '2027', used: 2, raceIds: ['elsewhere_2027', RACE_ID] },
  });
  assert.equal(Object.keys(w).some((k) => /\.ace|nextUnlockTime/.test(k)), false);
  // a count from last season starts again
  const fresh = R.unlockUpdate(lockedTeam({}, { unlocks: { season: '2026', used: 3, raceIds: ['x'] } }), live(), '2027', 0, (ms) => ms);
  assert.deepEqual(fresh['lockStatus.unlocks'], { season: '2027', used: 1, raceIds: [RACE_ID] });
});

test('the wiring: the callable is exported, the roster guard and both sweeps ask the rules', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');
  assert.match(src('index.ts'), /export \* from '\.\/locks\/lineupUnlock';/);
  const guard = src('teams/teamOperations.ts');
  const body = guard.slice(guard.indexOf('function assertOwnedUnlockedTeam'), guard.indexOf('return team;', guard.indexOf('function assertOwnedUnlockedTeam')));
  assert.match(body, /unlockExpired\(team, liveLock, Date\.now\(\)\)/);
  assert.ok(body.indexOf('unlockExpired') < body.indexOf('stampedForWeekend'), 'the close is checked before the stamp lets the team through');
  const locks = src('locks/teamLocks.ts');
  assert.match(locks, /if \(unlockOpen\(team, live, nowMs\)\) continue;/);
  assert.match(locks, /'lockStatus\.unlockedRaceId': null/);
  const call = src('locks/lineupUnlock.ts');
  assert.match(call, /db\.runTransaction/);
  assert.equal((call.match(/tx\.get\(/g) || []).length, 4, 'team, lock state, game rules and the race are read in the transaction');
  assert.match(call, /return unlockLineupTx\(teamId, context\.auth\.uid, await currentSeason\(db\)\);/);
  // every lineup callable goes through the guard (so none can skip the close)
  const callables = guard.match(/export const \w+Secure = /g) || [];
  assert.ok(callables.length >= 7, `found ${callables.length} callables`);
});
