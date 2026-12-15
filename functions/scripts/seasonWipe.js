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
//   --paths-out=FILE    dry run: write the backup path list (one path per line) for the op's backup,
//                       and beside it FILE.signins: the uids of the sign-ins the owner is shown.
//   --paths-check=FILE  apply: refuse unless everything the run deletes or writes is in FILE; and
//                       delete no sign-in that is not in FILE.signins.
//   --backup-check=FILE apply: the op's backup.json. A document is deleted only if this file holds
//                       it; one created since the backup stops its step, and the season is not
//                       switched. Required on production.
//   --auth-out=FILE     apply: where the deleted sign-ins' records are saved first (no password
//                       hashes). Required on production when any sign-in is deleted. The ops share
//                       does not enforce file modes: whoever can read the share can read this file,
//                       as with the backups beside it.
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
  const mine = { '--auth-out': 'authOut', '--backup-check': 'backupCheck' };
  for (const a of argv) {
    const m = a.match(/^(--[a-z-]+)(?:=(.*))?$/);
    if (!m || !(m[1] in mine)) { rest.push(a); continue; }
    const key = mine[m[1]];
    if (key in own) return { error: `${m[1]} given twice. Nothing was written.` };
    if (!m[2]) return { error: `${m[1]} needs a file. Nothing was written.` };
    own[key] = m[2];
  }
  return { own, rest };
}

const toMs = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : v ? new Date(v).getTime() : NaN);

async function openf1(pathAndQuery) {
  const res = await fetch(`https://api.openf1.org/v1/${pathAndQuery}`, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`OpenF1 ${pathAndQuery}: HTTP ${res.status}`);
  return res.json();
}

/** Every sign-in in the project, as the planner reads it. A rehearsal has none unless the test supplies them. */
async function listAuth(conn, deps) {
  if (deps.auth) return deps.auth.list();
  if (conn.emulator) return [];
  const out = [];
  let next;
  do {
    const r = await admin.auth().listUsers(1000, next);
    for (const u of r.users) {
      const at = (v) => (v ? new Date(v).getTime() : 0);
      out.push({ uid: u.uid, hasClaims: !!(u.customClaims && Object.keys(u.customClaims).length), createdMs: at(u.metadata.creationTime), lastActiveMs: Math.max(at(u.metadata.lastSignInTime), at(u.metadata.lastRefreshTime)), record: u });
    }
    next = r.pageToken;
  } while (next);
  return out;
}

/** Run `fn` over `items`, at most `n` at a time. */
async function pool(items, n, fn) {
  let k = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) await fn(items[k++]); }));
}

/** Every document at or below `ref` (a document), and every collection path below it, at any depth. */
async function walk(ref, out = { docs: [], collections: [] }) {
  if ((await ref.get()).exists) out.docs.push(ref.path);
  for (const c of await ref.listCollections()) {
    out.collections.push(c.path);
    // listDocuments, not get(): it also returns a document that exists only as the parent of a subcollection
    for (const d of await c.listDocuments()) await walk(d, out);
  }
  return out;
}

/**
 * Which of `candidates` another product, a payment, a grant or a mail record names. Every collection
 * wipe.ts protectsAccounts() names is read to any depth, and a candidate uid found anywhere in a
 * document — its path, a key or a value — is protected. So is a profile carrying a pass or Charter access.
 */
async function protectedUids(W, candidates, profiles) {
  const out = new Set();
  const colls = (await db.listCollections()).filter((c) => W.protectsAccounts(c.id));
  const scan = async (coll) => {
    for (const d of (await coll.get()).docs) for (const u of W.mentionedUids(candidates, `${d.ref.path} ${JSON.stringify(d.data())}`)) out.add(u);
    // listDocuments, not the query above: a document that exists only as the parent of a subcollection
    // (a league with members and no fields of its own) is not returned by a query, and its members would be missed
    const refs = await coll.listDocuments();
    for (const r of refs) for (const u of W.mentionedUids(candidates, r.path)) out.add(u);
    await pool(refs, 20, async (r) => { for (const sub of await r.listCollections()) await scan(sub); });
  };
  for (const c of colls) await scan(c);
  for (const [uid, p] of Object.entries(profiles)) if (p.pass || p.pwRevoked || p.charterAccess || p.isAdmin) out.add(uid);
  return { uids: out, collections: colls.map((c) => c.id) };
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

  // what is deleted: every team and league with everything below it, at any depth, and the flat collections
  const roots = [];
  const subcollections = [];
  for (const coll of W.RECURSIVE_COLLECTIONS) {
    // listDocuments: a document that exists only as the parent of a subcollection is found too
    const refs = await db.collection(coll).listDocuments();
    await pool(refs, 15, async (ref) => {
      const w = await walk(ref);
      roots.push({ path: ref.path, docs: w.docs });
      subcollections.push(...w.collections);
    });
  }
  roots.sort((a, b) => a.path.localeCompare(b.path));
  const flat = [];
  const flatWithSubcollections = [];
  for (const coll of W.FLAT_COLLECTIONS) {
    const refs = await db.collection(coll).listDocuments();
    const ids = refs.map((r) => r.id).filter((id) => W.flatDeletable(coll, id, FROM));
    await pool(refs, 25, async (r) => { if ((await r.listCollections()).length) flatWithSubcollections.push(r.path); });
    flat.push({ coll, ids, kept: refs.length - ids.length });
  }
  // paid league features go with their league: said out loud, since the purchase record stays
  const leagueDocs = (await db.collection('leagues').get()).docs.map((d) => d.data());
  const paidLeagues = { charter: leagueDocs.filter((l) => l.charter).length, pro: leagueDocs.filter((l) => l.pro || l.proUntil).length };

  // accounts: plan once without protection to get the candidates, find who names them, plan again
  const profiles = Object.fromEntries((await db.collection('users').get()).docs.map((d) => [d.id, d.data()]));
  const marks = Object.fromEntries(Object.entries(profiles).map(([u, p]) => [u, { testAccount: p.testAccount }]));
  const auth = await listAuth(conn, deps);
  const planFor = (guarded) => W.planAccounts({ auth, profiles: marks, protectedUids: guarded, now: Date.now(), minEmptyAgeDays: MIN_EMPTY_AGE_DAYS });
  const first = planFor([]);
  const candidates = [...new Set([...first.testers, ...first.empty, ...first.testerProfilesWithoutAuth, ...auth.filter((a) => !profiles[a.uid]).map((a) => a.uid)])];
  const guard = await protectedUids(W, candidates, profiles);
  const accounts = planFor([...guard.uids]);
  const profileDeletes = [...accounts.testers, ...accounts.testerProfilesWithoutAuth];
  const profileWalks = [];
  await pool(profileDeletes, 15, async (u) => { const w = await walk(db.doc(`users/${u}`)); profileWalks.push({ path: `users/${u}`, docs: w.docs }); subcollections.push(...w.collections); });
  const authPlanned = [...accounts.testers, ...accounts.empty];

  const calendar = deps.calendar || buildCalendar(Number(TO), ...(await Promise.all([openf1(`meetings?year=${TO}`), openf1(`sessions?year=${TO}`)])));
  const existingRaces = (await db.collection('races').where('seasonId', '==', TO).get()).docs.map((d) => d.id);
  const sw = W.planSwitch({ from: FROM, to: TO, calendar, existingRaces, board, baseTotal });

  const pricedCtors = new Set(board.constructors.map((c) => c.id));
  const blockers = W.wipeBlockers({
    from: FROM, to: TO, now: Date.now(), settleHours: SETTLE_HOURS, fromSeason, currentSeason: appCfg.currentSeason,
    fromRaces: fromRaces.map((r) => ({ id: r.id, status: r.status, raceTimeMs: toMs(r.schedule && r.schedule.race) })),
    pendingResultIds, calendarSize: calendar.length, liveRaces,
    unpriced: board.unpriced, boardDrivers: board.drivers.length, activeDrivers,
    unpricedConstructors: seats.constructors.filter((c) => !pricedCtors.has(c)), flatWithSubcollections,
  });
  const backupPaths = W.wipeBackupPaths({ subcollections: [...new Set(subcollections)].sort(), calendar: calendar.map((r) => r.id), to: TO, testerUids: profileDeletes });

  // ── report ───────────────────────────────────────────────────────────────────────────────
  console.log(`\n== preconditions: ${blockers.length ? 'NOT MET' : 'met'}`);
  for (const b of blockers) console.log(`  ✗ ${b}`);

  console.log('\n== deleted for good (the op backup on the ops share is the only copy)');
  for (const coll of W.RECURSIVE_COLLECTIONS) {
    const mine = roots.filter((r) => r.path.startsWith(`${coll}/`));
    const subs = {};
    for (const c of subcollections.filter((p) => p.startsWith(`${coll}/`))) { const k = c.split('/').pop(); subs[k] = (subs[k] || 0) + 1; }
    console.log(`  ${coll.padEnd(16)} ${String(mine.length).padStart(5)} documents and ${mine.reduce((n, r) => n + r.docs.length, 0) - mine.length} below them (${Object.entries(subs).map(([k, v]) => `${k} under ${v}`).join(', ') || 'nothing below'})`);
  }
  for (const f of flat) console.log(`  ${f.coll.padEnd(16)} ${String(f.ids.length).padStart(5)} documents${f.kept ? ` (${f.kept} of a later season kept)` : ''}`);
  if (paidLeagues.charter || paidLeagues.pro) console.log(`  !! paid league features deleted with their league: ${paidLeagues.charter} Charter, ${paidLeagues.pro} League Pro (the purchase records are kept; the feature is gone)`);

  console.log('\n== accounts');
  console.log(`  kept: ${accounts.kept.real} real players (profile, sign-in, purchases, passes), ${accounts.kept.protectedNoProfile} sign-ins with no Undercut profile that Track Limits, a payment or a grant names, ${accounts.kept.recentNoProfile} unknown sign-ins created or used in the last ${MIN_EMPTY_AGE_DAYS} days`);
  console.log(`  deleted: ${accounts.testers.length} test accounts (profile and sign-in), ${accounts.testerProfilesWithoutAuth.length} test profiles whose sign-in is already gone, ${accounts.empty.length} sign-ins nothing names`);
  const whyKept = {};
  for (const k of accounts.testersKept) whyKept[k.why] = (whyKept[k.why] || 0) + 1;
  for (const [why, n] of Object.entries(whyKept)) console.log(`  kept ${n} marked account(s): ${why}`);
  console.log(`  checked for a mention of each candidate, to any depth: ${guard.collections.join(', ') || '(none)'}`);
  if (conn.emulator && !deps.auth) console.log('  (rehearsal: sign-ins are not read or deleted on the emulator)');

  for (const coll of ['drivers', 'constructors']) {
    const rows = prices.rows.filter((p) => p.coll === coll).sort((a, b) => b.to - a.to);
    console.log(`\n== ${coll}: ${FROM} price → ${TO} opening price`);
    for (const p of rows) console.log(`  ${p.id.padEnd(14)} ${String(p.from).padStart(4)} → ${String(p.to).padStart(4)} ${p.tier}  ${p.basis}`);
  }
  const dr = board.drivers.map((d) => d.price).sort((a, b) => a - b), co = board.constructors.map((c) => c.price).sort((a, b) => a - b);
  const sum = (a) => a.reduce((n, v) => n + v, 0);
  const aceMax = lib('scoring/scoringCore.js').ACE_MAX_PRICE_2027;
  console.log(`\n  driver total $${sum(dr)} (before rounding $${board.rawTotal}; the budget path starts at $${baseTotal ?? board.baseTotal}); ace line: under $${aceMax + 1}, ${dr.filter((p) => p <= aceMax).length} of ${dr.length} drivers eligible`);
  if (dr.length >= 5 && co.length) console.log(`  budget ${R.START_BUDGET}: cheapest lineup (5 drivers + 1 constructor) $${sum(dr.slice(0, 5)) + co[0]}; dearest $${sum(dr.slice(-5)) + co[co.length - 1]}`);
  console.log(`\n== ${TO} calendar from OpenF1: ${calendar.length} races (${calendar.filter((r) => r.hasSprint).length} sprint weekends), ${sw.newRaces.length} to create`);
  for (const r of calendar) console.log(`  R${String(r.round).padStart(2)} ${r.schedule.race.slice(0, 16)}Z  ${r.id.padEnd(16)} ${r.name}${r.hasSprint ? '  [sprint]' : ''}${sw.newRaces.includes(r.id) ? '' : '  (exists, kept)'}`);
  console.log(`\n== kept: races and raceCorrections (the price model reads ${FROM}; Track Limits reads them too), users, purchases, pw_grants, every tl_ collection`);
  console.log(`== Track Limits reads drivers and constructors: every price changes and fantasyPoints go to 0 for it too`);
  console.log(`\n== op backup paths: ${backupPaths.length}`);
  if (conn.pathsOut) {
    fs.mkdirSync(path.dirname(conn.pathsOut), { recursive: true, mode: 0o700 });
    const body = backupPaths.join('\n') + '\n';
    fs.writeFileSync(conn.pathsOut, body, { mode: 0o600 });
    fs.writeFileSync(`${conn.pathsOut}.signins`, authPlanned.join('\n') + '\n', { mode: 0o600 });
    console.log(`  written to ${conn.pathsOut} (sha256 ${require('crypto').createHash('sha256').update(body).digest('hex')}); ${authPlanned.length} sign-in uid(s) to ${conn.pathsOut}.signins`);
  }

  if (!apply) { console.log('\n== dry run: nothing written or deleted (add --apply)'); return; }
  if (blockers.length) throw new Error(`refusing to write: ${blockers.length} precondition(s) not met`);
  const production = !conn.emulator;
  let authDeletes = authPlanned;
  if (conn.pathsCheck) {
    const { readPathsFile } = require(path.join(__dirname, '..', '..', 'scripts', 'ops', '_paths.js'));
    const missing = R.uncoveredPaths(backupPaths, readPathsFile(conn.pathsCheck));
    if (missing.length) throw new Error(`refusing to write: ${missing.length} path(s) this run touches are not in the backup list ${conn.pathsCheck} (created since the dry run?): ${W.maskUids(missing.slice(0, 5).join(', '))}. Plan a new op.`);
    console.log(`\n== everything this run touches is covered by ${conn.pathsCheck} (sha256 ${require('crypto').createHash('sha256').update(fs.readFileSync(conn.pathsCheck)).digest('hex')}; compare with the dry run)`);
    // sign-ins: only those the dry run listed, which is what the owner approved
    const listFile = `${conn.pathsCheck}.signins`;
    if (!fs.existsSync(listFile)) throw new Error(`refusing to write: ${listFile} is missing (the dry run writes it beside the path list).`);
    const bound = W.boundAuthDeletes({ listed: readPathsFile(listFile), plan: accounts, auth, profiles: marks, protectedUids: [...guard.uids] });
    authDeletes = bound.deletes;
    if (bound.notListed.length) console.log(`  ${bound.notListed.length} sign-in(s) this run would delete were not in the dry run's list: left alone`);
    console.log(`  sign-ins to delete, all from the dry run's list: ${authDeletes.length}`);
  } else if (production) {
    throw new Error('refusing to write: an apply on production needs --paths-check=<the dry run\'s path file>.');
  }
  let backedUp = null;
  if (own.backupCheck) {
    const backup = JSON.parse(fs.readFileSync(own.backupCheck, 'utf8'));
    backedUp = new Set(Object.entries(backup.docs || {}).filter(([, v]) => v !== null).map(([k]) => k));
    console.log(`  backup ${own.backupCheck}: ${backedUp.size} document(s), taken ${backup.taken_at}`);
  } else if (production) {
    throw new Error('refusing to write: an apply on production needs --backup-check=<the op\'s backup.json>, so nothing is deleted without a copy.');
  }
  /** Refuses (fails its step) when a document about to go is not in the backup. */
  const requireBackedUp = (paths) => {
    if (!backedUp) return;
    const missing = W.notInBackup(paths, backedUp);
    if (missing.length) throw new Error(`${missing.length} document(s) are not in the backup (created since it was taken?): ${W.maskUids(missing.slice(0, 3).join(', '))}. Nothing here was deleted`);
  };
  if (authDeletes.length && (production || deps.auth)) {
    if (!own.authOut) throw new Error('refusing to write: --auth-out=<file> is required when sign-ins are deleted (their records are saved there first).');
    // never overwrite an earlier run's record of what it deleted
    const file = fs.existsSync(own.authOut) ? `${own.authOut}.${Date.now()}` : own.authOut;
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const byUid = new Map(auth.map((a) => [a.uid, a.record]));
    // without the password hash and salt: enough to see who was deleted and to re-create a sign-in, not to attack one
    const records = authDeletes.map((u) => { const { passwordHash, passwordSalt, ...rest } = byUid.get(u).toJSON(); return rest; });
    fs.writeFileSync(file, JSON.stringify(records, null, 1), { mode: 0o600, flag: 'wx' });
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
    try { const note = await fn(); done++; console.log(`  ✔ ${W.maskUids(label)}${note ? `: ${note}` : ''}`); } catch (e) { failed.push(W.maskUids(`${label}: ${e.message}`)); console.error(`  !! ${W.maskUids(`${label} failed: ${e.message}`)}`); }
  };
  const stopIfFailed = (what) => {
    if (failed.length) throw new Error(`${failed.length} step(s) failed (${failed.slice(0, 5).join('; ')}); ${done} done. ${what} Fix the cause and run again — finished steps are skipped or harmless to repeat.`);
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
  /** Delete one document with everything below it, after reading it again: what is there now must all be in the backup. */
  const deleteTree = async (docPath) => {
    const now = await walk(db.doc(docPath));
    requireBackedUp(now.docs);
    await db.recursiveDelete(db.doc(docPath));
    return `${now.docs.length} document(s)`;
  };

  console.log('\n== applying');
  await step('pin season', () => db.doc('config/app').set({ currentSeason: FROM }, { merge: true }));
  // prices first: a team not yet deleted sees the new prices, but it is about to go
  if (prices.ops.length) await step(`prices (${prices.ops.length})`, () => batchOf(prices.ops));
  for (const r of roots) await step(`delete ${r.path}`, () => deleteTree(r.path));
  for (const f of flat) {
    await step(`delete ${f.coll}`, async () => {
      // read again: only this season's ids, and only what the backup holds
      const ids = (await db.collection(f.coll).listDocuments()).map((r) => r.id).filter((id) => W.flatDeletable(f.coll, id, FROM));
      requireBackedUp(ids.map((id) => `${f.coll}/${id}`));
      for (let k = 0; k < ids.length; k += 400) {
        const b = db.batch();
        for (const id of ids.slice(k, k + 400)) b.delete(db.doc(`${f.coll}/${id}`));
        await b.commit();
      }
      return `${ids.length} documents`;
    });
  }
  for (const w of profileWalks) {
    await step(`delete ${w.path}`, async () => {
      const note = await deleteTree(w.path);
      await db.doc(`avatarRateLimits/${w.path.split('/')[1]}`).delete();
      return note;
    });
  }
  // sign-ins cannot be restored by a rollback: only once everything before them went in clean
  stopIfFailed('No sign-in was deleted and the season switch was NOT made.');
  if (authDeletes.length && (production || deps.auth)) {
    await step(`delete ${authDeletes.length} sign-ins`, async () => {
      let ok = 0;
      const errors = [];
      for (let k = 0; k < authDeletes.length; k += 1000) {
        const r = await (deps.auth ? deps.auth.deleteUsers(authDeletes.slice(k, k + 1000)) : admin.auth().deleteUsers(authDeletes.slice(k, k + 1000)));
        ok += r.successCount;
        for (const e of r.errors) errors.push(e.error.code);
      }
      if (errors.length) throw new Error(`${errors.length} sign-in(s) not deleted (${[...new Set(errors)].join(', ')}); ${ok} deleted`);
      return `${ok} deleted`;
    });
  }
  // the season switch waits for a clean run: a team left behind must not wake up in the new season
  stopIfFailed('The season switch was NOT made.');
  if (sw.calendarOps.length) {
    await step(`calendar (${sw.calendarOps.length} races)`, () => batchOf(sw.calendarOps.map((op) => ({ ...op, data: { ...op.data, schedule: Object.fromEntries(Object.entries(op.data.schedule).map(([k, v]) => [k, ts(v)])) } }))));
  }
  stopIfFailed('The calendar was not written and the season switch was NOT made.');
  await step('season switch', () => batchOf(sw.switchOps.map((op) => (op.path === `seasons/${TO}`
    ? { ...op, data: { ...op.data, startDate: op.data.startDate ? ts(op.data.startDate) : null, endDate: op.data.endDate ? ts(op.data.endDate) : null } } : op))));
  stopIfFailed('The season switch failed.');
  // the market cache still holds last season's prices; not a failure of the wipe if this does not work
  try { await lib('cache/marketCache.js').rebuildMarketCache(); console.log('  ✔ market cache rebuilt'); } catch (e) {
    console.log(`  !! the market cache was not rebuilt (${e.message}). The app shows last season's prices until the scheduled refresh runs (within 30 minutes); the server already charges the new ones.`);
  }
  console.log(`\n== done: ${roots.length} teams and leagues, ${flat.reduce((n, f) => n + f.ids.length, 0)} other documents, ${profileWalks.length} test profiles, ${production || deps.auth ? authDeletes.length : 0} sign-ins deleted; ${prices.ops.length} prices; ${sw.newRaces.length} races; config/app.currentSeason = ${TO}`);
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
