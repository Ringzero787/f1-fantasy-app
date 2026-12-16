import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { GoogleAuth } from 'google-auth-library';
import { defineSecret } from 'firebase-functions/params';
import { warnIfNoAppCheck } from '../utils/appCheck';
import { verifyAppleTransaction } from './appleTransaction';
import { PASS_PRODUCT, saleSeason } from '../pitwall/pass';
import { grantPass } from '../pitwall/passStore';
import { CHARTER_PRODUCT_ID, isAmazonReceiptId, isKnownProduct, isPlayToken } from './productGuards';
import { charterEnabled } from '../charter/charter';
import { grantCharter, type GrantCharterResult } from '../charter/charterStore';
import { applySlotPack, isSlotPack, SLOT_PACK_CHARTER_PRODUCT } from './slotPack';
import { IOS_BUNDLE_ID, purchaseIdFor } from './purchaseId';
import { isStoreTester } from '../users/testAccounts';

const db = admin.firestore();

/**
 * Amazon's receipt verification service needs the developer account's shared secret.
 *
 * It lived in `functions.config()`, which Firebase retires in March 2027 and whose CLI commands are
 * already gated behind an opt-in experiment. This is the pattern the rest of this codebase already
 * uses — see signInWithAmazon, which holds the other two Amazon credentials the same way.
 *
 * The landmine the old choice was avoiding is real but narrower than it looked: Firebase resolves
 * every declared secret before it filters a deploy by target, so a secret declared here with no
 * value in Secret Manager blocks EVERY functions deploy on the project, not just this one. Set the
 * value first, then deploy:
 *
 *   firebase functions:secrets:set AMAZON_SHARED_SECRET --project f1-app-18077
 */
const amazonSharedSecret = defineSecret('AMAZON_SHARED_SECRET');

/**
 * Apple's legacy verifyReceipt endpoint needs the app's shared secret. StoreKit 2, which every
 * build from 2.4.0 uses, sends a signed transaction that is verified against Apple's root instead
 * and needs no secret at all — but an older build still reaches verifyAppleReceipt, and that path
 * was reading the same retired config as Amazon's. With config empty it answered "not configured"
 * every time, so the fallback could never have worked. APPLE_SHARED_SECRET was already in Secret
 * Manager; only the code was still looking in the old place.
 */
const appleSharedSecret = defineSecret('APPLE_SHARED_SECRET');

// The Play package the purchase token belongs to. This was 'com.f1fantasy.app'
// (a pre-launch id), which made every Google Play verification fail.
export const PLAY_PACKAGE_NAME = 'com.undercut.app';
/** The same identifier on the App Store; a signed transaction names the app it belongs to. */
export { IOS_BUNDLE_ID };
const PACKAGE_NAME = PLAY_PACKAGE_NAME;

/**
 * Verify an iOS receipt against Apple's verifyReceipt endpoint.
 * Automatically retries against sandbox if production returns status 21007.
 */
async function verifyAppleReceipt(
  receiptData: string,
  productId: string
): Promise<{ valid: boolean; transactionId?: string; environment?: string | null; error?: string }> {
  const sharedSecret = appleSharedSecret.value();
  if (!sharedSecret) {
    return { valid: false, error: 'Apple shared secret not configured' };
  }

  const payload = JSON.stringify({
    'receipt-data': receiptData,
    password: sharedSecret,
  });

  async function postToApple(url: string): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    return response.json() as Promise<Record<string, unknown>>;
  }

  try {
    let result = await postToApple('https://buy.itunes.apple.com/verifyReceipt');

    // Status 21007 means sandbox receipt sent to production — retry against sandbox
    if (result.status === 21007) {
      result = await postToApple('https://sandbox.itunes.apple.com/verifyReceipt');
    }

    if (result.status !== 0) {
      return { valid: false, error: `Apple verification failed (status: ${result.status})` };
    }

    // The receipt says which app it belongs to, and this endpoint will happily verify a receipt
    // from any app sharing the secret. verifyAppleTransaction checks this on the StoreKit 2 path;
    // this one never did, because it could never run at all.
    const receipt = result.receipt as Record<string, unknown> | undefined;
    if (receipt?.bundle_id !== IOS_BUNDLE_ID) {
      return { valid: false, error: `Receipt is for ${String(receipt?.bundle_id)}, not ${IOS_BUNDLE_ID}` };
    }

    const inApp = (receipt?.in_app as Array<Record<string, unknown>>) || [];
    const match = inApp.find((item) => item.product_id === productId);

    if (!match) {
      return { valid: false, error: `Product ${productId} not found in receipt` };
    }

    // Carried so a pass granted from a sandbox purchase can be found and revoked later, which is
    // the whole point of recording it on the StoreKit 2 path.
    const env = typeof result.environment === 'string' ? result.environment : null;
    return { valid: true, transactionId: match.transaction_id as string, environment: env };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('Apple receipt verification failed:', message);
    return { valid: false, error: message };
  }
}

/**
 * Verify a purchase token against Google Play Developer API.
 * Uses Application Default Credentials (works automatically in Cloud Functions).
 */
async function verifyGooglePlayPurchase(
  productId: string,
  purchaseToken: string
): Promise<{ valid: boolean; test?: boolean; error?: string }> {
  try {
    const auth = new GoogleAuth({
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });
    const client = await auth.getClient();
    // Encoded, and both segments already checked by the caller: see isPlayToken and isKnownProduct.
    // Belt and braces, because the cost of a path escaping here is a free season pass.
    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE_NAME}/purchases/products/${encodeURIComponent(productId)}/tokens/${encodeURIComponent(purchaseToken)}`;
    const response = await client.request({ url });
    const data = response.data as Record<string, unknown>;

    // Play echoes the product it actually matched. If that is not the one we asked about, the
    // request did not mean what we thought it meant and nothing here is safe to trust.
    const answered = typeof data.productId === 'string' ? data.productId : null;
    if (answered !== null && answered !== productId) {
      return { valid: false, error: `Play answered for ${answered}, not ${productId}` };
    }

    // purchaseState: 0 = purchased, 1 = canceled, 2 = pending
    if (data.purchaseState !== 0) {
      return { valid: false, error: `Purchase not completed (state: ${data.purchaseState})` };
    }

    // consumptionState: 0 = not consumed, 1 = consumed
    if (data.consumptionState !== 0) {
      return { valid: false, error: 'Purchase already consumed' };
    }

    // purchaseType 0 is a license-tester purchase: no money changed hands (F-175 sandbox testing).
    return { valid: true, test: data.purchaseType === 0 };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('Google Play verification failed:', message);
    return { valid: false, error: message };
  }
}

/**
 * Verify an Amazon Appstore receipt with Amazon's Receipt Verification Service.
 *
 * Amazon needs three things: the shared secret from the developer console, the receipt id (which
 * the client sends as the purchase token) and the Amazon user id, which is per app and per user
 * and is only available from the purchase itself.
 *
 * The secret is a declared secret, set with `firebase functions:secrets:set AMAZON_SHARED_SECRET`.
 * Rotate it there and redeploy; putting a new value in the old function config would leave this
 * reading the stale one and deny every Amazon purchase. Set the value before deploying a change
 * that declares it, because firebase resolves every declared secret before it filters a deploy by
 * target, so one missing value blocks every functions deploy on the project.
 */
async function verifyAmazonReceipt(
  receiptId: string,
  amazonUserId: string,
  productId: string
): Promise<{ valid: boolean; error?: string }> {
  const sharedSecret = amazonSharedSecret.value();
  if (!sharedSecret) return { valid: false, error: 'Amazon shared secret not configured' };
  try {
    const url = `https://appstore-sdk.amazon.com/version/1.0/verifyReceiptId/developer/${encodeURIComponent(sharedSecret)}/user/${encodeURIComponent(amazonUserId)}/receiptId/${encodeURIComponent(receiptId)}`;
    const response = await fetch(url);
    if (!response.ok) return { valid: false, error: `Amazon RVS returned ${response.status}` };
    const data = (await response.json()) as Record<string, unknown>;
    if (data.productId !== productId) return { valid: false, error: `Receipt is for ${String(data.productId)}, not ${productId}` };
    // cancelDate is set when a purchase was refunded or revoked.
    if (data.cancelDate) return { valid: false, error: 'Purchase was cancelled' };
    return { valid: true };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    console.error('Amazon receipt verification failed:', message);
    return { valid: false, error: message };
  }
}

/**
 * Records a validated purchase in Firestore.
 * Idempotent: duplicate purchaseTokens are rejected gracefully.
 * Validates purchase tokens against Google Play (skipped for demo tokens).
 */
export const validatePurchase = functions.runWith({ secrets: [amazonSharedSecret, appleSharedSecret] }).https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'validatePurchase');

  const { productId, purchaseToken, transactionReceipt, transactionId, platform, userIdAmazon, leagueId } = data;
  const isIOS = platform === 'ios';
  const isAmazon = platform === 'amazon';
  /** 'Production' or 'Sandbox' when the store says so. */
  let environment: string | null = null;
  /**
   * The identifier the store itself confirmed, which is what the purchase is keyed on.
   * Apple: the transaction id inside the signed transaction. Google and Amazon: the token, which
   * the store's own endpoint has just accepted, and which the caller cannot forge.
   */
  let storeTransactionId = '';
  /** A store test purchase (Apple sandbox, Play license tester): allowed to charter while the flag is off. */
  let testPurchase = false;

  if (!isKnownProduct(productId)) {
    throw new functions.https.HttpsError('invalid-argument', 'productId is not a product this app sells');
  }

  // Charter is sold on Play, Apple and Stripe only (BUILD.md, "Do not build": no Amazon IAP).
  if ((productId === CHARTER_PRODUCT_ID || productId === SLOT_PACK_CHARTER_PRODUCT) && isAmazon) {
    throw new functions.https.HttpsError('invalid-argument', 'Charter is not sold on this store');
  }

  if (isIOS && !transactionReceipt) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'transactionReceipt is required for iOS purchases'
    );
  }

  // Each store's identifier gets its own shape. Play's is checked tightly because it becomes a path
  // segment of the URL we ask Play about; Amazon's is base64 and would fail that check outright.
  if (!isIOS && !(isAmazon ? isAmazonReceiptId(purchaseToken) : isPlayToken(purchaseToken))) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      `purchaseToken is required for ${isAmazon ? 'Amazon' : 'Android'} purchases and must be a store identifier`
    );
  }

  if (isAmazon && !userIdAmazon) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'userIdAmazon is required for Amazon purchases'
    );
  }

  const userId = context.auth.uid;

  // Reject demo tokens server-side — demo bypass should only exist in client store
  if (typeof purchaseToken === 'string' && purchaseToken.startsWith('demo_')) {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'Demo tokens are not valid for server-side purchase validation'
    );
  }

  // Verify purchase with the appropriate store
  if (isIOS) {
    // StoreKit 2 (2.4.0 and later) sends a signed transaction, which the deprecated verifyReceipt
    // endpoint cannot read. Older builds still send a base64 app receipt, so both are accepted.
    const jws = typeof transactionReceipt === 'string' && transactionReceipt.split('.').length === 3;
    const verification = jws
      ? verifyAppleTransaction(transactionReceipt, { expectedBundleId: IOS_BUNDLE_ID, expectedProductId: productId })
      : await verifyAppleReceipt(transactionReceipt, productId);
    if (!verification.valid) {
      console.warn(`Invalid iOS purchase from user ${userId}: ${verification.error}`);
      throw new functions.https.HttpsError('permission-denied', 'Invalid iOS purchase');
    }
    // A sandbox transaction is properly signed and is not a sale. Both are accepted so the store
    // review and our own testing work, but which one it was is recorded, so a pass granted from a
    // test purchase can be found and revoked rather than being indistinguishable from a paid one.
    if ('transaction' in verification) {
      if (verification.transaction.environment) environment = verification.transaction.environment;
      storeTransactionId = String(verification.transaction.transactionId ?? '');
    } else {
      // Legacy receipt path: verifyAppleReceipt returns the transaction id it found in the receipt,
      // and now the environment with it, so a sandbox purchase through this path is marked the same
      // way as one through StoreKit 2 rather than being indistinguishable from a sale.
      if (verification.environment) environment = verification.environment;
      storeTransactionId = String(verification.transactionId ?? '');
    }
    if (!storeTransactionId) {
      throw new functions.https.HttpsError('permission-denied', 'The purchase carries no transaction id.');
    }
  } else if (isAmazon) {
    const verification = await verifyAmazonReceipt(purchaseToken, userIdAmazon, productId);
    if (!verification.valid) {
      console.warn(`Invalid Amazon receipt from user ${userId}: ${verification.error}`);
      throw new functions.https.HttpsError('permission-denied', 'Invalid Amazon receipt');
    }
    storeTransactionId = String(purchaseToken);
  } else {
    const verification = await verifyGooglePlayPurchase(productId, purchaseToken);
    if (!verification.valid) {
      console.warn(`Invalid purchase token from user ${userId}: ${verification.error}`);
      throw new functions.https.HttpsError('permission-denied', 'Invalid purchase token');
    }
    storeTransactionId = String(purchaseToken);
    testPurchase = verification.test === true;
  }
  if (isIOS && environment === 'Sandbox') testPurchase = true;

  // Only now is there something worth trusting. The duplicate check runs on the identifier the
  // store confirmed, never on one the caller supplied: a caller can send a valid receipt with any
  // transactionId it likes, and could otherwise pass someone else's receipt to have a second
  // account entitled from one purchase.
  // The document id IS the duplicate check. A read-then-write let two accounts send the same token
  // at once, both see nothing, and both be entitled — the dedupe below was doing the right
  // comparison on the wrong primitive. `create` fails if the id exists, and Firestore decides the
  // winner, so one store transaction can only ever produce one purchase record.
  const purchaseId = purchaseIdFor(isIOS ? 'ios' : isAmazon ? 'amazon' : 'android', storeTransactionId);
  const purchaseDoc = db.collection('purchases').doc(purchaseId);

  const claimedBy = async (): Promise<string | null> => {
    const byId = await purchaseDoc.get();
    if (byId.exists) return (byId.data()?.userId as string) ?? null;
    // Records written before the id became deterministic carry a random one, so the field query has
    // to stay: without it, every purchase that predates this deploy silently stops participating in
    // duplicate detection and becomes replayable, including onto another account. The collection is
    // empty today, but purchases are live on both stores while this ships, so the gap is real.
    const byField = await db.collection('purchases').where('storeTransactionId', '==', storeTransactionId).limit(1).get();
    return byField.empty ? null : ((byField.docs[0].data().userId as string) ?? null);
  };

  // `details.reason` on the two refusals below is what lets the device stop retrying. A purchase is
  // only finished once it validates, so one that can never validate is handed back on every launch
  // forever — and on Play an unconsumed consumable also stops the buyer purchasing it again. A bare
  // permission-denied is not enough to act on: it is also what an unset Apple or Amazon shared
  // secret produces, and consuming a paid receipt over a missing secret turns a configuration slip
  // into a refund request.
  const owner = await claimedBy();
  if (owner !== null) {
    if (owner !== userId) {
      console.warn(`purchase already belongs to another account; refusing to entitle ${userId}`);
      throw new functions.https.HttpsError('permission-denied', 'That purchase is already on another account.', { reason: 'claimed-by-another-account' });
    }
    // A charter that did not apply the first time (the call failed after the record was written) is
    // tried again on the replay; grantCharter is idempotent on the purchase id.
    if (productId === CHARTER_PRODUCT_ID) return { success: true, purchaseId, duplicate: true, charter: await applyCharter() };
    if (isSlotPack(productId)) return { success: true, purchaseId, duplicate: true, slots: await applySlots() };
    return { success: true, purchaseId, duplicate: true };
  }

  // Record the purchase with platform-specific fields
  const purchaseRecord: Record<string, unknown> = {
    userId,
    productId,
    platform: isIOS ? 'ios' : isAmazon ? 'amazon' : 'android',
    status: 'validated',
    storeTransactionId,
    validatedAt: admin.firestore.FieldValue.serverTimestamp(),
    ...(environment ? { environment } : {}),
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  if ((productId === CHARTER_PRODUCT_ID || isSlotPack(productId)) && typeof leagueId === 'string') purchaseRecord.leagueId = leagueId;

  if (isIOS) {
    purchaseRecord.transactionReceipt = transactionReceipt;
    if (transactionId) purchaseRecord.transactionId = transactionId;
  } else {
    purchaseRecord.purchaseToken = purchaseToken;
    if (isAmazon) purchaseRecord.userIdAmazon = userIdAmazon;
  }

  try {
    await purchaseDoc.create(purchaseRecord);
  } catch (err: unknown) {
    // Only an id collision means someone else won the race. Anything else is Firestore having a bad
    // moment, and telling a buyer who has just paid that their purchase belongs to someone else is
    // the worst possible way to report a transient write failure.
    const code = (err as { code?: number | string } | null)?.code;
    if (code !== 6 && code !== 'already-exists') {
      console.error('purchase write failed:', err instanceof Error ? err.message : err);
      throw new functions.https.HttpsError('internal', 'Could not record the purchase. Please try again.');
    }
    const owner = await claimedBy();
    if (owner === userId) {
      if (productId === CHARTER_PRODUCT_ID) return { success: true, purchaseId, duplicate: true, charter: await applyCharter() };
      if (isSlotPack(productId)) return { success: true, purchaseId, duplicate: true, slots: await applySlots() };
      return { success: true, purchaseId, duplicate: true };
    }
    // F-175 slice 5: Apple's refund notification arrived before this purchase was ever validated and
    // left a refunded record with no owner. Refused the same way (that reason is what lets released
    // builds finish the transaction instead of retrying it forever), but said truthfully.
    if ((await purchaseDoc.get()).data()?.refundedBeforeValidation === true) {
      console.warn(`purchase ${purchaseId} was refunded before it was validated; refusing to entitle ${userId}`);
      throw new functions.https.HttpsError('permission-denied', 'That purchase was refunded.', { reason: 'claimed-by-another-account' });
    }
    console.warn(`purchase lost a race to another account; refusing to entitle ${userId}`);
    throw new functions.https.HttpsError('permission-denied', 'That purchase is already on another account.', { reason: 'claimed-by-another-account' });
  }
  const purchaseRef = purchaseDoc;

  // The Pit Wall Pass is the one product the device does not grant itself: the entitlement is a
  // custom auth claim the Firestore rules read, stamped from users/{uid}.pass by a trigger. The
  // grant is keyed on the purchase record, so a replayed receipt cannot extend a pass twice.
  if (productId === PASS_PRODUCT) {
    const pass = await grantPass(db, userId, saleSeason(Date.now()), isIOS ? 'apple' : isAmazon ? 'amazon' : 'play', purchaseRef.id);
    console.log(`[pw] pass granted from ${platform} for ${userId} until ${new Date(pass.expiresAt).toISOString()}`);
  }

  if (productId === CHARTER_PRODUCT_ID) return { success: true, purchaseId: purchaseRef.id, charter: await applyCharter() };
  if (isSlotPack(productId)) return { success: true, purchaseId: purchaseRef.id, slots: await applySlots() };

  return { success: true, purchaseId: purchaseRef.id };

  /**
   * Add a slot pack's three places to the league this purchase names (owner decision 2026-11-25).
   * Applied here, on the server, never by the device; a refusal is recorded for support.
   */
  async function applySlots(): Promise<{ applied: boolean; reason?: string; leagueId?: string; maxMembers?: number }> {
    // A store test purchase moves no money: it adds slots only for a marked store tester, as for Charter.
    if (testPurchase && !isStoreTester((await db.doc(`users/${userId}`).get()).data()?.testAccount)) {
      await purchaseDoc.set({ slotsApplied: false, slotsRefused: 'test-purchase' }, { merge: true });
      return { applied: false, reason: 'test-purchase' };
    }
    const r = await applySlotPack(db, purchaseId, userId, leagueId, productId);
    if (!r.applied) {
      console.error(`[slots] paid pack ${purchaseId} by ${userId} NOT applied: ${r.reason}; needs a refund or a support fix`);
      return { applied: false, reason: r.reason };
    }
    if (!r.replay) console.log(`[slots] +3 on ${r.leagueId} by ${userId} (now ${r.maxMembers})${r.charterPriceOnUnchartered ? ' — Charter price on an unchartered league' : ''}`);
    return { applied: true, leagueId: r.leagueId, maxMembers: r.maxMembers };
  }

  /**
   * Charter one league from this purchase (F-175). The buyer has paid by now, so a refusal is not
   * an error the device should retry: it is recorded on the purchase and on charter_grants for
   * support, and the device is told, so it can finish the transaction and say so.
   */
  async function applyCharter(): Promise<{ applied: boolean; reason?: string; leagueId?: string; expiresAt?: number }> {
    const record = (await purchaseDoc.get()).data() ?? {};
    if (record.status === 'refunded') return { applied: false, reason: 'refunded' };
    if (record.charterApplied === true) {
      // Applied once; say what is true now, which is not "chartered" after a refund.
      const grant = (await db.collection('charter_grants').doc(purchaseId).get()).data();
      if (grant?.clearedAt) return { applied: false, reason: 'refunded' };
      return { applied: true, leagueId: record.charterLeagueId as string, expiresAt: record.charterExpiresAt as number };
    }
    // The league named when the purchase was first recorded wins over one sent on a replay, so one
    // payment can never charter two leagues. A league first named on a replay is stored before use.
    const target = typeof record.leagueId === 'string' ? record.leagueId : leagueId;
    if (typeof record.leagueId !== 'string' && typeof leagueId === 'string') await purchaseDoc.set({ leagueId }, { merge: true });
    let result: GrantCharterResult;
    const appCfg = (await db.doc('config/app').get()).data();
    // A store test purchase (Apple Sandbox, TestFlight, Play license tester) moves no money, so it
    // charters only for an account marked as a store tester (F-164 `testAccount`, server-owned, with
    // one of the three store reasons: F-203) — with the sale on or off. A real purchase needs the sale flag.
    const tester = testPurchase && isStoreTester((await db.doc(`users/${userId}`).get()).data()?.testAccount);
    if (testPurchase && !tester) {
      result = { applied: false, reason: 'disabled' };
    } else if (!charterEnabled(appCfg) && !tester) {
      result = { applied: false, reason: 'disabled' };
    } else {
      result = await grantCharter(db, {
        leagueId: target,
        buyerId: userId,
        // The season on sale when it was bought, not when a replay happens to arrive.
        season: saleSeason(typeof record.createdAt?.toMillis === 'function' ? record.createdAt.toMillis() : Date.now()),
        source: isIOS ? 'apple' : 'play',
        ref: purchaseId,
      });
    }
    if (result.applied) {
      await purchaseDoc.set({ charterApplied: true, charterLeagueId: result.leagueId, charterExpiresAt: result.charter.expiresAt, ...(testPurchase ? { charterTest: true } : {}) }, { merge: true });
      console.log(`[charter] ${result.leagueId} chartered from ${platform} by ${userId} until ${new Date(result.charter.expiresAt).toISOString()} (${result.members} with access)`);
      return { applied: true, leagueId: result.leagueId, expiresAt: result.charter.expiresAt };
    }
    await purchaseDoc.set({ charterApplied: false, charterRefused: result.reason }, { merge: true });
    console.error(`[charter] paid purchase ${purchaseId} by ${userId} NOT applied: ${result.reason}; needs a refund or a support fix`);
    return { applied: false, reason: result.reason };
  }
});

/**
 * Returns all purchases for the authenticated user, newest first.
 */
export const getUserPurchases = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'getUserPurchases');

  const userId = context.auth.uid;

  const snapshot = await db
    .collection('purchases')
    .where('userId', '==', userId)
    .orderBy('createdAt', 'desc')
    .limit(100)
    .get();

  return snapshot.docs.map((doc) => ({
    id: doc.id,
    ...doc.data(),
    validatedAt: doc.data().validatedAt?.toDate()?.toISOString(),
    createdAt: doc.data().createdAt?.toDate()?.toISOString(),
  }));
});
