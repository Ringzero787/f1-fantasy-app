import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';
import {
  UNLOCK_FAILSAFE_MS,
  WEEKEND_WINDOW_MS,
  aceWindowFor,
  aceWindowUpdate,
  effectiveLockTime,
  isRaceDueForLock,
  lockSessionLabel,
} from '../utils/lockTime';
import { liveLockState, lockedTeamStatus, LockState } from './lockState';
import { FillContext, autoFillTeamTx, loadFillContext } from '../teams/autoFill';
import { sweepRaceTeams } from './lockSweep';
import { autoAceEnabled, autoAceTeamTx } from '../teams/autoAce';
import { aceMaxPrice } from '../scoring/scoringCore';
import { isUsableLeagueId } from '../utils/leagueId';
import { currentSeason, seasonId } from '../season/current';
import { unlockOpen, unlockedForWeekend } from './unlockRules';
import { isIncomplete } from '../teams/autoFill';

const db = admin.firestore();

const BATCH_OP_LIMIT = 499;

/**
 * Is a race weekend running right now?
 *
 * `autoLockTeams` moves a race to 'in_progress' when it locks teams for it, and
 * `checkResults` moves it to 'completed' when the results land, so this is the system's
 * own notion of a live weekend rather than a second one invented here. F-095 uses it to
 * refuse the callables that would otherwise unlock a team in the middle of a race.
 *
 * Bounded by the schedule as well as the status, because 'in_progress' has no way out
 * but success: nothing times it out, and the admin re-trigger sets it in one write and
 * clears it in another. One race stuck there would otherwise refuse seasonLockTeam and
 * earlyUnlockTeam for every player, for the rest of the season. A stale latch should not
 * cost people the use of a feature they paid for.
 */
async function raceWeekendIsLive(now = Date.now()): Promise<boolean> {
  const live = await db.collection('races').where('status', '==', 'in_progress').get();
  return live.docs.some((doc) => {
    const startMs = doc.data()?.schedule?.race?.toMillis?.();
    return typeof startMs !== 'number' || now - startMs < WEEKEND_WINDOW_MS;
  });
}


/**
 * Scheduled function to lock teams before the weekend's first roster-scoring
 * session: sprint qualifying on sprint weekends, otherwise qualifying.
 * Runs every 15 minutes.
 *
 * Seats a player left empty (contract expiry frees them; see F-044) are filled
 * here, at the last moment before the lock, with the best-value cars the bank
 * affords — so a forgotten team still fields a competitive roster.
 *
 * Optimized: bulk-fetches league docs using db.getAll() instead of N+1 reads
 */
// F-184: 540 s (the v1 maximum) and 512 MB, from the 60 s / 256 MB defaults. The Las Vegas sweep
// spent 19 s on auto-fill alone, and a timeout here used to mean nothing locked at all.
export const autoLockTeams = functions
  .runWith({ timeoutSeconds: 540, memory: '512MB' })
  .pubsub.schedule('every 15 minutes')
  .onRun(async (context) => {
    const now = admin.firestore.Timestamp.now();
    const nowMs = now.toMillis();

    // Small collection (~24 docs/season): fetch upcoming races and pick the
    // ones whose lock session starts within the next hour. Filtering in code
    // (not the query) lets sprint weekends key off schedule.sprintQualifying.
    const racesSnapshot = await db
      .collection('races')
      .where('status', '==', 'upcoming')
      .get();

    // F-103. Two changes here, and the second only exists because of the first.
    //
    // `ms > nowMs` is gone, so a lock time already past is still caught: one missed sweep inside
    // the old one-hour window — a function error, a cold outage, a schedule published after its
    // own deadline — used to drop the race for ever, leaving the weekend unstamped and the ace
    // rules failing open through the race.
    //
    // But dropping that bound also dropped the guarantee that at most one race is ever due, and
    // the loop below stamps the ace window on EVERY team once per due race, last write winning.
    // A race can sit at `upcoming` indefinitely (checkResults returns early when OpenF1 has no
    // session, and scheduleMonitor's auto-cancel only fires in a narrow window), so a stale doc
    // sharing a sweep with the live weekend would either overwrite the live ace window with past
    // timestamps — the F-098 hole, reopened — or stamp nextUnlockTime in the past and have
    // autoUnlockTeams free every roster half an hour later. So:
    //
    //  • a weekend already over is not ours to lock. It should be completed or cancelled, and
    //    either way locking it now can only corrupt the live one.
    //  • no `schedule.race`, no lock: the writes below dereference it, and a throw here leaves
    //    the doc at `upcoming` to poison every later sweep.
    //  • earliest first, one per run. Sweeps run every fifteen minutes and rounds are a week
    //    apart, so this still catches up — it just cannot collide.
    const dueRaces = racesSnapshot.docs
      .filter((doc) => {
        const race = doc.data();
        // A hand-repaired or half-synced document can hold a string where a Timestamp belongs
        // (scheduleMonitor guards the same shape), and an unguarded .toMillis() here throws
        // before the `status: 'in_progress'` write — leaving the doc at `upcoming` so every
        // later sweep throws on it again and no race after it in iteration order ever locks.
        const lockMs = effectiveLockTime(race)?.toMillis?.();
        if (typeof lockMs !== 'number') {
          console.error('Skipping race %s: its lock time is not a timestamp (%s)', doc.id, typeof effectiveLockTime(race));
          return false;
        }
        // Both the unlock ceiling and the ace window are derived from the race start, so a
        // document without a usable one cannot be stamped at all — and guessing a ceiling for a
        // corrupt schedule is worse than declining to. This is the one place F-103 fails OPEN:
        // such a weekend never locks. It is logged at error level because the fix is to repair
        // the document, not to make the sweep cleverer, and it is in the spec's open list.
        const raceAt = race.schedule?.race?.toMillis?.();
        if (typeof raceAt !== 'number') {
          console.error('NOT LOCKING race %s: no usable schedule.race, so no unlock ceiling and no ace window can be derived. Repair the document.', doc.id);
          return false;
        }
        if (nowMs - raceAt > WEEKEND_WINDOW_MS) {
          console.warn('Skipping race %s: its weekend ended %dh ago and it is still `upcoming`',
            doc.id, Math.round((nowMs - raceAt) / 3600000));
          return false;
        }
        return isRaceDueForLock(race, nowMs);
      })
      .sort((a, b) => (effectiveLockTime(a.data())?.toMillis?.() ?? 0) - (effectiveLockTime(b.data())?.toMillis?.() ?? 0))
      .slice(0, 1);

    if (dueRaces.length === 0) {
      // F-020: the sweep never returns to an `in_progress` weekend, so an unlocked team
      // created after that flip (old-app addDoc) would sit through the race. Catch those
      // here. Do not auto-fill them — a late join is locked empty.
      const live = await liveLockState(db, nowMs);
      if (!live) {
        console.log('No races locking soon');
        return null;
      }
      await lockUnsweptTeamsForLiveWeekend(live);
      return null;
    }

    // Market + form are loaded once per run, and only if some team needs it.
    // A failed load is not retried (the rejection is memoised): the teams still lock as-is.
    let fillCtxPromise: Promise<FillContext> | null = null;
    const getFillContext = () => (fillCtxPromise ??= loadFillContext(db));

    for (const raceDoc of dueRaces) {
      const race = raceDoc.data();

      // Every team, not just the unlocked ones. The ace deadline has to be stamped on a
      // team that is ALREADY locked when the sweep runs — season-locked, or locked by the
      // admin helper — because an unstamped team is one the F-095 rule cannot see, and
      // its ace would stay writable right through the race. The lock itself is still only
      // applied to teams that are not locked yet. (~40 docs; this is not a big read.)
      const teamsSnapshot = await db.collection('fantasyTeams').get();

      if (teamsSnapshot.empty) {
        continue;
      }

      // Collect unique league IDs and bulk-fetch
      const leagueIds = [...new Set(
        teamsSnapshot.docs.map((d) => d.data().leagueId).filter(Boolean)
      )] as string[];

      // F-104: one unusable `leagueId` would reject every sweep from here on — no lock, no ace
      // freeze, for every player, until someone found the document. The create rule and
      // createTeamSecure stop new ones; this is for a row that predates them.
      //
      // `isUsableLeagueId` rather than the `includes('/')` check this started as: only a slash
      // and an empty string throw inside `doc()`, but `.`, `..` and a reserved `__…__` name get
      // past it and fail the RPC instead — which aborts the sweep just the same, one layer down.
      const validLeagueIds = leagueIds.filter((id) => {
        const ok = isUsableLeagueId(id);
        if (!ok) console.error('Ignoring unusable leagueId on a team: %j', id);
        return ok;
      });
      const leagueRefs = validLeagueIds.map((id) => db.collection('leagues').doc(id));
      const leagueDocs = leagueRefs.length > 0 ? await db.getAll(...leagueRefs) : [];

      // Build lookup map
      const leagueSettings = new Map<string, string>();
      for (const leagueDoc of leagueDocs) {
        if (leagueDoc.exists) {
          const data = leagueDoc.data();
          leagueSettings.set(leagueDoc.id, data?.settings?.lockDeadline || 'qualifying');
        }
      }

      // F-095: the window in which the ace is frozen, ending at the same failsafe ceiling
      // the roster unlock uses. Stamping an END as well as a start is what makes the rule
      // safe to apply without also asking whether the team is locked: a stamp nobody ever
      // clears expires on its own, so no path through the callables can leave a player
      // unable to change their ace ever again, and none can clear it to open the ace
      // mid-race either.
      //
      // F-098: the freeze starts at the first session the ace scores in — qualifying, or
      // the sprint on a sprint weekend — not at lights out, because each of those is
      // scored with the ace as it stands minutes after the session ends. `aceQualiKey` is
      // the key the qualifying scorer adds to the team's `scoredRaces`, and it is what
      // reopens the ace for the gap between qualifying and the race: that gap is the
      // designed feature, and it should open when qualifying has actually been scored
      // rather than at a time we guessed. `scoredRaces` is a denied key, so the client
      // cannot claim it early.
      // The cancelled-race ceiling, kept beside the ace window because both are derived from the
      // race start and both have to be reapplied to a team an earlier sweep already locked.
      const unlockFailsafe = {
        'lockStatus.nextUnlockTime': admin.firestore.Timestamp.fromMillis(
          race.schedule.race.toMillis() + UNLOCK_FAILSAFE_MS
        ),
      };
      // F-118: one definition of the window, shared with createTeamSecure, which has to stamp a
      // team created while this weekend is already live. Two copies of this arithmetic would
      // diverge, and a lock deadline one writer knows about and another does not is exactly how
      // F-095 and F-098 went wrong.
      const aceW = aceWindowFor(raceDoc.id, race);
      if (!aceW) {
        // dueRaces already rejects a race with no usable start; belt and braces, because a window
        // with no end is F-095's rejected shape and would freeze an ace for the rest of the season.
        console.error('No usable race start for %s; not stamping an ace window', raceDoc.id);
        continue;
      }
      const aceWindow = aceWindowUpdate(aceW);

      // F-184: fills run AUTOFILL_CONCURRENCY at a time and each chunk of teams is committed as
      // soon as its fills settle, so a run cut short still keeps the teams it reached and the next
      // sweep carries on from there. See lockSweep.ts for the per-team rules (unchanged). If any
      // team write could not be committed this throws, AFTER writing every other team, so the
      // lockState publish and status flip below do not happen and the next sweep retries.
      const autoAceOn = await readAutoAceOn();
      const { lockedCount, stampedCount, filledCount, autoAceCount } = await sweepRaceTeams({
        raceId: raceDoc.id,
        raceName: race.name,
        lockReason: `Locked for ${race.name} ${lockSessionLabel(race)}`,
        aceWindow,
        // NOT race start: seeding nextUnlockTime with schedule.race let autoUnlockTeams free
        // teams AT race start, hours before scoring. Phase 5 of onRaceCompleted sets the real
        // unlock (completion + 1h); this is only a cancelled-race failsafe.
        nextUnlockTime: unlockFailsafe['lockStatus.nextUnlockTime'],
        teams: teamsSnapshot.docs,
        leagueSettings,
      }, {
        batch: () => db.batch(),
        getFillContext,
        autoFill: (ref, ctx, raceId) => autoFillTeamTx(db, ref, ctx, raceId),
        ...(autoAceOn ? { autoAce: async (ref) => !!(await autoAceTeamTx(db, ref, aceMaxPrice(race.seasonId), raceDoc.id, aceW.aceFreezeFrom.toMillis())) } : {}),
      });

      if (stampedCount > 0) {
        console.log(`Locked ${lockedCount} teams for race ${race.name} (auto-filled ${filledCount}; automatic aces ${autoAceCount ?? 'off'}; ace window stamped on ${stampedCount})`);
      }

      // F-118: publish the window at a path firestore.rules can read.
      //
      // The sweep only looks at races still `upcoming`, and the line below is what takes this one
      // out of that set — so the sweep never returns to this weekend. A team created from here
      // until the race is scored was therefore never locked and never stamped: its roster stayed
      // editable through the sprint and the race, and `aceIsFrozen` saw no window so its ace did
      // too. `createTeamSecure` can read the race calendar and fix its own writes, but the shipped
      // client creates teams with a direct `addDoc`, so the RULES have to know as well — and rules
      // cannot run a query. One document at a fixed path is the only shape they can read.
      //
      // Written before the status flip, so there is no instant where the race is out of the
      // sweep's set and the rules cannot yet tell a weekend is live.
      //
      // F-184: still written only AFTER every team is committed, not at the start of the sweep.
      // The team's own isLocked is the authority (the callables' liveLock check and the rules'
      // aceFrozenByLiveWeekend are advisory gates for teams the sweep never reached), so publishing
      // early would buy nothing for a sweep that now takes seconds, and it would gate teams the
      // sweep has not yet filled or locked, up to LOCK_LEAD_MS before their real deadline, on a
      // run that might still fail. Keeping the order also keeps the retry rule simple: until this
      // write and the flip land, the race is `upcoming` and the next sweep redoes it, idempotently.
      await db.doc('config/lockState').set({
        raceId: raceDoc.id,
        lockedAt: admin.firestore.FieldValue.serverTimestamp(),
        aceFreezeFrom: aceW.aceFreezeFrom,
        aceLockTime: aceW.aceLockTime,
        aceLockUntil: aceW.aceLockUntil,
        aceQualiKey: aceW.aceQualiKey,
        aceSprintKey: aceW.aceSprintKey,
      });

      // Update race status
      await raceDoc.ref.update({ status: 'in_progress' });
    }

    return null;
  });

/** F-219: is the automatic Ace on? A failed read means no: a team must still lock. */
async function readAutoAceOn(): Promise<boolean> {
  try {
    return autoAceEnabled((await db.doc('config/gameRules').get()).data());
  } catch (err) {
    console.error('F-219: config/gameRules could not be read; no automatic Aces this run', err);
    return false;
  }
}

/**
 * F-020. Stamp every unlocked team for the live weekend. The main sweep only looks at
 * `upcoming` races, so once the race is `in_progress` an addDoc team would otherwise sit
 * unlocked until scoring. No auto-fill: a late join is locked empty.
 *
 * F-199: a team that reopened its lineup with an unlock is left alone while the unlock is open,
 * and is locked again by this same sweep once it has closed (one hour before the race; the roster
 * callables refuse it from that instant, so the up-to-15-minute wait for this sweep changes
 * nothing a player can do). A seat it left empty is filled first, as at the first lock.
 */
async function lockUnsweptTeamsForLiveWeekend(live: LockState): Promise<void> {
  const teamsSnapshot = await db.collection('fantasyTeams').get();
  if (teamsSnapshot.empty) return;

  const leagueIds = [...new Set(
    teamsSnapshot.docs.map((d) => d.data().leagueId).filter(Boolean),
  )] as string[];
  const validLeagueIds = leagueIds.filter((id) => isUsableLeagueId(id));
  const leagueRefs = validLeagueIds.map((id) => db.collection('leagues').doc(id));
  const leagueDocs = leagueRefs.length > 0 ? await db.getAll(...leagueRefs) : [];
  const leagueSettings = new Map<string, string>();
  for (const leagueDoc of leagueDocs) {
    if (leagueDoc.exists) {
      leagueSettings.set(leagueDoc.id, leagueDoc.data()?.settings?.lockDeadline || 'qualifying');
    }
  }

  const raceSnap = await db.collection('races').doc(live.raceId).get();
  const raceName = typeof raceSnap.data()?.name === 'string' ? raceSnap.data()!.name : undefined;
  const status = lockedTeamStatus(live, raceName);
  const aceWindow = aceWindowUpdate(live);

  let batch = db.batch();
  let ops = 0;
  let locked = 0;
  let relocked = 0;
  let fillCtx: Promise<FillContext> | null = null;
  let autoAceOn: Promise<boolean> | null = null;
  const nowMs = Date.now();
  for (const teamDoc of teamsSnapshot.docs) {
    const team = teamDoc.data();
    if (team.isLocked === true) continue;
    if (unlockOpen(team, live, nowMs)) continue;
    if (unlockedForWeekend(team, live)) {
      // the unlock has closed: fill a seat left empty, then lock again for the race
      if (isIncomplete(team)) {
        try {
          const ctx = await (fillCtx ??= loadFillContext(db));
          await autoFillTeamTx(db, teamDoc.ref, ctx, live.raceId);
        } catch (err) {
          fillCtx = null;
          console.error('F-199: auto-fill failed for team %s; locking it as-is', teamDoc.id, err);
        }
      }
      // F-219: an unlock that sold the Ace leaves none. Every earlier session is already scored
      // (the unlock waits for that), so until the race starts an Ace can only double the race.
      try {
        if (await (autoAceOn ??= readAutoAceOn())) await autoAceTeamTx(db, teamDoc.ref, aceMaxPrice(raceSnap.data()?.seasonId), live.raceId, live.aceLockTime.toMillis());
      } catch (err) {
        console.error('F-219: automatic Ace failed for team %s; locking it without one', teamDoc.id, err);
      }
      batch.update(teamDoc.ref, {
        isLocked: true,
        'lockStatus.canModify': false,
        'lockStatus.lockReason': raceName ? `Locked for ${raceName}` : 'Locked for the race',
        'lockStatus.nextUnlockTime': live.aceLockUntil,
        'lockStatus.unlockedUntil': null,
        ...aceWindow,
      });
      relocked++;
      ops++;
      if (ops >= BATCH_OP_LIMIT) {
        await batch.commit();
        batch = db.batch();
        ops = 0;
      }
      continue;
    }
    const lockDeadline = leagueSettings.get(team.leagueId) || 'qualifying';
    if (lockDeadline !== 'qualifying') {
      batch.update(teamDoc.ref, { ...aceWindow, 'lockStatus.nextUnlockTime': live.aceLockUntil });
    } else {
      batch.update(teamDoc.ref, {
        isLocked: true,
        'lockStatus.canModify': false,
        'lockStatus.lockReason': status.lockReason,
        'lockStatus.nextUnlockTime': live.aceLockUntil,
        ...aceWindow,
      });
      locked++;
    }
    ops++;
    if (ops >= BATCH_OP_LIMIT) {
      await batch.commit();
      batch = db.batch();
      ops = 0;
    }
  }
  if (ops > 0) await batch.commit();
  if (locked > 0) console.log('F-020: locked %d unswept teams for live weekend %s', locked, live.raceId);
  if (relocked > 0) console.log('F-199: locked %d teams again after their unlock closed for %s', relocked, live.raceId);
}

/**
 * Scheduled: unlock teams whose nextUnlockTime has passed.
 * Runs every 30 minutes. Phase 5 of onRaceCompleted sets nextUnlockTime
 * to 1 hour after race completion (F-136; was 3) to buffer for corrections.
 */
export const autoUnlockTeams = functions.pubsub
  .schedule('every 30 minutes')
  .onRun(async () => {
    const now = admin.firestore.Timestamp.now();

    const lockedTeamsSnap = await db
      .collection('fantasyTeams')
      .where('isLocked', '==', true)
      .where('lockStatus.nextUnlockTime', '<=', now)
      .get();

    if (lockedTeamsSnap.empty) {
      console.log('[Unlock] No teams ready to unlock');
      return null;
    }

    let batch = db.batch();
    let count = 0;
    let opsInBatch = 0;

    for (const teamDoc of lockedTeamsSnap.docs) {
      const team = teamDoc.data();
      // A season-locked team stays locked. Its ace comes free on its own: the F-095
      // window has an end as well as a start, so a stamp this sweep never reaches
      // expires rather than freezing the ace for the rest of the season.
      if (team.lockStatus?.isSeasonLocked) continue;

      batch.update(teamDoc.ref, {
        isLocked: false,
        'lockStatus.canModify': true,
        'lockStatus.lockReason': null,
        'lockStatus.nextUnlockTime': null,
        // F-095: tidiness, not correctness. The window expires by itself, which is the
        // point of stamping an end — but leaving last race's dates lying around is how
        // the next bug starts.
        'lockStatus.aceFreezeFrom': null,
        'lockStatus.aceLockTime': null,
        'lockStatus.aceLockUntil': null,
        'lockStatus.aceQualiKey': null,
        'lockStatus.aceSprintKey': null,
        // F-199: the weekend's unlock marker goes with the weekend; the season count stays
        'lockStatus.unlockedRaceId': null,
        'lockStatus.unlockedUntil': null,
      });
      count++;
      opsInBatch++;

      if (opsInBatch >= BATCH_OP_LIMIT) {
        await batch.commit();
        batch = db.batch();
        opsInBatch = 0;
      }
    }

    if (opsInBatch > 0) {
      await batch.commit();
    }

    console.log(`[Unlock] Unlocked ${count} teams`);
    return null;
  });

/**
 * HTTP function to manually lock a team (testing/admin).
 *
 * F-095: admin only. Nothing in the app, the portal or scripts/ calls this, and as an
 * owner-callable it was a way to set your own isLocked outside the sweep — which, before
 * the ace window gained an end date, meant a lock the deadline was never stamped on.
 */
export const lockTeam = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  if (context.auth.token?.admin !== true) {
    throw new functions.https.HttpsError('permission-denied', 'Admins only');
  }
  warnIfNoAppCheck(context, 'lockTeam');

  const { teamId, reason } = data;
  if (!teamId) {
    throw new functions.https.HttpsError('invalid-argument', 'teamId is required');
  }

  const teamDoc = await db.collection('fantasyTeams').doc(teamId).get();
  if (!teamDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Team not found');
  }

  const team = teamDoc.data()!;

  // Verify user owns this team
  if (team.userId !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Not your team');
  }

  await teamDoc.ref.update({
    isLocked: true,
    'lockStatus.canModify': false,
    'lockStatus.lockReason': reason || 'Manually locked',
  });

  return { success: true };
});

/**
 * HTTP function to season lock a team
 */
export const seasonLockTeam = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'seasonLockTeam');

  const { teamId } = data;
  if (!teamId || typeof teamId !== 'string') {
    throw new functions.https.HttpsError(
      'invalid-argument',
      'teamId is required'
    );
  }

  const teamDoc = await db.collection('fantasyTeams').doc(teamId).get();
  if (!teamDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Team not found');
  }

  const team = teamDoc.data()!;

  // Verify user owns this team
  if (team.userId !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Not your team');
  }

  // Validate team is complete (5 drivers + 1 constructor)
  if (team.drivers.length < 5 || !team.constructor) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Team must be complete (5 drivers + 1 constructor) before season lock'
    );
  }

  // F-095: not during a live weekend. Paired with earlyUnlockTeam below this was a way
  // out of the weekend lock entirely — season-lock, then pay the fee to unlock, and both
  // the roster and the ace are editable in the middle of the race. Season locking is a
  // between-races decision; there is no reason to allow it while the weekend is running.
  // Both halves of the test matter: a team can be locked outside a live weekend (season
  // lock), and a weekend can be live while this particular team is not yet locked.
  if (await raceWeekendIsLive()) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'A race weekend is under way. Season lock once it is over.'
    );
  }
  if (team.isLocked) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'Your team is still locked from the last race. Season lock once it unlocks.'
    );
  }

  // Remaining races are counted on the server. The client used to pass this
  // number, so a caller could lock for 1 race or for 999.
  // F-151: this season's races — a 2026 lock must not count the 2027 calendar, nor the reverse
  const season = await currentSeason(db);
  const racesSnap = await db.collection('races').get();
  const racesRemaining = racesSnap.docs.filter((d) => {
    const data = d.data() || {};
    const status = data.status;
    return (status === 'upcoming' || status === 'in_progress') && (season === null || seasonId(data.seasonId) === season);
  }).length;
  if (racesRemaining < 1) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'No remaining races to lock for.'
    );
  }

  await teamDoc.ref.update({
    isLocked: true,
    'lockStatus.isSeasonLocked': true,
    'lockStatus.seasonLockRacesRemaining': racesRemaining,
    'lockStatus.canModify': false,
    'lockStatus.lockReason': 'Season locked',
  });

  return { success: true, message: `Team locked for ${racesRemaining} remaining races` };
});

/**
 * HTTP function to early unlock a season-locked team (with fee)
 */
export const earlyUnlockTeam = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'earlyUnlockTeam');

  const { teamId } = data;
  if (!teamId) {
    throw new functions.https.HttpsError('invalid-argument', 'teamId is required');
  }

  const EARLY_UNLOCK_FEE = 50;

  const teamDoc = await db.collection('fantasyTeams').doc(teamId).get();
  if (!teamDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Team not found');
  }

  const team = teamDoc.data()!;

  // Verify user owns this team
  if (team.userId !== context.auth.uid) {
    throw new functions.https.HttpsError('permission-denied', 'Not your team');
  }

  // Verify team is season locked
  if (!team.lockStatus?.isSeasonLocked) {
    throw new functions.https.HttpsError('failed-precondition', 'Team is not season locked');
  }

  // Check budget
  if (team.budget < EARLY_UNLOCK_FEE) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      `Not enough budget. Early unlock requires ${EARLY_UNLOCK_FEE} points`
    );
  }

  // F-095: the fee buys a way out of the SEASON lock, never out of a race weekend.
  // Unlocking wholesale here was an escape hatch from both — the roster callables key
  // off isLocked — so season-lock, then pay 50 mid-race, and the team reopened while the
  // cars were running. Asking the race calendar rather than the team's own fields is the
  // point: a team season-locked BEFORE the weekend never gets a nextUnlockTime, so
  // reading one off the team answered "no weekend here" during exactly the race this is
  // meant to protect. The ace is safe either way now — its window does not consult
  // isLocked — but the roster is not, and they should not come apart.
  if (await raceWeekendIsLive()) {
    throw new functions.https.HttpsError(
      'failed-precondition',
      'A race weekend is under way. Unlock once it is over.'
    );
  }

  // The ace window is deliberately NOT cleared here. This is the only client-reachable
  // path that could clear it, and there is a gap it would have been clearable in: a race
  // flips to 'completed' with its results seconds before onRaceCompleted reads the aces,
  // and in that gap the guard above passes while the outcome is already known. Leaving
  // the window alone costs nothing — it expires on its own, which is the whole point of
  // stamping an end — and means the sweep is its only writer and the unlock sweep its
  // only clearer.
  await teamDoc.ref.update({
    isLocked: false,
    'lockStatus.isSeasonLocked': false,
    'lockStatus.seasonLockRacesRemaining': 0,
    'lockStatus.canModify': true,
    'lockStatus.lockReason': null,
    budget: admin.firestore.FieldValue.increment(-EARLY_UNLOCK_FEE),
  });

  return {
    success: true,
    message: `Team unlocked. ${EARLY_UNLOCK_FEE} points deducted from budget`,
  };
});

/**
 * Check lock status for a race
 */
export const checkLockStatus = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  warnIfNoAppCheck(context, 'checkLockStatus');
  const { raceId, teamId } = data;

  if (!raceId) {
    throw new functions.https.HttpsError('invalid-argument', 'raceId is required');
  }

  const raceDoc = await db.collection('races').doc(raceId).get();
  if (!raceDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Race not found');
  }

  const race = raceDoc.data()!;
  const now = new Date();
  // Sprint weekends lock at sprint qualifying, not race qualifying.
  const lockTime = (effectiveLockTime(race) ?? race.schedule.qualifying).toDate();

  const isLockTime = now >= lockTime;
  const timeUntilLock = lockTime.getTime() - now.getTime();

  let teamLockStatus = null;
  if (teamId) {
    const teamDoc = await db.collection('fantasyTeams').doc(teamId).get();
    if (teamDoc.exists) {
      const team = teamDoc.data()!;
      teamLockStatus = {
        isLocked: team.isLocked,
        isSeasonLocked: team.lockStatus?.isSeasonLocked || false,
        canModify: team.lockStatus?.canModify ?? !team.isLocked,
        lockReason: team.lockStatus?.lockReason,
      };
    }
  }

  return {
    race: {
      id: raceId,
      name: race.name,
      // Field name kept for client compatibility; on sprint weekends this is
      // the sprint qualifying time (the actual lock moment).
      qualifyingTime: lockTime.toISOString(),
      lockSession: lockSessionLabel(race),
      status: race.status,
    },
    isLockTime,
    timeUntilLock: isLockTime ? 0 : timeUntilLock,
    teamLockStatus,
  };
});
