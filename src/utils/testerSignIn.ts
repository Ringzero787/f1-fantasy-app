/**
 * F-205: the hidden email-and-password sign-in on the login screen.
 *
 * Players sign in with Google, Apple or Amazon. The demo accounts the owner and testers use
 * (F-197) are email-and-password accounts, so the login screen keeps a form for them behind a
 * long press on its footnote. These are the form's rules; the screen is app/(auth)/login.tsx.
 */
import { isValidEmail } from './validation';

/** How long the footnote is held before the form appears. */
export const TESTER_REVEAL_MS = 2000;

export type TesterSignInProblem = 'email' | 'password';
export type TesterSignInFailure = 'wrong' | 'network' | 'tooMany' | 'failed';

/** What stops the form being sent, or null when it can go. The password is never trimmed. */
export function testerSignInProblem(email: string, password: string): TesterSignInProblem | null {
  if (!isValidEmail(email.trim())) return 'email';
  if (password.length === 0) return 'password';
  return null;
}

/**
 * Which message a failed sign-in gets. An unknown address, a wrong password and a disabled
 * account all read the same, so the form never says whether an address has an account.
 */
export function testerSignInFailure(error: unknown): TesterSignInFailure {
  const code = typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/invalid-login-credentials':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
    case 'auth/user-disabled':
    case 'auth/invalid-email':
      return 'wrong';
    case 'auth/network-request-failed':
      return 'network';
    case 'auth/too-many-requests':
      return 'tooMany';
    default:
      return 'failed';
  }
}

export type TesterSignInResult =
  | { ok: true }
  | { ok: false; reason: TesterSignInProblem | TesterSignInFailure; clearPassword: boolean };

/**
 * One press of the form's button. `signIn` is the auth store's: it resolves when the account is
 * signed in and rejects with the provider's error. Nothing is sent when the form is incomplete,
 * and the password is cleared only after an attempt that was sent and refused.
 */
export async function attemptTesterSignIn(
  email: string,
  password: string,
  signIn: (email: string, password: string) => Promise<void>,
): Promise<TesterSignInResult> {
  const problem = testerSignInProblem(email, password);
  if (problem) return { ok: false, reason: problem, clearPassword: false };
  try {
    await signIn(email.trim(), password);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: testerSignInFailure(error), clearPassword: true };
  }
}
