// F-178. The phone half of an ops alert: the same message pitwall-alert.js emails, sent as an
// Undercut app notification to the owner's own account. It goes the way every player notification
// already goes (functions/src/notifications/sendPush.ts): the Expo push token the app stores on
// users/{uid}.pushToken when the Home tab opens with notifications allowed, then Expo's push API.
// No new service, no new app.
//
// The account is ALERT_PUSH_UID in the alert env file. The token is read fresh on every send, so a
// reinstall or a new phone needs nothing here: open the app once and the next alert finds the new
// token. Neither the token nor the uid is ever logged.

const fs = require('fs');
const path = require('path');

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const EXPECTED_PROJECT = 'f1-app-18077';
const READ_TIMEOUT_MS = 15000;
const KEY_TYPE = 'service_account';   // the `type` of a Google service-account key file
const TITLE_MAX = 100;
const BODY_MAX = 240;

/** An Expo push token, as sendPush.ts accepts them. */
function isExpoToken(token) {
  return typeof token === 'string' && /^Expo(nent)?PushToken\[[^\]\s]+\]$/.test(token);
}

/** A lock-screen-sized body: the alert's check lines without markdown, collapsed and capped. */
function pushBody(text) {
  const s = String(text || '')
    .replace(/\*\*/g, '')
    .replace(/^\s*-\s+/gm, '• ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.length > BODY_MAX ? `${s.slice(0, BODY_MAX - 1)}…` : s;
}

/** The Expo message for one alert ({ subject, body } from pitwall-alert-lib's decide()). */
function pushMessage(token, send) {
  const title = String(send.subject || 'Undercut ops check');
  return {
    to: token,
    title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title,
    body: pushBody(send.body),
    sound: 'default',
    priority: 'high',
    channelId: 'default',   // the channel the app creates on Android (notification.service.ts)
    data: { type: 'ops_alert', kind: String(send.kind || '') },
  };
}

/**
 * The service-account key as data. JSON.parse, never require(): a key path that pointed at a .js
 * file would otherwise run it.
 */
function loadCredential(saKey) {
  if (!saKey) throw new Error('SA_KEY is not set, so the push token cannot be read');
  let cred;
  try { cred = JSON.parse(fs.readFileSync(saKey, 'utf8')); } catch { throw new Error('SA_KEY is not a readable JSON key file'); }
  if (!cred || cred.type !== KEY_TYPE) throw new Error('SA_KEY is not a service-account key');
  if (cred.project_id !== EXPECTED_PROJECT) throw new Error(`key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}`);
  return cred;
}

function loadAdmin() {
  return require(require.resolve('firebase-admin', { paths: [process.env.PW_ADMIN_MODULES || path.join(__dirname, '../../functions/node_modules')] }));
}

/**
 * users/{uid}.pushToken through the service-account key, the way pitwall-check.js reads Firestore.
 * Bounded like the HTTP sends, and a Firestore error is reported without its text, which can name
 * the document (and so the uid).
 */
async function readPushToken(uid, saKey, admin = undefined, timeoutMs = READ_TIMEOUT_MS) {
  const cred = loadCredential(saKey);
  const sdk = admin || loadAdmin();
  const app = sdk.apps.find((a) => a && a.name === 'alert-push') || sdk.initializeApp({ credential: sdk.credential.cert(cred), projectId: EXPECTED_PROJECT }, 'alert-push');
  let timer;
  try {
    const snap = await Promise.race([
      app.firestore().doc(`users/${uid}`).get(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeoutMs); }),
    ]);
    return snap.exists ? snap.get('pushToken') : undefined;
  } catch (e) {
    throw new Error(e && e.message === 'timeout' ? `push token read timed out after ${timeoutMs / 1000} s` : `push token read failed${e && e.code ? ` (${String(e.code).slice(0, 40)})` : ''}`);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Send one alert to the phone. Resolves on delivery to Expo; throws with a reason that is safe to
 * log otherwise (no token, a token Expo refuses, an HTTP or ticket error).
 */
async function sendPush(send, { uid, saKey }, fetchImpl = globalThis.fetch, readToken = readPushToken) {
  if (!/^[A-Za-z0-9]{1,128}$/.test(String(uid || ''))) throw new Error('ALERT_PUSH_UID is not a valid user id');
  const token = await readToken(uid, saKey);
  if (!token) throw new Error('the alert account has no push token: allow Undercut notifications on the phone and open the Home tab');
  if (!isExpoToken(token)) throw new Error('the alert account\'s push token is not an Expo token');
  const res = await fetchImpl(EXPO_PUSH_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(pushMessage(token, send)),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Expo push answered ${res.status}`);
  let ticket = null;
  try { ticket = (await res.json()).data; } catch { /* checked below */ }
  if (Array.isArray(ticket)) ticket = ticket[0];
  if (!ticket || ticket.status !== 'ok') {
    const why = ticket && ticket.details && ticket.details.error ? ticket.details.error : 'no ok ticket';
    throw new Error(`Expo push refused: ${String(why).slice(0, 80)}`);
  }
}

module.exports = { sendPush, pushMessage, pushBody, isExpoToken, readPushToken, loadCredential, KEY_TYPE, EXPO_PUSH_URL };
