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
