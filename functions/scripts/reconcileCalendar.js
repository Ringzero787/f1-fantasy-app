/**
 * F-159: compare the current season's `races` with the provider's calendar and, with --apply,
 * write the differences. Safe to re-run: a second run after an apply prints no differences.
 *
 * What it does and refuses is decided by functions/src/season/reconcile.ts (pure, tested in
 * functions/test/reconcileCalendar.test.js). In short: a race that is completed, in progress,
 * locked or under way is never written; rounds are frozen once the season has started; a race is
 * cancelled only when the provider itself marks it cancelled, and is never deleted or brought
 * back; and any refusal means nothing at all is written.
 *
 * Track Limits reads the same `races` documents, so an apply changes both games.
 *
 * Run through its own op kind (aidlc op new uc-calendar-reconcile), which passes:
 *   --plan-out=FILE    dry run: save the plan (the exact writes, with a digest) to FILE, and the
 *                      list of documents it touches to FILE.paths for the op's backup and rollback
 *   --plan-check=FILE  apply: required. The plan is worked out again from the provider and the
 *                      database, and nothing is written unless it is the plan the dry run saved.
 *                      The provider or the calendar changing in between means a new op.
 *   --apply            write, in one transaction with the reads the plan was made from
 * The season is `config/app.currentSeason`. The op's dry-run log is the record of the diff.
 *
 * Exit 0: in step, differences found and planned (dry run), or written (apply). Exit 1: refused, or
 * the plan no longer matches. Exit 2: could not run.
 */
const fs = require('fs');
const crypto = require('crypto');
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

/** The plan as saved and compared: the writes in path order, and a digest of exactly those. */
function planRecord(season, ops) {
  // schedule keys in a fixed order, so the provider listing sessions differently is not a new plan
  const tidy = (data) => (data.schedule ? { ...data, schedule: Object.fromEntries(Object.entries(data.schedule).sort(([a], [b]) => a.localeCompare(b))) } : data);
  const sorted = ops.map((o) => ({ ...o, data: tidy(o.data) })).sort((a, b) => a.path.localeCompare(b.path));
  const digest = crypto.createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  // exactly what the plan writes; when it writes nothing, the season document alone, so the op's
  // backup has something to take (a rollback of an apply that wrote nothing is never needed)
  const paths = sorted.length ? [...new Set(sorted.map((o) => o.path))].sort() : [`seasons/${season}`];
  return { season, digest, ops: sorted, paths };
}

/** `--apply`, `--plan-out=FILE`, `--plan-check=FILE`: what this run was asked to do, or why it cannot. */
function parseArgs(argv) {
  const out = { apply: false, planOut: null, planCheck: null };
  for (const a of argv) {
    const m = a.match(/^--(apply|plan-out|plan-check)(?:=(.+))?$/);
    if (!m) return { error: `Unknown argument: ${a}. Nothing was written.` };
    const key = m[1] === 'apply' ? 'apply' : m[1] === 'plan-out' ? 'planOut' : 'planCheck';
    if (out[key]) return { error: `--${m[1]} given twice. Nothing was written.` };
    if (key === 'apply') { if (m[2] !== undefined) return { error: '--apply takes no value. Nothing was written.' }; out.apply = true; }
    else { if (!m[2]) return { error: `--${m[1]} needs a file. Nothing was written.` }; out[key] = m[2]; }
  }
  if (out.apply && !out.planCheck) return { error: '--apply needs --plan-check=FILE, the plan a dry run saved. Nothing was written.' };
  if (out.apply && out.planOut) return { error: '--plan-out belongs to the dry run. Nothing was written.' };
  if (!out.apply && out.planCheck) return { error: '--plan-check belongs to the apply. Nothing was written.' };
  return out;
}

/**
 * The whole run against `db`. `deps.provider` ({ calendar, cancelledIds }) and `deps.now` are for
 * the test, so it needs no network and no clock. Returns the exit code.
 */
async function reconcile(db, args, deps = {}) {
  const { apply } = args;
  const log = deps.log || console.log;
  const { planReconcile } = lib('season/reconcile.js');
  const { buildCalendar, cancelledRaceIds } = lib('season/calendar.js');
  const { lockStateFrom, LOCK_STATE_PATH } = lib('locks/lockState.js');
  const clock = () => deps.now ?? Date.now();

  const season = ((await db.doc('config/app').get()).data() || {}).currentSeason;
  if (typeof season !== 'string' || !/^\d{4}$/.test(season)) {
    log(`config/app.currentSeason is ${JSON.stringify(season)}: this tool needs a season that has been switched to. Nothing was written.`);
    return 2;
  }
  log(`CALENDAR RECONCILE · project ${EXPECTED_PROJECT} · season ${season} · ${apply ? 'APPLY' : 'dry run'} · ${new Date(clock()).toISOString()}`);

  let saved = null;
  if (apply) {
    try { saved = JSON.parse(fs.readFileSync(args.planCheck, 'utf8')); } catch (e) { log(`Cannot read the saved plan ${args.planCheck}: ${e.message}. Nothing was written.`); return 2; }
    if (!saved || saved.season !== season || typeof saved.digest !== 'string') { log(`The saved plan is not a plan for ${season}. Nothing was written.`); return 2; }
  }

  // the provider is asked before the transaction: a transaction must not wait on the network
  let provider = deps.provider;
  if (!provider) {
    const [meetings, sessions] = await Promise.all([openf1(`meetings?year=${season}`), openf1(`sessions?year=${season}`)]);
    provider = { calendar: buildCalendar(Number(season), meetings, sessions), cancelledIds: cancelledRaceIds(Number(season), meetings, sessions) };
  }
  const { calendar, cancelledIds } = provider;

  // Reads, plan and writes in one transaction: a race that locks, starts or is rescheduled after
  // the read makes the commit retry against what is there now, so a protected race is never written.
  // The body can run more than once and its writes are not made until it has returned, so it says
  // nothing itself: it returns what to print, and only the attempt that stood is printed, after
  // the commit.
  const result = await db.runTransaction(async (tx) => {
    const now = clock();   // read per attempt: what is protected depends on it
    const live = (await tx.get(db.collection('races').where('seasonId', '==', season))).docs.map((d) => ({ id: d.id, data: d.data() }));
    const lock = lockStateFrom((await tx.get(db.doc(LOCK_STATE_PATH))).data(), now);
    const seasonSnap = await tx.get(db.doc(`seasons/${season}`));
    const plan = planReconcile({ season, calendar, live, liveLockRaceId: lock ? lock.raceId : null, cancelledIds, seasonDoc: seasonSnap.exists ? seasonSnap.data() : null, nowMs: now });
    const record = planRecord(season, plan.ops);

    const out = [];
    out.push(`provider: ${calendar.length} races (${calendar.filter((r) => r.hasSprint).length} sprint weekends)${cancelledIds.length ? `, marks cancelled: ${cancelledIds.join(', ')}` : ''} · here: ${live.length} documents (${live.filter((r) => r.data.status === 'cancelled').length} cancelled)${lock ? ` · locked weekend: ${lock.raceId}` : ''}\n`);
    for (const kind of ['added', 'dropped', 'renumbered', 'sprint', 'moved', 'renamed', 'details', 'season']) {
      const of = plan.changes.filter((c) => c.kind === kind);
      if (!of.length) continue;
      out.push(`${kind.toUpperCase()} (${of.length})`);
      for (const c of of) out.push(`  ${c.id.padEnd(18)} ${c.detail}`);
    }
    if (plan.notes.length) {
      out.push(`\nNOTES (${plan.notes.length}), nothing is written for these:`);
      for (const n of plan.notes) out.push(`  - ${n}`);
    }
    const done = (code, ...more) => ({ code, lines: [...out, ...more] });

    if (plan.refusals.length) {
      return done(1, `\nREFUSED (${plan.refusals.length}). Nothing was written, including the differences above:`, ...plan.refusals.map((r) => `  - ${r}`));
    }
    const fixtureNote = plan.changes.some((c) => ['added', 'dropped', 'renumbered', 'sprint'].includes(c.kind))
      ? [`\nAfter an apply: functions/test/fixtures/races${season}.json (read by checkRaceCalendar.js) must be brought in line by hand, and round-keyed Pit Wall pages for moved rounds are republished by the worker's next run.`] : [];
    if (!apply) {
      if (args.planOut) {
        fs.mkdirSync(path.dirname(args.planOut), { recursive: true, mode: 0o700 });
        fs.writeFileSync(args.planOut, JSON.stringify({ season: record.season, digest: record.digest, at: new Date(now).toISOString(), ops: record.ops }, null, 1) + '\n', { mode: 0o600 });
        fs.writeFileSync(`${args.planOut}.paths`, record.paths.join('\n') + '\n', { mode: 0o600 });
      }
      const where = args.planOut ? ` Plan saved to ${args.planOut}.` : ' No plan was saved (no --plan-out), so this run cannot be applied.';
      if (plan.changes.length === 0) return done(0, `In step: the season's races match the provider's calendar. Nothing to write.${where}`, `plan ${record.digest}`);
      return done(0, ...fixtureNote, `\nDry run: ${record.ops.length} document(s) would be written.${where}`, `plan ${record.digest}`);
    }
    if (record.digest !== saved.digest) {
      return done(1, `\nNOT WRITTEN: this is not the plan the dry run saved (now ${record.digest}, saved ${saved.digest} at ${saved.at}). The provider's calendar or the documents changed in between. Plan a new op and read its dry run.`);
    }
    if (record.ops.length === 0) return done(0, 'In step: the season\'s races match the provider\'s calendar. Nothing to write.');
    for (const op of record.ops) {
      const data = toStored(op, admin.firestore.Timestamp);
      // create fails if the document appeared since the read; update fails if it vanished: either way nothing commits
      if (op.kind === 'create') tx.create(db.doc(op.path), data);
      else tx.update(db.doc(op.path), data);
    }
    return done(0, ...fixtureNote, `\nWritten: ${record.ops.length} document(s), in one transaction. plan ${record.digest}`);
  });
  for (const l of result.lines) log(l);
  return result.code;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.error) { console.error(args.error); process.exit(2); }
  let db;
  try {
    if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error('FIRESTORE_EMULATOR_HOST is set: this script is for production through aidlc op.');
    const KEY = process.env.SA_KEY;
    if (!KEY) throw new Error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).');
    // read as data, never loaded as code
    const cred = JSON.parse(fs.readFileSync(KEY, 'utf8'));
    if (cred.project_id !== EXPECTED_PROJECT) throw new Error(`key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}`);
    admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
    db = admin.firestore();
  } catch (e) {
    console.error(`Cannot run: ${e && e.message ? e.message : e}`);
    process.exit(2);
  }
  return reconcile(db, args).then((code) => process.exit(code)).catch((e) => { console.error(e && e.message ? e.message : e); process.exit(2); });
}

// Nothing happens on import, including the key read.
if (require.main === module) {
  main();
}

module.exports = { reconcile, parseArgs, planRecord };
