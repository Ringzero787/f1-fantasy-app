/**
 * F-159: compare the current season's `races` with the provider's calendar and, with --apply,
 * write the differences. Safe to re-run: a second run after an apply prints no differences.
 *
 * What it does and refuses is decided by functions/src/season/reconcile.ts (pure, tested in
 * functions/test/reconcileCalendar.test.js). In short: a race that is completed, in progress,
 * locked or under way is never written; a dropped race is cancelled, not deleted; a cancelled race
 * is never brought back; and any refusal means nothing at all is written.
 *
 * Track Limits reads the same `races` documents, so an apply changes both games.
 *
 * Usage (aidlc op new uc-script -p script=reconcileCalendar.js -p backup=races,seasons/<season>):
 *   node scripts/reconcileCalendar.js            # dry run: prints the diff, writes nothing
 *   node scripts/reconcileCalendar.js --apply    # writes it, in one batch
 * The season is `config/app.currentSeason`. The op's dry-run log is the record of the diff.
 *
 * Exit 0: in step, or (with --apply) written. Exit 1: differences found on a dry run, or refused.
 * Exit 2: could not run.
 */
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

const EXPECTED_PROJECT = 'f1-app-18077';

function lib(rel) {
  const p = path.join(__dirname, '..', 'lib', rel);
  if (!fs.existsSync(p)) throw new Error('functions/lib is not built. Run: npm --prefix functions run build');
  return require(p);
}

async function openf1(pathAndQuery) {
  const res = await fetch(`https://api.openf1.org/v1/${pathAndQuery}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`OpenF1 ${pathAndQuery}: HTTP ${res.status}`);
  return res.json();
}

/** ISO strings to Timestamps where the documents hold Timestamps. */
function toStored(op, Timestamp) {
  const ts = (v) => Timestamp.fromDate(new Date(v));
  const data = { ...op.data };
  if (data.schedule) data.schedule = Object.fromEntries(Object.entries(data.schedule).map(([k, v]) => [k, ts(v)]));
  for (const k of ['startDate', 'endDate']) if (typeof data[k] === 'string') data[k] = ts(data[k]);
  return data;
}

/**
 * The whole run against `db`. `deps.calendar` and `deps.now` are for the test, so it needs no
 * network and no clock. Returns the exit code.
 */
async function reconcile(db, { apply }, deps = {}) {
  const log = deps.log || console.log;
  const { planReconcile } = lib('season/reconcile.js');
  const { buildCalendar } = lib('season/calendar.js');
  const { lockStateFrom, LOCK_STATE_PATH } = lib('locks/lockState.js');
  const now = deps.now ?? Date.now();

  const season = ((await db.doc('config/app').get()).data() || {}).currentSeason;
  if (typeof season !== 'string' || !/^\d{4}$/.test(season)) {
    log(`config/app.currentSeason is ${JSON.stringify(season)}: this tool needs a season that has been switched to. Nothing was written.`);
    return 2;
  }
  log(`CALENDAR RECONCILE · project ${EXPECTED_PROJECT} · season ${season} · ${apply ? 'APPLY' : 'dry run'} · ${new Date(now).toISOString()}`);

  const calendar = deps.calendar || buildCalendar(Number(season), ...(await Promise.all([openf1(`meetings?year=${season}`), openf1(`sessions?year=${season}`)])));
  const live = (await db.collection('races').where('seasonId', '==', season).get()).docs.map((d) => ({ id: d.id, data: d.data() }));
  const lock = lockStateFrom((await db.doc(LOCK_STATE_PATH).get()).data(), now);
  const seasonSnap = await db.doc(`seasons/${season}`).get();
  const plan = planReconcile({ season, calendar, live, liveLockRaceId: lock ? lock.raceId : null, seasonDoc: seasonSnap.exists ? seasonSnap.data() : null, nowMs: now });

  log(`provider: ${calendar.length} races (${calendar.filter((r) => r.hasSprint).length} sprint weekends) · here: ${live.length} documents (${live.filter((r) => r.data.status === 'cancelled').length} cancelled)${lock ? ` · locked weekend: ${lock.raceId}` : ''}\n`);
  for (const kind of ['added', 'dropped', 'renumbered', 'sprint', 'moved', 'renamed', 'details', 'season']) {
    const of = plan.changes.filter((c) => c.kind === kind);
    if (!of.length) continue;
    log(`${kind.toUpperCase()} (${of.length})`);
    for (const c of of) log(`  ${c.id.padEnd(18)} ${c.detail}`);
  }
  if (plan.notes.length) {
    log(`\nNOTES (${plan.notes.length}), nothing is written for these:`);
    for (const n of plan.notes) log(`  - ${n}`);
  }
  if (plan.refusals.length) {
    log(`\nREFUSED (${plan.refusals.length}). Nothing was written, including the differences above:`);
    for (const r of plan.refusals) log(`  - ${r}`);
    return 1;
  }
  if (plan.changes.length === 0) {
    log('In step: the season\'s races match the provider\'s calendar. Nothing to write.');
    return 0;
  }
  if (plan.changes.some((c) => ['added', 'dropped', 'renumbered', 'sprint'].includes(c.kind))) {
    log(`\nAfter an apply: functions/test/fixtures/races${season}.json (read by checkRaceCalendar.js) must be brought in line by hand, and round-keyed Pit Wall pages for moved rounds are republished by the worker's next run.`);
  }
  if (!apply) {
    log(`\nDry run: ${plan.ops.length} document(s) would be written. Re-run with --apply.`);
    return 1;
  }
  const batch = db.batch();
  for (const op of plan.ops) {
    const data = toStored(op, admin.firestore.Timestamp);
    // create fails if the document appeared since the read; update fails if it vanished: either way nothing commits
    if (op.kind === 'create') batch.create(db.doc(op.path), data);
    else batch.update(db.doc(op.path), data);
  }
  await batch.commit();
  log(`\nWritten: ${plan.ops.length} document(s), in one batch.`);
  return 0;
}

function main() {
  const args = process.argv.slice(2);
  if (args.some((a) => a !== '--apply') || args.length > 1) { console.error(`Unknown or repeated argument: ${args.join(' ')}. Nothing was written.`); process.exit(2); }
  let db;
  try {
    if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error('FIRESTORE_EMULATOR_HOST is set: this script is for production through aidlc op.');
    const KEY = process.env.SA_KEY;
    if (!KEY) throw new Error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).');
    const cred = require(KEY);
    if (cred.project_id !== EXPECTED_PROJECT) throw new Error(`key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}`);
    admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
    db = admin.firestore();
  } catch (e) {
    console.error(`Cannot run: ${e && e.message ? e.message : e}`);
    process.exit(2);
  }
  return reconcile(db, { apply: args.includes('--apply') }).then((code) => process.exit(code)).catch((e) => { console.error(e && e.message ? e.message : e); process.exit(2); });
}

// Nothing happens on import, including the key read.
if (require.main === module) {
  main();
}

module.exports = { reconcile };
