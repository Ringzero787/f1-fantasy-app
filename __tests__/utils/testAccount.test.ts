/**
 * F-180: the client's test-account check, and parity with the server's
 * (functions/src/users/testAccounts.ts; the app cannot bundle server code, so it keeps a twin).
 */
import { isTestAccount } from '../../src/utils/testAccount';
import { isTestAccount as serverIsTestAccount } from '../../functions/src/users/testAccounts';

const CASES: Array<[unknown, boolean]> = [
  [{ reason: 'tester-farm', markedAt: { seconds: 0, nanoseconds: 0 }, by: 'F-164' }, true],
  [{ reason: 'store-reviewer' }, true],
  [true, true],
  [undefined, false],
  [null, false],
  [false, false],
  ['true', false],
  [1, false],
];

describe('isTestAccount', () => {
  it.each(CASES)('%p -> %p', (v, want) => {
    expect(isTestAccount(v)).toBe(want);
  });
  it('matches the server twin', () => {
    for (const [v] of CASES) expect(isTestAccount(v)).toBe(serverIsTestAccount(v));
  });
});
