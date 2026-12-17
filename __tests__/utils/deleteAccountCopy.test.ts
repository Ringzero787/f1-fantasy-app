// F-213: the "Delete account?" confirmation names the leagues that go with the account.
import * as fs from 'fs';
import * as path from 'path';
import { deleteAccountError, deleteAccountMessage, ownedLeagues, DELETE_ACCOUNT_NAMED_LEAGUES, NOT_SIGNED_IN } from '../../src/utils/deleteAccountCopy';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');
const league = (name: string, ownerId: string, memberCount?: unknown) => ({ id: name, name, ownerId, memberCount });

describe('ownedLeagues', () => {
  it('keeps only the leagues this account owns', () => {
    expect(ownedLeagues([league('Mine', 'me', 4), league('Theirs', 'you', 9)], 'me')).toEqual([{ name: 'Mine', members: 4 }]);
  });

  it('is empty without an account, without a list, and for junk rows', () => {
    expect(ownedLeagues([league('Mine', 'me', 4)], null)).toEqual([]);
    expect(ownedLeagues([league('Mine', 'me', 4)], '')).toEqual([]);
    expect(ownedLeagues(undefined, 'me')).toEqual([]);
    expect(ownedLeagues('x', 'me')).toEqual([]);
    expect(ownedLeagues([null, 3, 'me', {}], 'me')).toEqual([]);
  });

  it('never matches a league with no owner to an account with no id', () => {
    expect(ownedLeagues([{ name: 'Orphan' }], undefined)).toEqual([]);
  });

  it('drops a count it cannot use and names a league that has no name', () => {
    expect(ownedLeagues([league('A', 'me', 0), league('B', 'me', '7'), league('C', 'me', 2.5), league('  ', 'me', 3)], 'me'))
      .toEqual([{ name: 'A', members: undefined }, { name: 'B', members: undefined }, { name: 'C', members: undefined }, { name: 'Unnamed league', members: 3 }]);
  });
});

describe('deleteAccountMessage', () => {
  it('always says what goes and that it cannot be undone', () => {
    for (const list of [[], [league('Mine', 'me', 4)], [league('A', 'me', 1), league('B', 'me', 2)]]) {
      const text = deleteAccountMessage(list, 'me');
      expect(text).toMatch(/^This permanently deletes your account, your teams and your chat messages\. It cannot be undone\./);
    }
  });

  it('with no league known as owned, still says an owned league is deleted', () => {
    for (const list of [[], undefined, [league('Theirs', 'you', 9)]]) {
      expect(deleteAccountMessage(list, 'me')).toMatch(/Any league you own is deleted too, for everyone in it\./);
    }
  });

  it('names one owned league with its member count', () => {
    const text = deleteAccountMessage([league('Paddock Club', 'me', 12), league('Theirs', 'you', 9)], 'me');
    expect(text).toContain('You own Paddock Club (12 members). Deleting your account deletes that league for everyone in it, with its standings and chat.');
    expect(text).not.toContain('Theirs');
  });

  it('says "1 member" and leaves an unknown count out', () => {
    expect(deleteAccountMessage([league('Solo', 'me', 1)], 'me')).toContain('You own Solo (1 member).');
    expect(deleteAccountMessage([league('Solo', 'me')], 'me')).toContain('You own Solo. Deleting');
  });

  it('lists several, and counts the ones it does not name', () => {
    expect(deleteAccountMessage([league('A', 'me', 2), league('B', 'me', 3)], 'me'))
      .toContain('You own 2 leagues: A (2 members) and B (3 members). Deleting your account deletes them for everyone in them, with their standings and chat.');
    const five = ['A', 'B', 'C', 'D', 'E'].map((n) => league(n, 'me', 2));
    expect(DELETE_ACCOUNT_NAMED_LEAGUES).toBe(3);
    expect(deleteAccountMessage(five, 'me')).toContain('You own 5 leagues: A (2 members), B (2 members), C (2 members) and 2 more.');
  });
});

describe('deleteAccountError', () => {
  it('explains a refusal for an old sign-in, and says nothing was deleted', () => {
    expect(deleteAccountError({ code: 'auth/requires-recent-login' })).toMatch(/Sign out, sign in again.*Nothing was deleted\./);
  });

  it('tells a device that lost its sign-in to sign in again', () => {
    for (const code of [NOT_SIGNED_IN, 'auth/user-token-expired']) expect(deleteAccountError({ code })).toMatch(/no longer signed in.*Sign out, sign in again.*Nothing was deleted\./);
  });

  it('never shows a raw error, and every message says nothing was deleted', () => {
    for (const e of [new Error('Firebase: Error (auth/internal-error).'), { code: 'auth/network-request-failed' }, { code: 'auth/user-token-expired' }, { code: NOT_SIGNED_IN }, { code: 'auth/too-many-requests' }, null, undefined, 'x']) {
      const text = deleteAccountError(e);
      expect(text).not.toMatch(/Firebase|auth\/|undercut\//);
      expect(text).toMatch(/Nothing was deleted/);
    }
  });
});

describe('wiring', () => {
  it('the profile screen builds the confirmation and the failure text from the util', () => {
    const screen = read('src/simple/grid/GridProfileScreen.tsx');
    expect(screen).toMatch(/Alert\.alert\('Delete account\?', deleteAccountMessage\(leagues, user\.id\), \[/);
    expect(screen).toMatch(/Alert\.alert\('Account not deleted', deleteAccountError\(e\)\)/);
  });

  it('the app deletes the sign-in only, so a refusal leaves the account whole', () => {
    const svc = read('src/services/auth.service.ts');
    const body = svc.slice(svc.indexOf('async deleteAccount('), svc.indexOf('async linkWithGoogle('));
    expect(body).toMatch(/await currentUser\.delete\(\);/);
    expect(body).not.toMatch(/deleteDoc|updateDoc|setDoc/);
  });
});
