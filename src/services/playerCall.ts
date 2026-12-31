/**
 * F-218: the calls a player waits on go through one server function that is kept awake.
 *
 * `playerCallable(name)` is used like `httpsCallable(functions, name)`. The function of that name is
 * called directly instead when the shared one is not deployed or not open to callers, does not know the action yet, or is
 * switched off in `config/app` (`playerServer: { enabled: false }`). In the first cases nothing
 * has run, so calling again cannot apply a change twice.
 */
import type { HttpsCallableOptions, HttpsCallableResult } from 'firebase/functions';
import { functions, httpsCallable } from '../config/firebase';
import { neverReached } from '../utils/callableErrors';

let enabled = true;
let missing = false; // for this app session

/** Read from `config/app`: on unless it says `{ enabled: false }`. */
export function setPlayerServer(raw: unknown): void {
  enabled = (raw as { enabled?: unknown } | null | undefined)?.enabled !== false;
}

const unknownAction = (e: unknown) => String((e as { code?: unknown } | null)?.code ?? '').replace(/^functions\//, '') === 'unimplemented';

export function playerCallable<Req = unknown, Res = unknown>(name: string, options?: HttpsCallableOptions): (data?: Req) => Promise<HttpsCallableResult<Res>> {
  const shared = httpsCallable<{ action: string; data?: Req }, Res>(functions, 'playerCall', options);
  const direct = httpsCallable<Req, Res>(functions, name, options);
  return async (data) => {
    if (!enabled || missing) return direct(data);
    try {
      return await shared({ action: name, data });
    } catch (e) {
      if (neverReached(e)) missing = true;
      else if (!unknownAction(e)) throw e;
      return direct(data);
    }
  };
}
