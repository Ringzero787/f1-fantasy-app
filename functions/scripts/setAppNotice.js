// F-197: write (or clear) the Team panel notice banner, `config/app.notice` (F-174; the app parses
// it in src/simple/grid/notice.ts and shows nothing if anything about it is malformed).
//
// The notice is DESIRED below: edit it, commit, then raise a `uc-script` op with
// script=setAppNotice.js and backup=config/app. `DESIRED = null` clears the banner.
// __tests__/simple/appNoticeOp.test.ts runs DESIRED through the app's own parser, so a notice the app would
// drop cannot be committed.
//
// Dry run by default: prints what is live and what would be written. `--apply` merges only the
// `notice` key, so the version gate, the Moonshot block and everything else in config/app survive.
const EXPECTED_PROJECT = 'f1-app-18077';

/**
 * The owner's "coming soon" for the 2027 season (2026-12-15). Applied right after the season wipe
 * (F-196). It ends when round 1's first practice starts. Builds from 2.9.0 show it; all three
 * stores are on 2.11.0.
 * 2026-12-31: the "build your team any time" line went, because builds with the coming-soon gate
 * (F-207) do not let a player do that. The id stays, so nobody who closed the banner sees it again.
 */
const DESIRED = {
  id: 'season-2027-coming-soon',
  title: '2027 season coming soon',
  body: 'Undercut has been reset for 2027: new prices, a fresh $1,000 and every team starting level. Round 1 is Bahrain on 14 March.',
  tone: 'info',
  until: '2027-03-12T11:30:00Z',
};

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

async function run(apply, deps = {}) {
  if (deps.db) { db = deps.db; admin = deps.admin; }
  const ref = db.doc('config/app');
  const live = ((await ref.get()).data() || {}).notice;
  console.log(`APP NOTICE · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  console.log(`  live:    ${live === undefined ? '(none)' : JSON.stringify(live)}`);
  console.log(`  desired: ${DESIRED === null ? '(none: the banner is cleared)' : JSON.stringify(DESIRED)}`);
  // key order differs between the file and what Firestore returns, so compare with the keys sorted
  const canon = (v) => (v && typeof v === 'object' ? JSON.stringify(Object.keys(v).sort().map((k) => [k, v[k]])) : JSON.stringify(v ?? null));
  if (canon(live) === canon(DESIRED)) { console.log('  already as desired: nothing to write'); return false; }
  if (!apply) { console.log('  dry run: nothing written (add --apply)'); return false; }
  // update, not set: config/app must exist, and a nested merge would keep keys of an older notice
  await ref.update({ notice: DESIRED === null ? admin.firestore.FieldValue.delete() : DESIRED });
  console.log('  ✔ config/app.notice written');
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

module.exports = { run, DESIRED };
