/**
 * F-199: `unlockLineupSecure`, the one way a locked lineup reopens during a race weekend.
 * The rules are in unlockRules.ts; this reads what they need in one transaction and writes.
 */
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';
import { currentSeason, raceSeason } from '../season/current';
import { LOCK_STATE_PATH, lockStateFrom, stampedForWeekend } from './lockState';
import { unlockClosesAtMs, unlockRefusal, unlocksPerSeason, unlocksUsed, unlockUpdate } from './unlockRules';

const db = admin.firestore();

export const unlockLineupSecure = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  warnIfNoAppCheck(context, 'unlockLineupSecure');
  const teamId = data?.teamId;
  if (typeof teamId !== 'string' || !teamId || teamId.includes('/')) {
    throw new functions.https.HttpsError('invalid-argument', 'teamId is required');
  }
  const userId = context.auth.uid;
  const season = await currentSeason(db);
  const teamRef = db.collection('fantasyTeams').doc(teamId);

  return db.runTransaction(async (tx) => {
    // Every fact the decision rests on is read in the transaction, so a second unlock sent at the
    // same moment conflicts on the team document instead of spending the count twice.
    const nowMs = Date.now();
    const [teamSnap, lockSnap, rulesSnap] = await Promise.all([
      tx.get(teamRef), tx.get(db.doc(LOCK_STATE_PATH)), tx.get(db.doc('config/gameRules')),
    ]);
    const team = teamSnap.exists ? teamSnap.data()! : null;
    const live = lockStateFrom(lockSnap.exists ? lockSnap.data() : undefined, nowMs);
    const raceSnap = live ? await tx.get(db.collection('races').doc(live.raceId)) : null;
    const race = raceSnap?.exists ? raceSnap.data()! : null;
    const limit = unlocksPerSeason(rulesSnap.exists ? rulesSnap.data() : undefined);

    const refusal = unlockRefusal({
      userId, team, live, race, season, limit, nowMs,
      raceInSeason: !!live && !!race && !!season && raceSeason(live.raceId, race.seasonId) === season,
      stamped: !!team && !!live && stampedForWeekend(team, live),
    });
    if (refusal) throw new functions.https.HttpsError(refusal.code, refusal.message);

    const used = unlocksUsed(team, season!)!;
    tx.update(teamRef, {
      ...unlockUpdate(team!, live!, season!, used, (ms) => admin.firestore.Timestamp.fromMillis(ms)),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log('F-199: team %s unlocked for %s (%d of %d this season)', teamId, live!.raceId, used + 1, limit);
    return { success: true, raceId: live!.raceId, used: used + 1, limit, closesAt: unlockClosesAtMs(live)! };
  });
});
