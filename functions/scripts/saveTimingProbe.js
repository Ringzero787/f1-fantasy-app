// Save-speed probe for applyLineupSecure (F-183/F-184 follow-up, before Abu Dhabi R25).
//
// Times real lineup saves end to end, the way the app makes them: an ID token from Firebase Auth,
// then HTTPS calls to the deployed callables. It uses its own throwaway player, never a real one.
//
// Dry run (default): reads only. Checks no race weekend is under way, picks the drivers and
// constructor it would buy, confirms the web API key can be read, and prints the plan.
//
// --apply:
//   1. creates Auth user `saveprobe-<UTC stamp>` (no email, no password: it can only sign in with a
//      custom token this script mints), and users/{uid} marked `testAccount` so no count includes it;
//   2. warms applyLineupSecure, creates a solo team (createTeamSecure, no league), saves a full
//      lineup (5 drivers + constructor), then makes SWAPS one-driver swaps, timing every call;
//   3. ALWAYS (finally) deletes the team with its subcollections, users/{uid}, and the Auth user,
//      then checks nothing with that uid is left. onUserDeleted would also cascade; this does not
//      rely on it.
// Nothing outside that uid's own documents is written. The `backup` op param is required by the
// uc-script kind; use config/app, which this script only reads.
//
// Prints per-call client wall-clock milliseconds; the server's own `ms` is in the
// "applyLineupSecure saved" log line (appVersion "probe").
const admin = require('firebase-admin');

const EXPECTED_PROJECT = 'f1-app-18077';
const REGION = 'us-central1';
const SWAPS = 5;
const SLOW_MS = 2000;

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

/** The public web API key (the one the app ships), read through the Firebase Management API. */
async function webApiKey() {
  const token = (await admin.app().options.credential.getAccessToken()).access_token;
  const headers = { Authorization: `Bearer ${token}` };
  const base = `https://firebase.googleapis.com/v1beta1/projects/${EXPECTED_PROJECT}/webApps`;
  const apps = await (await fetch(base, { headers })).json();
  const appId = apps.apps && apps.apps[0] && apps.apps[0].appId;
  if (!appId) throw new Error('no web app registered on the project');
  const cfg = await (await fetch(`${base}/${appId}/config`, { headers })).json();
  if (!cfg.apiKey) throw new Error('web app config has no apiKey');
  return cfg.apiKey;
}

async function idTokenFor(uid, apiKey) {
  const custom = await admin.auth().createCustomToken(uid);
  const r = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${apiKey}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  const j = await r.json();
  if (!j.idToken) throw new Error(`custom-token sign-in failed: ${JSON.stringify(j.error || j).slice(0, 200)}`);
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

/** Cheapest active drivers and constructor: what the probe buys. */
async function pickRoster() {
  const byPrice = (a, b) => a.price - b.price;
  const drivers = (await db.collection('drivers').get()).docs
    .map((d) => ({ id: d.id, price: d.data().price, active: d.data().isActive }))
    .filter((d) => d.active !== false && typeof d.price === 'number').sort(byPrice);
  const ctor = (await db.collection('constructors').get()).docs
    .map((d) => ({ id: d.id, price: d.data().price, active: d.data().isActive }))
    .filter((d) => d.active !== false && typeof d.price === 'number').sort(byPrice)[0];
  if (drivers.length < 7 || !ctor) throw new Error('not enough active drivers/constructors priced');
  return { five: drivers.slice(0, 5), spares: drivers.slice(5, 7), ctor };
}

const CLIENT = { version: 'probe', platform: 'probe' };

async function cleanup(uid) {
  const teams = await db.collection('fantasyTeams').where('userId', '==', uid).get();
  for (const t of teams.docs) await db.recursiveDelete(t.ref);
  await db.collection('users').doc(uid).delete();
  await admin.auth().deleteUser(uid).catch((e) => { if (e.code !== 'auth/user-not-found') throw e; });
  const left = (await db.collection('fantasyTeams').where('userId', '==', uid).get()).size
    + ((await db.collection('users').doc(uid).get()).exists ? 1 : 0);
  console.log(left === 0 ? `cleanup: ${uid} removed (team, user doc, Auth user)` : `CLEANUP INCOMPLETE: ${left} documents left for ${uid}`);
  return left === 0;
}

async function run(apply) {
  // The same test as liveLockState (functions/src/locks/lockState.ts): a weekend is under way while
  // config/lockState names a race and its aceLockUntil is still ahead.
  const lock = await db.collection('config').doc('lockState').get();
  const lockData = lock.exists ? lock.data() : null;
  const until = lockData && lockData.aceLockUntil;
  if (lockData && lockData.raceId && until && typeof until.toMillis === 'function' && until.toMillis() > Date.now()) {
    console.log(`Refusing: race ${lockData.raceId} weekend is under way (config/lockState until ${until.toDate().toISOString()}).`);
    process.exit(3);
  }
  const roster = await pickRoster();
  const apiKey = await webApiKey();
  console.log(`web API key: readable (${apiKey.length} chars)`);
  console.log(`plan: warm-up, create solo team, full save [${roster.five.map((d) => d.id).join(', ')}] + ${roster.ctor.id}, then ${SWAPS} one-driver swaps between ${roster.five[4].id} and ${roster.spares[0].id}/${roster.spares[1].id}`);
  if (!apply) { console.log('dry run: pass --apply to create the probe player, save, and delete it'); return; }

  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
  const uid = `saveprobe-${stamp}`;
  const timings = [];
  let ok = true;
  try {
    await admin.auth().createUser({ uid, displayName: 'Save Probe' });
    await db.collection('users').doc(uid).set({
      displayName: 'Save Probe', createdAt: admin.firestore.FieldValue.serverTimestamp(),
      testAccount: { reason: 'save-probe', markedAt: admin.firestore.FieldValue.serverTimestamp(), by: 'saveTimingProbe' },
    });
    console.log(`created ${uid}`);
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

  const saves = timings.filter((t) => t.label.startsWith('save') && t.ok).map((t) => t.ms).sort((a, b) => a - b);
  if (saves.length) {
    const med = saves[Math.floor(saves.length / 2)];
    console.log(`saves: ${saves.length} ok, min ${saves[0]} ms, median ${med} ms, max ${saves[saves.length - 1]} ms (slow = over ${SLOW_MS} ms: ${saves.filter((m) => m > SLOW_MS).length})`);
  }
  if (!ok) process.exit(1);
}

if (require.main === module) {
  initAdmin();
  run(process.argv.includes('--apply')).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}
