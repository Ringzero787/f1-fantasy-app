// F-197: the demo accounts' plan. Nothing here touches Firebase.
const test = require('node:test');
const assert = require('node:assert/strict');
const { planDemo, profileOf, newPassword, ACCOUNTS, MARK_REASON } = require('../scripts/demoAccounts.js');

test('creates what is missing, leaves what exists, and never touches an address another sign-in owns', () => {
  const [a, b, c] = ACCOUNTS;
  const p = planDemo(ACCOUNTS, [{ uid: a.uid, email: a.email }, { uid: 'someone-else', email: b.email }]);
  assert.deepEqual(p.keep, [a]);
  assert.deepEqual(p.clash, [b]);
  assert.ok(p.create.includes(c) && !p.create.includes(a) && !p.create.includes(b));
  assert.equal(planDemo(ACCOUNTS, []).create.length, ACCOUNTS.length);
  assert.deepEqual(p.repair, []);
});

test('a sign-in whose profile is missing or unmarked is repaired, not skipped', () => {
  const [a, b] = ACCOUNTS;
  // a: an earlier run died after createUser; b: fine
  const p = planDemo(ACCOUNTS, [{ uid: a.uid, email: a.email }, { uid: b.uid, email: b.email }], [b.uid]);
  assert.deepEqual(p.repair, [a]);
  assert.deepEqual(p.keep, [b]);
  assert.equal(p.create.length, ACCOUNTS.length - 2);
});

test('the accounts: distinct uids and addresses, the uid safe as a document id', () => {
  assert.equal(new Set(ACCOUNTS.map((a) => a.uid)).size, ACCOUNTS.length);
  assert.equal(new Set(ACCOUNTS.map((a) => a.email)).size, ACCOUNTS.length);
  for (const a of ACCOUNTS) { assert.match(a.uid, /^demo-[a-z0-9-]{1,40}$/); assert.match(a.email, /^[a-z0-9.]+@humannpc\.com$/); }
});

test('the profile carries the demo mark, which the season wipe keeps and the admin counts leave out', () => {
  const p = profileOf(ACCOUNTS[0], 'NOW');
  assert.deepEqual(p.testAccount, { reason: 'demo', markedAt: 'NOW', by: 'F-197' });
  assert.deepEqual(p.settings, { notifications: true, darkMode: false });
  assert.equal(MARK_REASON, 'demo');
  // not one of the kinds the wipe deletes (functions/src/season/wipe.ts DELETABLE_TEST_REASONS, when that is in the tree)
  let deletable = ['tester-farm', 'test-lab', 'store-reviewer'];
  try { deletable = require('../lib/season/wipe.js').DELETABLE_TEST_REASONS; } catch { /* F-196 not merged yet */ }
  assert.ok(!deletable.includes(MARK_REASON));
});

test('passwords: 20 characters, no look-alikes, different every time, unbiased over the alphabet', () => {
  const seen = new Set();
  for (let k = 0; k < 200; k++) { const p = newPassword(); assert.match(p, /^[A-HJ-NP-Za-km-z2-9]{20}$/); seen.add(p); }
  assert.equal(seen.size, 200);
  // bytes at or above the cut-off are rejected, not folded back onto the first letters
  assert.equal(newPassword(() => Buffer.from([255, 254, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])), 'A'.repeat(20));
});
