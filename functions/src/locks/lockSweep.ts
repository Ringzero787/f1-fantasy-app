import type { AutoFillPlan, FillContext } from '../teams/autoFill';
import { isIncomplete } from '../teams/autoFill';
import { chunk, mapWithConcurrency } from '../utils/concurrency';

/**
 * F-184. The per-team half of `autoLockTeams`, for one due race: auto-fill forgotten seats, then
 * lock and stamp every team.
 *
 * Until F-184 this ran one team at a time — each auto-fill its own transaction, ~170 ms, in series
 * (Las Vegas: 93 fills, 19 s) — and the lock writes went into a batch committed only every 499
 * ops, which with today's team count meant once, at the very end. A run that hit the 60 s timeout
 * therefore locked nothing at all, and the next try was fifteen minutes later.
 *
 * Now teams are taken in chunks. Inside a chunk the auto-fills run AUTOFILL_CONCURRENCY at a time,
 * and once they have all settled the chunk's lock writes are committed, so each chunk is durable
 * before the next one starts. What is decided for each team is unchanged:
 *
 *  • every team gets the ace window and the unlock failsafe (F-095, F-118);
 *  • a team in a `qualifying` league that is not locked yet is locked, after an auto-fill attempt
 *    if its roster is incomplete;
 *  • a team that is already locked is never auto-filled and only has its stamps refreshed.
 *
 * Concurrent auto-fills cannot contend with each other: `autoFillTeamTx` reads and writes only the
 * team's own document, and the fill context is read-only. Each team appears once per run, so no
 * two fills ever touch the same document, and a team's lock write is committed only after its own
 * fill has settled.
 *
 * Idempotent across a rerun after a partial run: a team a committed chunk already locked is read as
 * `isLocked` next time, so it is not filled again and only re-stamped with the same values; a team
 * that was filled but whose lock write never committed is complete now, so `isIncomplete` (checked
 * here on the sweep's read and again by planAutoFill inside the fill's transaction) leaves it alone
 * and it is simply locked. A fill only ever buys EMPTY seats, with budget read inside its own
 * transaction, so it cannot charge a team twice. Deliberately no `lastAutoFill.raceId` gate: a
 * player who empties a seat between a cut-short run and the retry is filled again, exactly as
 * master's reruns did, rather than locked with an empty seat.
 *
 * One team cannot stop the sweep. A failed fill is logged and the team locks as-is (as before). A
 * chunk whose batch fails to commit is retried team by team, so one bad document costs only its own
 * write; a team deleted mid-sweep (NOT_FOUND) needs no lock and is skipped. If any other team write
 * still fails, every other team is written first and THEN the sweep throws, so the caller does not
 * publish config/lockState or flip the race: the race stays `upcoming` and the next run retries.
 */

export const AUTOFILL_CONCURRENCY = 10;
/** Teams per committed chunk; one write per team, so well inside the 500-op batch limit. */
export const LOCK_CHUNK_SIZE = 100;

export interface SweepTeam {
  id: string;
  ref: unknown;
  data: () => Record<string, any> | undefined;
}

export interface SweepBatch {
  update: (ref: any, data: Record<string, unknown>) => unknown;
  commit: () => Promise<unknown>;
}

export interface RaceSweepInput {
  raceId: string;
  raceName: string;
  /** `Locked for <race> <session>`, as written to lockStatus.lockReason. */
  lockReason: string;
  /** aceWindowUpdate(aceWindowFor(race)): the dotted lockStatus.ace* fields. */
  aceWindow: Record<string, unknown>;
  /** The race + UNLOCK_FAILSAFE_MS timestamp written to lockStatus.nextUnlockTime. */
  nextUnlockTime: unknown;
  teams: SweepTeam[];
  /** leagueId → settings.lockDeadline, for leagues that exist. */
  leagueSettings: Map<string, string>;
}

export interface RaceSweepDeps {
  batch: () => SweepBatch;
  /** Memoised by the caller: loaded at most once per run, and a failure is not retried. */
  getFillContext: () => Promise<FillContext>;
  autoFill: (ref: any, ctx: FillContext, raceId: string) => Promise<AutoFillPlan | null>;
  /** F-219: set an Ace for a team without one of its own; absent = the rule is off. Resolves true when it set one. */
  autoAce?: (ref: any) => Promise<boolean>;
  concurrency?: number;
  chunkSize?: number;
  log?: Pick<Console, 'log' | 'warn' | 'error'>;
}

export interface RaceSweepResult {
  lockedCount: number;
  stampedCount: number;
  filledCount: number;
  /** F-219: Aces set; absent when the rule is off */
  autoAceCount?: number;
  chunksCommitted: number;
  /** Teams that no longer exist when their lock write landed (deleted mid-sweep). */
  missingCount: number;
}

/** Thrown after the whole sweep when some team writes could not be committed. */
export class LockSweepIncompleteError extends Error {
  constructor(readonly failedTeamIds: string[], readonly result: RaceSweepResult) {
    super(`Lock sweep incomplete: ${failedTeamIds.length} team write(s) failed`);
    this.name = 'LockSweepIncompleteError';
  }
}

/** Firestore's NOT_FOUND, as the Admin SDK reports it (gRPC code 5). */
export function isNotFoundError(err: unknown): boolean {
  const e = err as { code?: unknown; message?: unknown } | null;
  if (!e) return false;
  if (e.code === 5 || e.code === 'not-found' || e.code === 'NOT_FOUND') return true;
  return typeof e.message === 'string' && /NOT_FOUND|No document to update/.test(e.message);
}

interface TeamWrite {
  teamDoc: SweepTeam;
  data: Record<string, unknown>;
  locks: boolean;
}

export async function sweepRaceTeams(input: RaceSweepInput, deps: RaceSweepDeps): Promise<RaceSweepResult> {
  const log = deps.log ?? console;
  const unlockFailsafe = { 'lockStatus.nextUnlockTime': input.nextUnlockTime };
  let fillCtx: FillContext | null = null;
  let fillCtxFailed = false;
  const result: RaceSweepResult = { lockedCount: 0, stampedCount: 0, filledCount: 0, chunksCommitted: 0, missingCount: 0 };
  const failedTeamIds: string[] = [];

  for (const teams of chunk(input.teams, deps.chunkSize ?? LOCK_CHUNK_SIZE)) {
    const rows = teams.map((teamDoc) => {
      const team = teamDoc.data() ?? {};
      const lockDeadline = input.leagueSettings.get(team.leagueId) || 'qualifying';
      const alreadyLocked = team.isLocked === true;
      return { teamDoc, team, lockDeadline, alreadyLocked };
    });

    // Fill forgotten seats first, each in a transaction of its own so a last-minute edit is
    // honoured and one corrupt roster cannot abort the lock run for everyone else. The locks
    // follow in this chunk's batch, after every fill in the chunk has settled.
    const toFill = rows.filter((r) =>
      r.lockDeadline === 'qualifying' && !r.alreadyLocked && isIncomplete(r.team));
    if (toFill.length > 0 && !fillCtx && !fillCtxFailed) {
      try {
        fillCtx = await deps.getFillContext();
      } catch (err) {
        fillCtxFailed = true;
        log.error('Auto-fill context failed to load; locking incomplete teams as-is', err);
      }
    }
    if (fillCtx) {
      const ctx = fillCtx;
      await mapWithConcurrency(toFill, deps.concurrency ?? AUTOFILL_CONCURRENCY, async ({ teamDoc }) => {
        try {
          const plan = await deps.autoFill(teamDoc.ref, ctx, input.raceId);
          if (plan) {
            result.filledCount++;
            // Values from Firestore docs go in as arguments, never in the
            // format string: a "%s" in a race name must not forge the log line.
            log.log('Auto-filled team %s for %s: %s / %s ($%d)',
              teamDoc.id, input.raceName, plan.filledDriverIds.join(',') || '-', plan.filledConstructorId || '-', plan.cost);
          }
        } catch (err) {
          log.error('Auto-fill failed for team %s; locking it as-is', teamDoc.id, err);
        }
      });
    }

    // F-219: after the fills, so a seat just filled can hold it, and before the lock, which refuses it.
    const { autoAce } = deps;
    if (autoAce) {
      result.autoAceCount ??= 0;
      const unlocked = rows.filter((r) => r.lockDeadline === 'qualifying' && !r.alreadyLocked);
      await mapWithConcurrency(unlocked, deps.concurrency ?? AUTOFILL_CONCURRENCY, async ({ teamDoc }) => {
        try {
          if (await autoAce(teamDoc.ref)) result.autoAceCount!++;
        } catch (err) {
          log.error('Automatic Ace failed for team %s; locking it without one', teamDoc.id, err);
        }
      });
    }

    const writes: TeamWrite[] = [];
    for (const { teamDoc, lockDeadline, alreadyLocked } of rows) {
      // The ace window is stamped for EVERY team the weekend covers, whatever the league's
      // roster deadline is (F-118). The ace locks at lights out and starts scoring at the first
      // session it doubles — both from the race schedule, neither from `lockDeadline`. Keying
      // the window off the roster deadline meant a `lockDeadline: 'race'` league got no freeze
      // at all: its players could watch the sprint, then the race, and move the ace throughout,
      // which is the hole F-095 and F-098 closed for everyone else. No league is configured
      // that way today (0 of 24 on 2026-10-09), so this was latent, not live.
      if (lockDeadline !== 'qualifying') {
        writes.push({ teamDoc, data: { ...input.aceWindow, ...unlockFailsafe }, locks: false });
        continue;
      }
      // F-095: the ace locks LATER than the roster — at lights out, not at
      // qualifying — and that second deadline used to live only in the app.
      // Stamping it gives firestore.rules something tamper-proof to compare
      // request.time against (lockStatus is a denied key, so a client cannot move
      // its own deadline), and it is exact rather than rounded up to the next sweep.
      // An already-locked team gets the ace window AND its unlock pushed out. Without the
      // second half, a team locked on an earlier sweep keeps that sweep's nextUnlockTime —
      // and if the earlier race was a stale `upcoming` doc, race + 24h is already in the
      // past, so autoUnlockTeams frees every roster inside half an hour, mid-weekend, with
      // nothing to re-lock them because the live race is now `in_progress`. One race per
      // sweep stopped the two colliding; this stops them handing off a dead deadline.
      writes.push({ teamDoc, locks: !alreadyLocked, data: alreadyLocked ? { ...input.aceWindow, ...unlockFailsafe } : {
        isLocked: true,
        'lockStatus.canModify': false,
        'lockStatus.lockReason': input.lockReason,
        // NOT race start: seeding nextUnlockTime with schedule.race let
        // autoUnlockTeams free teams AT race start, hours before scoring —
        // rosters were editable during and after the race. Phase 5 of
        // onRaceCompleted sets the real unlock (completion + 1h); this is
        // only a cancelled-race failsafe.
        'lockStatus.nextUnlockTime': input.nextUnlockTime,
        ...input.aceWindow,
      } });
    }
    await commitChunk(writes, deps, log, result, failedTeamIds);
  }

  if (failedTeamIds.length > 0) {
    log.error('Lock sweep for %s left %d team(s) unwritten: %s', input.raceId, failedTeamIds.length, failedTeamIds.join(','));
    throw new LockSweepIncompleteError(failedTeamIds, result);
  }

  return result;
}

/**
 * Commit one chunk's writes as a single batch. If the batch fails, retry each team on its own so
 * the rest still land; counters only count writes that actually committed.
 */
async function commitChunk(
  writes: TeamWrite[],
  deps: RaceSweepDeps,
  log: Pick<Console, 'log' | 'warn' | 'error'>,
  result: RaceSweepResult,
  failedTeamIds: string[],
): Promise<void> {
  if (writes.length === 0) return;
  const count = (w: TeamWrite) => {
    result.stampedCount++;
    if (w.locks) result.lockedCount++;
  };
  try {
    const batch = deps.batch();
    for (const w of writes) batch.update(w.teamDoc.ref, w.data);
    await batch.commit();
    result.chunksCommitted++;
    writes.forEach(count);
    return;
  } catch (err) {
    log.error('Lock batch of %d teams failed; retrying team by team', writes.length, err);
  }
  for (const w of writes) {
    try {
      const one = deps.batch();
      one.update(w.teamDoc.ref, w.data);
      await one.commit();
      count(w);
    } catch (err) {
      if (isNotFoundError(err)) {
        result.missingCount++;
        log.warn('Team %s no longer exists; nothing to lock', w.teamDoc.id);
      } else {
        failedTeamIds.push(w.teamDoc.id);
        log.error('Lock write failed for team %s', w.teamDoc.id, err);
      }
    }
  }
}
