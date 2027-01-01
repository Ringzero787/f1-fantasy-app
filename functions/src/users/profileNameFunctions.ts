/** F-221: choosing a profile name, and carrying it to every league. The rules are in profileNames.ts. */
import * as functions from 'firebase-functions';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import * as admin from 'firebase-admin';
import { createHash } from 'crypto';
import { takeAuthRateSlot } from '../auth/handoffStore';
import { warnIfNoAppCheck } from '../utils/appCheck';
import { DISPLAY_NAME_MAX, DISPLAY_NAME_MIN, normalizeDisplayName } from '../teams/teamName';
import { acceptProfileName, claimProfileName, NameTaken, PROFILE_NAMES, profileNameKey, publishProfileName } from './profileNames';

const db = admin.firestore();

/** Each change goes over every league the player is in. */
const NAME_LIMIT = { windowMs: 60 * 60_000, max: 10 };
/** Tries are cheap, and a new player may meet many taken names before their first team. */
const TRY_LIMIT = { windowMs: 60 * 60_000, max: 100 };

/** Choose or change the caller's own profile name. Returns the saved name. */
export const setProfileName = functions.https.onCall(async (data, context) => {
  if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  warnIfNoAppCheck(context, 'setProfileName');
  if (!normalizeDisplayName(data?.name)) {
    throw new functions.https.HttpsError('invalid-argument', `Use ${DISPLAY_NAME_MIN} to ${DISPLAY_NAME_MAX} characters.`);
  }
  const name = acceptProfileName(data.name, (await db.doc('config/nameRules').get()).data()?.blockedWords);
  if (!name) throw new functions.https.HttpsError('invalid-argument', 'That name cannot be used. Try another.');
  // the slot is swept after a day; hashed, so it keeps no account id
  const who = createHash('sha256').update(context.auth.uid).digest('hex');
  const slot = async (kind: string, limit: typeof NAME_LIMIT) => {
    if (!(await takeAuthRateSlot(`${kind}_${who}`, Date.now(), limit))) {
      throw new functions.https.HttpsError('resource-exhausted', 'Too many name changes. Try again in an hour.');
    }
  };
  await slot('nametry', TRY_LIMIT);
  const holder = (await db.doc(`${PROFILE_NAMES}/${profileNameKey(name)}`).get()).data()?.uid;
  if (holder && holder !== context.auth.uid) throw new functions.https.HttpsError('already-exists', 'That name is taken. Try another.');
  await slot('name', NAME_LIMIT);
  try {
    await claimProfileName(db, context.auth.uid, name);
  } catch (e) {
    if (e instanceof NameTaken) throw new functions.https.HttpsError('already-exists', 'That name is taken. Try another.');
    throw e;
  }
  return { name };
});

// On the claim, not on the users document: that one is written every time the app opens.
// retry: publishing is idempotent, and a dropped run would leave the old name in some leagues.
export const onProfileNameWritten = onDocumentWritten(
  { document: `${PROFILE_NAMES}/{key}`, retry: true, timeoutSeconds: 300 },
  async (event) => {
    const uid = event.data?.after.exists ? event.data.after.data()?.uid : undefined;
    if (typeof uid === 'string') await publishProfileName(db, uid);
  },
);
