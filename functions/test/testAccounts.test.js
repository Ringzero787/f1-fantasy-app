// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-164: the test-account classifier. A wrong "yes" hides a real player from the counts, so every
// rule is pinned from both sides.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { testAccountReason, RETURNED_AFTER_MS, isTestAccount, isStoreTester, STORE_TEST_REASONS, TEST_PURCHASE_REASONS, OWNER_TEST_REASON } = require('../lib/users/testAccounts.js');

const T0 = Date.UTC(2026, 9, 1);
const acct = (o) => ({ email: 'miraweber.40417@gmail.com', displayName: 'Mira Weber', createdMs: T0, lastActiveMs: T0 + 3600e3, ...o });

test('a tester-farm account: display name run together + .NNNNN at gmail, gone within a day', () => {
  assert.equal(testAccountReason(acct({})), 'tester-farm');
  assert.equal(testAccountReason(acct({ email: 'MiraWeber.40417@Gmail.com ' })), 'tester-farm');
  assert.equal(testAccountReason(acct({ displayName: 'Mira  Weber-' })), 'tester-farm');
});

test('the address must be the whole display name, nothing more or less', () => {
  assert.equal(testAccountReason(acct({ displayName: 'Mira' })), null);
  assert.equal(testAccountReason(acct({ displayName: 'Mira Weber Jr' })), null);
  assert.equal(testAccountReason(acct({ displayName: 'Jonas Weber' })), null);
  assert.equal(testAccountReason(acct({ displayName: '' })), null);
});

test('anyone who came back a day later is a player, whatever the address', () => {
  assert.equal(testAccountReason(acct({ lastActiveMs: T0 + RETURNED_AFTER_MS })), null);
  assert.equal(testAccountReason(acct({ email: 'x@amazon.com', lastActiveMs: T0 + 2 * RETURNED_AFTER_MS })), null);
  assert.equal(testAccountReason(acct({ email: 'x@cloudtestlabaccounts.com', lastActiveMs: T0 + 2 * RETURNED_AFTER_MS })), null);
});

test('other digit counts, separators and domains are not the farm shape', () => {
  for (const email of ['miraweber.4041@gmail.com', 'miraweber.404170@gmail.com', 'miraweber40417@gmail.com', 'mira.weber.40417@gmail.com', 'miraweber_40417@gmail.com', 'miraweber.40417@outlook.com', 'miraweber.40417@googlemail.com']) {
    assert.equal(testAccountReason(acct({ email })), null, email);
  }
});

test('Google test lab and Amazon reviewers', () => {
  assert.equal(testAccountReason(acct({ email: 'robot-1@cloudtestlabaccounts.com' })), 'test-lab');
  assert.equal(testAccountReason(acct({ email: 'reviewer@amazon.com' })), 'store-reviewer');
});

test('unknown times or no address: never marked', () => {
  assert.equal(testAccountReason(acct({ createdMs: 0 })), null);
  assert.equal(testAccountReason(acct({ lastActiveMs: 0 })), null);
  assert.equal(testAccountReason(acct({ lastActiveMs: T0 - 1 })), null);
  assert.equal(testAccountReason(acct({ email: null })), null);
  assert.equal(testAccountReason(acct({ email: '@gmail.com' })), null);
});

// F-180: the mark is the map markTestAccounts.js writes, so `=== true` never matched a marked user.
test('isTestAccount: the written map and a literal true mark; absent, null and false do not', () => {
  assert.equal(isTestAccount({ reason: 'tester-farm', markedAt: { toMillis: () => 0 }, by: 'F-164' }), true);
  assert.equal(isTestAccount({ reason: 'store-reviewer' }), true);
  assert.equal(isTestAccount(true), true);
  for (const v of [undefined, null, false, 0, '', 'true', 1]) assert.equal(isTestAccount(v), false, String(v));
});

// F-203: a demo account is a test account for the counts, and not a store tester for purchases.
test('isStoreTester: the three store marks, the owner\'s test mark and a hand-set true', () => {
  for (const reason of ['tester-farm', 'test-lab', 'store-reviewer']) assert.equal(isStoreTester({ reason, markedAt: { toMillis: () => 0 }, by: 'F-164' }), true, reason);
  assert.equal(isStoreTester(true), true);
  // the owner's mark is the one markOwnerTester.js writes, read from the script itself
  const ownerScript = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'lib', 'ownerTesterMark.js'), 'utf8');
  assert.match(ownerScript, new RegExp(`const REASON = '${OWNER_TEST_REASON}';`));
  assert.equal(isStoreTester({ reason: OWNER_TEST_REASON, markedAt: 'T', by: 'op' }), true);
  assert.deepEqual([...TEST_PURCHASE_REASONS].sort(), [...STORE_TEST_REASONS, OWNER_TEST_REASON].sort());
  // the demo and probe scripts write reasons that are not on the list
  for (const [file, reason] of [['demoAccounts.js', 'demo'], ['saveTimingProbe.js', 'save-probe']]) {
    assert.ok(fs.readFileSync(path.join(__dirname, '..', 'scripts', file), 'utf8').includes(`'${reason}'`), file);
    assert.equal(TEST_PURCHASE_REASONS.includes(reason), false, reason);
  }
  for (const v of [{ reason: 'demo', by: 'F-197' }, { reason: 'save-probe' }, { reason: 'owner' }, {}, { reason: null }, { reason: ['tester-farm'] }, undefined, null, false, 0, '', 'tester-farm', 1]) {
    assert.equal(isStoreTester(v), false, JSON.stringify(v));
  }
  // every reason the classifier can return is a store reason, and the wipe deletes exactly those
  // (never the owner's: the wipe must keep the owner's account)
  assert.deepEqual([...STORE_TEST_REASONS].sort(), [...require('../lib/season/wipe.js').DELETABLE_TEST_REASONS].sort());
  // no purchase path reads the wider check
  const vp = fs.readFileSync(path.join(__dirname, '..', 'src', 'purchases', 'validatePurchase.ts'), 'utf8');
  assert.doesNotMatch(vp, /isTestAccount/);
  assert.equal(vp.match(/isStoreTester\(/g).length, 2);
});

test('the script writes a map, and no server reader compares the mark to true', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'markTestAccounts.js'), 'utf8');
  assert.match(script, /update\(\{ testAccount: \{ reason: m\.reason, markedAt: FieldValue\.serverTimestamp\(\), by: 'F-164' \} \}\)/);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  const offenders = walk(path.join(__dirname, '..', 'src')).filter((f) => f.endsWith('.ts'))
    .filter((f) => /testAccount\s*[!=]==?\s*true|testAccount\s*\)?\s*[!=]==?\s*true/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(offenders, []);
});
