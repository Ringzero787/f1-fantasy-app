/**
 * Login with Amazon, the original flow — kept for builds already installed.
 *
 * It exchanges whatever authorization code it is handed for a session on `amazon:<user_id>`, with
 * nothing binding the code to the device that started the flow. On Android a custom scheme is
 * claimable, so a code read off the `theundercut://auth/amazon` redirect is an account takeover.
 * That is why `amazonWebSignIn.ts` exists and why new builds use it: there, the code never reaches
 * the device at all.
 *
 * This stays because 2.4.0 and earlier call it and cannot be changed — but it is the takeover
 * primitive itself, so while it lives it gets the same brakes the hardened flows have: a per-caller
 * limit, the global ceiling, and a capped instance count. No new build reaches it.
 *
 * **Remove it when 2.4.x is out of circulation.** Play Console → Statistics, grouped by app version
 * code, is where to see that; the API does not carry adoption (see the release notes). Until then
 * this comment is the only thing holding the decision, which is why it names the check.
 */
import { onCall, HttpsError } from 'firebase-functions/v2/https';
import { defineSecret } from 'firebase-functions/params';
import * as admin from 'firebase-admin';
import { exchangeAmazonCode, upsertAmazonUser } from './amazonAccount';
import { CLAIM_LIMIT, takeAuthRateSlot, underGlobalCeiling } from './handoffStore';
import { callerIp } from './callerIp';
import { ipKey } from '../pitwall/handoffCore';

const amazonClientId = defineSecret('AMAZON_CLIENT_ID');
const amazonClientSecret = defineSecret('AMAZON_CLIENT_SECRET');

export const signInWithAmazon = onCall(
  { secrets: [amazonClientId, amazonClientSecret], maxInstances: 10 },
  async (request) => {
    const now = Date.now();
    if (!(await takeAuthRateSlot(ipKey(callerIp(request.rawRequest)), now, CLAIM_LIMIT)) || !(await underGlobalCeiling(now))) {
      throw new HttpsError('resource-exhausted', 'Too many attempts. Wait a minute and try again.');
    }

    const { code, redirectUri } = request.data ?? {};
    if (!code || !redirectUri || typeof code !== 'string' || typeof redirectUri !== 'string') {
      throw new HttpsError('invalid-argument', 'Missing code or redirectUri');
    }

    let profile;
    let uid: string;
    try {
      profile = await exchangeAmazonCode(code, redirectUri, amazonClientId.value(), amazonClientSecret.value());
      uid = await upsertAmazonUser(profile);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'unknown';
      if (reason === 'exchange-failed' || reason === 'profile-failed' || reason === 'profile-invalid') {
        throw new HttpsError('unauthenticated', 'Failed to confirm the Amazon sign in');
      }
      throw new HttpsError('internal', 'Failed to create user');
    }

    return {
      customToken: await admin.auth().createCustomToken(uid),
      displayName: '', // F-221: released apps read the field; the real name stays at Amazon
      email: profile.email ?? '',
    };
  },
);
