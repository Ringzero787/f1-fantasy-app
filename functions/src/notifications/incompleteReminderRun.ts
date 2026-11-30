import { chunk, mapWithConcurrency } from '../utils/concurrency';

/**
 * F-184. The per-team half of `notifyIncompleteTeams`, for one due race, with its I/O injected so
 * it can be tested without Firestore, Expo or Gmail.
 *
 * Until F-184 the run went one team at a time (user read, push, SMTP) and wrote the dedupe stamps
 * only after the last team. A run that hit the 300 s timeout therefore stamped nobody, and every
 * reminder already delivered went out again thirty minutes later. Now:
 *
 *  • each team's stamp is written straight after its own delivery, so a send is never repeated by
 *    the next run once it has landed;
 *  • users are read with getAll, USER_READ_CHUNK at a time, not one read per team;
 *  • sends run SEND_CONCURRENCY at a time;
 *  • no new team is started after `deadlineMs`, so a run near its timeout stops cleanly and the
 *    next run (every 30 min) picks up the teams it left, because they carry no stamp yet.
 *
 * Who is reminded, what they are sent and the stamp written are unchanged.
 */

export const TEAM_SIZE = 5;
export const USER_READ_CHUNK = 100;
export const SEND_CONCURRENCY = 5;

export type ReminderStage = 'early' | 'last';

/**
 * Can `db.doc('users/' + id)` take this id? It throws synchronously on a slash, `.`/`..` or a
 * reserved `__…__` name, and one such `userId` on a team must not sink the whole user read.
 */
export function isReadableDocId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 1500 && !id.includes('/')
    && id !== '.' && id !== '..' && !/^__.*__$/.test(id);
}

export function escapeHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string
  ));
}

/** Safe constructor read — a doc with no `constructor` field returns Object.prototype.constructor. */
export function hasConstructor(team: Record<string, any>): boolean {
  const c = Object.prototype.hasOwnProperty.call(team, 'constructor') ? team['constructor'] : null;
  return !!(c && typeof c === 'object' && !Array.isArray(c) && typeof c.constructorId === 'string');
}

export function describeMissing(team: Record<string, any>): string {
  const drivers = Array.isArray(team.drivers) ? team.drivers : [];
  const parts: string[] = [];
  const short = TEAM_SIZE - drivers.length;
  if (short > 0) parts.push(`${short} driver${short > 1 ? 's' : ''}`);
  if (!hasConstructor(team)) parts.push('a constructor');
  return parts.join(' and ');
}

export function buildEmailHtml(raceName: string, missing: string, stage: ReminderStage): string {
  const when = stage === 'last' ? 'locks in about 2 hours' : 'locks soon';
  return `<div style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0f172a">
    <h2 style="margin:0 0 12px">Your team isn't race-ready</h2>
    <p style="font-size:15px;line-height:1.5;margin:0 0 16px">
      <strong>${escapeHtml(raceName)}</strong> ${when}, and your Undercut team is still missing
      <strong>${escapeHtml(missing)}</strong>. Add ${missing.includes('and') || missing.includes('driver') ? 'them' : 'it'} before qualifying so you don't miss out on points.
    </p>
    <a href="https://undercut.humannpc.com" style="display:inline-block;background:#00D4FF;color:#03242b;font-weight:700;text-decoration:none;padding:12px 20px;border-radius:10px">Open Undercut</a>
    <p style="font-size:12px;color:#64748b;margin-top:20px">You can turn off these reminders in the app under notification settings.</p>
  </div>`;
}

export type ReminderDecision =
  | { kind: 'complete' }
  | { kind: 'pristine' }
  | { kind: 'alreadySent' }
  | { kind: 'noUser' }
  | { kind: 'remind'; userId: string; earlySent: boolean; lastSent: boolean };

/** The pre-send checks, in the original order: complete, pristine, deduped, owner-less. */
export function decideReminder(team: Record<string, any>, raceId: string, stage: ReminderStage): ReminderDecision {
  const drivers = Array.isArray(team.drivers) ? team.drivers : [];
  const incomplete = drivers.length < TEAM_SIZE || !hasConstructor(team);
  if (!incomplete) return { kind: 'complete' };

  // Don't nag pristine, never-touched teams (fresh sign-ups who haven't
  // built once). Remind partial builds and previously-active teams.
  const hasHistory = drivers.length > 0 || (team.scoredRaces || []).length > 0;
  if (!hasHistory) return { kind: 'pristine' };

  // Per-team / per-race / per-stage dedupe.
  const stamp = team.incompleteReminder;
  const fresh = !stamp || stamp.raceId !== raceId;
  const earlySent = !fresh && stamp.early === true;
  const lastSent = !fresh && stamp.last === true;
  if (stage === 'last' && lastSent) return { kind: 'alreadySent' };
  if (stage === 'early' && earlySent) return { kind: 'alreadySent' };

  const userId = team.userId;
  if (!userId) return { kind: 'noUser' };
  return { kind: 'remind', userId, earlySent, lastSent };
}

export function reminderStamp(raceId: string, stage: ReminderStage, earlySent: boolean, lastSent: boolean) {
  return {
    incompleteReminder: {
      raceId,
      early: earlySent || stage === 'early',
      last: lastSent || stage === 'last',
    },
  };
}

export interface ReminderTeam {
  id: string;
  ref: unknown;
  data: () => Record<string, any> | undefined;
}

export interface ReminderRace {
  id: string;
  name: string;
  /** lockSessionLabel(race), for the early push body. */
  sessionLabel: string;
  stage: ReminderStage;
}

export interface ReminderDeps {
  /** users/{uid} data for the given ids (at most USER_READ_CHUNK per call); missing users omitted. */
  getUsers: (userIds: string[]) => Promise<Map<string, Record<string, any>>>;
  sendPush: (userId: string, title: string, body: string, data: Record<string, string>) => Promise<void>;
  /** Email fallback; null when no transporter is configured. Resolves false when the user has no address. */
  sendEmail: ((userId: string, subject: string, html: string) => Promise<boolean>) | null;
  /** set(merge) of the dedupe stamp on the team. */
  writeStamp: (ref: any, data: Record<string, unknown>) => Promise<void>;
  now: () => number;
  /** No team is started at or after this instant. */
  deadlineMs: number;
  concurrency?: number;
  userChunk?: number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface ReminderResult {
  pushed: number;
  emailed: number;
  skipped: number;
  /** Delivered, but the stamp write failed: may be sent again next run. */
  stampFailed: number;
  /** Not reached before the deadline: left for the next run. */
  deferred: number;
  timedOut: boolean;
}

export async function remindIncompleteTeams(
  race: ReminderRace,
  teams: ReminderTeam[],
  deps: ReminderDeps,
): Promise<ReminderResult> {
  const log = deps.log ?? console;
  const result: ReminderResult = { pushed: 0, emailed: 0, skipped: 0, stampFailed: 0, deferred: 0, timedOut: false };
  const raceId = race.id;
  const stage = race.stage;

  const todo: Array<{ team: ReminderTeam; data: Record<string, any>; userId: string; earlySent: boolean; lastSent: boolean }> = [];
  for (const teamDoc of teams) {
    const data = teamDoc.data() ?? {};
    const d = decideReminder(data, raceId, stage);
    if (d.kind === 'pristine') { result.skipped++; continue; }
    if (d.kind !== 'remind') continue;
    todo.push({ team: teamDoc, data, userId: d.userId, earlySent: d.earlySent, lastSent: d.lastSent });
  }

  const title = stage === 'last' ? `Last call — ${race.name} locks soon` : `Your team isn't race-ready`;
  const subject = stage === 'last' ? `Last call: ${race.name} locks soon` : `Your Undercut team is incomplete`;

  for (const group of chunk(todo, deps.userChunk ?? USER_READ_CHUNK)) {
    if (deps.now() >= deps.deadlineMs) {
      result.timedOut = true;
      result.deferred += group.length;
      continue;
    }
    let users: Map<string, Record<string, any>>;
    try {
      users = await deps.getUsers([...new Set(group.map((g) => g.userId))]);
    } catch (err) {
      // Without the user docs the opt-out cannot be honoured, so nobody in this group is sent
      // anything; they carry no stamp, so the next run tries them again.
      log.error('[IncompleteAlerts] user read failed for %d teams; leaving them for the next run', group.length, err);
      result.deferred += group.length;
      continue;
    }

    await mapWithConcurrency(group, deps.concurrency ?? SEND_CONCURRENCY, async (item) => {
      if (deps.now() >= deps.deadlineMs) {
        result.timedOut = true;
        result.deferred++;
        return;
      }
      try {
        await remindOne(item);
      } catch (err) {
        // Belt and braces: remindOne catches its own failures; one team must never stop the run.
        log.error('[IncompleteAlerts] reminder failed for team %s', item.team.id, err);
      }
    });

    async function remindOne(item: (typeof todo)[number]): Promise<void> {
      const { team, data, userId } = item;
      const user = users.get(userId) || {};
      // Opt-out (default on).
      if (user.notificationPrefs?.incompleteTeamReminder === false) { result.skipped++; return; }

      const missing = describeMissing(data);
      const body = stage === 'last'
        ? `${race.name} locks in ~2 hours and you're missing ${missing}. Add now to score.`
        : `${race.name} ${race.sessionLabel} locks soon. Add ${missing} to earn points.`;
      const payload = { type: 'incomplete_team', raceId, teamId: team.id, stage };

      let delivered = false;
      if (user.pushToken) {
        try { await deps.sendPush(userId, title, body, payload); delivered = true; result.pushed++; }
        catch (e) { log.warn(`[IncompleteAlerts] push failed for ${userId}:`, e); }
      }
      if (!delivered && deps.sendEmail) {
        try {
          if (await deps.sendEmail(userId, subject, buildEmailHtml(race.name, missing, stage))) {
            delivered = true; result.emailed++;
          }
        } catch (e) { log.warn(`[IncompleteAlerts] email failed for ${userId}:`, e); }
      }

      if (delivered) {
        try {
          await deps.writeStamp(team.ref, reminderStamp(raceId, stage, item.earlySent, item.lastSent));
        } catch (e) {
          result.stampFailed++;
          log.error('[IncompleteAlerts] stamp write failed for team %s (may be reminded again)', team.id, e);
        }
      }
    }
  }

  return result;
}
