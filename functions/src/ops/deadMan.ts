/**
 * F-162: the off-box alarm, as pure rules plus one run with injected I/O.
 *
 * Everything that watches Pit Wall and the ops jobs lives on the build box: the worker, the hourly
 * check and the mailer for both. When the box loses power or its network they all go quiet
 * together, and silence looks the same as "all is well". This is the one watcher that does not
 * live there. It runs in Cloud Functions and asks a single question: has the box been heard from?
 *
 *   worker  `pw_status/worker.lastTickAt`, written every five minutes by the Pit Wall worker
 *   check   `pw_status/check.lastRunAt`, written by every run of the hourly ops check
 *           (scripts/ops/check-beat.js), with the worker unit's state as the check saw it
 *
 * It is a dead-man's switch, not a second health check: what the box says is the check's business
 * (F-132, F-140). A beat that is missing, unreadable or dated in the future counts as quiet, so a
 * broken writer can never read as a healthy one.
 *
 * State is `pw_status/offbox`. No rule matches `pw_status`, so clients can neither read nor write
 * it. Nothing here reads a clock, a database or the network.
 */

export type Source = 'worker' | 'check';
export const SOURCES: Source[] = ['worker', 'check'];

/** The worker ticks every 5 minutes; six missed ticks is not a restart or a deploy. */
export const WORKER_QUIET_MS = 30 * 60 * 1000;
/** The check runs hourly; this allows one run to be missed outright. */
export const CHECK_QUIET_MS = 150 * 60 * 1000;
export const QUIET_AFTER_MS: Record<Source, number> = { worker: WORKER_QUIET_MS, check: CHECK_QUIET_MS };
/** While the box stays quiet, say so again this often. */
export const REMIND_MS = 24 * 60 * 60 * 1000;
/** A beat this far ahead of the function's clock is not a beat. */
export const FUTURE_SLACK_MS = 10 * 60 * 1000;
/** How long a looked-up list of who to tell is kept. */
export const CONTACTS_KEEP_MS = 24 * 60 * 60 * 1000;
export const MAX_CONTACTS = 5;

export type Beats = Record<Source, unknown>;

export interface AlarmState {
  /** the sources that were quiet when the owner was last told, with the last time each was heard */
  quiet?: Partial<Record<Source, number | null>>;
  lastSentAt?: number;
}

export interface Notice { kind: 'quiet' | 'changed' | 'reminder' | 'back'; subject: string; body: string }

export interface Decision {
  /** the sources quiet now, with when each was last heard (null: never, or not readable) */
  quiet: Partial<Record<Source, number | null>>;
  notice: Notice | null;
  /** what to store once the notice has reached someone */
  next: AlarmState;
}

const ms = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);

/** When this source was last heard, or null when its beat cannot be believed. */
export function lastHeard(beat: unknown, nowMs: number): number | null {
  const at = ms(beat);
  return at === null || at > nowMs + FUTURE_SLACK_MS ? null : at;
}

/**
 * `workerParked`: the check's last beat said the worker's systemd unit is disabled, which is how
 * the owner parks it in the off-season (F-193). A parked worker is not an alarm, but only a check
 * that is itself being heard can vouch for that: with the check quiet too, both are reported.
 */
export function quietNow(beats: Beats, nowMs: number, workerParked = false): Partial<Record<Source, number | null>> {
  const out: Partial<Record<Source, number | null>> = {};
  for (const s of SOURCES) {
    const at = lastHeard(beats[s], nowMs);
    if (at === null || nowMs - at > QUIET_AFTER_MS[s]) out[s] = at;
  }
  if (workerParked && !('check' in out)) delete out.worker;
  return out;
}

const utc = (at: number | null | undefined): string =>
  (typeof at === 'number' ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'never');
const ago = (at: number | null | undefined, nowMs: number): string => {
  if (typeof at !== 'number') return '';
  const min = Math.max(0, Math.round((nowMs - at) / 60000));
  return min < 120 ? ` (${min} min ago)` : ` (${Math.round(min / 60)} h ago)`;
};

const GAME_NOTE = 'Locks, results and scoring run in Cloud Functions and do not need the box.';
const FROM_NOTE = 'This message comes from Cloud Functions, not from the build box (docs/RUNBOOK.md, "The build box is down").';

function quietText(quiet: Partial<Record<Source, number | null>>, nowMs: number, checkAt: number | null = null): { subject: string; body: string } {
  const w = 'worker' in quiet;
  const c = 'check' in quiet;
  const wLine = `Pit Wall worker last heard: ${utc(quiet.worker)}${ago(quiet.worker, nowMs)}.`;
  const cLine = `Hourly ops check last ran: ${utc(quiet.check)}${ago(quiet.check, nowMs)}.`;
  if (w && c) {
    return {
      subject: 'Undercut: the build box has gone quiet',
      body: [
        'Nothing has been heard from the build box.',
        wLine, cLine, '',
        `${GAME_NOTE} Until the box is back: Pit Wall numbers stop updating, the ops check and its emails are silent, and no op can be run.`, '',
        'First look: is the box on, and does it have a network connection?', '',
        FROM_NOTE,
      ].join('\n'),
    };
  }
  if (w) {
    // The check runs hourly, so for the first hour of any outage only the worker is past its
    // limit. Only a check that ran AFTER the worker was last heard shows the box was still up.
    const since = typeof quiet.worker === 'number' ? quiet.worker : 0;
    const boxSeenSince = checkAt !== null && checkAt > since;
    return {
      subject: 'Undercut: the Pit Wall worker has gone quiet',
      body: [
        wLine,
        boxSeenSince
          ? `The hourly ops check has run since then (${utc(checkAt)}), so the box is up and it is the worker that stopped.`
          : `The hourly ops check has not run since then (last ${utc(checkAt)}; it runs once an hour), so this may be the whole box. If it is, this alarm says so when the check is overdue too.`,
        '',
        `${GAME_NOTE} Pit Wall numbers stop updating until the worker is back.`, '',
        boxSeenSince
          ? 'First look: systemctl status pitwall-worker, then sudo systemctl restart pitwall-worker.'
          : 'First look: is the box on, and does it have a network connection? Then systemctl status pitwall-worker.',
        '',
        FROM_NOTE,
      ].join('\n'),
    };
  }
  return {
    subject: 'Undercut: the hourly ops check has stopped running',
    body: [
      cLine,
      'The Pit Wall worker is still ticking, so the box is up.', '',
      'Until the check runs again nobody is told about a stalled portal, a held result or a changed entry list.', '',
      'First look: crontab -l, then tail /data/scripts/pitwall-check.log.', '',
      FROM_NOTE,
    ].join('\n'),
  };
}

const sameKeys = (a: object, b: object): boolean => {
  const x = Object.keys(a).sort();
  const y = Object.keys(b).sort();
  return x.length === y.length && x.every((k, i) => k === y[i]);
};

/** A stored state read defensively: anything that is not the shape written here is "nothing told yet". */
export function readState(raw: unknown): AlarmState {
  const r = (raw ?? {}) as Record<string, unknown>;
  const q = (r.quiet && typeof r.quiet === 'object' ? r.quiet : {}) as Record<string, unknown>;
  const quiet: Partial<Record<Source, number | null>> = {};
  for (const s of SOURCES) if (s in q) quiet[s] = ms(q[s]);
  const lastSentAt = ms(r.lastSentAt);
  return lastSentAt === null ? { quiet } : { quiet, lastSentAt };
}

export function decide(beats: Beats, state: AlarmState, nowMs: number, workerParked = false): Decision {
  const quiet = quietNow(beats, nowMs, workerParked);
  const told = state.quiet ?? {};
  const isQuiet = Object.keys(quiet).length > 0;
  const wasQuiet = Object.keys(told).length > 0;
  const next: AlarmState = { quiet, lastSentAt: nowMs };

  if (!isQuiet && !wasQuiet) return { quiet, notice: null, next: state };
  if (!isQuiet) {
    return {
      quiet,
      notice: {
        kind: 'back',
        subject: 'Undercut: the build box is reporting again',
        body: [
          workerParked ? 'Pit Wall worker: parked (its systemd unit is disabled).' : `Pit Wall worker last heard: ${utc(lastHeard(beats.worker, nowMs))}.`,
          `Hourly ops check last ran: ${utc(lastHeard(beats.check, nowMs))}.`, '',
          'Everything expected to report is inside its limit again. Nothing needs doing for this alarm; the ops check reports anything that was missed.',
        ].join('\n'),
      },
      next,
    };
  }
  const text = quietText(quiet, nowMs, lastHeard(beats.check, nowMs));
  if (!wasQuiet) return { quiet, notice: { kind: 'quiet', ...text }, next };
  if (!sameKeys(quiet, told)) return { quiet, notice: { kind: 'changed', ...text }, next };
  // No record of a send is treated as "never sent": the reminder goes out rather than never.
  if (state.lastSentAt === undefined || nowMs - state.lastSentAt >= REMIND_MS) {
    return { quiet, notice: { kind: 'reminder', subject: `${text.subject} (still)`, body: text.body }, next };
  }
  return { quiet, notice: null, next: state };
}

// ---- who to tell ----

export interface Contacts { uids: string[]; at: number }

/** Uids are used as document ids and Auth lookups: anything else is dropped. */
export const isUid = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);

/** The remembered list, or null when there is none worth using (absent, empty, malformed or old). */
export function freshContacts(raw: unknown, nowMs: number): Contacts | null {
  const c = raw as { uids?: unknown; at?: unknown } | null | undefined;
  const at = ms(c?.at);
  if (!c || at === null || !Array.isArray(c.uids)) return null;
  const uids = c.uids.filter(isUid).slice(0, MAX_CONTACTS);
  if (uids.length === 0 || at > nowMs + FUTURE_SLACK_MS || nowMs - at > CONTACTS_KEEP_MS) return null;
  return { uids, at };
}

// ---- one run ----

export interface AlarmDeps {
  now: () => number;
  /** the three `pw_status` documents' data, each undefined when the document is absent */
  read: () => Promise<{ worker: unknown; check: unknown; offbox: unknown }>;
  /** every account holding the admin claim */
  findAdmins: () => Promise<string[]>;
  /** send by every channel; resolves to how many channels got through for this account */
  send: (uid: string, notice: Notice) => Promise<number>;
  write: (data: Record<string, unknown>) => Promise<void>;
  log: { log: (m: string) => void; error: (m: string) => void };
}

export interface AlarmResult { quiet: Source[]; notice: Notice['kind'] | null; delivered: number; contacts: number }

/**
 * One pass. The alarm's state moves only when the notice reached somebody, so a send that fails
 * everywhere is tried again on the next run instead of being recorded as told.
 */
export async function runAlarm(deps: AlarmDeps): Promise<AlarmResult> {
  const nowMs = deps.now();
  const docs = await deps.read();
  const beats: Beats = {
    worker: (docs.worker as { lastTickAt?: unknown } | undefined)?.lastTickAt,
    check: (docs.check as { lastRunAt?: unknown } | undefined)?.lastRunAt,
  };
  const parked = (docs.check as { workerUnit?: unknown } | undefined)?.workerUnit === 'disabled';
  const d = decide(beats, readState(docs.offbox), nowMs, parked);
  const quiet = Object.keys(d.quiet) as Source[];
  const stored = freshContacts((docs.offbox as { contacts?: unknown } | undefined)?.contacts, nowMs);

  const lookUp = async (): Promise<string[]> =>
    (await deps.findAdmins().catch((e: Error) => { deps.log.error(`[offbox] could not list admins: ${e.message}`); return []; }))
      .filter(isUid).slice(0, MAX_CONTACTS);
  // `lastRunAt` is this function's own heartbeat (the hourly check reads it), written on every
  // path: it says the alarm ran, not that it reached anyone. A failed write is logged and never
  // undoes a send.
  const save = (data: Record<string, unknown>): Promise<void> =>
    deps.write({ ...data, lastRunAt: nowMs }).catch((e: Error) => deps.log.error(`[offbox] could not save state: ${e.message}`));

  if (!d.notice) {
    // Keep the list of who to tell warm while all is well, so a later alarm does not depend on
    // a lookup made at the moment something is wrong.
    if (stored) {
      await save({});
    } else {
      const uids = await lookUp();
      if (uids.length === 0) deps.log.error('[offbox] no account holds the admin claim: an alarm would reach nobody');
      await save(uids.length > 0 ? { contacts: { uids, at: nowMs } } : {});
    }
    return { quiet, notice: null, delivered: 0, contacts: stored ? stored.uids.length : 0 };
  }

  let contacts = stored;
  if (!contacts) {
    const uids = await lookUp();
    // An old list is better than none when the lookup fails with something to say.
    const old = (docs.offbox as { contacts?: { uids?: unknown } } | undefined)?.contacts?.uids;
    contacts = uids.length > 0 ? { uids, at: nowMs }
      : Array.isArray(old) && old.filter(isUid).length > 0 ? { uids: old.filter(isUid).slice(0, MAX_CONTACTS), at: 0 } : null;
  }
  if (!contacts) {
    deps.log.error(`[offbox] ${d.notice.kind}: "${d.notice.subject}" but there is nobody to tell (no admin account found)`);
    await save({});
    return { quiet, notice: d.notice.kind, delivered: 0, contacts: 0 };
  }

  let delivered = 0;
  for (const uid of contacts.uids) {
    delivered += await deps.send(uid, d.notice).catch((e: Error) => { deps.log.error(`[offbox] send failed: ${e.message}`); return 0; });
  }
  if (delivered === 0) {
    deps.log.error(`[offbox] ${d.notice.kind}: "${d.notice.subject}" reached nobody; it will be tried again on the next run`);
    await save({});
    return { quiet, notice: d.notice.kind, delivered, contacts: contacts.uids.length };
  }
  // If this write fails the notice is not recorded as sent and goes out again in 15 minutes: a
  // repeat is the cheaper mistake than a quiet box nobody was told about.
  await save({
    quiet: d.next.quiet ?? {},
    lastSentAt: nowMs,
    lastNotice: d.notice.kind,
    ...(contacts.at > 0 ? { contacts } : {}),
  });
  deps.log.log(`[offbox] ${d.notice.kind}: told ${contacts.uids.length} account(s) over ${delivered} channel(s); quiet: ${quiet.join(', ') || 'none'}`);
  return { quiet, notice: d.notice.kind, delivered, contacts: contacts.uids.length };
}
