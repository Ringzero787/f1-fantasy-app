/** F-221. Pure, so it is tested without Firebase. */
import type { User } from '../types';

/** The server says this account has no profile name. Not when its profile could not be read. */
export function needsProfileName(user: Pick<User, 'profileName'> | null, isDemoMode: boolean): boolean {
  return !isDemoMode && user?.profileName === null;
}

/** The server words its own refusals (taken, too short, not allowed, too many changes); anything else is a failed save. */
export function profileNameError(e: unknown): string {
  const { code, message } = (e ?? {}) as { code?: unknown; message?: unknown };
  return /already-exists|invalid-argument|resource-exhausted/.test(String(code)) && typeof message === 'string' && message ? message : 'Could not save your name. Try again.';
}
