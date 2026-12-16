/**
 * F-205: the hidden email sign-in for demo and tester accounts.
 */
import * as fs from 'fs';
import * as path from 'path';
import { TESTER_REVEAL_MS, testerSignInProblem, testerSignInFailure } from '../../src/utils/testerSignIn';

const root = path.join(__dirname, '../..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

describe('what stops the form being sent', () => {
  it('needs something shaped like an email address', () => {
    expect(testerSignInProblem('', 'pw')).toBe('email');
    expect(testerSignInProblem('demo', 'pw')).toBe('email');
    expect(testerSignInProblem('demo@example', 'pw')).toBe('email');
  });
  it('accepts an address with spaces around it (a pasted one)', () => {
    expect(testerSignInProblem('  demo@example.com ', 'pw')).toBeNull();
  });
  it('needs a password, and does not trim one', () => {
    expect(testerSignInProblem('demo@example.com', '')).toBe('password');
    expect(testerSignInProblem('demo@example.com', ' ')).toBeNull();
  });
});

describe('the message a failed sign-in gets', () => {
  it('reads the same for an unknown address, a wrong password and a disabled account', () => {
    for (const code of ['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/wrong-password', 'auth/user-not-found', 'auth/user-disabled', 'auth/invalid-email']) {
      expect({ code, got: testerSignInFailure({ code }) }).toEqual({ code, got: 'wrong' });
    }
  });
  it('names a network failure and a throttle', () => {
    expect(testerSignInFailure({ code: 'auth/network-request-failed' })).toBe('network');
    expect(testerSignInFailure({ code: 'auth/too-many-requests' })).toBe('tooMany');
  });
  it('falls back for anything else', () => {
    expect(testerSignInFailure(new Error('boom'))).toBe('failed');
    expect(testerSignInFailure({ code: 42 })).toBe('failed');
    expect(testerSignInFailure(null)).toBe('failed');
    expect(testerSignInFailure(undefined)).toBe('failed');
  });
});

describe('the login screen', () => {
  const screen = read('app/(auth)/login.tsx');

  it('keeps the form closed until the footnote is held', () => {
    expect(screen).toMatch(/useState\(false\);?\s*\n[^\n]*const \[email/);
    expect(screen).toContain('onLongPress={() => setTesterOpen(true)} delayLongPress={TESTER_REVEAL_MS}');
    expect(screen).toContain('{testerOpen && (');
    expect(TESTER_REVEAL_MS).toBeGreaterThanOrEqual(1500);
  });
  it('opens the form from nowhere else', () => {
    expect(screen.match(/setTesterOpen\(/g)).toHaveLength(1);
  });
  it('signs in only: no route to the register or reset screens', () => {
    expect(screen).not.toMatch(/signUp|\/register|forgot-password/);
  });
  it('shows its own message, never the provider\'s', () => {
    const handler = screen.slice(screen.indexOf('const handleTesterSignIn'), screen.indexOf('return (\n    <AuthShell'));
    expect(handler).toMatch(/catch \(err\) \{[\s\S]*clearError\(\);[\s\S]*testerSignInFailure\(err\)/);
    expect(handler).toContain("setPassword('')");
  });
  it('hides the password as it is typed', () => {
    expect(screen).toMatch(/passwordLabel'\)\} value=\{password\}[^\n]*secureTextEntry/);
  });
});

describe('the strings', () => {
  const KEYS = ['caption', 'submit', 'submitting', 'passwordRequired', 'wrong', 'network', 'tooMany', 'failed'];
  it.each(['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'zh'])('%s has every tester string', (code) => {
    const tester = JSON.parse(read(`src/i18n/locales/${code}.json`)).auth.signIn.tester;
    expect(Object.keys(tester)).toEqual(KEYS);
    for (const k of KEYS) expect(tester[k].trim().length).toBeGreaterThan(0);
  });
  it('covers every failure the rules can return', () => {
    const en = JSON.parse(read('src/i18n/locales/en.json')).auth.signIn.tester;
    for (const f of ['wrong', 'network', 'tooMany', 'failed']) expect(typeof en[f]).toBe('string');
  });
});
