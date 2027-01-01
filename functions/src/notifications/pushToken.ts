/**
 * F-223: a phone's push token belongs to whoever is signed in on it. The app clears it at sign-out,
 * but that write can fail (no signal) and the next person on the phone may write the same token to
 * their own account, which would then show them the first person's notifications. Only the server
 * can see the other account, so it saves the token and takes it off every other account in one go.
 */
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';

const db = admin.firestore();

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[^\]\s]{1,200}\]$/;

export const savePushToken = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  warnIfNoAppCheck(context, 'savePushToken');
  const token = data?.token;
  if (typeof token !== 'string' || !EXPO_TOKEN.test(token)) throw new functions.https.HttpsError('invalid-argument', 'Not a push token');
  const mine = db.doc(`users/${context.auth.uid}`);
  await db.runTransaction(async (tx) => {
    const [me, holders] = await Promise.all([tx.get(mine), tx.get(db.collection('users').where('pushToken', '==', token))]);
    if (!me.exists) throw new functions.https.HttpsError('failed-precondition', 'No profile yet');
    for (const d of holders.docs) if (d.id !== mine.id) tx.update(d.ref, { pushToken: null });
    if (me.data()?.pushToken !== token) tx.update(mine, { pushToken: token });
  });
  return { ok: true };
});
