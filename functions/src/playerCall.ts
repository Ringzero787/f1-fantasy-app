/**
 * F-218: one function kept awake for everything a player waits on.
 *
 * Each callable is its own first-generation function, so each one falls asleep on its own and costs
 * 2.3–2.6 s to wake; keeping ten awake would cost ten instances. A second-generation function serves
 * many calls at once, so one warm instance covers them all.
 *
 * It holds no rules. `{ action, data }` runs the existing callable's own handler with the caller's
 * own sign-in, so an action is refused, priced and written exactly as before, and the callables stay
 * deployed for the app versions that call them by name.
 */
import * as functions from 'firebase-functions';
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import {
  addDriverSecure, applyLineupSecure, buildTeamSecure, createTeamSecure, quoteSaleSecure,
  removeConstructorSecure, removeDriverSecure, setConstructorSecure,
} from './teams/teamOperations';
import { checkTeamNameAvailable } from './teams/teamName';
import { setProfileName } from './users/profileNameFunctions';
import { unlockLineupSecure } from './locks/lineupUnlock';
import { joinLeagueSecure } from './leagues/joinLeague';
import { moonshotCancel, moonshotConfirm, moonshotLeagueBoard, moonshotMenu, moonshotQuote } from './moonshot/calls';

type Action = { run: (data: unknown, context: functions.https.CallableContext) => unknown };

const ACTIONS = new Map<string, Action>(Object.entries({
  addDriverSecure, applyLineupSecure, buildTeamSecure, createTeamSecure, quoteSaleSecure,
  removeConstructorSecure, removeDriverSecure, setConstructorSecure,
  checkTeamNameAvailable, setProfileName, unlockLineupSecure, joinLeagueSecure,
  moonshotCancel, moonshotConfirm, moonshotLeagueBoard, moonshotMenu, moonshotQuote,
}));

export const PLAYER_ACTIONS: ReadonlyArray<string> = [...ACTIONS.keys()];

export const playerCall = onCall(
  // nothing is paid to stand by: scripts/ops/keep-awake.sh pings it from forged every 5 minutes.
  // minInstances 1 is the paid, guaranteed version (about $10 a month)
  // cpu 1 is what lets one instance serve 80 calls at once; maxInstances bounds the bill
  { region: 'us-central1', cpu: 1, memory: '512MiB', concurrency: 80, minInstances: 0, maxInstances: 10 },
  async (request) => {
    if (!request.auth) throw new HttpsError('unauthenticated', 'Must be authenticated');
    const { action, data } = (request.data ?? {}) as { action?: unknown; data?: unknown };
    const target = typeof action === 'string' ? ACTIONS.get(action) : undefined;
    // the app answers this one by calling the function of that name itself
    if (!target) throw new HttpsError('unimplemented', 'Unknown action');
    const started = Date.now();
    let code = 'ok';
    try {
      return await target.run(data, { auth: request.auth, app: request.app, rawRequest: request.rawRequest } as functions.https.CallableContext);
    } catch (e) {
      code = String((e as { code?: unknown } | null)?.code ?? 'internal');
      throw e;
    } finally {
      functions.logger.info('playerCall', { action, code, ms: Date.now() - started });
    }
  },
);
