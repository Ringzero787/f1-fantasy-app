// F-207: switch the "coming soon" gate, `config/app.comingSoon` (the app reads it in
// src/utils/comingSoon.ts: only a literal `{ enabled: true }` puts the screen up).
//
// The state is DESIRED below: edit it, commit, then raise a `uc-script` op with
// script=setComingSoon.js and backup=config/app.
//
// While it is on, a signed-in player on a build with F-207 (2.12.0 from vc89) sees one screen
// saying the season has not opened. Admins and the demo accounts (F-197) get past it. Older builds
// never show it, and the server refuses nothing: it is a screen, not a lock.
//
// Dry run by default: prints what is live and what would be written. `--apply` writes only the
// `comingSoon` key, so the version gate, the notice and everything else in config/app survive.
const EXPECTED_PROJECT = 'f1-app-18077';

/** The owner's decision of 2026-12-17: on until the 2027 season is opened to players. */
const DESIRED = { enabled: true };

let db;
let admin;
function initAdmin() {
  admin = require('firebase-admin');
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

/** Pure: DESIRED must be exactly `{ enabled: <boolean> }`, so a typo cannot ship as "off". */
function desiredProblem(d) {
  if (typeof d !== 'object' || d === null || Array.isArray(d)) return 'DESIRED must be an object';
  const keys = Object.keys(d);
  if (keys.length !== 1 || keys[0] !== 'enabled') return 'DESIRED must have the one key "enabled"';
  if (typeof d.enabled !== 'boolean') return 'DESIRED.enabled must be true or false';
  return null;
}

async function run(apply, deps = {}) {
  if (deps.db) { db = deps.db; admin = deps.admin; }
  const desired = deps.desired || DESIRED;
  const problem = desiredProblem(desired);
  if (problem) throw new Error(`${problem}. Nothing was written.`);
  const ref = db.doc('config/app');
  const live = ((await ref.get()).data() || {}).comingSoon;
  console.log(`COMING SOON GATE · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  console.log(`  live:    ${live === undefined ? '(none: the gate is off)' : JSON.stringify(live)}`);
  console.log(`  desired: ${JSON.stringify(desired)} (${desired.enabled ? 'players see the coming-soon screen; admins and demo accounts do not' : 'the gate is off'})`);
  if (live && typeof live === 'object' && Object.keys(live).length === 1 && live.enabled === desired.enabled) { console.log('  already as desired: nothing to write'); return false; }
  if (!apply) { console.log('  dry run: nothing written (add --apply)'); return false; }
  // update, not set: config/app must exist, and the whole key is replaced so nothing older survives in it
  await ref.update({ comingSoon: { enabled: desired.enabled } });
  console.log('  ✔ config/app.comingSoon written');
  return true;
}

function cli(argv) {
  const unknown = argv.filter((a) => a !== '--apply');
  if (unknown.length) { console.error(`"${unknown[0]}" is not a flag this script understands. Nothing was written.`); process.exit(2); }
  initAdmin();
  return run(argv.includes('--apply'));
}

if (require.main === module) {
  cli(process.argv.slice(2)).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { run, desiredProblem, DESIRED };
