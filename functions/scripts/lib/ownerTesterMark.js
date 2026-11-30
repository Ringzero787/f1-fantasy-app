// The owner's temporary store-tester mark, so the owner can make the Charter and slot-pack store
// TEST purchases (Play license tester, Apple Sandbox / TestFlight) that the server only honours for
// a marked account (functions/src/purchases/validatePurchase.ts, F-164 `testAccount`).
//
// Shared by markOwnerTester.js (on) and unmarkOwnerTester.js (off). Nothing here connects at import:
// the callers pass in firebase-admin after their own initAdmin.
//
// The owner is found by the `admin` custom claim (setAdminClaim), never by a uid or address in this
// public repo. Exactly one such account must exist, or nothing is written.
//
// The mark carries REASON, and `off` removes only a mark with that reason: a store tester or App
// Review account marked by markTestAccounts.js keeps its mark.
const REASON = 'owner-charter-test';

async function findOwner(admin) {
  const found = [];
  let token;
  do {
    const page = await admin.auth().listUsers(1000, token);
    for (const u of page.users) if (u.customClaims && u.customClaims.admin === true) found.push(u.uid);
    token = page.pageToken;
  } while (token);
  return found;
}

/** mode: 'on' | 'off'. Prints what it would do; writes only with apply. */
async function run(admin, mode, apply) {
  if (mode !== 'on' && mode !== 'off') throw new Error(`mode must be on or off, got ${mode}`);
  const owners = await findOwner(admin);
  if (owners.length !== 1) {
    console.log(`Refusing: expected exactly one account with the admin claim, found ${owners.length}.`);
    process.exit(3);
  }
  const uid = owners[0];
  const ref = admin.firestore().collection('users').doc(uid);
  const snap = await ref.get();
  if (!snap.exists) {
    console.log(`Refusing: the admin account ${uid.slice(0, 6)}… has no users document.`);
    process.exit(3);
  }
  const mark = snap.data().testAccount;
  const ours = !!mark && typeof mark === 'object' && mark.reason === REASON;
  console.log(`admin account ${uid.slice(0, 6)}…: testAccount ${mark ? JSON.stringify({ reason: mark.reason || null }) : 'none'}`);

  if (mode === 'on') {
    if (mark) { console.log('already marked: nothing to do'); return; }
    console.log(`would set users/${uid.slice(0, 6)}….testAccount = { reason: '${REASON}', markedAt, by: 'markOwnerTester' }`);
    if (!apply) { console.log('dry run: pass --apply to write'); return; }
    await ref.update({ testAccount: { reason: REASON, markedAt: admin.firestore.FieldValue.serverTimestamp(), by: 'markOwnerTester' } });
  } else {
    if (!mark) { console.log('not marked: nothing to do'); return; }
    if (!ours) {
      console.log(`Refusing: the mark's reason is not '${REASON}', so this script did not set it; leaving it.`);
      process.exit(3);
    }
    console.log(`would delete users/${uid.slice(0, 6)}….testAccount`);
    if (!apply) { console.log('dry run: pass --apply to write'); return; }
    await ref.update({ testAccount: admin.firestore.FieldValue.delete() });
  }
  const after = (await ref.get()).data().testAccount;
  console.log(`read back: testAccount ${after ? JSON.stringify({ reason: after.reason || null }) : 'none'}`);
}

module.exports = { run, REASON };
