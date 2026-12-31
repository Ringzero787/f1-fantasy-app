// F-157 follow-up: remove `config/gameRules.sprintRounds`, last season's sprint list.
//
// The app fills an unset list from the current season's race documents (withSeasonShape in
// src/services/remoteConfig.service.ts), and a value in the document wins over them. The season wipe
// left 2026's list behind, so it said rounds 2, 6, 7, 11, 14 and 18 while 2027 opens with a sprint.
// Nothing reads the list for scoring or locks today (those use each race's own hasSprint); removing
// it, rather than writing 2027's, means it cannot go stale again.
//
// Raise a `uc-script` op with script=clearSprintRounds.js and backup=config/gameRules.
// Dry run by default. `--apply` deletes only that one field.
const EXPECTED_PROJECT = 'f1-app-18077';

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
  const ref = db.doc('config/gameRules');
  const live = ((await ref.get()).data() || {}).sprintRounds;
  const season = ((await db.doc('config/app').get()).data() || {}).currentSeason;
  if (!season) throw new Error('config/app.currentSeason is not set. Nothing was written.');
  const races = await db.collection('races').where('seasonId', '==', season).get();
  const calendar = races.docs.map((d) => d.data())
    .filter((r) => r.hasSprint === true && r.status !== 'cancelled')
    .map((r) => r.round).sort((a, b) => a - b);
  console.log(`SPRINT ROUNDS · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  console.log(`  config/gameRules.sprintRounds: ${live === undefined ? '(not set)' : JSON.stringify(live)}`);
  console.log(`  the ${season} calendar says:     ${JSON.stringify(calendar)}`);
  // without a calendar the app would have nothing to fill the list from
  if (calendar.length === 0) throw new Error(`No sprint found in the ${season} calendar. Nothing was written.`);
  if (live === undefined) { console.log('  already clear: nothing to write'); return false; }
  if (!apply) { console.log('  dry run: nothing written (add --apply to remove the field)'); return false; }
  await ref.update({ sprintRounds: admin.firestore.FieldValue.delete() });
  console.log('  ✔ config/gameRules.sprintRounds removed');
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

module.exports = { run };
