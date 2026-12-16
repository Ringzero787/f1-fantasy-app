/**
 * F-180: whether `users/{uid}.testAccount` marks a store tester or reviewer (F-164, server-owned).
 * functions/scripts/markTestAccounts.js writes a map `{ reason, markedAt, by }`, not `true`, so a
 * `=== true` check never matched a marked user. A literal `true` counts too; undefined, null and
 * false do not (an unmark deletes the field). Twin of functions/src/users/testAccounts.ts
 * isTestAccount (the app cannot bundle server code).
 */
export function isTestAccount(v: unknown): boolean {
  return v === true || (typeof v === 'object' && v !== null);
}

const TEST_PURCHASE_REASONS = ['tester-farm', 'test-lab', 'store-reviewer', 'owner-charter-test'];

/**
 * F-203: whether the mark is a store tester's (one of the three reasons markTestAccounts.js writes),
 * the owner's own test mark (markOwnerTester.js), or a hand-set `true`. A demo account (F-197) is marked too and is not one. Twin of
 * functions/src/users/testAccounts.ts isStoreTester, which is the check that decides a purchase.
 */
export function isStoreTester(v: unknown): boolean {
  if (v === true) return true;
  if (typeof v !== 'object' || v === null) return false;
  const reason = (v as { reason?: unknown }).reason;
  return typeof reason === 'string' && TEST_PURCHASE_REASONS.includes(reason);
}
