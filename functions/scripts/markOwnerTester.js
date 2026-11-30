// Marks the owner (the one account with the admin claim) as a store tester, so the owner's Charter and slot-pack store TEST purchases are honoured. Undo with unmarkOwnerTester.js.
// Dry run by default; --apply writes. Run through the uc-script op kind with backup=config/app;
// never back up or roll back `users` (see lib/ownerTesterMark.js for why, and for what the mark does).
// The logic is in lib/ownerTesterMark.js.
const admin = require('firebase-admin');
const path = require('path');

const EXPECTED_PROJECT = 'f1-app-18077';

// Nothing happens on import: the key read and initializeApp sit in initAdmin, which only the
// require.main guard at the foot calls (scripts/seedGuards.test.js holds every op script to this).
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
}

if (require.main === module) {
  initAdmin();
  const { run } = require(path.join(__dirname, 'lib', 'ownerTesterMark.js'));
  run(admin, 'on', process.argv.includes('--apply')).then((r) => process.exit(r && r.refused ? 3 : 0)).catch((e) => { console.error(e.message); process.exit(1); });
}
