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
//
// WHILE MARKED the owner is treated like any test account: left out of sendGlobalBroadcast push and
// email, out of the season notice (it keeps a ledger, so a re-run after unmarking reaches the owner),
// and out of the admin page counts. Take the mark off as soon as the store test purchases are done,
// and never send a season notice while it is on.
//
// Op: uc-script with backup=config/app (read only here; the param is required). Do NOT back up or
// roll back `users`: that would copy every player's document to the NAS, and the rollback would
// overwrite every player's document. Undo is unmarkOwnerTester.js, never the op's rollback.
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

/**
 * mode: 'on' | 'off'. Prints what it would do; writes only with apply.
 * Returns { refused: string } when it will not act (the entry script exits 3), else { done: string }.
 */
async function run(admin, mode, apply) {
  if (mode !== 'on' && mode !== 'off') throw new Error(`mode must be on or off, got ${mode}`);
  const owners = await findOwner(admin);
  if (owners.length !== 1) return refuse(`expected exactly one account with the admin claim, found ${owners.length}`);
  const uid = owners[0];
  const ref = admin.firestore().collection('users').doc(uid);
  const snap = await ref.get();
  if (!snap.exists) return refuse(`the admin account ${uid.slice(0, 6)}… has no users document`);
  const mark = snap.data().testAccount;
  const ours = !!mark && typeof mark === 'object' && mark.reason === REASON;
  console.log(`admin account ${uid.slice(0, 6)}…: testAccount ${mark ? JSON.stringify({ reason: mark.reason || null }) : 'none'}`);

  if (mode === 'on') {
    if (mark) return done('already marked: nothing to do');
    console.log(`would set users/${uid.slice(0, 6)}….testAccount = { reason: '${REASON}', markedAt, by: 'markOwnerTester' }`);
    if (!apply) return done('dry run: pass --apply to write');
    await ref.update({ testAccount: { reason: REASON, markedAt: admin.firestore.FieldValue.serverTimestamp(), by: 'markOwnerTester' } });
  } else {
    if (!mark) return done('not marked: nothing to do');
    if (!ours) return refuse(`the mark's reason is not '${REASON}', so this script did not set it; leaving it`);
    console.log(`would delete users/${uid.slice(0, 6)}….testAccount`);
    if (!apply) return done('dry run: pass --apply to write');
    await ref.update({ testAccount: admin.firestore.FieldValue.delete() });
  }
  const after = (await ref.get()).data().testAccount;
  return done(`read back: testAccount ${after ? JSON.stringify({ reason: after.reason || null }) : 'none'}`);
}

function refuse(why) { console.log(`Refusing: ${why}.`); return { refused: why }; }
function done(what) { console.log(what); return { done: what }; }

module.exports = { run, REASON };
