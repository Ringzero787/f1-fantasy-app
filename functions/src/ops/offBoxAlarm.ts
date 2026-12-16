/**
 * F-162: the off-box alarm's scheduled function. The rules are in deadMan.ts; this file is the I/O.
 *
 * Who is told: every account holding the admin claim (at most five), by an Undercut notification
 * to the phone that account last opened the app on, and by email to its sign-in address. Both
 * come from the account itself at send time, so no address, uid or token is written in the repo
 * or in configuration. Neither is ever logged.
 */
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import * as admin from 'firebase-admin';
import * as nodemailer from 'nodemailer';
import { runAlarm, type Notice } from './deadMan';

// The Gmail app password the invite, reminder and charter emails already use.
const gmailAppPassword = defineSecret('GMAIL_APP_PASSWORD');
const SENDER_EMAIL = 'theundercutapp@gmail.com';
const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const PUSH_BODY_MAX = 240;
/** listUsers pages of 1000: beyond this many accounts the scan stops and says so. */
const MAX_USER_PAGES = 50;

// Stricter than the prefix check the player sends use (season/offseasonNotice.ts): the whole token
// must have the Expo shape before it is put in a request.
const isExpoToken = (t: unknown): t is string => typeof t === 'string' && /^Expo(nent)?PushToken\[[^\]\s]+\]$/.test(t);

async function findAdmins(): Promise<string[]> {
  const out: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_USER_PAGES; page++) {
    const res = await admin.auth().listUsers(1000, pageToken);
    for (const u of res.users) if (u.customClaims?.admin === true && !u.disabled) out.push(u.uid);
    pageToken = res.pageToken;
    if (!pageToken) return out;
  }
  console.error(`[offbox] stopped listing accounts after ${MAX_USER_PAGES} pages; admins beyond that were not seen`);
  return out;
}

/** One Expo notification. Resolves true when Expo accepted it; throws on a refusal. */
async function push(token: string, notice: Notice): Promise<boolean> {
  const flat = notice.body.replace(/\s+/g, ' ').trim();
  const res = await fetch(EXPO_PUSH_URL, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      to: token,
      title: notice.subject,
      body: flat.length > PUSH_BODY_MAX ? `${flat.slice(0, PUSH_BODY_MAX - 1)}…` : flat,
      sound: 'default',
      priority: 'high',
      channelId: 'default',
      data: { type: 'ops_alert', kind: `offbox_${notice.kind}` },
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`Expo answered ${res.status}`);
  // Expo answers 200 with a per-message ticket; a refused token is an error inside it.
  type Ticket = { status?: string; details?: { error?: string } };
  const data = ((await res.json().catch(() => null)) as { data?: Ticket | Ticket[] } | null)?.data;
  const ticket = Array.isArray(data) ? data[0] : data;
  if (ticket?.status !== 'ok') throw new Error(`Expo refused the notification (${String(ticket?.details?.error ?? 'no reason given').slice(0, 80)})`);
  return true;
}

export const opsOffBoxAlarm = onSchedule(
  { schedule: 'every 15 minutes', secrets: [gmailAppPassword], timeoutSeconds: 120, retryCount: 0 },
  async () => {
    const db = admin.firestore();
    const status = db.collection('pw_status');
    const password = gmailAppPassword.value();
    const mailer = password
      ? nodemailer.createTransport({
        service: 'gmail',
        auth: { user: SENDER_EMAIL, pass: password },
        connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
      })
      : null;

    try {
      const result = await runAlarm({
        now: () => Date.now(),
        read: async () => {
          const [worker, check, offbox] = await Promise.all([status.doc('worker').get(), status.doc('check').get(), status.doc('offbox').get()]);
          return { worker: worker.data(), check: check.data(), offbox: offbox.data() };
        },
        findAdmins,
        send: async (uid, notice) => {
          // Each channel stands alone: one failing never costs the other.
          const [pushed, mailed] = await Promise.all([
            (async () => {
              const token = (await db.doc(`users/${uid}`).get()).data()?.pushToken;
              return isExpoToken(token) ? push(token, notice) : false;
            })().catch((e: Error) => {
              // only this file's own Expo messages: a database error can name the document, and so the uid
              console.error(`[offbox] phone notification failed: ${/^Expo /.test(e?.message ?? '') ? e.message : 'the push token could not be read'}`);
              return false;
            }),
            (async () => {
              if (!mailer) return false;
              const to = (await admin.auth().getUser(uid)).email;
              if (!to) return false;
              await mailer.sendMail({ from: `"Undercut ops" <${SENDER_EMAIL}>`, to, subject: notice.subject, text: notice.body });
              return true;
            })().catch((e: { code?: unknown; responseCode?: unknown }) => {
              // the code only: a mail server's own message can quote the address
              console.error(`[offbox] email failed: ${String(e?.code ?? 'error')} ${String(e?.responseCode ?? '')}`.trim());
              return false;
            }),
          ]);
          return Number(pushed) + Number(mailed);
        },
        // mergeFields replaces each named field whole: a source that came back must leave `quiet`.
        write: async (data) => { await status.doc('offbox').set(data, { mergeFields: Object.keys(data) }); },
        log: console,
      });
      if (result.quiet.length > 0 && !result.notice) console.log(`[offbox] still quiet: ${result.quiet.join(', ')} (already told)`);
    } finally {
      mailer?.close();
    }
  },
);
