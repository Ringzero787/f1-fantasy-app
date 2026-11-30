import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import * as admin from 'firebase-admin';
import * as nodemailer from 'nodemailer';
import { sendPushToUser } from './sendPush';
import { effectiveLockTime, lockSessionLabel } from '../utils/lockTime';
import { USER_READ_CHUNK, isReadableDocId, remindIncompleteTeams } from './incompleteReminderRun';
import { isNotFoundError } from '../locks/lockSweep';

const db = admin.firestore();

// Reuses the same Gmail app-password secret as league invites.
const gmailAppPassword = defineSecret('GMAIL_APP_PASSWORD');
const SENDER_EMAIL = 'theundercutapp@gmail.com';

// Two nudges before qualifying locks the team:
//   early  — ~24h out ("build your team")
//   last   — ~2h out ("last chance"); fires while status is still 'upcoming'
//            (autoLockTeams flips to in_progress / locks at <=1h).
const EARLY_MAX_HOURS = 24;
const LAST_HOURS = 2.5;

// F-184: 540 s (from 300) with a send budget that stops starting new teams well before it, so
// a long run ends cleanly instead of being killed; teams it did not reach carry no stamp and the
// next run (every 30 min) picks them up. SMTP timeouts are bounded so one stuck connection cannot
// eat the budget (nodemailer's socket default is ten minutes).
const TIMEOUT_SECONDS = 540;
const SEND_BUDGET_MS = 450 * 1000;

/**
 * Scheduled: remind owners of INCOMPLETE teams (missing drivers or a
 * constructor) before qualifying locks them. Two nudges per race (~24h, ~2h),
 * deduped per team per race per stage. Push if the user has a token, else
 * email (address from Firebase Auth). Opt-out via
 * users/{uid}.notificationPrefs.incompleteTeamReminder === false.
 *
 * Replaces the fragile on-device local reminder (which needs the app open).
 */
export const notifyIncompleteTeams = onSchedule(
  { schedule: 'every 30 minutes', secrets: [gmailAppPassword], timeoutSeconds: TIMEOUT_SECONDS },
  async () => {
    const nowMs = Date.now();
    const deadlineMs = nowMs + SEND_BUDGET_MS;
    const windowEndMs = nowMs + EARLY_MAX_HOURS * 3600 * 1000;

    // Upcoming races whose lock session (sprint qualifying on sprint
    // weekends, otherwise qualifying) is within the next 24h. Filtered in
    // code, matching autoLockTeams.
    const racesSnap = await db.collection('races')
      .where('status', '==', 'upcoming')
      .get();

    const dueRaces = racesSnap.docs.filter((doc) => {
      const lockAt = effectiveLockTime(doc.data());
      if (!lockAt) return false;
      const ms = lockAt.toMillis();
      return ms > nowMs && ms <= windowEndMs;
    });

    if (dueRaces.length === 0) {
      console.log('[IncompleteAlerts] No upcoming races locking within 24h');
      return;
    }

    let transporter: nodemailer.Transporter | null = null;
    const password = gmailAppPassword.value();
    if (password) {
      transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: { user: SENDER_EMAIL, pass: password },
        // Sends run SEND_CONCURRENCY at a time; a pool of two keeps that to two Gmail SMTP logins
        // rather than one per send, which Gmail throttles (421/454).
        pool: true,
        maxConnections: 2,
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 30_000,
      });
    } else {
      console.warn('[IncompleteAlerts] GMAIL_APP_PASSWORD not set — email fallback disabled');
    }

    try {
      for (const raceDoc of dueRaces) {
        const race = raceDoc.data();
        const raceId = raceDoc.id;
        const lockMs = effectiveLockTime(race)?.toMillis() ?? 0;
        const hoursUntil = (lockMs - nowMs) / 3600000;
        const stageForRace: 'early' | 'last' = hoursUntil <= LAST_HOURS ? 'last' : 'early';

        // Only unlocked teams can still be fixed.
        const teamsSnap = await db.collection('fantasyTeams').where('isLocked', '==', false).get();

        const mailer = transporter;
        const { pushed, emailed, skipped, stampFailed, deferred, timedOut } = await remindIncompleteTeams(
          { id: raceId, name: race.name, sessionLabel: lockSessionLabel(race), stage: stageForRace },
          teamsSnap.docs,
          {
            getUsers: async (userIds) => {
              const out = new Map<string, Record<string, any>>();
              const ids = userIds.filter(isReadableDocId);
              for (let i = 0; i < ids.length; i += USER_READ_CHUNK) {
                const refs = ids.slice(i, i + USER_READ_CHUNK).map((uid) => db.doc(`users/${uid}`));
                if (refs.length === 0) continue;
                for (const snap of await db.getAll(...refs)) {
                  if (snap.exists) out.set(snap.id, snap.data() || {});
                }
              }
              return out;
            },
            sendPush: (userId, title, body, data) => sendPushToUser(userId, title, body, data),
            sendEmail: mailer ? async (userId, subject, html) => {
              const authUser = await admin.auth().getUser(userId).catch(() => null);
              const email = authUser?.email;
              if (!email) return false;
              await mailer.sendMail({ from: `"Undercut" <${SENDER_EMAIL}>`, to: email, subject, html });
              return true;
            } : null,
            // Each team's stamp straight after its own send (F-184), not one batch at the end.
            // update(), not set(merge): a team deleted mid-run must not come back as a stub doc.
            writeStamp: async (ref, data) => {
              try {
                await ref.update(data);
              } catch (err) {
                if (!isNotFoundError(err)) throw err;
              }
            },
            now: () => Date.now(),
            deadlineMs,
          },
        );

        console.log(`[IncompleteAlerts] ${raceId} (${stageForRace}, ${hoursUntil.toFixed(1)}h): pushed=${pushed} emailed=${emailed} skipped=${skipped} stampFailed=${stampFailed} deferred=${deferred}${timedOut ? ' (send budget spent; the rest go next run)' : ''}`);
      }
    } finally {
      // The pool keeps its SMTP connections open until closed.
      transporter?.close();
    }
  }
);
