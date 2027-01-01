// Switch on the 2027 rules that live in config/gameRules (F-219): the automatic Ace at lock and the
// second-half table from round 13. Owner's decision of 2027-01-01. Dry run prints live beside desired;
// `--apply` writes only these keys with merge. Normally run through the uc-script op kind, which sets
// SA_KEY, backs up config/gameRules and passes --apply. To change a value in production, edit DESIRED,
// commit, and raise a new op.
const admin = require('firebase-admin');

const EXPECTED_PROJECT = 'f1-app-18077';
const DESIRED = { autoAce: true, secondHalfFromRound: 13 };

// Nothing happens on import (scripts/seedGuards.test.js holds every op script to this).
function initAdmin() {
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  return admin.firestore();
}

async function run(db, apply) {
  const ref = db.doc('config/gameRules');
  const live = (await ref.get()).data() || {};
  const changed = Object.keys(DESIRED).filter((k) => live[k] !== DESIRED[k]);
  console.log(`SEASON RULES · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  for (const k of Object.keys(DESIRED)) console.log(`  ${k}: ${live[k] === undefined ? '(not set)' : JSON.stringify(live[k])} → ${JSON.stringify(DESIRED[k])}`);
  if (changed.length === 0) { console.log('  already set: nothing to write'); return false; }
  if (!apply) { console.log('  dry run: nothing written (add --apply to write)'); return false; }
  await ref.set(DESIRED, { merge: true });
  console.log(`  ✔ written: ${changed.join(', ')}`);
  return true;
}

function cli(argv) {
  const unknown = argv.filter((a) => a !== '--apply');
  if (unknown.length) { console.error(`"${unknown[0]}" is not a flag this script understands. Nothing was written.`); process.exit(2); }
  run(initAdmin(), argv.includes('--apply')).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { DESIRED, run };

if (require.main === module) cli(process.argv.slice(2));
