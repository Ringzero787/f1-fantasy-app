import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';
import { adminClaims } from './adminClaims';

/**
 * Callable Cloud Function to set admin custom claims on a user.
 * Can only be called by an existing admin.
 */
export const setAdminClaim = functions.https.onCall(async (data, context) => {
  // Must be authenticated
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'setAdminClaim');

  // Caller must already be an admin
  if (!context.auth.token.admin) {
    throw new functions.https.HttpsError('permission-denied', 'Only admins can grant admin access');
  }

  const { targetUid, isAdmin } = data;
  if (!targetUid || typeof isAdmin !== 'boolean') {
    throw new functions.https.HttpsError('invalid-argument', 'Must provide targetUid and isAdmin boolean');
  }

  if (typeof targetUid !== 'string') {
    throw new functions.https.HttpsError('invalid-argument', 'Must provide targetUid and isAdmin boolean');
  }
  // Keep the account's other claims (a Pit Wall pass is one) and leave a line in the log.
  const target = await admin.auth().getUser(targetUid);
  await admin.auth().setCustomUserClaims(targetUid, adminClaims(target.customClaims, isAdmin));
  functions.logger.info('admin claim changed', { by: context.auth.uid, target: targetUid, isAdmin });

  return { success: true, targetUid, isAdmin };
});

// F-160: `bootstrapAdmin` is gone. It was a public HTTP endpoint that granted the admin claim to
// any address for a shared secret kept in `functions.config()`, which Firebase retires in March
// 2027. The first admin exists, and a new first admin is made from the build box with the service
// account (`scripts/setAdminClaim.ts <email> --apply`), so nothing on the open internet needs to
// be able to grant one. `functions/test/noRuntimeConfig.test.js` keeps both from coming back.
