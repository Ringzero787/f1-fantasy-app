/** F-176. Pure, so it is tested without Firebase. */

/**
 * F-218: @firebase/functions 0.14 ends every error message with the HTTP status ("Team is locked [400]").
 * Players read these messages and `isMissingCallable` compares them, so ../config/firebase.ts takes it off.
 */
export function withPlainErrors<A extends unknown[], R>(call: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  return async (...args) => {
    try { return await call(...args); } catch (e) {
      if (e instanceof Error) e.message = e.message.replace(/ \[\d{3}\]$/, '');
      throw e;
    }
  };
}

/**
 * True when the error is the callable itself being missing (an app build that reached players
 * before the function was deployed), not one of its refusals: the caller then falls back to the
 * single-move calls. Firebase answers a missing function with code not-found and a bare
 * "NOT_FOUND" message; every refusal of ours carries a sentence.
 */
export function isMissingCallable(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === 'string' ? e.code.replace(/^functions\//, '') : '';
  const msg = typeof e?.message === 'string' ? e.message.trim() : '';
  return code === 'not-found' && /^not[ _-]?found$/i.test(msg);
}

/**
 * F-218: true when the call was turned away at the door and no code of ours ran: the function is
 * missing, or not open to callers (a bare "permission-denied"; ours carry a sentence).
 */
export function neverReached(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  return isMissingCallable(err) || (/^(functions\/)?permission-denied$/.test(String(e?.code ?? '')) && /^permission[ _-]denied$/i.test(String(e?.message ?? '').trim()));
}

/** The callable codes that mean "refused by the game rules" (budget, lock, lockout), not a fault. */
export const REFUSAL_CODES = ['failed-precondition', 'already-exists', 'not-found', 'invalid-argument', 'permission-denied'];

/** True for a refusal from one of our callables; false for a timeout, a lost connection, or anything without a code. */
export function isRefusal(err: unknown): boolean {
  const code = String((err as { code?: unknown } | null)?.code ?? '').replace(/^functions\//, '');
  return REFUSAL_CODES.includes(code);
}
