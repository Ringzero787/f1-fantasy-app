// F-206: who the store-robot cleanup deletes and, more to the point, who it does not.
// Nothing here touches Firebase.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { planPrune, STORE_REASONS, MIN_AGE_MS } = require('../scripts/pruneStoreTesters.js');
const { testAccountReason } = require('../lib/users/testAccounts.js');

const DAY = 24 * 3600 * 1000;
const NOW = Date.parse('2026-12-20T00:00:00Z');
/** A store robot as production shows them: the display name run together, a dot, five digits. */
const robot = (uid, name, over = {}) => ({
  uid, displayName: name, email: `${name.toLowerCase().replace(/[^a-z]/g, '')}.12345@gmail.com`,
  createdMs: NOW - 5 * DAY, lastActiveMs: NOW - 5 * DAY + 20 * 60 * 1000, hasClaims: false, ...over,
});
const plan = (over) => planPrune({ accounts: [], profiles: {}, leagues: [], buyers: new Set(), classify: testAccountReason, now: NOW, keep: new Set(), ...over });
const uids = (p) => p.remove.map((r) => r.uid).sort();

test('a store robot goes, with or without a profile, and the league it owns alone goes with it', () => {
  const p = plan({
    accounts: [robot('r1', 'Wendy Mitchell'), robot('r2', 'Santos Jackson')],
    profiles: { r1: { displayName: 'Wendy Mitchell' } },
    leagues: [{ id: 'L1', ownerId: 'r1', memberIds: ['r1'] }],
  });
  assert.deepEqual(uids(p), ['r1', 'r2']);
  assert.deepEqual(p.leagues, ['L1']);
  assert.deepEqual(p.remove[0], { uid: 'r1', reason: 'tester-farm' });
  assert.deepEqual(p.kept, {});
});

test('a player is never touched: an ordinary address, a name that does not match, or no five digits', () => {
  const p = plan({
    accounts: [
      { uid: 'p1', displayName: 'Ana Lopez', email: 'ana@example.com', createdMs: NOW - 90 * DAY, lastActiveMs: NOW - 90 * DAY, hasClaims: false },
      { uid: 'p2', displayName: 'Ana Lopez', email: 'speedy.12345@gmail.com', createdMs: NOW - 90 * DAY, lastActiveMs: NOW - 90 * DAY, hasClaims: false },
      { uid: 'p3', displayName: 'Ana Lopez', email: 'analopez.123@gmail.com', createdMs: NOW - 90 * DAY, lastActiveMs: NOW - 90 * DAY, hasClaims: false },
      { uid: 'p4', displayName: 'Ana Lopez', email: 'analopez@gmail.com', createdMs: NOW - 90 * DAY, lastActiveMs: NOW - 90 * DAY, hasClaims: false },
    ],
  });
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.kept, {}); // not even counted: the script does not recognise them at all
});

test('someone with the robot look who came back after the first day is a player', () => {
  const p = plan({ accounts: [robot('x', 'Ana Lopez', { lastActiveMs: NOW - 2 * DAY })] });
  assert.deepEqual(p.remove, []);
  // and a profile already marked as a tester does not override that
  const marked = plan({ accounts: [robot('x', 'Ana Lopez', { lastActiveMs: NOW - 2 * DAY })], profiles: { x: { testAccount: { reason: 'tester-farm' } } } });
  assert.deepEqual(marked.remove, []);
  assert.deepEqual(marked.kept, { 'came back after the first day': 1 });
});

test('an account in its first 48 hours stays: it has not had the chance to come back', () => {
  const young = robot('y', 'Ana Lopez', { createdMs: NOW - MIN_AGE_MS + 1000, lastActiveMs: NOW - MIN_AGE_MS + 2000 });
  assert.deepEqual(plan({ accounts: [young] }).kept, { 'younger than 48 hours': 1 });
  const old = robot('y', 'Ana Lopez', { createdMs: NOW - MIN_AGE_MS - 1000, lastActiveMs: NOW - MIN_AGE_MS });
  assert.deepEqual(uids(plan({ accounts: [old] })), ['y']);
});

test('admins, claims, the keep list, passes, Charter access and buyers all stay', () => {
  const accounts = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((u) => robot(u, 'Ana Lopez'));
  accounts[0].hasClaims = true;
  const p = plan({
    accounts,
    profiles: { b: { isAdmin: true }, c: { pass: { until: 1 } }, d: { charterAccess: { L: true } }, e: { pwRevoked: true } },
    buyers: new Set(['f']),
    keep: new Set(['g']),
  });
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.kept, { 'admin or other claim': 2, 'holds a pass or Charter access': 3, 'named by a purchase': 1, 'on the keep list': 1 });
});

test('the demo accounts and the owner test mark are never deleted, whatever the address looks like', () => {
  const p = plan({
    accounts: [robot('demo', 'Ana Lopez'), robot('owner', 'Ana Lopez'), robot('hand', 'Ana Lopez')],
    profiles: { demo: { testAccount: { reason: 'demo' } }, owner: { testAccount: { reason: 'owner-charter-test' } }, hand: { testAccount: true } },
  });
  assert.deepEqual(p.remove, []);
  assert.deepEqual(p.kept, { 'marked for another purpose': 3 });
  assert.ok(!STORE_REASONS.includes('demo') && !STORE_REASONS.includes('owner-charter-test'));
});

test('a profile already marked as a store tester goes even when the address no longer matches', () => {
  const a = { uid: 'm', displayName: 'Renamed', email: 'someone@cloudtestlabaccounts.example', createdMs: NOW - 9 * DAY, lastActiveMs: NOW - 9 * DAY, hasClaims: false };
  const p = plan({ accounts: [a], profiles: { m: { testAccount: { reason: 'test-lab' } } } });
  assert.deepEqual(p.remove, [{ uid: 'm', reason: 'test-lab' }]);
});

test('a robot in a league with a player stays, and so does the league, whoever owns it', () => {
  const player = { uid: 'p', displayName: 'Real Person', email: 'real@example.com', createdMs: NOW - 9 * DAY, lastActiveMs: NOW, hasClaims: false };
  // the robot owns the league and a player joined it
  const owned = plan({ accounts: [robot('r', 'Ana Lopez'), player], leagues: [{ id: 'L', ownerId: 'r', memberIds: ['r', 'p'] }] });
  assert.deepEqual(owned.remove, []);
  assert.deepEqual(owned.leagues, []);
  assert.deepEqual(owned.kept, { 'shares a league with a player': 1 });
  // the robot joined a player's league
  const joined = plan({ accounts: [robot('r', 'Ana Lopez'), player], leagues: [{ id: 'L', ownerId: 'p', memberIds: ['p', 'r'] }] });
  assert.deepEqual(joined.remove, []);
  assert.deepEqual(joined.leagues, []);
});

test('keeping one robot keeps the robots it shares a league with', () => {
  const player = { uid: 'p', displayName: 'Real Person', email: 'real@example.com', createdMs: NOW - 9 * DAY, lastActiveMs: NOW, hasClaims: false };
  const p = plan({
    accounts: [robot('r1', 'Ana Lopez'), robot('r2', 'Bo Chen'), robot('r3', 'Cy Diaz'), player],
    leagues: [
      { id: 'robots', ownerId: 'r2', memberIds: ['r2', 'r1'] }, // listed first: only mixed once r1 is kept
      { id: 'mixed', ownerId: 'p', memberIds: ['p', 'r1'] },
    ],
  });
  assert.deepEqual(uids(p), ['r3']);
  assert.deepEqual(p.leagues, []);
});

test('a league of robots only is deleted once, and a league with no owner is left alone', () => {
  const p = plan({
    accounts: [robot('r1', 'Ana Lopez'), robot('r2', 'Bo Chen')],
    leagues: [{ id: 'A', ownerId: 'r1', memberIds: ['r1', 'r2'] }, { id: 'B', ownerId: null, memberIds: [] }],
  });
  assert.deepEqual(uids(p), ['r1', 'r2']);
  assert.deepEqual(p.leagues, ['A']);
});

test('the script deletes sign-ins one at a time, so the account-deletion trigger runs, and prints no name or address', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'pruneStoreTesters.js'), 'utf8');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /auth\(\)\.deleteUser\(/);
  assert.doesNotMatch(code, /deleteUsers\(/);
  for (const line of code.split('\n').filter((l) => l.includes('console.'))) assert.doesNotMatch(line, /\.email|displayName/);
});
