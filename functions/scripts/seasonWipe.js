// F-196: wipe Undercut for a new season (the owner's decision of 2026-12-15, replacing the
// archive-and-reset rollover of F-150/seasonRollover.js). What goes, what stays and why is in
// functions/src/season/wipe.ts; this file reads production, prints the plan and, with --apply, runs it.
//
// Order of an apply, each step safe to repeat so a run that dies is finished by running it again:
//   1. pin the season being closed (config/app.currentSeason)
//   2. opening prices from the expected-points board (F-195), every driver and constructor
//   3. delete every team and league with everything below them, then the flat collections
//   4. delete the test accounts' profiles, then their sign-ins and the sign-ins nothing knows
//   5. create the next season's race documents, then the season switch (last, and only on a run
//      with no failure): seasons/{TO} on the price model with its base, config/app.currentSeason
//
// Dry run by default. Flags:
//   --paths-out=FILE    dry run: write the backup path list (one path per line) for the op's backup.
//   --paths-check=FILE  apply: refuse unless everything the run deletes or writes is in FILE.
//   --auth-out=FILE     apply: where the deleted sign-ins' records are saved first (owner-only file
//                       on the ops share). Required on production when any sign-in is deleted.
//   --emulator=HOST:PORT  rehearsal: Firestore emulator on loopback; the service-account key is never
//                       loaded and sign-ins are not touched (there is no production auth to reach).
//   --fail-after=N      rehearsal only: stop dead after N steps.
const path = require('path');
const fs = require('fs');

const EXPECTED_PROJECT = 'f1-app-18077';
const FROM = '2026';
const TO = '2027';
/** Hours after the last FROM race before the wipe may write (the corrections pass runs for 6 h). */
const SETTLE_HOURS = 24;
/** A sign-in with no profile younger than this is left alone: someone may be half way through signing up. */
const MIN_EMPTY_AGE_DAYS = 30;
const GRID_SIZE = 22;

let db;
let admin;

function initAdmin(conn) {
  admin = require('firebase-admin');
  if (!conn.useKey) {
    process.env.FIRESTORE_EMULATOR_HOST = conn.emulator;
    delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
    admin.initializeApp({ projectId: EXPECTED_PROJECT });
    db = admin.firestore();
    return;
  }
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

function lib(rel) {
  try { return require(path.join(__dirname, '..', 'lib', rel)); } catch (e) {
    console.error(`functions/lib is not built (${e.message}). Run: npm --prefix functions run build`);
    process.exit(2);
  }
}

/** The extra flags this script takes on top of the rollover's connection flags. Pure. */
function splitArgs(argv) {
  const own = {};
  const rest = [];
  for (const a of argv) {
    const m = a.match(/^--auth-out=(.+)$/);
    if (m) { if ('authOut' in own) return { error: '--auth-out given twice. Nothing was written.' }; own.authOut = m[1]; } else if (a === '--auth-out') return { error: '--auth-out needs a file. Nothing was written.' };
    else rest.push(a);
  }
  return { own, rest };
}

const toMs = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : v ? new Date(v).getTime() : NaN);

async function openf1(pathAndQuery) {
  const res = await fetch(`https://api.openf1.org/v1/${pathAndQuery}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`OpenF1 ${pathAndQuery}: HTTP ${res.status}`);
  return res.json();
}

/** Every sign-in in the project, as the planner reads it. Emulator runs have none. */
async function listAuth(conn) {
  if (conn.emulator) return [];
  const out = [];
  let next;
  do {
    const r = await admin.auth().listUsers(1000, next);
    for (const u of r.users) {
      out.push({ uid: u.uid, providers: u.providerData.length, hasClaims: !!(u.customClaims && Object.keys(u.customClaims).length), createdMs: new Date(u.metadata.creationTime).getTime(), lastSignInMs: u.metadata.lastSignInTime ? new Date(u.metadata.lastSignInTime).getTime() : 0, record: u });
    }
    next = r.pageToken;
  } while (next);
  return out;
}

/** uids another product or a payment knows: Track Limits' collections, purchases, Pit Wall grants and passes. */
async function protectedUids(profiles) {
  const out = new Set();
  const colls = (await db.listCollections()).map((c) => c.id).filter((id) => id.startsWith('tl_') || id === 'purchases' || id === 'pw_grants');
  for (const c of colls) {
    for (const d of (await db.collection(c).get()).docs) {
      out.add(d.id);
      const x = d.data();
      for (const k of ['userId', 'uid', 'ownerId']) if (typeof x[k] === 'string') out.add(x[k]);
    }
  }
  for (const [uid, p] of Object.entries(profiles)) if (p.pass || p.pwRevoked) out.add(uid);
  return out;
}

async function deleteFlat(coll) {
  let n = 0;
  for (;;) {
    const snap = await db.collection(coll).limit(400).get();
    if (snap.empty) return n;
    const b = db.batch();
    for (const d of snap.docs) b.delete(d.ref);
    await b.commit();
    n += snap.size;
  }
}

/**
 * `deps` is for the emulator test only: its own admin app, and a calendar so the test needs no network.
 */
async function run(conn, own, deps = {}) {
  if (deps.admin) { admin = deps.admin; db = admin.firestore(); }
  const { apply } = conn;
  const W = lib('season/wipe.js');
  const R = lib('season/rollover.js');
  const { buildCalendar } = lib('season/calendar.js');
  const { priceBoard, historyBefore } = lib('pricing/expectedPrices.js');
  const { loadHistory, seatsOf, baseTotalOf } = lib('pricing/boardSource.js');
  console.log(`SEASON WIPE ${FROM} → ${TO} · project ${EXPECTED_PROJECT}${conn.emulator ? ` · EMULATOR ${conn.emulator} (rehearsal; production unreachable)` : ''} · ${apply ? 'APPLY' : 'dry run'} · ${new Date().toISOString()}`);

  // ── read ─────────────────────────────────────────────────────────────────────────────────
  const fromSeason = (await db.doc(`seasons/${FROM}`).get()).data() || {};
  const toSeason = (await db.doc(`seasons/${TO}`).get()).data() || {};
  const appCfg = (await db.doc('config/app').get()).data() || {};
  const liveRaces = (await db.collection('races').where('status', '==', 'in_progress').get()).docs.map((d) => d.id);
  const fromRaces = (await db.collection('races').where('seasonId', '==', FROM).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const pendingResultIds = (await db.collection('pendingResults').where('status', '==', 'pending').get()).docs.map((d) => d.id);

  const entities = [];
  for (const coll of ['drivers', 'constructors']) for (const d of (await db.collection(coll).get()).docs) entities.push({ coll, id: d.id, data: d.data() });
  const seats = seatsOf(entities.filter((e) => e.coll === 'drivers'), entities.filter((e) => e.coll === 'constructors'));
  const activeDrivers = entities.filter((e) => e.coll === 'drivers' && e.data.isActive === true).length;
  // the opening board: round 1 of TO, from the season before it; the base already written wins on a re-run
  const baseTotal = baseTotalOf(toSeason);
  const board = priceBoard({ season: TO, round: 1, history: historyBefore(await loadHistory(db, TO), TO, 1), drivers: seats.drivers, constructors: seats.constructors, gridSize: GRID_SIZE, baseTotal });
  const prices = W.planPrices(entities, board, TO);

  // what is deleted: each team and league with the subcollections below it, and the flat collections
  const recursive = [];
  const subcollections = [];
  for (const coll of W.RECURSIVE_COLLECTIONS) {
    for (const d of (await db.collection(coll).get()).docs) {
      recursive.push(d.ref.path);
      for (const s of await d.ref.listCollections()) {
        subcollections.push(s.path);
        // one level further (nothing is there today; a path the backup cannot see stops the run)
        for (const sd of (await s.get()).docs) for (const deeper of await sd.ref.listCollections()) subcollections.push(deeper.path);
      }
    }
  }
  const flat = [];
  for (const coll of W.FLAT_COLLECTIONS) flat.push({ coll, count: (await db.collection(coll).count().get()).data().count });

  // accounts
  const profiles = Object.fromEntries((await db.collection('users').get()).docs.map((d) => [d.id, d.data()]));
  const auth = await listAuth(conn);
  const guarded = await protectedUids(profiles);
  const accounts = W.planAccounts({ auth, profiles: Object.fromEntries(Object.entries(profiles).map(([u, p]) => [u, { testAccount: p.testAccount }])), protectedUids: [...guarded], now: Date.now(), minEmptyAgeDays: MIN_EMPTY_AGE_DAYS });
  const profileDeletes = [...accounts.testers, ...accounts.testerProfilesWithoutAuth];
  const authDeletes = [...accounts.testers, ...accounts.empty];

  const calendar = deps.calendar || buildCalendar(Number(TO), ...(await Promise.all([openf1(`meetings?year=${TO}`), openf1(`sessions?year=${TO}`)])));
  const existingRaces = (await db.collection('races').where('seasonId', '==', TO).get()).docs.map((d) => d.id);
  const sw = W.planSwitch({ from: FROM, to: TO, calendar, existingRaces, board, baseTotal });

  const blockers = W.wipeBlockers({
    from: FROM, to: TO, now: Date.now(), settleHours: SETTLE_HOURS, fromSeason, currentSeason: appCfg.currentSeason,
    fromRaces: fromRaces.map((r) => ({ id: r.id, status: r.status, raceTimeMs: toMs(r.schedule && r.schedule.race) })),
    pendingResultIds, calendarSize: calendar.length, liveRaces,
    unpriced: board.unpriced, boardDrivers: board.drivers.length, activeDrivers,
  });
  const backupPaths = W.wipeBackupPaths({ subcollections, calendar: calendar.map((r) => r.id), to: TO, testerUids: profileDeletes });

  // ── report ───────────────────────────────────────────────────────────────────────────────
  console.log(`\n== preconditions: ${blockers.length ? 'NOT MET' : 'met'}`);
  for (const b of blockers) console.log(`  ✗ ${b}`);

  console.log('\n== deleted for good (the op backup on the ops share is the only copy)');
  for (const coll of W.RECURSIVE_COLLECTIONS) {
    const mine = recursive.filter((p) => p.startsWith(`${coll}/`));
    const subs = {};
    for (const s of subcollections.filter((p) => p.startsWith(`${coll}/`))) { const k = s.split('/').pop(); subs[k] = (subs[k] || 0) + 1; }
    console.log(`  ${coll.padEnd(16)} ${String(mine.length).padStart(5)} documents, with everything below them (${Object.entries(subs).map(([k, v]) => `${k} under ${v}`).join(', ') || 'nothing below'})`);
  }
  for (const f of flat) console.log(`  ${f.coll.padEnd(16)} ${String(f.count).padStart(5)} documents`);

  console.log('\n== accounts');
  console.log(`  kept: ${accounts.kept.real} real players (profile, sign-in, purchases, passes), ${accounts.kept.protectedNoProfile} sign-ins with no Undercut profile that Track Limits or a purchase knows, ${accounts.kept.recentNoProfile} unknown sign-ins younger than ${MIN_EMPTY_AGE_DAYS} days`);
  console.log(`  deleted: ${accounts.testers.length} test accounts (profile and sign-in), ${accounts.testerProfilesWithoutAuth.length} test profiles whose sign-in is already gone, ${accounts.empty.length} sign-ins nothing knows`);
  for (const k of accounts.testersKept) console.log(`  kept test account …${k.uid.slice(-4)}: ${k.why}`);
  if (conn.emulator) console.log('  (rehearsal: sign-ins are not read or deleted on the emulator)');

  for (const coll of ['drivers', 'constructors']) {
    const rows = prices.rows.filter((p) => p.coll === coll).sort((a, b) => b.to - a.to);
    console.log(`\n== ${coll}: ${FROM} price → ${TO} opening price`);
    for (const p of rows) console.log(`  ${p.id.padEnd(14)} ${String(p.from).padStart(4)} → ${String(p.to).padStart(4)} ${p.tier}  ${p.basis}`);
  }
  const dr = board.drivers.map((d) => d.price).sort((a, b) => a - b), co = board.constructors.map((c) => c.price).sort((a, b) => a - b);
  const sum = (a) => a.reduce((n, v) => n + v, 0);
  console.log(`\n  driver total $${sum(dr)} (before rounding $${board.rawTotal}; the budget path starts at $${baseTotal ?? board.baseTotal}); ace line: under $${lib('scoring/scoringCore.js').ACE_MAX_PRICE_2027 + 1}, ${dr.filter((p) => p < 150).length} of ${dr.length} drivers eligible`);
  if (dr.length >= 5 && co.length) console.log(`  budget ${R.START_BUDGET}: cheapest lineup (5 drivers + 1 constructor) $${sum(dr.slice(0, 5)) + co[0]}; dearest $${sum(dr.slice(-5)) + co[co.length - 1]}`);
  console.log(`\n== ${TO} calendar from OpenF1: ${calendar.length} races (${calendar.filter((r) => r.hasSprint).length} sprint weekends), ${sw.newRaces.length} to create`);
  for (const r of calendar) console.log(`  R${String(r.round).padStart(2)} ${r.schedule.race.slice(0, 16)}Z  ${r.id.padEnd(16)} ${r.name}${r.hasSprint ? '  [sprint]' : ''}${sw.newRaces.includes(r.id) ? '' : '  (exists, kept)'}`);
  console.log(`\n== kept: races and raceCorrections (the price model reads ${FROM}; Track Limits reads them too), users, purchases, pw_grants, every tl_ collection`);
  console.log(`\n== op backup paths: ${backupPaths.length}`);
  if (conn.pathsOut) {
    fs.mkdirSync(path.dirname(conn.pathsOut), { recursive: true, mode: 0o700 });
    const body = backupPaths.join('\n') + '\n';
    fs.writeFileSync(conn.pathsOut, body, { mode: 0o600 });
    console.log(`  written to ${conn.pathsOut} (sha256 ${require('crypto').createHash('sha256').update(body).digest('hex')})`);
  }

  if (!apply) { console.log('\n== dry run: nothing written or deleted (add --apply)'); return; }
  if (blockers.length) throw new Error(`refusing to write: ${blockers.length} precondition(s) not met`);
  if (conn.pathsCheck) {
    const listed = require(path.join(__dirname, '..', '..', 'scripts', 'ops', '_paths.js')).readPathsFile(conn.pathsCheck);
    const missing = R.uncoveredPaths(backupPaths, listed);
    if (missing.length) throw new Error(`refusing to write: ${missing.length} path(s) this run touches are not in the backup list ${conn.pathsCheck} (created since the dry run?): ${missing.slice(0, 5).join(', ')}. Plan a new op.`);
    console.log(`\n== everything this run touches is covered by ${conn.pathsCheck} (sha256 ${require('crypto').createHash('sha256').update(fs.readFileSync(conn.pathsCheck)).digest('hex')}; compare with the dry run)`);
  } else if (!conn.emulator) {
    throw new Error('refusing to write: an apply on production needs --paths-check=<the dry run\'s path file>.');
  }
  if (authDeletes.length && !conn.emulator) {
    if (!own.authOut) throw new Error('refusing to write: --auth-out=<file> is required when sign-ins are deleted (their records are saved there first).');
    // exclusive create: never overwrite an earlier run's record of what it deleted
    const file = fs.existsSync(own.authOut) ? `${own.authOut}.${Date.now()}` : own.authOut;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const byUid = new Map(auth.map((a) => [a.uid, a.record]));
    fs.writeFileSync(file, JSON.stringify(authDeletes.map((u) => byUid.get(u).toJSON()), null, 1), { mode: 0o600, flag: 'wx' });
    console.log(`\n== ${authDeletes.length} sign-in record(s) saved to ${file}`);
  }

  // ── apply ────────────────────────────────────────────────────────────────────────────────
  let done = 0;
  const failed = [];
  const step = async (label, fn) => {
    if (conn.failAfter !== null && done >= conn.failAfter) {
      console.error(`!! --fail-after=${conn.failAfter}: stopping dead before "${label}" (${done} done)`);
      if (deps.admin) throw Object.assign(new Error('fail-after'), { failAfter: true });
      process.exit(3);
    }
    try { const note = await fn(); done++; console.log(`  ✔ ${label}${note ? `: ${note}` : ''}`); } catch (e) { failed.push(`${label}: ${e.message}`); console.error(`  !! ${label} failed: ${e.message}`); }
  };
  const batchOf = async (ops) => {
    const b = db.batch();
    for (const op of ops) {
      const data = Object.fromEntries(Object.entries(op.data).map(([k, v]) => [k, v === R.NOW ? admin.firestore.FieldValue.serverTimestamp() : v]));
      const call = R.writeCall(op);
      if (call.method === 'set') b.set(db.doc(op.path), data, call.options); else b[call.method](db.doc(op.path), data);
    }
    await b.commit();
  };
  const ts = (iso) => admin.firestore.Timestamp.fromDate(new Date(iso));

  console.log('\n== applying');
  await step('pin season', () => db.doc('config/app').set({ currentSeason: FROM }, { merge: true }));
  // prices first: a team not yet deleted sees the new prices, but it is about to go
  if (prices.ops.length) await step(`prices (${prices.ops.length})`, () => batchOf(prices.ops));
  for (const p of recursive) await step(`delete ${p}`, () => db.recursiveDelete(db.doc(p)));
  for (const f of flat) await step(`delete ${f.coll}`, async () => `${await deleteFlat(f.coll)} documents`);
  if (profileDeletes.length) {
    await step(`delete ${profileDeletes.length} test profiles`, async () => {
      for (let k = 0; k < profileDeletes.length; k += 200) {
        const b = db.batch();
        for (const u of profileDeletes.slice(k, k + 200)) { b.delete(db.doc(`users/${u}`)); b.delete(db.doc(`avatarRateLimits/${u}`)); }
        await b.commit();
      }
    });
  }
  if (authDeletes.length && !conn.emulator) {
    await step(`delete ${authDeletes.length} sign-ins`, async () => {
      let ok = 0;
      const errors = [];
      for (let k = 0; k < authDeletes.length; k += 1000) {
        const r = await admin.auth().deleteUsers(authDeletes.slice(k, k + 1000));
        ok += r.successCount;
        for (const e of r.errors) errors.push(e.error.code);
      }
      if (errors.length) throw new Error(`${errors.length} sign-in(s) not deleted (${[...new Set(errors)].join(', ')}); ${ok} deleted`);
      return `${ok} deleted`;
    });
  }
  // the season switch waits for a clean run: a team left behind must not wake up in 2027
  if (failed.length) throw new Error(`${failed.length} step(s) failed (${failed.slice(0, 5).join('; ')}); ${done} done. The season switch was NOT made: fix the cause and run again — finished steps are skipped or harmless to repeat.`);
  if (sw.calendarOps.length) {
    await step(`calendar (${sw.calendarOps.length} races)`, () => batchOf(sw.calendarOps.map((op) => ({ ...op, data: { ...op.data, schedule: Object.fromEntries(Object.entries(op.data.schedule).map(([k, v]) => [k, ts(v)])) } }))));
  }
  if (failed.length) throw new Error(`the calendar was not written (${failed.join('; ')}). The season switch was NOT made; run again.`);
  await step('season switch', () => batchOf(sw.switchOps.map((op) => (op.path === `seasons/${TO}`
    ? { ...op, data: { ...op.data, startDate: op.data.startDate ? ts(op.data.startDate) : null, endDate: op.data.endDate ? ts(op.data.endDate) : null } } : op))));
  if (failed.length) throw new Error(`the season switch failed (${failed.join('; ')}); run again.`);
  // the market cache still holds last season's prices; the scheduled refresh would fix it within 30 min
  await step('market cache', async () => { await lib('cache/marketCache.js').rebuildMarketCache(); });
  console.log(`\n== done: ${recursive.length} teams and leagues, ${flat.reduce((n, f) => n + f.count, 0)} other documents, ${profileDeletes.length} test profiles, ${conn.emulator ? 0 : authDeletes.length} sign-ins deleted; ${prices.ops.length} prices; ${sw.newRaces.length} races; config/app.currentSeason = ${TO}${failed.length ? ` (${failed.join('; ')})` : ''}`);
}

function cli(argv) {
  const split = splitArgs(argv);
  if (split.error) { console.error(split.error); process.exit(2); }
  const conn = lib('season/rolloverConnection.js').connectionFor(split.rest, process.env);
  if (conn.error) { console.error(conn.error); process.exit(2); }
  if (split.own.authOut && !conn.apply) { console.error('--auth-out belongs to the apply. Nothing was written.'); process.exit(2); }
  initAdmin(conn);
  return run(conn, split.own);
}

if (require.main === module) {
  cli(process.argv.slice(2)).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { splitArgs, run, FROM, TO };
