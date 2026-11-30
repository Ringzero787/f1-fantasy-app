// Save-speed probe for applyLineupSecure (F-183/F-184 follow-up, before Abu Dhabi R25).
//
// Times real lineup saves end to end, the way the app makes them: an ID token from Firebase Auth,
// then HTTPS calls to the deployed callables. It uses its own throwaway player, never a real one.
//
// Dry run (default): reads only. Refuses inside a race weekend or within two hours of a lock,
// picks the drivers and constructor it would buy and checks they fit the 1000 budget, confirms the
// web API key can be read, and lists any `saveprobe-` players a killed earlier run left behind.
//
// --apply:
//   1. removes any leftover `saveprobe-` players first;
//   2. creates Auth user `saveprobe-<UTC stamp>-<random>` (no email, no password: it can only sign
//      in with a custom token this script mints), and users/{uid} marked `testAccount` so no
//      count includes it;
//   3. warms applyLineupSecure, creates a solo team (createTeamSecure, no league), saves a full
//      lineup (5 drivers + constructor), then makes SWAPS one-driver swaps, timing every call;
//   4. ALWAYS (finally) deletes the team with its subcollections, users/{uid}, and the Auth user —
//      each step tried on its own, the Auth user last — then checks nothing is left.
// Nothing outside the probe uid's own documents is written.
//
// The uc-script op kind requires a `backup` param; pass config/app, which this script only reads.
// DO NOT ROLL BACK a probe op: the rollback would put an old config/app back and would not remove
// a probe player. A run killed mid-way is cleaned up by the next --apply (step 1).
//
// Prints per-call client wall-clock milliseconds; the server's own `ms` is in the
// "applyLineupSecure saved" log line (appVersion "probe").
const admin = require('firebase-admin');
const path = require('path');
const crypto = require('crypto');

const EXPECTED_PROJECT = 'f1-app-18077';
const REGION = 'us-central1';
const PREFIX = 'saveprobe-';
const SWAPS = 5;
const BUDGET = 1000;
const SLOW_MS = 2000;
/** Refuse this long before a lock as well as during one: the probe should never meet a lock. */
const LOCK_MARGIN_MS = 2 * 60 * 60 * 1000;

// Nothing happens on import: the key read and initializeApp sit in initAdmin, which only the
// require.main guard at the foot calls (scripts/seedGuards.test.js holds every op script to this).
let db;
function initAdmin() {
  const KEY = process.env.SA_KEY;
  if (!KEY) {
    console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).');
    process.exit(2);
  }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) {
    console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`);
    process.exit(2);
  }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

async function getJson(url, headers) {
  const r = await fetch(url, { headers });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${url.replace(/\?.*/, '')}: HTTP ${r.status} ${(j.error && j.error.message) || ''}`.trim());
  return j;
}

/** The public web API key (the one the app ships), read through the Firebase Management API. */
async function webApiKey() {
  const token = (await admin.app().options.credential.getAccessToken()).access_token;
  const headers = { Authorization: `Bearer ${token}` };
  const base = `https://firebase.googleapis.com/v1beta1/projects/${EXPECTED_PROJECT}/webApps`;
  const apps = (await getJson(base, headers)).apps || [];
  const app = apps.find((a) => /undercut/i.test(a.displayName || '')) || apps[0];
  if (!app) throw new Error('no web app registered on the project');
  const cfg = await getJson(`${base}/${app.appId}/config`, headers);
  if (!cfg.apiKey) throw new Error('web app config has no apiKey');
  return { apiKey: cfg.apiKey, appName: app.displayName || app.appId };
}

async function idTokenFor(uid, apiKey) {
  const custom = await admin.auth().createCustomToken(uid);
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.idToken) throw new Error(`custom-token sign-in failed: HTTP ${r.status} ${(j.error && j.error.message) || ''}`);
  return j.idToken;
}

/** One callable over HTTPS, timed on the client. Returns { ms, ok, result | error }. */
async function call(name, data, idToken) {
  const t0 = Date.now();
  const r = await fetch(`https://${REGION}-${EXPECTED_PROJECT}.cloudfunctions.net/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ data }),
  });
  const j = await r.json().catch(() => ({}));
  const ms = Date.now() - t0;
  if (r.ok && j.result !== undefined) return { ms, ok: true, result: j.result };
  return { ms, ok: false, error: `${r.status} ${(j.error && (j.error.status + ': ' + j.error.message)) || ''}`.trim() };
}

/** Refuses (exit 3) inside a race weekend, or when a lock is due within LOCK_MARGIN_MS. */
async function assertNoLockNear() {
  const now = Date.now();
  // The same test as liveLockState (functions/src/locks/lockState.ts).
  const lock = await db.collection('config').doc('lockState').get();
  const d = lock.exists ? lock.data() : null;
  const until = d && d.aceLockUntil;
  if (d && d.raceId && until && typeof until.toMillis === 'function' && until.toMillis() > now) {
    console.log(`Refusing: race ${d.raceId} weekend is under way (config/lockState until ${until.toDate().toISOString()}).`);
    process.exit(3);
  }
  // F-020: createTeamSecure creates a team locked when a race is inside its lock window. Look
  // LOCK_MARGIN_MS ahead with the server's own helper so the probe never gets near that window.
  const { pickDueRace } = require(path.join(__dirname, '..', 'lib', 'utils', 'lockTime.js'));
  const upcoming = await db.collection('races').where('status', '==', 'upcoming').get();
  const due = pickDueRace(upcoming.docs.map((r) => ({ id: r.id, data: r.data() })), now + LOCK_MARGIN_MS);
  if (due) {
    console.log(`Refusing: race ${due.id} locks within ${LOCK_MARGIN_MS / 3600000} h (or is already in its lock window).`);
    process.exit(3);
  }
}

/** Cheapest active drivers and constructor: what the probe buys. Exits 3 if they do not fit. */
async function pickRoster() {
  const byPrice = (a, b) => a.price - b.price;
  const priced = (snap) => snap.docs
    .map((d) => ({ id: d.id, price: d.data().price, active: d.data().isActive }))
    .filter((d) => d.active !== false && typeof d.price === 'number').sort(byPrice);
  const drivers = priced(await db.collection('drivers').get());
  const ctor = priced(await db.collection('constructors').get())[0];
  if (drivers.length < 7 || !ctor) throw new Error('not enough active drivers/constructors priced');
  const five = drivers.slice(0, 5);
  const spares = drivers.slice(5, 7);
  const spent = five.reduce((s, d) => s + d.price, 0) + ctor.price;
  // A swap sells a driver for its full price (bought this window, no fee) and buys a spare.
  const worstSwap = Math.max(spares[0].price - five[4].price, spares[1].price - spares[0].price, spares[0].price - spares[1].price);
  console.log(`budget: full lineup ${spent} of ${BUDGET}, worst swap needs ${Math.max(0, worstSwap)} more`);
  if (spent > BUDGET || spent + Math.max(0, worstSwap) > BUDGET) {
    console.log('Refusing: the cheapest lineup or a swap would not fit the budget.');
    process.exit(3);
  }
  return { five, spares, ctor };
}

/** Auth users a killed earlier run left behind. */
async function leftoverProbes() {
  const found = [];
  let token;
  do {
    const page = await admin.auth().listUsers(1000, token);
    for (const u of page.users) if (u.uid.startsWith(PREFIX)) found.push(u.uid);
    token = page.pageToken;
  } while (token);
  const docs = await db.collection('users').where(admin.firestore.FieldPath.documentId(), '>=', PREFIX)
    .where(admin.firestore.FieldPath.documentId(), '<', PREFIX + '').get();
  for (const d of docs.docs) if (!found.includes(d.id)) found.push(d.id);
  return found;
}

/** Removes one probe player. Each step is tried on its own; the Auth user goes last. */
async function cleanup(uid) {
  const step = async (what, fn) => { try { await fn(); } catch (e) { console.error(`cleanup ${uid}: ${what} failed: ${e.message}`); } };
  await step('teams', async () => {
    const teams = await db.collection('fantasyTeams').where('userId', '==', uid).get();
    for (const t of teams.docs) await db.recursiveDelete(t.ref);
  });
  await step('users doc', () => db.collection('users').doc(uid).delete());
  await step('Auth user', () => admin.auth().deleteUser(uid).catch((e) => { if (e.code !== 'auth/user-not-found') throw e; }));

  let left = -1;
  try {
    const teams = (await db.collection('fantasyTeams').where('userId', '==', uid).get()).size;
    const user = (await db.collection('users').doc(uid).get()).exists ? 1 : 0;
    const auth = await admin.auth().getUser(uid).then(() => 1, (e) => { if (e.code === 'auth/user-not-found') return 0; throw e; });
    left = teams + user + auth;
  } catch (e) {
    console.error(`cleanup ${uid}: check failed: ${e.message}`);
  }
  console.log(left === 0 ? `cleanup: ${uid} removed (team, user doc, Auth user)` : `CLEANUP INCOMPLETE for ${uid}: rerun with --apply to retry`);
  return left === 0;
}

const CLIENT = { version: 'probe', platform: 'probe' };

async function run(apply) {
  await assertNoLockNear();
  const roster = await pickRoster();
  const { apiKey, appName } = await webApiKey();
  console.log(`web API key: readable from "${appName}" (${apiKey.length} chars)`);
  const stale = await leftoverProbes();
  console.log(`leftover probe players: ${stale.length ? stale.join(', ') : 'none'}`);
  console.log(`plan: warm-up, create solo team, full save [${roster.five.map((d) => d.id).join(', ')}] + ${roster.ctor.id}, then ${SWAPS} one-driver swaps: sell ${roster.five[4].id} for ${roster.spares[0].id}, then alternate ${roster.spares[0].id} and ${roster.spares[1].id}`);
  if (!apply) { console.log('dry run: pass --apply to create the probe player, save, and delete it'); return; }

  let ok = true;
  for (const uid of stale) if (!(await cleanup(uid))) ok = false;

  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const uid = `${PREFIX}${stamp}-${crypto.randomBytes(3).toString('hex')}`;
  console.log(`probe player: ${uid}`);
  const timings = [];
  try {
    await admin.auth().createUser({ uid, displayName: 'Save Probe' });
    await db.collection('users').doc(uid).set({
      displayName: 'Save Probe', createdAt: admin.firestore.FieldValue.serverTimestamp(),
      testAccount: { reason: 'save-probe', markedAt: admin.firestore.FieldValue.serverTimestamp(), by: 'saveTimingProbe' },
    });
    const idToken = await idTokenFor(uid, apiKey);

    const log = (label, r) => {
      timings.push({ label, ...r });
      console.log(`${label.padEnd(22)} ${String(r.ms).padStart(6)} ms  ${r.ok ? 'ok' : 'FAILED ' + r.error}`);
      if (!r.ok) ok = false;
    };
    log('warm-up', await call('applyLineupSecure', { warmup: true }, idToken));
    const created = await call('createTeamSecure', { name: `Save Probe ${stamp}`, leagueId: null }, idToken);
    log('createTeamSecure', created);
    if (!created.ok) throw new Error('team not created');
    if (created.result.isLocked) throw new Error('team was created locked (a race lock is due), so saves would be refused');
    const teamId = created.result.teamId;
    log('save: full lineup', await call('applyLineupSecure', {
      teamId, client: CLIENT, sellDrivers: [],
      buyDrivers: roster.five.map((d) => ({ id: d.id })), buyConstructor: { id: roster.ctor.id },
    }, idToken));
    let current = roster.five[4].id;
    for (let i = 0; i < SWAPS; i++) {
      const next = [roster.spares[0].id, roster.spares[1].id].find((id) => id !== current);
      log(`save: swap ${i + 1}`, await call('applyLineupSecure', {
        teamId, client: CLIENT, sellDrivers: [current], buyDrivers: [{ id: next }],
      }, idToken));
      current = next;
    }
  } catch (e) {
    ok = false;
    console.error(`probe stopped: ${e.message}`);
  } finally {
    if (!(await cleanup(uid))) ok = false;
  }

  const full = timings.find((t) => t.label === 'save: full lineup' && t.ok);
  if (full) console.log(`full lineup save: ${full.ms} ms`);
  const swaps = timings.filter((t) => t.label.startsWith('save: swap') && t.ok).map((t) => t.ms).sort((a, b) => a - b);
  if (swaps.length) {
    const mid = swaps.length / 2;
    const med = swaps.length % 2 ? swaps[Math.floor(mid)] : Math.round((swaps[mid - 1] + swaps[mid]) / 2);
    console.log(`swap saves: ${swaps.length} ok, min ${swaps[0]} ms, median ${med} ms, max ${swaps[swaps.length - 1]} ms`);
  }
  const slow = timings.filter((t) => t.label.startsWith('save') && t.ok && t.ms > SLOW_MS).length;
  console.log(`saves over ${SLOW_MS} ms: ${slow}`);
  if (!ok) process.exit(1);
}

if (require.main === module) {
  initAdmin();
  run(process.argv.includes('--apply')).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
