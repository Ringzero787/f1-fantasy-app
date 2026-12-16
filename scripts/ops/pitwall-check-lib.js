// Pure checks behind scripts/ops/pitwall-check.js (F-132): given what Firestore and OpenF1 say,
// decide whether Pit Wall is on track. No I/O here so node --test can pin every rule.
'use strict';

const HOUR = 3600 * 1000;

/** OpenF1 session names → the keys the `races` documents use under `schedule`. */
const SESSION_KEYS = {
  'Practice 1': 'fp1', 'Practice 2': 'fp2', 'Practice 3': 'fp3',
  'Sprint Qualifying': 'sprintQualifying', 'Sprint Shootout': 'sprintQualifying', 'Sprint': 'sprint',
  'Qualifying': 'qualifying', 'Race': 'race',
};

const iso = (v) => (v ? new Date(v).toISOString() : null);
/** A round still to be run; `completed` and `cancelled` are settled. */
const live = (r) => r.status === 'upcoming' || r.status === 'in_progress';
const ms = (v) => (v ? new Date(v).getTime() : null);

/** The round the worker should be on: the in-progress race, else the first upcoming one (loadRound's rule). */
function currentRound(races) {
  const byRound = (a, b) => Number(a.round) - Number(b.round);
  return races.filter((r) => r.status === 'in_progress').sort(byRound)[0] ?? races.filter((r) => r.status === 'upcoming').sort(byRound)[0] ?? null;
}

/**
 * Pair each race in the registry with an OpenF1 meeting by the race session's date (the closest
 * meeting whose Race session, or failing that date_start, is within three days). Returns the
 * pairs, the races with no meeting (a cancelled or renamed round) and the meetings with no race
 * (an added round). Meetings before the first upcoming race are ignored: the past is scored.
 */
function pairRounds(races, meetings) {
  const pairs = [];
  const unmatchedRaces = [];
  const used = new Set();
  for (const race of races) {
    const raceAt = ms(race.schedule && race.schedule.race) ?? ms(race.schedule && race.schedule.qualifying);
    let best = null;
    for (const m of meetings) {
      if (used.has(m.meeting_key)) continue;
      const mAt = ms(m.raceStart) ?? ms(m.date_start);
      if (raceAt === null || mAt === null) continue;
      const gap = Math.abs(mAt - raceAt);
      if (gap <= 3 * 24 * HOUR && (!best || gap < best.gap)) best = { m, gap };
    }
    if (best) { used.add(best.m.meeting_key); pairs.push({ race, meeting: best.m }); } else unmatchedRaces.push(race);
  }
  const unmatchedMeetings = meetings.filter((m) => !used.has(m.meeting_key));
  return { pairs, unmatchedRaces, unmatchedMeetings };
}

/** Session-by-session differences between a race's schedule and its meeting's sessions, in minutes. */
function sessionDrift(race, sessions) {
  const out = [];
  const schedule = (race.schedule || {});
  for (const s of sessions) {
    const key = SESSION_KEYS[s.session_name];
    if (!key) continue;
    const ours = ms(schedule[key]);
    const theirs = ms(s.date_start);
    if (ours === null) { out.push({ key, ours: null, theirs: iso(theirs), minutes: null }); continue; }
    const minutes = Math.round((theirs - ours) / 60000);
    if (minutes !== 0) out.push({ key, ours: iso(ours), theirs: iso(theirs), minutes });
  }
  // A session we list that the provider does not (dropped sprint, say)
  for (const key of ['sprintQualifying', 'sprint']) {
    if (schedule[key] && !sessions.some((s) => SESSION_KEYS[s.session_name] === key)) out.push({ key, ours: iso(schedule[key]), theirs: null, minutes: null });
  }
  return out;
}

/**
 * The whole verdict. `state` is what the collector read; every finding has a level (`fail` means
 * the portal is or will be wrong, `warn` means look, `ok` is a line for the record).
 */
function evaluate(state, now = new Date()) {
  const findings = [];
  const add = (level, check, text) => findings.push({ level, check, text });
  const t = now.getTime();

  // 1. the worker is alive
  // F-193: in the off-season (nothing upcoming, the last round scored) the owner may park the worker
  // with `systemctl disable --now pitwall-worker`: it has nothing to publish and its daily "published
  // data is stale" mail is noise. A disabled unit is OK then; once a round is on the calendar again it
  // is the FAIL that says to start it. An enabled unit that stopped ticking is still a hang.
  const cur = currentRound(state.races);
  const last = state.races.filter((r) => r.status === 'completed').sort((a, b) => Number(b.round) - Number(a.round))[0];
  const parked = state.workerUnit === 'disabled';
  // F-158: a season is switched months before its opener. Until the next round's first session is
  // inside PRESEASON_WINDOW_MS, a parked worker and a portal still on last season are a WARN (the
  // twice-weekly report); inside it they are the FAIL that mails.
  const curStart = cur ? firstSessionMs(cur) : null;
  const far = curStart !== null && curStart - t > PRESEASON_WINDOW_MS;
  const before = curStart !== null ? iso(curStart - PRESEASON_WINDOW_MS) : null;
  const restart = `sudo systemctl enable --now ${state.workerUnitName || 'pitwall-worker'}`;
  const beat = state.worker && state.worker.lastTickAt ? t - state.worker.lastTickAt : null;
  if (beat === null) add('fail', 'worker', 'no heartbeat document');
  else if (beat > 20 * 60 * 1000 && parked && !cur && last) add('ok', 'worker', `parked for the off-season (systemd unit disabled, last tick ${fmtAge(beat)} ago); start it when the next calendar is seeded: ${restart}`);
  else if (beat > 20 * 60 * 1000 && parked && far) add('warn', 'worker', `the worker is disabled (last tick ${fmtAge(beat)} ago) and round ${cur.round} ${cur.id} is on the calendar; a FAIL from ${before}: ${restart}`);
  else if (beat > 20 * 60 * 1000 && parked) add('fail', 'worker', `the worker is disabled (last tick ${fmtAge(beat)} ago) but ${cur ? `round ${cur.round} ${cur.id} is on the calendar` : 'the registry has no scored round'}: ${restart}`);
  else if (beat > 20 * 60 * 1000) add('fail', 'worker', `last tick ${fmtAge(beat)} ago (should be under 5 min); the worker is hung or stopped`);
  else add('ok', 'worker', `last tick ${fmtAge(beat)} ago, round ${state.worker.round}`);
  if (state.worker && state.worker.lastRun && state.worker.lastRun.ok === false) add('warn', 'worker', `last job ${state.worker.lastRun.jobId} failed: ${state.worker.lastRun.error}`);

  // F-162: the off-box alarm (Cloud Functions, every 15 min) is the only thing that speaks when
  // this box goes dark, and this check is the only thing that would notice it had stopped. A state
  // without the key (an older caller) adds nothing.
  if (state.offbox !== undefined) {
    const ran = state.offbox && typeof state.offbox.lastRunAt === 'number' ? t - state.offbox.lastRunAt : null;
    if (ran === null) add('warn', 'off-box alarm', 'it has never run (opsOffBoxAlarm not deployed?): if this box goes down nobody is told');
    else if (ran > OFFBOX_QUIET_MS) add('fail', 'off-box alarm', `last ran ${fmtAge(ran)} ago (should be under 15 min): if this box goes down nobody is told. Read the function's log: firebase functions:log --only opsOffBoxAlarm`);
    else add('ok', 'off-box alarm', `last ran ${fmtAge(ran)} ago`);
  }

  // 2. the published payload is for the current round and fresh
  // F-147: after the last round nothing is upcoming. That is the off-season, not a fault: the
  // portal keeps the final round and the worker has no new round to publish, so the payload is
  // allowed to age. Only an empty registry (or one with nothing scored) is still the FAIL.
  if (!cur && !last) add('fail', 'round', 'no upcoming race in the registry: the season is over or the registry is empty');
  else if (!cur) {
    const lastAt = ms(last.schedule && last.schedule.race);
    // ...but not for ever: the 2027 opener is in early March, and a calendar still unseeded 75 days
    // after the final round (late February) is a WARN in the twice-weekly report (no email).
    const stale = lastAt && t - lastAt > 75 * 24 * HOUR;
    add(stale ? 'warn' : 'ok', 'round', `off-season: the last round ${last.round} ${last.id} is scored${lastAt ? ` (${fmtAge(t - lastAt)} ago)` : ''}; next season is not in the registry yet${stale ? ' — seed the new calendar before the opener' : ''}`);
    const pub = state.newestPublic;
    const pubRound = pub ? (pub.round && typeof pub.round === 'object' ? pub.round.number : pub.round) : null;
    if (!pub) add('warn', 'payload', 'nothing published in pw_public');
    else if (Number(pubRound) !== Number(last.round)) add('warn', 'payload', `off-season portal shows round ${pubRound}, the last scored round is ${last.round} ${last.id}`);
    else add('ok', 'payload', `off-season: portal keeps round ${pubRound}, published ${fmtAge(t - ms(pub.asOf))} ago`);
  } else {
    add('ok', 'round', `current round ${cur.round} ${cur.id} (${cur.status})`);
    const pub = state.newestPublic;
    const pubSeason = state.publicSeason || (pub && pub.round && pub.round.season) || null;
    if (!pub) add(far ? 'warn' : 'fail', 'payload', `nothing published in pw_public${far ? `; a FAIL from ${before}` : ''}`);
    else if (state.season && pubSeason && String(pubSeason) !== String(state.season)) {
      // the newest payload is another season's: nothing is published for the round on the calendar
      const shown = pub.round && typeof pub.round === 'object' ? pub.round.number : pub.round;
      add(far ? 'warn' : 'fail', 'payload', `portal shows ${pubSeason} round ${shown}; nothing is published for ${state.season} round ${cur.round} ${cur.id}${far ? ` (a FAIL from ${before})` : ''}`);
    } else {
      const pubRound = pub.round && typeof pub.round === 'object' ? pub.round.number : pub.round;
      const pubName = pub.round && pub.round.name ? pub.round.name : '?';
      const age = t - ms(pub.asOf);
      // F-135: once a race is scored the calendar moves to the next round while the worker publishes
      // it at its daily job — the first 06:00Z after scoring (schedule.ts queues today's daily for the
      // current round; if 06:00Z has passed it runs on the next tick). Until two hours after that
      // 06:00Z a portal still on the previous completed round is a turnover WARN, not the hang it
      // looks like; later it is the FAIL. The previous round is the last completed race before this
      // one, so a cancelled round in between does not break the grace.
      const prev = state.races.filter((r) => r.status === 'completed' && Number(r.round) < Number(cur.round)).sort((a, b) => Number(b.round) - Number(a.round))[0];
      const prevRaceAt = prev ? ms(prev.schedule && prev.schedule.race) : null;
      const graceUntil = prevRaceAt ? nextDailyJobAfter(prevRaceAt + 3 * HOUR) + 2 * HOUR : null;
      const turningOver = Boolean(prev && graceUntil && t < graceUntil) && Number(pubRound) === Number(prev.round);
      if (turningOver) add('warn', 'payload', `portal still shows round ${pubRound} (${pubName}); the worker publishes round ${cur.round} ${cur.id} at its 06:00Z daily job (last race ${fmtAge(t - prevRaceAt)} ago; a FAIL from ${iso(graceUntil)})`);
      else if (Number(pubRound) !== Number(cur.round)) add('fail', 'payload', `portal shows round ${pubRound} (${pubName}), the calendar is on round ${cur.round} ${cur.id}`);
      else if (age > 30 * HOUR) add('fail', 'payload', `round ${pubRound} payload is ${fmtAge(age)} old (over 30 h)`);
      else add('ok', 'payload', `round ${pubRound} ${pub.round && pub.round.name ? pub.round.name : ''} published ${fmtAge(age)} ago`);
    }
    if (state.worker && state.worker.round !== undefined && state.worker.round !== null && Number(state.worker.round) !== Number(cur.round)) add('warn', 'worker', `worker heartbeat says round ${state.worker.round}, calendar says ${cur.round}`);
    const proj = state.projectionRounds || [];
    if (!proj.includes(Number(cur.round))) add('warn', 'projections', `no pw_projections for round ${cur.round} yet (app Pit Wall block and picker PROJ column)`);
  }

  // 3. a race whose sessions have passed but is still 'upcoming' / 'in_progress' (scoring did not run)
  //    F-135: the ingestion parks a race in pendingResults when the provider's grid has a car it cannot
  //    map (or when auto-approval is off), and the scheduler then skips it in silence — Mexico 2026
  //    sat unscored overnight that way. A held race is a FAIL with the reason; a race three hours
  //    past with nothing fetched is a WARN before the twelve-hour FAIL.
  const held = state.held || [];
  for (const h of held) {
    const age = h.fetchedAt ? fmtAge(t - ms(h.fetchedAt)) : 'unknown time';
    const reg = state.races.find((r) => r.id === h.raceId);
    if (!reg) { add('warn', 'scoring', `pendingResults/${h.raceId} (round ${h.round}) is held but the race is not in this season's registry: stale document, not an unscored race`); continue; }
    const where = `registry status '${reg.status}'`;
    // F-152: the checker re-fetches a held race every 30 min for 14 days after it, unless it is completed
    const regAt = ms(reg.schedule && reg.schedule.race);
    const retrying = reg.status !== 'completed' && (!regAt || t - regAt <= 14 * 24 * HOUR);
    if (h.blockedReason && retrying) add('fail', 'scoring', `${h.raceId} (round ${h.round}, ${where}) results fetched ${age} ago are held: "${h.blockedReason}". The checker fetches it again every 30 min (F-152) and it scores once every car resolves; if the entry list cannot name the driver, add the driver mapping and deploy the result checkers`);
    else if (h.blockedReason) add('fail', 'scoring', `${h.raceId} (round ${h.round}, ${where}) results fetched ${age} ago are held: "${h.blockedReason}". Past the 14-day retry: add the driver mapping, deploy the result checkers, then run the requeueBlockedResults op`);
    else add('warn', 'scoring', `${h.raceId} (round ${h.round}, ${where}) results fetched ${age} ago await admin approval`);
  }
  // F-152: a race that scored with a car the table does not know (resolved by name): fine for the
  //    score, but the table should learn the number before the next race. A week, then it drops off.
  for (const r of state.resolved || []) {
    if (!r.fetchedAt || t - ms(r.fetchedAt) > 7 * 24 * HOUR) continue;
    add('warn', 'scoring', `${r.raceId} (round ${r.round}) scored with ${r.lines.length} car(s) resolved by name: ${r.lines.join(' | ')}`);
  }
  const heldIds = new Set(held.map((h) => h.raceId));
  for (const r of state.races) {
    const raceAt = ms(r.schedule && r.schedule.race);
    if (!raceAt || !live(r)) continue;
    if (heldIds.has(r.id)) continue; // the held line above already says it all
    if (raceAt < t - 12 * HOUR) add('fail', 'scoring', `${r.id} (round ${r.round}) raced ${fmtAge(t - raceAt)} ago and is still '${r.status}'`);
    else if (raceAt < t - 3 * HOUR && !heldIds.has(r.id)) add('warn', 'scoring', `${r.id} (round ${r.round}) raced ${fmtAge(t - raceAt)} ago, nothing fetched yet (the checker runs every 10 min from session end)`);
  }

  // F-168: a scored race whose official classification changed afterwards (Las Vegas 2026: a
  //    time penalty swapped 14th and 15th after scoring). From F-168 the ingestion re-applies a
  //    change for 72 h and the teams are re-graded; a difference still there after that needs the
  //    correctRaceResults op.
  for (const d of state.resultDrift || []) {
    if (d.unchecked) { add(d.uncheckedLevel === 'warn' ? 'warn' : 'ok', 'scoring', `${d.raceId} (round ${d.round}) not compared with the provider: ${d.unchecked}`); continue; }
    if (!d.diffs || !d.diffs.length) continue;
    const ack = acknowledgedDrift(d.raceId, d.diffs);
    if (ack) { add('ok', 'scoring', `${d.raceId} (round ${d.round}) differs from the provider as already acknowledged: ${ack}`); continue; }
    const age = t - ms(d.raceAt);
    const what = d.diffs.slice(0, 6).join(', ') + (d.diffs.length > 6 ? ` and ${d.diffs.length - 6} more` : '');
    if (age < 72 * HOUR) add('warn', 'scoring', `${d.raceId} (round ${d.round}) official classification differs from what was scored: ${what}. The correction pass re-applies it within 72 h of the race`);
    else if (d.latest !== false) add('fail', 'scoring', `${d.raceId} (round ${d.round}) official classification differs from what was scored: ${what}. Past the 72 h correction window: run the uc-script op with script=correctRaceResults.js`);
    else add('fail', 'scoring', `${d.raceId} (round ${d.round}) official classification differs from what was scored: ${what}. A later race has scored, so correctRaceResults.js cannot fix it: it needs the past-race correction (F-173), or an entry in ACKNOWLEDGED_DRIFT (scripts/ops/pitwall-check-lib.js) with the owner's decision`);
  }

  // 4. the calendar against the provider: cancelled, added, moved
  for (const r of state.races) if (r.status === 'cancelled') add('ok', 'calendar', `${r.id} (round ${r.round}) is cancelled in the registry`);
  const upcoming = state.races.filter(live);
  const firstAt = upcoming.length ? Math.min(...upcoming.map((r) => ms(r.schedule && r.schedule.race) ?? Infinity)) : Infinity;
  // meetings from the first upcoming race onward (a day's slack); earlier ones are scored rounds
  const futureMeetings = (state.meetings || []).filter((m) => (ms(m.raceStart) ?? ms(m.date_start) ?? 0) >= firstAt - 24 * HOUR);
  const { pairs, unmatchedRaces, unmatchedMeetings } = pairRounds(upcoming, futureMeetings);
  for (const r of unmatchedRaces) add('fail', 'calendar', `${r.id} (round ${r.round}, race ${iso(r.schedule && r.schedule.race)}) has no provider meeting within three days: cancelled or moved?`);
  for (const m of unmatchedMeetings) add('warn', 'calendar', `provider lists ${m.meeting_name} (${m.date_start}) with no race in the registry: added round?`);
  for (const { race, meeting } of pairs) {
    const drift = sessionDrift(race, meeting.sessions || []);
    if (drift.length === 0) add('ok', 'calendar', `${race.id} matches ${meeting.meeting_name} session for session`);
    for (const d of drift) {
      if (d.minutes === null) add('warn', 'calendar', `${race.id} ${d.key}: registry ${d.ours ?? 'missing'}, provider ${d.theirs ?? 'missing'}`);
      else add(Math.abs(d.minutes) >= 60 ? 'fail' : 'warn', 'calendar', `${race.id} ${d.key} moved ${d.minutes > 0 ? '+' : ''}${d.minutes} min: registry ${d.ours}, provider ${d.theirs}`);
    }
  }

  // 5. the open queue (F-133): a live worker that claims nothing looks healthy on every check above.
  //    A job still queued an hour past its time, or whose lease ran out, or that gave up, is the tell.
  //    A failed job below the attempt limit is re-queued with a backoff of minutes, so one still waiting an hour later is the same symptom.
  const MAX_ATTEMPTS = 5; // workers/pitwall/src/jobs/lease.ts (the check cannot import the worker's dist)
  for (const j of state.jobs || []) {
    const late = t - j.notBefore;
    const waiting = j.status === 'queued' || (j.status === 'failed' && j.attempts < MAX_ATTEMPTS);
    if (waiting && late > HOUR) add('fail', 'queue', `${j.id} has been due for ${fmtAge(late)} and was never claimed: the worker is not picking up jobs`);
    else if (j.status === 'leased' && j.leaseUntil && j.leaseUntil < t - HOUR) add('fail', 'queue', `${j.id} lease expired ${fmtAge(t - j.leaseUntil)} ago and nobody re-claimed it (attempt ${j.attempts} of ${MAX_ATTEMPTS}${j.attempts >= MAX_ATTEMPTS ? ', so nobody can' : ''})`);
    else if (j.status === 'failed' && j.attempts >= MAX_ATTEMPTS && late < 7 * 24 * HOUR) add('warn', 'queue', `${j.id} gave up after ${j.attempts} attempts${j.lastError ? `: ${j.lastError}` : ''}`);
  }

  // 6. alerts the worker raised this week
  for (const a of state.alerts || []) add('warn', 'alerts', `${iso(a.at)} ${a.subject}`);

  const worst = findings.some((f) => f.level === 'fail') ? 'fail' : findings.some((f) => f.level === 'warn') ? 'warn' : 'ok';
  return { worst, findings, round: cur ? cur.round : null };
}

/** The first 06:00Z at or after `fromMs`: when the worker's daily job for a new round runs (schedule.ts). */
function nextDailyJobAfter(fromMs) {
  const d = new Date(fromMs);
  const todaySix = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 6, 0, 0);
  return todaySix >= fromMs ? todaySix : todaySix + 24 * HOUR;
}

function fmtAge(msAge) {
  if (msAge < 90 * 1000) return `${Math.round(msAge / 1000)} s`;
  if (msAge < 90 * 60 * 1000) return `${Math.round(msAge / 60000)} min`;
  if (msAge < 48 * HOUR) return `${(msAge / HOUR).toFixed(1)} h`;
  return `${(msAge / (24 * HOUR)).toFixed(1)} d`;
}

/** Control characters (newlines included) become spaces; runs of whitespace collapse. */
function oneLine(text) {
  return String(text ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/ {2,}/g, ' ').trim();
}

function render(result, now = new Date()) {
  const mark = { ok: '✓', warn: '!', fail: '✗' };
  const lines = [`# Pit Wall check · ${now.toISOString()} · ${result.worst.toUpperCase()}`, ''];
  // F-140: finding text carries provider and Firestore strings (a held result's blockedReason, a
  // worker error); one finding is one line, so a newline in them cannot forge a ✗ line or a
  // `## ` section that the alert step reads.
  for (const f of result.findings) lines.push(`- ${mark[f.level]} **${f.check}** ${oneLine(f.text)}`);
  return lines.join('\n') + '\n';
}

/**
 * Differences already looked at and decided (2026-11-24, when the check first compared every race
 * of the season). Each entry lists the EXACT differences seen then: a race stays quiet only while
 * its differences are exactly these, so any further change to it fails again.
 */
const ACKNOWLEDGED_DRIFT = {
  australia_2026: { why: 'scored before DNS/NC handling existed (2026-06-13/06-30); scored under the rules then, not corrected', diffs: ['stroll scored P17, now nc', 'piastri scored dnf, now dns', 'hulkenberg scored dnf, now dns'] },
  china_2026: { why: 'scored before DNS handling existed; not corrected', diffs: ['piastri scored dnf, now dns', 'norris scored dnf, now dns', 'bortoleto scored dnf, now dns', 'albon scored dnf, now dns'] },
  canada_2026: { why: 'scored before DNS handling existed; not corrected', diffs: ['lindblad scored dnf, now dns'] },
  monaco_2026: { why: 'post-race penalty (Pérez); no raceSnapshots for this race, so it cannot be corrected', diffs: ['alonso scored P11, now P10', 'bortoleto scored P12, now P11', 'russell scored P13, now P12', 'hulkenberg scored P14, now P13', 'colapinto scored P15, now P14', 'perez scored P10, now P15'] },
  britain_2026: { why: 'post-race penalty (Sainz); no raceSnapshots for this race, so it cannot be corrected', diffs: ['bearman scored P13, now P12', 'ocon scored P14, now P13', 'perez scored P15, now P14', 'antonelli scored P16, now P15', 'bottas scored P17, now P16', 'sainz scored P12, now P17'] },
};

/** F-158: how long before a round's first session a parked worker or an unpublished round becomes a FAIL. */
const PRESEASON_WINDOW_MS = 21 * 24 * HOUR;
// F-162: four missed runs of a function scheduled every 15 minutes
const OFFBOX_QUIET_MS = HOUR;

/** The first dated session of a race, in ms; null when the schedule has none. */
function firstSessionMs(race) {
  const times = Object.values((race && race.schedule) || {}).map(ms).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return times.length ? Math.min(...times) : null;
}

/**
 * F-158: the season the check looks at — `config/app.currentSeason`, else read off the calendar by
 * the server's own rule (functions/src/season/current.ts): the season of the most recent race, not
 * cancelled, whose start has passed, else of the earliest one to come. Null with no dated race.
 */
function seasonFrom(config, races, now = Date.now()) {
  const year = (v) => { const s = typeof v === 'number' && Number.isInteger(v) ? String(v) : v; return typeof s === 'string' && /^\d{4}$/.test(s) ? s : null; };
  const pinned = year(config && config.currentSeason);
  if (pinned) return pinned;
  const dated = (races || []).map((r) => ({ season: year(r.seasonId), status: r.status, at: ms(r.raceAt) })).filter((r) => r.season && r.status !== 'cancelled' && typeof r.at === 'number' && Number.isFinite(r.at));
  const started = dated.filter((r) => r.at <= now).sort((a, b) => b.at - a.at);
  if (started.length) return started[0].season;
  const coming = dated.sort((a, b) => a.at - b.at);
  return coming.length ? coming[0].season : null;
}

/** The reason a race's differences are acknowledged, or null when they are not exactly the acknowledged set. */
function acknowledgedDrift(raceId, diffs, table = ACKNOWLEDGED_DRIFT) {
  const a = Object.prototype.hasOwnProperty.call(table, raceId) ? table[raceId] : null;
  if (!a || !Array.isArray(diffs) || diffs.length !== a.diffs.length) return null;
  const want = [...a.diffs].sort();
  return [...diffs].sort().every((x, i) => x === want[i]) ? a.why : null;
}

/** Whether this run also compares every older race of the season: once a day (the 07 UTC run), or forced. */
function isDeepRun(now, env = {}) {
  return env.PW_CHECK_DEEP === '1' || now.getUTCHours() === 7;
}

/**
 * The car map to compare a race with: the race's own live-sweep map over the ingestion table, but the
 * table only for its own season (a car number means a different driver in another season).
 * `missing`/`warn` say why a race without any map cannot be compared.
 */
function carMapFor(liveMap, table, raceSeason) {
  const own = liveMap && typeof liveMap === 'object' ? liveMap : {};
  const tableFits = !!table && String(raceSeason) === table.season;
  const map = { ...(tableFits ? table.map : {}), ...own };
  if (Object.keys(map).length) return { map, missing: null, warn: false };
  if (!table) return { map, missing: 'no car map: no live-sweep map and functions/lib is not built here', warn: true };
  return { map, missing: `no car map: no live-sweep map and the car table is for ${table.season}`, warn: false };
}

/**
 * F-168, pure: where the provider's race classification (/session_result rows) differs from the
 * stored raceResults. Statuses are derived exactly as the ingestion does (openf1Client
 * convertToRaceResults): dsq, then dns, then dnf, then "no position" = nc, else finished at the
 * position. `numberToId` maps car numbers as the race was scored.
 */
function resultDiffs(stored, provider, numberToId) {
  const byId = new Map((stored || []).map((r) => [r.driverId, r]));
  const diffs = [];
  for (const p of provider || []) {
    const num = Number(p.driver_number); // provider text: only ever a number in the report
    const id = numberToId[num];
    if (!id) { diffs.push(`car ${Number.isFinite(num) ? num : '?'} unknown`); continue; }
    const pos = Number(p.position);
    const want = p.dsq === true ? 'dsq' : p.dns === true ? 'dns' : p.dnf === true ? 'dnf' : !(pos > 0) ? 'nc' : `P${pos}`;
    const r = byId.get(id);
    const have = !r ? 'missing' : r.status === 'finished' ? `P${r.position}` : r.status;
    if (have !== want) diffs.push(`${id} scored ${have}, now ${want}`);
  }
  return diffs;
}

module.exports = { OFFBOX_QUIET_MS, PRESEASON_WINDOW_MS, firstSessionMs, seasonFrom, SESSION_KEYS, currentRound, pairRounds, sessionDrift, resultDiffs, acknowledgedDrift, ACKNOWLEDGED_DRIFT, isDeepRun, carMapFor, evaluate, render, fmtAge, oneLine };
