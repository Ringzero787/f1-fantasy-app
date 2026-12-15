// F-197: demo accounts for the owner and Ben — email-and-password sign-ins with an Undercut profile,
// marked `testAccount: { reason: 'demo' }` so the admin counts leave them out and the season wipe
// (F-196) keeps them (it deletes only the three store-test kinds).
//
// The accounts are ACCOUNTS below. Raise a `uc-script` op with script=demoAccounts.js and
// backup=users/<uid>,… (the dry run prints that line). Dry run by default.
//
// `--apply` creates the sign-ins that do not exist yet, each with a random password, and writes the
// passwords to a file on this machine, never to the log and never to the ops share (file modes do
// not hold there, so anyone with the share could read them):
//   ~/.config/aidlc/demo-accounts/credentials-<time>.txt   (DEMO_CREDENTIALS_DIR overrides the folder)
// An account that already exists is left alone: its password is not reset and nothing is written for it.
// To retire one, delete the sign-in in the Firebase console: `onUserDeleted` removes its profile and teams.
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const EXPECTED_PROJECT = 'f1-app-18077';
const CREDENTIALS_DIR = process.env.DEMO_CREDENTIALS_DIR || path.join(require('os').homedir(), '.config', 'aidlc', 'demo-accounts');
const MARK_REASON = 'demo';

// Fixed uids, so the op's backup can name the profile documents before they exist. The addresses
// are on the owner's domain and are sign-in names only. They are created unverified, so the Charter
// mails (the one sender that does not skip test accounts) treat them as unvouched and send nothing;
// broadcasts and the season notice skip a marked account.
//
// WHAT THE MARK ALSO DOES: any `testAccount` mark is treated as a store tester by the purchase code
// (functions/src/purchases/validatePurchase.ts) and by the Charter offer (src/simple/grid/charter.ts).
// A demo account therefore sees the Charter offer on Android even while the sale is closed, and a
// store SANDBOX purchase made from one is granted. A real-money purchase from one while the sale is
// closed is recorded but not applied, and needs a refund: do not buy with these accounts.
const ACCOUNTS = [
  { uid: 'demo-owner-1', email: 'undercut.demo1@humannpc.com', displayName: 'Demo Owner 1' },
  { uid: 'demo-owner-2', email: 'undercut.demo2@humannpc.com', displayName: 'Demo Owner 2' },
  { uid: 'demo-ben-1', email: 'undercut.demo3@humannpc.com', displayName: 'Demo Ben 1' },
  { uid: 'demo-ben-2', email: 'undercut.demo4@humannpc.com', displayName: 'Demo Ben 2' },
];

/** 20 characters from an alphabet with no look-alikes (no 0/O, 1/l/I), by rejection so every character is equally likely. */
function newPassword(bytes = crypto.randomBytes) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < 20) {
    for (const b of bytes(32)) {
      if (b < 256 - (256 % alphabet.length) && out.length < 20) out += alphabet[b % alphabet.length];
    }
  }
  return out;
}

/**
 * Which accounts to create. `existing` are the uids and emails Firebase Auth already holds;
 * `marked` the uids whose profile exists and carries the demo mark. A sign-in whose profile is
 * missing or unmarked (an earlier run died between the two writes, or the app made a plain profile
 * at first sign-in) is repaired: without the mark it counts as a real player. Pure.
 */
function planDemo(accounts, existing, marked = accounts.map((a) => a.uid)) {
  const uids = new Set(existing.map((e) => e.uid)), emails = new Set(existing.map((e) => e.email).filter(Boolean)); // Firebase stores addresses in lower case, as ACCOUNTS are
  const create = [], keep = [], clash = [], repair = [];
  for (const a of accounts) {
    if (uids.has(a.uid)) (marked.includes(a.uid) ? keep : repair).push(a);
    else if (emails.has(a.email)) clash.push(a); // the address belongs to another sign-in: never touch it
    else create.push(a);
  }
  return { create, keep, clash, repair };
}

/** The profile the app would have written at first sign-in, plus the mark. */
function profileOf(a, now) {
  return { email: a.email, displayName: a.displayName, createdAt: now, updatedAt: now, settings: { notifications: true, darkMode: false }, testAccount: { reason: MARK_REASON, markedAt: now, by: 'F-197' } };
}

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

async function run(apply) {
  const existing = [];
  for (const a of ACCOUNTS) {
    for (const find of [() => admin.auth().getUser(a.uid), () => admin.auth().getUserByEmail(a.email)]) {
      try { const u = await find(); existing.push({ uid: u.uid, email: u.email }); } catch (e) { if (e.code !== 'auth/user-not-found') throw e; }
    }
  }
  const marked = [];
  for (const a of ACCOUNTS) {
    const p = (await db.doc(`users/${a.uid}`).get()).data();
    if (p && p.testAccount && p.testAccount.reason === MARK_REASON) marked.push(a.uid);
  }
  const plan = planDemo(ACCOUNTS, existing, marked);
  console.log(`DEMO ACCOUNTS · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  for (const a of plan.create) console.log(`  create  ${a.uid.padEnd(14)} ${a.displayName}`);
  for (const a of plan.keep) console.log(`  exists  ${a.uid.padEnd(14)} ${a.displayName} (left alone; password not reset)`);
  for (const a of plan.repair) console.log(`  repair  ${a.uid.padEnd(14)} ${a.displayName} (sign-in exists; its profile is missing or unmarked — password not reset)`);
  for (const a of plan.clash) console.log(`  REFUSED ${a.uid.padEnd(14)} its address already belongs to another sign-in`);
  console.log(`  op backup: backup=${ACCOUNTS.map((a) => `users/${a.uid}`).join(',')}`);
  if (plan.clash.length) throw new Error(`${plan.clash.length} address(es) already in use by another sign-in: change them in ACCOUNTS`);
  if (!plan.create.length && !plan.repair.length) { console.log('  nothing to do'); return; }
  if (!apply) { console.log(`  dry run: nothing written (add --apply). Passwords will go to ${CREDENTIALS_DIR}, not to this log.`); return; }

  const now = admin.firestore.FieldValue.serverTimestamp();
  for (const a of plan.repair) {
    // merge: keep whatever the app wrote, add the mark (a client cannot set it)
    await db.doc(`users/${a.uid}`).set({ email: a.email, displayName: a.displayName, updatedAt: now, testAccount: { reason: MARK_REASON, markedAt: now, by: 'F-197' } }, { merge: true });
    console.log(`  ✔ ${a.uid} profile marked`);
  }
  if (!plan.create.length) return;

  fs.mkdirSync(CREDENTIALS_DIR, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(CREDENTIALS_DIR);
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== process.getuid() || (st.mode & 0o077) !== 0) {
    throw new Error(`refusing to write passwords: ${CREDENTIALS_DIR} must be a real folder owned by this user and closed to others (chmod 700), or point DEMO_CREDENTIALS_DIR at one`);
  }
  const file = path.join(CREDENTIALS_DIR, `credentials-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`);
  fs.writeFileSync(file, `Undercut demo accounts, created ${new Date().toISOString()}\nSign in with email and password in the app or on Pit Wall. Do not buy anything with these accounts.\n`, { mode: 0o600, flag: 'wx' });
  let made = 0;
  try {
    for (const a of plan.create) {
      const password = newPassword();
      // the password is saved before the sign-in exists and confirmed after: a sign-in whose password was never written down is useless
      fs.appendFileSync(file, `\n${a.displayName}\n  email:    ${a.email}\n  password: ${password}\n`);
      await admin.auth().createUser({ uid: a.uid, email: a.email, password, displayName: a.displayName, emailVerified: false });
      await db.doc(`users/${a.uid}`).set(profileOf(a, now), { merge: true });
      fs.appendFileSync(file, '  created:  yes\n');
      made++;
      console.log(`  ✔ ${a.uid}`);
    }
  } finally {
    console.log(`  ${made} of ${plan.create.length} created. Passwords: ${file}${made < plan.create.length ? ' (an entry without "created: yes" was not made, or has no profile yet: run the op again)' : ''}`);
  }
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

module.exports = { planDemo, profileOf, newPassword, ACCOUNTS, MARK_REASON };
