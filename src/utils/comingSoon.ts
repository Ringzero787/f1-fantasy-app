/**
 * F-207: the "coming soon" gate. While `config/app.comingSoon.enabled` is true, a signed-in player
 * sees one screen saying the season has not opened, and nothing else. The owner switches it with
 * functions/scripts/setComingSoon.js.
 *
 * Who gets past it: an admin, and an account the server marked as a demo account (F-197,
 * `users/{uid}.testAccount.reason === 'demo'`; the field is server-owned, so nobody can mark
 * themselves). A store tester's mark does not open it: the stores' robots are who it is for.
 *
 * FAILS OPEN, like the version gate: anything but a well-formed `{ enabled: true }` is "off", and
 * a config that could not be read leaves the last copy the app had. A config glitch must never
 * lock every player out of an open season.
 *
 * It is a screen, not a lock: the server does not refuse a gated account's writes, and a build
 * from before this feature never shows it.
 */

/** How often the screen asks the server whether the gate is still on, while it is showing. */
export const COMING_SOON_RECHECK_MS = 5 * 60 * 1000;

/** The marks that open the gate. */
export const COMING_SOON_PASS_REASONS = ['demo'];

/** Whether `config/app.comingSoon` switches the gate on. Only a literal `enabled: true` does. */
export function comingSoonOn(block: unknown): boolean {
  if (typeof block !== 'object' || block === null || Array.isArray(block)) return false;
  return (block as { enabled?: unknown }).enabled === true;
}

/** Whether this account's mark lets it past the gate. A literal `true` and every other reason do not. */
export function comingSoonPass(testAccount: unknown): boolean {
  if (typeof testAccount !== 'object' || testAccount === null) return false;
  const reason = (testAccount as { reason?: unknown }).reason;
  return typeof reason === 'string' && COMING_SOON_PASS_REASONS.includes(reason);
}

export interface ComingSoonInput {
  /** `config/app.comingSoon`, as read */
  block: unknown;
  isAuthenticated: boolean;
  /** the local demo of dev and verification builds: it has no account and reads no server data */
  isDemoMode: boolean;
  isAdmin: boolean;
  /** `users/{uid}.testAccount` of the signed-in account */
  testAccount: unknown;
}

/** Whether the gate is on screen. Signed out, the login screen shows as usual: the gate needs to know who is asking. */
export function comingSoonVisible(i: ComingSoonInput): boolean {
  if (!comingSoonOn(i.block)) return false;
  if (!i.isAuthenticated || i.isDemoMode) return false;
  return !(i.isAdmin || comingSoonPass(i.testAccount));
}
