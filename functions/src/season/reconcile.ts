/**
 * F-159: bring a seeded season's `races` back in line with the provider's calendar. Pure: the
 * calendar (season/calendar.ts buildCalendar) and the live documents in, a diff and the writes out.
 * functions/scripts/reconcileCalendar.js reads, prints and (with --apply) commits them in one batch.
 *
 * The season is seeded once, by creating race documents that do not exist. After that the schedule
 * sync follows a session that moves by up to a day and the monitor cancels a dropped race, but an
 * added race, a renumbering, a sprint change or a larger move had no tool. Track Limits reads the
 * same documents, so a hand edit here is a hand edit to two games.
 *
 * Rules:
 *  - A race that is completed, in progress, the live locked weekend, or whose first session has
 *    started is PROTECTED. Nothing is written to it; what differs on one is only noted.
 *  - Rounds are frozen once the season has started (any race protected). Round numbers key price
 *    history, Pit Wall pages and the models, so a difference is then noted, never written, and a
 *    race the provider adds is a refusal for a person to place.
 *  - A race is cancelled only on the provider's own word (`cancelledIds`: it marks the meeting or
 *    its Race cancelled). A race merely missing from the answer is a refusal: a short answer must
 *    not settle Moonshot calls, which cannot be unsettled. It is cancelled, not deleted, which is
 *    what the schedule monitor does, and it keeps its old round number. More than MAX_DROPS at once
 *    is refused whatever the provider says.
 *  - A cancelled race is never brought back by this tool.
 *  - A race is never left, or created, without the sessions the lock reads (race, qualifying, and
 *    on a sprint weekend sprint qualifying and the sprint), nor with a session already in the past.
 *    Teams lock on those times: losing one moves the lock.
 *  - Any refusal means nothing is written: half a renumbering leaves two races on one round.
 *  - The result is checked before it is offered: among the races still to be run, rounds must be
 *    unique and rise with the race start.
 */
import type { RaceSeed } from './calendar';

export const MAX_DROPS = 2;
/** A move the in-season schedule sync would not have followed by itself. */
export const SYNC_FOLLOWS_MS = 24 * 60 * 60 * 1000;

export interface LiveRace { id: string; data: Record<string, any> }
export type ChangeKind = 'added' | 'dropped' | 'moved' | 'sprint' | 'renumbered' | 'renamed' | 'details' | 'season';
export interface Change { id: string; kind: ChangeKind; detail: string }
export interface ReconcileOp {
  kind: 'create' | 'update';
  path: string;
  /** `schedule` values and `startDate`/`endDate` are ISO strings; the writer turns them into Timestamps. */
  data: Record<string, unknown>;
}
export interface ReconcilePlan { changes: Change[]; notes: string[]; refusals: string[]; ops: ReconcileOp[] }

const ms = (v: unknown): number | null => {
  if (v == null) return null;
  const f = (v as { toMillis?: () => number }).toMillis;
  const n = typeof f === 'function' ? f.call(v) : new Date(v as string | number).getTime();
  return Number.isFinite(n) ? n : null;
};
const iso = (n: number | null): string => (n === null ? 'none' : new Date(n).toISOString().slice(0, 16) + 'Z');

/** Why this live race must not be written to, or null when it is still open to correction. */
export function protectedBecause(race: LiveRace, liveLockRaceId: string | null, nowMs: number): string | null {
  const status = race.data.status;
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in progress';
  if (liveLockRaceId && race.id === liveLockRaceId) return 'the live locked weekend';
  if (status !== 'upcoming' && status !== 'cancelled') return `status ${JSON.stringify(status)}`;
  const starts = Object.values(race.data.schedule ?? {}).map(ms).filter((n): n is number => n !== null);
  if (starts.length && Math.min(...starts) <= nowMs) return 'its first session has started';
  return null;
}

/** Session-time differences between a live race and the calendar's, one line each, and the largest move. */
function scheduleDiff(live: Record<string, unknown>, want: Record<string, string>): { lines: string[]; largest: number } {
  const lines: string[] = [];
  let largest = 0;
  for (const key of [...new Set([...Object.keys(want), ...Object.keys(live)])].sort()) {
    const a = ms(live[key]);
    const b = key in want ? ms(want[key]) : null;
    if (a === b) continue;
    if (a !== null && b !== null) largest = Math.max(largest, Math.abs(a - b));
    else largest = Infinity;
    lines.push(`${key} ${iso(a)} → ${iso(b)}`);
  }
  return { lines, largest };
}

/** Why this schedule cannot be given to a race still to be run, or null. `hasSprint` is the race's format. */
export function scheduleProblem(schedule: Record<string, unknown>, hasSprint: boolean, nowMs: number): string | null {
  const need = hasSprint ? ['sprintQualifying', 'sprint', 'qualifying', 'race'] : ['qualifying', 'race'];
  const missing = need.filter((k) => ms(schedule[k]) === null);
  if (missing.length) return `the provider's answer has no ${missing.join(', ')} for it (teams lock on those times)`;
  const past = Object.keys(schedule).filter((k) => { const n = ms(schedule[k]); return n !== null && n <= nowMs; });
  if (past.length) return `its ${past.sort().join(', ')} would already be in the past`;
  return null;
}

const DETAIL_SKIP = new Set(['id', 'seasonId', 'status', 'schedule', 'round', 'hasSprint', 'name']);

export function planReconcile(i: {
  season: string;
  calendar: ReadonlyArray<RaceSeed>;
  live: ReadonlyArray<LiveRace>;
  /** `config/lockState.raceId` while a weekend is locked, else null */
  liveLockRaceId: string | null;
  /** race ids the provider itself marks cancelled (calendar.ts cancelledRaceIds) */
  cancelledIds: ReadonlyArray<string>;
  /** the season document, or null when there is none */
  seasonDoc: Record<string, any> | null;
  nowMs: number;
}): ReconcilePlan {
  const changes: Change[] = [];
  const notes: string[] = [];
  const refusals: string[] = [];
  const ops: ReconcileOp[] = [];
  if (!/^\d{4}$/.test(i.season)) return { changes, notes, refusals: [`season ${JSON.stringify(i.season)} is not a four-digit year`], ops };
  if (i.calendar.length === 0) return { changes, notes, refusals: ['the provider returned no races for this season'], ops };
  for (const c of i.calendar) if (c.seasonId !== i.season) return { changes, notes, refusals: [`${c.id} is a ${c.seasonId} race, not ${i.season}`], ops };
  for (const l of i.live) if (l.data.seasonId !== i.season) return { changes, notes, refusals: [`${l.id} is not a ${i.season} document`], ops };

  const liveById = new Map(i.live.map((l) => [l.id, l]));
  const wanted = new Set(i.calendar.map((c) => c.id));
  const saidCancelled = new Set(i.cancelledIds);
  const whyOf = new Map(i.live.map((l) => [l.id, protectedBecause(l, i.liveLockRaceId, i.nowMs)]));
  // rounds are frozen from the moment any race of the season is protected
  const started = i.live.some((l) => l.data.status !== 'cancelled' && whyOf.get(l.id));

  for (const c of i.calendar) {
    const l = liveById.get(c.id);
    if (!l) {
      if (started) { refusals.push(`${c.id} is on the provider's calendar (race ${iso(ms(c.schedule.race))}) and has no document, but the season has started and rounds are frozen: place it by hand.`); continue; }
      const bad = scheduleProblem(c.schedule, c.hasSprint, i.nowMs);
      if (bad) { refusals.push(`${c.id} would be created, but ${bad}.`); continue; }
      changes.push({ id: c.id, kind: 'added', detail: `round ${c.round}, race ${iso(ms(c.schedule.race))}${c.hasSprint ? ', sprint weekend' : ''}` });
      ops.push({ kind: 'create', path: `races/${c.id}`, data: { ...c } });
      continue;
    }
    if (l.data.status === 'cancelled') {
      refusals.push(`${c.id} is cancelled here but is on the provider's calendar (round ${c.round}). This tool does not bring a cancelled race back: decide by hand.`);
      continue;
    }
    const why = whyOf.get(l.id);
    const sched = scheduleDiff(l.data.schedule ?? {}, c.schedule);
    const roundDiffers = l.data.round !== c.round;
    const sprintDiffers = !!l.data.hasSprint !== c.hasSprint;
    if (why) {
      const said = [
        ...(roundDiffers ? [`round ${l.data.round} here, ${c.round} by the provider's order`] : []),
        ...(sprintDiffers ? [`hasSprint ${!!l.data.hasSprint} here, ${c.hasSprint} there`] : []),
        ...sched.lines,
      ];
      if (said.length) notes.push(`${c.id} (${why}) left alone: ${said.join('; ')}`);
      continue;
    }
    const data: Record<string, unknown> = {};
    if (roundDiffers && started) notes.push(`${c.id} stays round ${l.data.round} (${c.round} by the provider's order): rounds are frozen once the season has started`);
    else if (roundDiffers) { data.round = c.round; changes.push({ id: c.id, kind: 'renumbered', detail: `round ${l.data.round} → ${c.round}` }); }
    if (sprintDiffers) { data.hasSprint = c.hasSprint; changes.push({ id: c.id, kind: 'sprint', detail: c.hasSprint ? 'becomes a sprint weekend' : 'is no longer a sprint weekend' }); }
    if (sched.lines.length || sprintDiffers) {
      const bad = scheduleProblem(c.schedule, c.hasSprint, i.nowMs);
      if (bad) { refusals.push(`${c.id} would get a new schedule (${sched.lines.join('; ') || 'format change'}), but ${bad}.`); continue; }
    }
    if (sched.lines.length) {
      // the whole map is replaced, so a session the format no longer runs does not stay behind
      data.schedule = { ...c.schedule };
      const big = sched.largest > SYNC_FOLLOWS_MS;
      changes.push({ id: c.id, kind: 'moved', detail: `${sched.lines.join('; ')}${big ? '  (more than 24 hours, or a session added or removed: the schedule sync would not have followed this)' : ''}` });
    }
    if (l.data.name !== c.name) { data.name = c.name; changes.push({ id: c.id, kind: 'renamed', detail: `${JSON.stringify(l.data.name)} → ${JSON.stringify(c.name)}` }); }
    const seed = c as unknown as Record<string, unknown>;
    const details = Object.keys(seed).filter((k) => !DETAIL_SKIP.has(k) && JSON.stringify(seed[k]) !== JSON.stringify(l.data[k]));
    if (details.length) {
      for (const k of details) data[k] = seed[k];
      changes.push({ id: c.id, kind: 'details', detail: details.map((k) => `${k} ${JSON.stringify(l.data[k])} → ${JSON.stringify(seed[k])}`).join('; ') });
    }
    if (Object.keys(data).length) ops.push({ kind: 'update', path: `races/${c.id}`, data });
  }

  const drops: LiveRace[] = [];
  for (const l of i.live) {
    if (wanted.has(l.id) || l.data.status === 'cancelled') continue;
    const why = whyOf.get(l.id);
    if (why) { notes.push(`${l.id} (${why}) left alone: it is not on the provider's calendar`); continue; }
    if (!saidCancelled.has(l.id)) {
      refusals.push(`${l.id} (round ${l.data.round}) is missing from the provider's answer but is not marked cancelled there. A short answer is not a cancellation: if the race is really off, cancel it by hand.`);
      continue;
    }
    drops.push(l);
  }
  if (drops.length > MAX_DROPS) {
    refusals.push(`${drops.length} races would be cancelled (${drops.map((d) => d.id).join(', ')}): more than ${MAX_DROPS} at once is refused whatever the provider says. Nothing is cancelled.`);
  } else {
    for (const d of drops) {
      changes.push({ id: d.id, kind: 'dropped', detail: `round ${d.data.round}, race ${iso(ms(d.data.schedule?.race))}: cancelled (it keeps its round number)` });
      ops.push({ kind: 'update', path: `races/${d.id}`, data: { status: 'cancelled' } });
    }
  }

  // The calendar as it would stand: every race still to be run, with the writes applied.
  const after = new Map<string, { round: unknown; raceMs: number | null; status: unknown }>();
  for (const l of i.live) after.set(l.id, { round: l.data.round, raceMs: ms(l.data.schedule?.race), status: l.data.status });
  for (const op of ops) {
    const id = op.path.split('/')[1];
    const cur = after.get(id) ?? { round: undefined, raceMs: null, status: 'upcoming' };
    after.set(id, {
      round: 'round' in op.data ? op.data.round : cur.round,
      raceMs: op.data.schedule ? ms((op.data.schedule as Record<string, string>).race) : cur.raceMs,
      status: 'status' in op.data ? op.data.status : cur.status,
    });
  }
  const standing = [...after.entries()].filter(([, r]) => r.status !== 'cancelled').sort((a, b) => Number(a[1].round) - Number(b[1].round));
  for (let k = 0; k < standing.length; k++) {
    const [id, r] = standing[k];
    if (!Number.isInteger(r.round) || (r.round as number) < 1) refusals.push(`${id} would have no usable round number (${JSON.stringify(r.round)}).`);
    if (r.raceMs === null) refusals.push(`${id} would have no race start.`);
    if (k === 0) continue;
    const [pid, p] = standing[k - 1];
    if (p.round === r.round) refusals.push(`${pid} and ${id} would both be round ${r.round}.`);
    else if (p.raceMs !== null && r.raceMs !== null && r.raceMs <= p.raceMs) refusals.push(`round ${r.round} (${id}) would not race after round ${p.round} (${pid}).`);
  }

  // The season document counts and dates the calendar; keep it with the races it describes.
  if (i.seasonDoc && refusals.length === 0) {
    const first = i.calendar[0], last = i.calendar[i.calendar.length - 1];
    const want = { totalRaces: i.calendar.length, startDate: first.schedule.fp1 ?? first.schedule.race, endDate: last.schedule.race };
    const data: Record<string, unknown> = {};
    const said: string[] = [];
    if (i.seasonDoc.totalRaces !== want.totalRaces) { data.totalRaces = want.totalRaces; said.push(`totalRaces ${i.seasonDoc.totalRaces} → ${want.totalRaces}`); }
    for (const k of ['startDate', 'endDate'] as const) {
      if (ms(i.seasonDoc[k]) !== ms(want[k])) { data[k] = want[k]; said.push(`${k} ${iso(ms(i.seasonDoc[k]))} → ${iso(ms(want[k]))}`); }
    }
    if (said.length) {
      changes.push({ id: `seasons/${i.season}`, kind: 'season', detail: said.join('; ') });
      ops.push({ kind: 'update', path: `seasons/${i.season}`, data });
    }
  }

  return refusals.length ? { changes, notes, refusals, ops: [] } : { changes, notes, refusals, ops };
}
