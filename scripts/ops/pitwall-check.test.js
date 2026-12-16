// node --test scripts/ops/*.test.js — the Pit Wall check's rules (F-132): a hung worker, a stale
// or wrong-round payload, an unscored race, and a calendar that moved, vanished or grew.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, pairRounds, sessionDrift, currentRound, resultDiffs } = require('./pitwall-check-lib');

const NOW = new Date('2026-10-29T12:00:00Z');
const min = (n) => n * 60 * 1000;
const race = (id, round, status, raceAt, extra = {}) => ({ id, round, status, schedule: { qualifying: new Date(new Date(raceAt).getTime() - 23 * 3600 * 1000).toISOString(), race: raceAt, ...extra.schedule } });
const meeting = (key, name, raceAt, sessions = []) => ({ meeting_key: key, meeting_name: name, date_start: new Date(new Date(raceAt).getTime() - 2 * 24 * 3600 * 1000).toISOString(), raceStart: raceAt, sessions: [{ session_name: 'Race', date_start: raceAt }, ...sessions] });

const healthy = () => ({
  worker: { lastTickAt: NOW.getTime() - min(3), round: 21, lastRun: { jobId: 'x', ok: true } },
  races: [race('usa_2026', 20, 'completed', '2026-10-25T20:00:00.000Z'), race('mexico_2026', 21, 'upcoming', '2026-11-01T20:00:00.000Z'), race('brazil_2026', 22, 'upcoming', '2026-11-08T17:00:00.000Z')],
  newestPublic: { round: { number: 21, name: 'Mexico City' }, asOf: new Date(NOW.getTime() - 6 * 3600 * 1000).toISOString() },
  projectionRounds: [20, 21],
  alerts: [],
  meetings: [meeting(1297, 'United States Grand Prix', '2026-10-25T20:00:00+00:00'), meeting(1298, 'Mexico City Grand Prix', '2026-11-01T20:00:00+00:00'), meeting(1299, 'São Paulo Grand Prix', '2026-11-08T17:00:00+00:00')],
});

const levels = (r, check) => r.findings.filter((f) => f.check === check).map((f) => f.level);

test('a healthy state is OK on every check', () => {
  const r = evaluate(healthy(), NOW);
  assert.equal(r.worst, 'ok');
  assert.equal(r.round, 21);
  assert.ok(!r.findings.some((f) => f.level !== 'ok'), JSON.stringify(r.findings));
});

test('the 2026-10-11 hang: old heartbeat, payload two rounds behind, no projections for the round', () => {
  const s = healthy();
  s.worker = { lastTickAt: NOW.getTime() - 18 * 24 * 3600 * 1000, round: 19, lastRun: null };
  s.newestPublic = { round: { number: 19, name: 'Singapore' }, asOf: '2026-10-06T06:01:41.285Z' };
  s.projectionRounds = [19];
  const r = evaluate(s, NOW);
  assert.equal(r.worst, 'fail');
  assert.deepEqual(levels(r, 'worker'), ['fail', 'warn']);
  assert.match(r.findings.find((f) => f.check === 'payload').text, /round 19 \(Singapore\), the calendar is on round 21 mexico_2026/);
  assert.deepEqual(levels(r, 'projections'), ['warn']);
});

test('a payload for the right round but older than 30 h fails', () => {
  const s = healthy();
  s.newestPublic.asOf = new Date(NOW.getTime() - 31 * 3600 * 1000).toISOString();
  assert.deepEqual(levels(evaluate(s, NOW), 'payload'), ['fail']);
});

test('a race that happened and is still upcoming is a scoring failure', () => {
  const s = healthy();
  s.races[0].status = 'upcoming';
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'scoring'), ['fail']);
  // and the current round is then the unscored one, so the payload is called out too
  assert.equal(r.round, 20);
});

test('a moved session is a warn under an hour and a fail at an hour or more', () => {
  const s = healthy();
  s.meetings[1].sessions.push({ session_name: 'Qualifying', date_start: '2026-10-31T21:30:00+00:00' });
  s.races[1].schedule.qualifying = '2026-10-31T21:00:00.000Z';
  let r = evaluate(s, NOW);
  assert.ok(r.findings.some((f) => f.check === 'calendar' && f.level === 'warn' && /qualifying moved \+30 min/.test(f.text)));
  s.meetings[1].sessions[1].date_start = '2026-10-31T23:00:00+00:00';
  r = evaluate(s, NOW);
  assert.ok(r.findings.some((f) => f.check === 'calendar' && f.level === 'fail' && /qualifying moved \+120 min/.test(f.text)));
});

test('a cancelled round has no meeting (fail); an added meeting has no race (warn)', () => {
  const s = healthy();
  s.meetings = [s.meetings[0], s.meetings[1], meeting(1399, 'Somewhere Meeting', '2026-11-15T15:00:00+00:00')];
  const r = evaluate(s, NOW);
  assert.ok(r.findings.some((f) => f.check === 'calendar' && f.level === 'fail' && /brazil_2026 .*no provider meeting/.test(f.text)));
  assert.ok(r.findings.some((f) => f.check === 'calendar' && f.level === 'warn' && /Somewhere Meeting .*added round/.test(f.text)));
});

test('a cancelled round is settled: no scoring failure, no calendar pairing, past meetings ignored', () => {
  const s = healthy();
  s.races.unshift(race('saudi_2026', 5, 'cancelled', '2026-04-19T17:00:00.000Z'));
  s.meetings.unshift(meeting(1250, 'Miami Grand Prix', '2026-05-03T20:00:00+00:00'));
  const r = evaluate(s, NOW);
  assert.equal(r.worst, 'ok', JSON.stringify(r.findings.filter((f) => f.level !== 'ok')));
  assert.ok(r.findings.some((f) => f.check === 'calendar' && /saudi_2026 .*cancelled/.test(f.text)));
});

test('pairRounds matches by race date, not by name, and never reuses a meeting', () => {
  const races = [race('a', 1, 'upcoming', '2026-11-01T20:00:00Z'), race('b', 2, 'upcoming', '2026-11-08T17:00:00Z')];
  const meetings = [meeting(2, 'B', '2026-11-08T17:00:00Z'), meeting(1, 'A', '2026-11-01T20:30:00Z')];
  const { pairs, unmatchedRaces, unmatchedMeetings } = pairRounds(races, meetings);
  assert.deepEqual(pairs.map((p) => [p.race.id, p.meeting.meeting_key]), [['a', 1], ['b', 2]]);
  assert.equal(unmatchedRaces.length + unmatchedMeetings.length, 0);
});

test('sessionDrift reports a sprint we list that the provider dropped, and ignores sessions it does not know', () => {
  const r = race('x', 1, 'upcoming', '2026-11-01T20:00:00Z', { schedule: { sprint: '2026-10-31T18:00:00Z' } });
  const d = sessionDrift(r, [{ session_name: 'Race', date_start: '2026-11-01T20:00:00+00:00' }, { session_name: 'Day 1', date_start: '2026-10-30T10:00:00+00:00' }]);
  assert.deepEqual(d.map((x) => [x.key, x.theirs]), [['sprint', null]]);
});

test('currentRound prefers an in-progress race over an earlier upcoming one', () => {
  assert.equal(currentRound([race('u', 3, 'upcoming', '2026-11-08T17:00:00Z'), race('p', 4, 'in_progress', '2026-11-15T17:00:00Z')]).id, 'p');
  assert.equal(currentRound([race('d', 3, 'completed', '2026-11-08T17:00:00Z')]), null);
});

test('F-133: a due job still queued an hour later fails the queue check; a fresh one does not', () => {
  const s = healthy();
  s.jobs = [
    { id: 'projections__2026__21__daily-20261029', status: 'queued', notBefore: NOW.getTime() - min(93), attempts: 0 },
    { id: 'briefing__2026__21__daily-20261029', status: 'queued', notBefore: NOW.getTime() - min(20), attempts: 0 },
    { id: 'projections__2026__21__race', status: 'queued', notBefore: NOW.getTime() + min(600), attempts: 0 },
  ];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'queue'), ['fail']);
  assert.match(r.findings.find((f) => f.check === 'queue').text, /projections__2026__21__daily-20261029 has been due for 1\.6 h and was never claimed/);
});

test('F-133: an expired lease nobody re-claimed fails; a job that gave up warns; the healthy fixture has no queue line', () => {
  const s = healthy();
  s.jobs = [
    { id: 'projections__2026__21__fp1', status: 'leased', notBefore: NOW.getTime() - min(200), attempts: 1, leaseUntil: NOW.getTime() - min(90) },
    { id: 'briefing__2026__20__daily-20261025', status: 'failed', notBefore: NOW.getTime() - min(5000), attempts: 5, lastError: 'no outlook written' },
    { id: 'briefing__2026__18__daily-20260929', status: 'failed', notBefore: NOW.getTime() - 30 * 24 * 3600 * 1000, attempts: 5, lastError: 'old news' }, // a month old: not worth a line every week
    { id: 'briefing__2026__21__daily-20261029', status: 'failed', notBefore: NOW.getTime() + min(2), attempts: 1, lastError: 'rate limit' }, // backing off, retry in two minutes: fine
    { id: 'projections__2026__21__fp2', status: 'failed', notBefore: NOW.getTime() - min(100), attempts: 2, lastError: 'source down' }, // backoff over an hour ago and nobody re-claimed it
  ];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'queue'), ['fail', 'warn', 'fail']);
  assert.match(r.findings[r.findings.findIndex((f) => f.check === 'queue') + 1].text, /gave up after 5 attempts: no outlook written/);
  assert.deepEqual(levels(evaluate(healthy(), NOW), 'queue'), []);
});

test('F-135: a race held by the ingestion fails with the reason; one awaiting admin approval warns', () => {
  const s = healthy();
  s.races[1].status = 'in_progress';
  s.races[1].schedule.race = new Date(NOW.getTime() - 5 * 3600 * 1000).toISOString();
  s.held = [{ raceId: 'mexico_2026', round: 21, fetchedAt: new Date(NOW.getTime() - 3 * 3600 * 1000).toISOString(), blockedReason: 'Unmapped driver number(s) — grid is incomplete: Unknown driver number: 50' }];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'scoring'), ['fail']);
  assert.match(r.findings.find((f) => f.check === 'scoring').text, /mexico_2026 \(round 21, registry status 'in_progress'\) results fetched .+ ago are held: "Unmapped driver number.*"\. The checker fetches it again every 30 min/);
  s.held[0].blockedReason = null;
  assert.deepEqual(levels(evaluate(s, NOW), 'scoring'), ['warn']);
});

test('F-152: past the 14-day retry, a held race fails with the re-queue op', () => {
  const s = healthy();
  s.races[1].status = 'in_progress';
  s.races[1].schedule.race = new Date(NOW.getTime() - 15 * 24 * 3600 * 1000).toISOString();
  s.held = [{ raceId: 'mexico_2026', round: 21, fetchedAt: new Date(NOW.getTime() - 3600 * 1000).toISOString(), blockedReason: 'Unmapped driver number(s)' }];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'scoring'), ['fail']);
  assert.match(r.findings.find((f) => f.check === 'scoring').text, /Past the 14-day retry: .*requeueBlockedResults/);
});

test('F-152: a race scored with a car resolved by name warns for a week, then drops off', () => {
  const s = healthy();
  const line = 'Resolved by name: car 97 is not in the driver table; credited to camara, drivers/camara by code and surname. Add it to DRIVER_NUMBER_TO_ID';
  s.resolved = [{ raceId: 'brazil_2026', round: 22, fetchedAt: new Date(NOW.getTime() - 2 * 3600 * 1000).toISOString(), lines: [line] }];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'scoring'), ['warn']);
  assert.match(r.findings.find((f) => f.check === 'scoring').text, /brazil_2026 \(round 22\) scored with 1 car\(s\) resolved by name: Resolved by name: car 97/);
  s.resolved[0].fetchedAt = new Date(NOW.getTime() - 8 * 24 * 3600 * 1000).toISOString();
  assert.deepEqual(levels(evaluate(s, NOW), 'scoring'), []);
});

test('F-135: a race three hours past with nothing fetched warns, twelve hours past fails, and a fresh race is quiet', () => {
  const s = healthy();
  s.races[1].status = 'in_progress';
  s.races[1].schedule.race = new Date(NOW.getTime() - 4 * 3600 * 1000).toISOString();
  assert.deepEqual(levels(evaluate(s, NOW), 'scoring'), ['warn']);
  s.races[1].schedule.race = new Date(NOW.getTime() - 13 * 3600 * 1000).toISOString();
  assert.deepEqual(levels(evaluate(s, NOW), 'scoring'), ['fail']);
  s.races[1].schedule.race = new Date(NOW.getTime() - 2 * 3600 * 1000).toISOString();
  assert.deepEqual(levels(evaluate(s, NOW), 'scoring'), []);
  assert.deepEqual(levels(evaluate(healthy(), NOW), 'scoring'), []);
});

test('F-135: the day after a race is scored, a portal one round behind is a turnover WARN, not a FAIL; later it fails', () => {
  const s = healthy();
  s.races[1].status = 'completed';
  s.races[1].schedule.race = new Date(NOW.getTime() - 6 * 3600 * 1000).toISOString();
  // calendar is now on brazil_2026 (22); the portal still shows Mexico (21)
  const r = evaluate(s, NOW);
  assert.equal(r.round, 22);
  assert.deepEqual(levels(r, 'payload'), ['warn']);
  assert.match(r.findings.find((f) => f.check === 'payload').text, /portal still shows round 21 \(Mexico City\); the worker publishes round 22 brazil_2026 at its 06:00Z daily job .* a FAIL from 2026-10-30T08:00:00/);
  // a Sunday 20:00Z race scored by 23:00Z: the daily job is Monday 06:00Z, so Monday 07:03Z (the cron) is still inside the grace, 08:01Z is not
  s.races[1].schedule.race = '2026-10-25T20:00:00.000Z';
  assert.deepEqual(levels(evaluate(s, new Date('2026-10-26T07:03:00Z')), 'payload'), ['warn']);
  assert.deepEqual(levels(evaluate(s, new Date('2026-10-26T08:01:00Z')), 'payload'), ['fail']);
  // a cancelled round between the completed race and the current one does not break the grace
  s.races.push(race('phantom_2026', 20, 'cancelled', '2026-10-18T20:00:00.000Z'));
  s.races[0].round = 19; s.races[1].round = 21; s.races[2].round = 22;
  s.newestPublic.round = { number: 21, name: 'Mexico City' };
  assert.deepEqual(levels(evaluate(s, new Date('2026-10-26T07:03:00Z')), 'payload'), ['warn']);
});

test('F-135: a held result whose race is not in this season\'s registry is a stale-document WARN, and the held text carries the registry status', () => {
  const s = healthy();
  s.held = [{ raceId: 'abu_dhabi_2025', round: 24, fetchedAt: '2025-12-07T16:00:00.000Z', blockedReason: 'Unknown driver number: 99' }];
  const r = evaluate(s, NOW);
  assert.deepEqual(levels(r, 'scoring'), ['warn']);
  assert.match(r.findings.find((f) => f.check === 'scoring').text, /abu_dhabi_2025 .* not in this season's registry: stale document/);
  s.held = [{ raceId: 'usa_2026', round: 20, fetchedAt: new Date(NOW.getTime() - 3600 * 1000).toISOString(), blockedReason: 'Unknown driver number: 99' }];
  const r2 = evaluate(s, NOW);
  assert.deepEqual(levels(r2, 'scoring'), ['fail']);
  assert.match(r2.findings.find((f) => f.check === 'scoring').text, /usa_2026 \(round 20, registry status 'completed'\)/);
});

// F-147: after Abu Dhabi nothing is upcoming. Every hourly run used to FAIL ("no upcoming race")
// and, with the F-140 alert on, would have emailed the owner every hour until the 2027 calendar.
const offSeason = () => {
  const s = healthy();
  const DEC = new Date('2026-12-20T12:00:00Z');
  s.worker = { lastTickAt: DEC.getTime() - min(3), round: null, lastRun: { jobId: 'x', ok: true } };
  s.races = [race('las_vegas_2026', 23, 'completed', '2026-11-22T04:00:00.000Z'), race('abu_dhabi_2026', 24, 'completed', '2026-12-06T13:00:00.000Z')];
  s.newestPublic = { round: { number: 24, name: 'Abu Dhabi' }, asOf: '2026-12-07T06:01:00.000Z' };
  s.projectionRounds = [24];
  s.meetings = [];
  return { s, DEC };
};

test('off-season: the last round scored and the portal on it is OK, however old the payload', () => {
  const { s, DEC } = offSeason();
  const r = evaluate(s, DEC);
  assert.equal(r.worst, 'ok', JSON.stringify(r.findings));
  assert.match(r.findings.find((f) => f.check === 'round').text, /off-season: the last round 24 abu_dhabi_2026 is scored/);
});

test('off-season: a hung worker still FAILs, a portal on an older round WARNs', () => {
  const { s, DEC } = offSeason();
  s.worker.lastTickAt = DEC.getTime() - 3 * 3600 * 1000;
  s.newestPublic = { round: { number: 23, name: 'Las Vegas' }, asOf: '2026-11-23T06:01:00.000Z' };
  const r = evaluate(s, DEC);
  assert.equal(r.worst, 'fail');
  assert.deepEqual(levels(r, 'worker'), ['fail']);
  assert.deepEqual(levels(r, 'payload'), ['warn']);
});

// F-193: the owner parks the worker for the off-season with `systemctl disable --now`.
test('off-season: a parked (disabled) worker is OK, an enabled one that stopped is still the FAIL', () => {
  const { s, DEC } = offSeason();
  s.worker.lastTickAt = DEC.getTime() - 5 * 24 * 3600 * 1000;
  s.workerUnit = 'disabled';
  const r = evaluate(s, DEC);
  assert.equal(r.worst, 'ok', JSON.stringify(r.findings));
  assert.match(r.findings.find((f) => f.check === 'worker').text, /parked for the off-season .* enable --now pitwall-worker/);
  s.workerUnit = 'enabled';
  assert.deepEqual(levels(evaluate(s, DEC), 'worker'), ['fail']);
  s.workerUnit = null; // no systemctl, unit not found: treated as running
  assert.deepEqual(levels(evaluate(s, DEC), 'worker'), ['fail']);
});

test('a parked worker FAILs once a round is on the calendar again', () => {
  const { s, DEC } = offSeason();
  s.worker.lastTickAt = DEC.getTime() - 60 * 24 * 3600 * 1000;
  s.workerUnit = 'disabled';
  // F-158: inside three weeks of the round it is the FAIL; months before, a WARN that names the day
  s.races.push(race('australia_2027', 1, 'upcoming', new Date(DEC.getTime() + 10 * 24 * 3600 * 1000).toISOString()));
  const r = evaluate(s, DEC);
  assert.equal(r.worst, 'fail');
  assert.match(r.findings.find((f) => f.check === 'worker').text, /disabled .* round 1 australia_2027 is on the calendar: sudo systemctl enable --now pitwall-worker/);
  s.races[s.races.length - 1] = race('australia_2027', 1, 'upcoming', '2027-03-14T04:00:00.000Z');
  const early = evaluate(s, DEC).findings.find((f) => f.check === 'worker');
  assert.equal(early.level, 'warn');
  assert.match(early.text, /a FAIL from 2027-02-\d\dT.*sudo systemctl enable --now pitwall-worker/);
});

test('a parked worker FAILs when the registry has no scored round', () => {
  const { s, DEC } = offSeason();
  s.worker.lastTickAt = DEC.getTime() - 5 * 24 * 3600 * 1000;
  s.workerUnit = 'disabled';
  s.races = [];
  const r = evaluate(s, DEC);
  assert.deepEqual(levels(r, 'worker'), ['fail']);
  assert.match(r.findings.find((f) => f.check === 'worker').text, /disabled .* the registry has no scored round/);
});

test('a parked worker that is still ticking is just OK', () => {
  const { s, DEC } = offSeason();
  s.workerUnit = 'disabled';
  assert.deepEqual(levels(evaluate(s, DEC), 'worker'), ['ok']);
});

test('off-season does not hide an unscored final round or an empty registry', () => {
  const { s, DEC } = offSeason();
  s.races[1].status = 'upcoming'; // Abu Dhabi raced two weeks ago and was never scored
  assert.equal(evaluate(s, DEC).worst, 'fail');
  s.races = [];
  const r = evaluate(s, DEC);
  assert.equal(r.worst, 'fail');
  assert.match(r.findings.find((f) => f.check === 'round').text, /no upcoming race/);
});

test('off-season: a calendar still unseeded 75 days after the final round WARNs, never FAILs', () => {
  const { s } = offSeason();
  const LATE = new Date('2027-02-25T12:00:00Z');
  s.worker.lastTickAt = LATE.getTime() - min(3);
  const r = evaluate(s, LATE);
  assert.equal(r.worst, 'warn');
  assert.match(r.findings.find((f) => f.check === 'round').text, /seed the new calendar/);
});

test('F-168: the provider classification against what was scored (Las Vegas 2026)', () => {
  const stored = [
    { driverId: 'hadjar', position: 14, status: 'finished' },
    { driverId: 'lawson', position: 15, status: 'finished' },
    { driverId: 'perez', position: 0, status: 'dnf' },
    { driverId: 'bearman', position: 0, status: 'nc' },
  ];
  const map = { 6: 'hadjar', 30: 'lawson', 11: 'perez', 87: 'bearman' };
  const provider = [
    { driver_number: 30, position: 14 }, { driver_number: 6, position: 15 },
    { driver_number: 11, position: null, dnf: true },
    { driver_number: 87, position: null }, // not classified, no flag: nc, as the ingestion stores it
  ];
  assert.deepEqual(resultDiffs(stored, provider, map), ['lawson scored P15, now P14', 'hadjar scored P14, now P15']);
  assert.deepEqual(resultDiffs(stored, [{ driver_number: 6, position: 14 }, { driver_number: 30, position: 15 }], map), []);
  assert.deepEqual(resultDiffs(stored, [{ driver_number: 99, position: 1 }], map), ['car 99 unknown']);
  // statuses as the ingestion derives them: an unclassified car stored as nc is not a difference
  assert.deepEqual(resultDiffs([{ driverId: 'bearman', position: 0, status: 'nc' }], [{ driver_number: 87, position: null }], map), []);
  assert.deepEqual(resultDiffs([{ driverId: 'perez', position: 0, status: 'dsq' }], [{ driver_number: 11, position: null, dnf: true, dsq: true }], map), []);
});

test('F-168: a classification change warns inside the 72 h correction window and fails after it', () => {
  const at = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toISOString();
  const drift = (h) => ({ ...healthy(), resultDrift: [{ raceId: 'usa_2026', round: 20, raceAt: at(h), diffs: ['hadjar scored P14, now P15'] }] });
  assert.deepEqual(levels(evaluate(drift(14), NOW), 'scoring'), ['warn']);
  const late = evaluate(drift(80), NOW);
  assert.deepEqual(levels(late, 'scoring'), ['fail']);
  assert.match(late.findings.find((f) => f.check === 'scoring').text, /correctRaceResults\.js/);
  assert.equal(evaluate({ ...healthy(), resultDrift: [{ raceId: 'usa_2026', round: 20, raceAt: at(80), diffs: [] }] }, NOW).worst, 'ok');
  assert.equal(evaluate({ ...healthy(), resultDrift: [{ raceId: 'usa_2026', round: 20, raceAt: at(80), unchecked: 'no live-sweep car map for this race' }] }, NOW).worst, 'ok');
});

test('acknowledged drift: quiet only while the differences are exactly the acknowledged set', () => {
  const { acknowledgedDrift, ACKNOWLEDGED_DRIFT } = require('./pitwall-check-lib');
  const mex = ACKNOWLEDGED_DRIFT.monaco_2026.diffs;
  const at = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toISOString();
  const old = (diffs) => ({ ...healthy(), resultDrift: [{ raceId: 'monaco_2026', round: 8, raceAt: at(24 * 30), diffs }] });
  assert.equal(evaluate(old([...mex].reverse()), NOW).worst, 'ok', 'same set, any order: acknowledged');
  assert.equal(evaluate(old([...mex, 'ocon scored P18, now P19']), NOW).worst, 'fail', 'a further change fails again');
  assert.equal(evaluate(old(mex.slice(1)), NOW).worst, 'fail', 'a different set fails');
  assert.equal(acknowledgedDrift('usa_2026', ['x']), null, 'an unlisted race is never acknowledged');
  assert.equal(acknowledgedDrift('toString', []), null, 'own keys only');
});

test('deep pass: the 07 UTC run, or forced', () => {
  const { isDeepRun } = require('./pitwall-check-lib');
  assert.equal(isDeepRun(new Date('2026-11-25T07:33:00Z'), {}), true);
  assert.equal(isDeepRun(new Date('2026-11-25T08:33:00Z'), {}), false);
  assert.equal(isDeepRun(new Date('2026-11-25T08:33:00Z'), { PW_CHECK_DEEP: '1' }), true);
});

test('car map: the race map wins, the table only for its own season, a missing build warns', () => {
  const { carMapFor } = require('./pitwall-check-lib');
  const table = { season: '2026', map: { 50: 'ocon', 51: 'camara', 1: 'norris' } };
  assert.deepEqual(carMapFor({ 50: 'hirakawa' }, table, '2026').map, { 50: 'hirakawa', 51: 'camara', 1: 'norris' });
  assert.deepEqual(carMapFor(null, table, 2026).map, table.map, 'numeric seasonId matches');
  const other = carMapFor(null, table, '2027');
  assert.deepEqual(other.map, {});
  assert.equal(other.warn, false);
  const unbuilt = carMapFor(null, null, '2026');
  assert.equal(unbuilt.warn, true);
  assert.match(unbuilt.missing, /functions\/lib is not built/);
});

test('an unchecked race is ok, or warn when the car table is missing', () => {
  const NOWd = NOW;
  const at = (h) => new Date(NOWd.getTime() - h * 3600 * 1000).toISOString();
  const st = (lvl) => ({ ...healthy(), resultDrift: [{ raceId: 'japan_2026', round: 3, raceAt: at(24 * 200), unchecked: 'x', uncheckedLevel: lvl }] });
  assert.deepEqual(levels(evaluate(st('ok'), NOW), 'scoring'), ['ok']);
  assert.deepEqual(levels(evaluate(st('warn'), NOW), 'scoring'), ['warn']);
});

test('an older race that drifts is not sent to correctRaceResults.js (it only fixes the latest race)', () => {
  const at = (h) => new Date(NOW.getTime() - h * 3600 * 1000).toISOString();
  const st = (latest) => ({ ...healthy(), resultDrift: [{ raceId: 'japan_2026', round: 3, raceAt: at(24 * 200), latest, diffs: ['norris scored P4, now P5'] }] });
  const old = evaluate(st(false), NOW).findings.find((f) => f.check === 'scoring');
  assert.equal(old.level, 'fail');
  assert.match(old.text, /past-race correction \(F-173\)/);
  assert.doesNotMatch(old.text, /run the uc-script op/);
  assert.match(evaluate(st(true), NOW).findings.find((f) => f.check === 'scoring').text, /script=correctRaceResults\.js/);
});

// ---- F-158: the check follows the server's season ----
test('season: the pinned value, else the calendar by the server rule, else null', () => {
  const { seasonFrom } = require('./pitwall-check-lib');
  const races = [
    { seasonId: '2026', status: 'completed', raceAt: '2026-12-06T13:00:00.000Z' },
    { seasonId: '2027', status: 'upcoming', raceAt: '2027-03-14T15:00:00.000Z' },
    { seasonId: '2027', status: 'cancelled', raceAt: '2026-12-10T15:00:00.000Z' },
  ];
  const now = Date.parse('2026-12-15T00:00:00Z');
  assert.equal(seasonFrom({ currentSeason: '2027' }, races, now), '2027');
  assert.equal(seasonFrom({ currentSeason: 2027 }, races, now), '2027');
  assert.equal(seasonFrom({}, races, now), '2026', 'absent: the last race that has started; a cancelled race does not count');
  assert.equal(seasonFrom(undefined, races, now), '2026');
  assert.equal(seasonFrom({ currentSeason: 'soon' }, races, now), '2026', 'junk is absent');
  assert.equal(seasonFrom({}, [races[1]], now), '2027', 'nothing started: the earliest to come');
  assert.equal(seasonFrom({}, [], now), null);
});

const preseason = (daysToFp1, over = {}) => {
  const fp1 = new Date(NOW.getTime() + daysToFp1 * 24 * 3600 * 1000);
  const raceAt = new Date(fp1.getTime() + 2 * 24 * 3600 * 1000);
  return {
    ...healthy(), season: '2027', publicSeason: '2026',
    worker: { lastTickAt: NOW.getTime() - 20 * 24 * 3600 * 1000, round: 25 }, workerUnit: 'disabled',
    races: [{ id: 'bahrain_2027', round: 1, status: 'upcoming', name: 'Bahrain', schedule: { fp1: fp1.toISOString(), race: raceAt.toISOString() } }],
    newestPublic: { round: { number: 25, name: 'Yas Marina' }, asOf: new Date(NOW.getTime() - 9 * 24 * 3600 * 1000).toISOString() },
    projectionRounds: [], meetings: [],
    ...over,
  };
};

test('a new season months before its opener: a parked worker and last season on the portal are a WARN', () => {
  const r = evaluate(preseason(60), NOW);
  assert.equal(levels(r, 'worker')[0], 'warn');
  assert.deepEqual(levels(r, 'payload'), ['warn']);
  assert.match(r.findings.find((f) => f.check === 'payload').text, /portal shows 2026 round 25; nothing is published for 2027 round 1 bahrain_2027 \(a FAIL from /);
  assert.match(r.findings.find((f) => f.check === 'worker').text, /sudo systemctl enable --now pitwall-worker/);
});

test('inside three weeks of the first session the same state FAILS', () => {
  const r = evaluate(preseason(20), NOW);
  assert.equal(levels(r, 'worker')[0], 'fail');
  assert.deepEqual(levels(r, 'payload'), ['fail']);
  assert.match(r.findings.find((f) => f.check === 'payload').text, /nothing is published for 2027 round 1 bahrain_2027$/);
  // nothing published at all is the same pair
  assert.deepEqual(levels(evaluate(preseason(20, { newestPublic: null, publicSeason: null }), NOW), 'payload'), ['fail']);
  assert.deepEqual(levels(evaluate(preseason(60, { newestPublic: null, publicSeason: null }), NOW), 'payload'), ['warn']);
});

test('the same round number of another season is not "published"', () => {
  // 2026 round 1 on the portal, 2027 round 1 on the calendar: the round numbers agree and the seasons do not
  const s = preseason(5, { worker: { lastTickAt: NOW.getTime() - 60 * 1000, round: 1 }, workerUnit: 'enabled', newestPublic: { round: { number: 1, name: 'Melbourne' }, asOf: new Date(NOW.getTime() - 3600 * 1000).toISOString() } });
  assert.deepEqual(levels(evaluate(s, NOW), 'payload'), ['fail']);
  // and the right season passes, read from the document id or from the payload itself
  assert.deepEqual(levels(evaluate({ ...s, publicSeason: '2027' }, NOW), 'payload'), ['ok']);
  assert.deepEqual(levels(evaluate({ ...s, publicSeason: null, newestPublic: { ...s.newestPublic, round: { season: '2027', number: 1, name: 'Sakhir' } } }, NOW), 'payload'), ['ok']);
});

test('no year is written into the Pit Wall season paths (F-158)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..', '..');
  const files = [
    'scripts/ops/pitwall-check.js', 'workers/pitwall/src/cli/serve.ts', 'workers/pitwall/src/cli/project.ts',
    'workers/pitwall/src/jobs/projections.ts', 'workers/pitwall/src/jobs/season.ts', 'workers/pitwall/src/jobs/schedule.ts', 'workers/pitwall/src/model/carry.ts',
    'web/pitwall/src/App.tsx', 'web/pitwall/src/state.tsx',
    // every portal source file but tests and the example set (made-up data with made-up ids)
    ...['lib', 'ui', 'pages', 'data'].flatMap((dir) => fs.readdirSync(path.join(root, 'web/pitwall/src', dir))
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !/example/i.test(f)).map((f) => `web/pitwall/src/${dir}/${f}`)),
  ];
  assert.ok(files.length > 40, `scanned ${files.length} files`);
  for (const f of files) {
    const code = fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    const hit = /['"`]20\d\d['"`]/.exec(code);
    assert.equal(hit, null, `${f} has the year literal ${hit && hit[0]}: read the season from config/app.currentSeason`);
  }
});

// ---- F-162: the check watches the off-box alarm back ----
test('the off-box alarm: OK when it ran lately, FAIL after an hour of silence, WARN when it never ran', () => {
  const { OFFBOX_QUIET_MS } = require('./pitwall-check-lib');
  const at = (ago) => ({ ...healthy(), offbox: { lastRunAt: NOW.getTime() - ago } });
  assert.deepEqual(levels(evaluate(at(min(9)), NOW), 'off-box alarm'), ['ok']);
  assert.deepEqual(levels(evaluate(at(OFFBOX_QUIET_MS), NOW), 'off-box alarm'), ['ok']);
  const quiet = evaluate(at(OFFBOX_QUIET_MS + 1), NOW);
  assert.deepEqual(levels(quiet, 'off-box alarm'), ['fail']);
  assert.match(quiet.findings.find((f) => f.check === 'off-box alarm').text, /if this box goes down nobody is told/);
  for (const never of [null, {}, { lastRunAt: 'soon' }]) assert.deepEqual(levels(evaluate({ ...healthy(), offbox: never }, NOW), 'off-box alarm'), ['warn']);
  // a caller that does not read the document (an older check.js) gets no line at all
  assert.deepEqual(levels(evaluate(healthy(), NOW), 'off-box alarm'), []);
});
