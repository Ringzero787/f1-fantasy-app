/**
 * F-205: the hidden email sign-in for demo and tester accounts.
 */
import * as fs from 'fs';
import * as path from 'path';
import { TESTER_REVEAL_MS, testerSignInProblem, testerSignInFailure, attemptTesterSignIn } from '../../src/utils/testerSignIn';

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

describe('one press of the button', () => {
  it('sends nothing when the form is incomplete, and keeps what was typed', async () => {
    const signIn = jest.fn();
    expect(await attemptTesterSignIn('demo', 'pw', signIn)).toEqual({ ok: false, reason: 'email', clearPassword: false });
    expect(await attemptTesterSignIn('demo@example.com', '', signIn)).toEqual({ ok: false, reason: 'password', clearPassword: false });
    expect(signIn).not.toHaveBeenCalled();
  });
  it('sends the trimmed address and the password as typed', async () => {
    const signIn = jest.fn().mockResolvedValue(undefined);
    expect(await attemptTesterSignIn(' demo@example.com ', ' pw ', signIn)).toEqual({ ok: true });
    expect(signIn).toHaveBeenCalledWith('demo@example.com', ' pw ');
    expect(signIn).toHaveBeenCalledTimes(1);
  });
  it('turns a refusal into a reason and asks for the password to be cleared', async () => {
    const refuse = (code: string) => jest.fn().mockRejectedValue(Object.assign(new Error('Firebase: Error (' + code + ').'), { code }));
    expect(await attemptTesterSignIn('demo@example.com', 'pw', refuse('auth/invalid-credential'))).toEqual({ ok: false, reason: 'wrong', clearPassword: true });
    expect(await attemptTesterSignIn('demo@example.com', 'pw', refuse('auth/network-request-failed'))).toEqual({ ok: false, reason: 'network', clearPassword: true });
    expect(await attemptTesterSignIn('demo@example.com', 'pw', refuse('permission-denied'))).toEqual({ ok: false, reason: 'failed', clearPassword: true });
  });
  it('never hands back the provider\'s text', async () => {
    const signIn = jest.fn().mockRejectedValue(Object.assign(new Error('Firebase: Error (auth/user-not-found).'), { code: 'auth/user-not-found' }));
    expect(JSON.stringify(await attemptTesterSignIn('demo@example.com', 'pw', signIn))).not.toMatch(/Firebase|user-not-found/);
  });
});

// Source checks: the repo has no component test harness, so the wiring is read, not rendered.
describe('the login screen', () => {
  const screen = read('app/(auth)/login.tsx');
  const code = screen.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  it('keeps the form closed until the footnote is held', () => {
    expect(code).toContain('const [testerOpen, setTesterOpen] = useState(false);');
    expect(code).toContain('onLongPress={() => setTesterOpen(true)} delayLongPress={TESTER_REVEAL_MS}');
    expect(code).toContain('{testerOpen && (');
    expect(code.match(/setTesterOpen\(/g)).toHaveLength(1);
    expect(TESTER_REVEAL_MS).toBeGreaterThanOrEqual(1500);
  });
  it('signs in only: no route to the register or reset screens', () => {
    expect(code).not.toMatch(/signUp|['"`]\/?\(?auth\)?\/?register|forgot-password/);
  });
  it('goes through the tested attempt, once at a time', () => {
    expect(code).toContain('await attemptTesterSignIn(email, password, signIn)');
    expect(code).toContain('if (testerInFlight.current || isLoading) return;');
  });
  it('keeps the provider\'s message off the screen while the form is in use', () => {
    expect(code).toContain('...(error && !testerBusy ? [error] : [])');
  });
  it('hides the password as it is typed', () => {
    expect(code).toMatch(/passwordLabel'\)\} value=\{password\}[^\n]*secureTextEntry/);
  });
});

describe('the strings', () => {
  const KEYS = ['caption', 'submit', 'submitting', 'passwordRequired', 'wrong', 'network', 'tooMany', 'failed'];
  it.each(['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'zh'])('%s has every tester string', (code) => {
    const tester = JSON.parse(read(`src/i18n/locales/${code}.json`)).auth.signIn.tester;
    expect(Object.keys(tester)).toEqual(KEYS);
    for (const k of KEYS) expect(tester[k].trim().length).toBeGreaterThan(0);
  });
});
