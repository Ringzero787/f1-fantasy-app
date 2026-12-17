// F-206: delete the store robots' accounts, with what they left behind.
//
// Every store upload brings a burst of automated sign-ins (Google's pre-launch testers, Amazon's
// reviewers). F-164 marks them so counts leave them out; this deletes them, which the owner asked
// for on 2026-12-17 after one of them invited him to a league it then deleted.
//
// Who is deleted: an account the F-164 classifier (lib/users/testAccounts.js) calls a store tester,
// or whose profile already carries one of its three marks, AND that passes every check in
// planPrune below. Anything the script is not sure about stays and is counted under the reason it
// stayed. A real player is never the cheap mistake here: a robot left behind costs nothing.
//
// What is deleted, in this order:
//   1. leagues a robot owns, with everything below them. Only when every member is also being
//      deleted; otherwise the owner and the league both stay.
//   2. invite records whose league no longer exists (a deleted league leaves them behind, and they
//      hold the invited address).
//   3. the sign-ins. The app's own account-deletion trigger (functions/src/users/deleteUserData.ts)
//      then removes the profile, teams, memberships, notifications and avatars, exactly as it does
//      when a player deletes their account.
//
// Dry run by default: prints counts and uid prefixes, never a name or an address. `--apply` writes.
// Run it through the uc-script op kind (backup=users,fantasyTeams,leagues). A deleted sign-in
// cannot be restored by the rollback; the backup returns documents only.
const admin = require('firebase-admin');
const path = require('path');

const EXPECTED_PROJECT = 'f1-app-18077';
/** uids that are never deleted, whatever they look like. */
const KEEP = new Set([]);
/** The marks F-164 writes for a store's own testers. The demo mark and the owner's mark are not among them. */
const STORE_REASONS = ['tester-farm', 'test-lab', 'store-reviewer'];
/**
 * An account younger than this stays. The classifier's test is "never came back after the first
 * day", and that says nothing about an account that has not had its first day yet.
 */
const MIN_AGE_MS = 48 * 3600 * 1000;

const ms = (s) => (s ? Date.parse(s) || 0 : 0);
const hasKeys = (o) => !!o && typeof o === 'object' && Object.keys(o).length > 0;

/**
 * Pure: who goes and who stays.
 *   accounts  [{ uid, email, displayName, createdMs, lastActiveMs, hasClaims, disabled }] from Auth
 *   profiles  { uid: users document data } (absent for a sign-in with no profile)
 *   leagues   [{ id, ownerId, memberIds: [uid] }]
 *   buyers    Set of uids named by a purchase
 *   classify  lib/users/testAccounts.js testAccountReason
 * Returns { remove: [{ uid, reason }], leagues: [id], kept: { why: count } }.
 */
function planPrune({ accounts, profiles, leagues, buyers, classify, now, keep = KEEP }) {
  const kept = {};
  const stay = (why) => { kept[why] = (kept[why] || 0) + 1; };
  const candidates = new Map();
  for (const a of accounts) {
    const p = profiles[a.uid];
    const mark = p && p.testAccount;
    const markReason = mark && typeof mark === 'object' ? mark.reason : null;
    const reason = STORE_REASONS.includes(markReason)
      ? markReason
      : classify({ email: a.email || (p && p.email), displayName: a.displayName || (p && p.displayName), createdMs: a.createdMs, lastActiveMs: a.lastActiveMs });
    if (!reason) continue; // a player, or nobody we recognise: not counted, not touched
    // a mark that is not a store tester's (demo, the owner's test mark, a hand-set true) wins over the classifier
    if (mark && !STORE_REASONS.includes(markReason)) { stay('marked for another purpose'); continue; }
    if (keep.has(a.uid)) { stay('on the keep list'); continue; }
    if (a.hasClaims || (p && p.isAdmin)) { stay('admin or other claim'); continue; }
    if (p && (hasKeys(p.pass) || p.pass === true || p.pwRevoked || hasKeys(p.charterAccess) || p.charterAccess === true)) { stay('holds a pass or Charter access'); continue; }
    if (buyers.has(a.uid)) { stay('named by a purchase'); continue; }
    if (!a.createdMs || now - a.createdMs < MIN_AGE_MS) { stay('younger than 48 hours'); continue; }
    if (a.lastActiveMs - a.createdMs >= 24 * 3600 * 1000) { stay('came back after the first day'); continue; }
    candidates.set(a.uid, reason);
  }

  // a robot that shares a league with anyone who is staying stays too, and so does the league.
  // Repeated until nothing changes: dropping one candidate can make another league mixed.
  let changed = true;
  while (changed) {
    changed = false;
    for (const l of leagues) {
      const people = [...new Set([l.ownerId, ...l.memberIds].filter(Boolean))];
      const inside = people.filter((u) => candidates.has(u));
      if (inside.length === 0 || inside.length === people.length) continue;
      for (const u of inside) { candidates.delete(u); stay('shares a league with a player'); changed = true; }
    }
  }
  const doomed = leagues.filter((l) => l.ownerId && candidates.has(l.ownerId)).map((l) => l.id);
  return { remove: [...candidates].map(([uid, reason]) => ({ uid, reason })), leagues: doomed, kept };
}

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

async function read() {
  const { testAccountReason } = require(path.join(__dirname, '..', 'lib', 'users', 'testAccounts.js'));
  const accounts = [];
  let token;
  do {
    const page = await admin.auth().listUsers(1000, token);
    for (const u of page.users) {
      accounts.push({
        uid: u.uid, email: u.email, displayName: u.displayName, disabled: u.disabled,
        createdMs: ms(u.metadata.creationTime),
        lastActiveMs: Math.max(ms(u.metadata.lastSignInTime), ms(u.metadata.lastRefreshTime)),
        hasClaims: hasKeys(u.customClaims),
      });
    }
    token = page.pageToken;
  } while (token);
  const profiles = Object.fromEntries((await db.collection('users').get()).docs.map((d) => [d.id, d.data()]));
  // listDocuments: a league that exists only as the parent of its subcollections still counts
  const leagues = [];
  for (const ref of await db.collection('leagues').listDocuments()) {
    const [doc, members] = await Promise.all([ref.get(), ref.collection('members').get()]);
    leagues.push({ id: ref.id, ownerId: doc.exists ? doc.data().ownerId : null, memberIds: members.docs.map((m) => m.data().userId || m.id) });
  }
  const buyers = new Set();
  for (const d of (await db.collection('purchases').get()).docs) {
    const p = d.data();
    for (const u of [p.userId, p.uid, p.ownerId]) if (typeof u === 'string') buyers.add(u);
  }
  const leagueIds = new Set(leagues.map((l) => l.id));
  const orphanInvites = (await db.collectionGroup('invites').get()).docs
    .filter((d) => d.ref.parent.parent && d.ref.parent.parent.parent.id === 'leagues' && !leagueIds.has(d.ref.parent.parent.id))
    .map((d) => d.ref);
  return { accounts, profiles, leagues, buyers, classify: testAccountReason, orphanInvites };
}

async function run(apply) {
  const input = await read();
  const plan = planPrune({ ...input, now: Date.now() });
  const teams = new Map();
  for (const r of plan.remove) teams.set(r.uid, (await db.collection('fantasyTeams').where('userId', '==', r.uid).count().get()).data().count);

  const byReason = {};
  for (const r of plan.remove) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  console.log(`sign-ins: ${input.accounts.length}; profiles: ${Object.keys(input.profiles).length}; leagues: ${input.leagues.length}`);
  console.log(`to delete: ${plan.remove.length} account(s) ${JSON.stringify(byReason)}, ${plan.leagues.length} league(s) they own, ${input.orphanInvites.length} invite record(s) of deleted leagues`);
  console.log(`recognised as store testers but kept: ${JSON.stringify(plan.kept)}`);
  const created = new Map(input.accounts.map((a) => [a.uid, a.createdMs]));
  for (const r of plan.remove) {
    console.log(`  delete ${r.uid.slice(0, 6)}… ${r.reason}, signed up ${new Date(created.get(r.uid)).toISOString().slice(0, 10)}, ${input.profiles[r.uid] ? 'profile' : 'no profile'}, ${teams.get(r.uid)} team(s)`);
  }
  for (const id of plan.leagues) console.log(`  delete league ${id.slice(0, 6)}…`);
  if (!apply) { console.log('dry run: pass --apply to write'); return; }

  for (const id of plan.leagues) await db.recursiveDelete(db.collection('leagues').doc(id));
  console.log(`deleted ${plan.leagues.length} league(s)`);
  for (const ref of input.orphanInvites) await ref.delete();
  console.log(`deleted ${input.orphanInvites.length} invite record(s)`);
  let ok = 0;
  const errors = [];
  // one at a time, on purpose: the bulk deleteUsers() does not fire the account-deletion trigger,
  // and the trigger is what removes the profile and the teams
  for (const r of plan.remove) {
    try { await admin.auth().deleteUser(r.uid); ok++; } catch (e) { errors.push(e.code || 'error'); }
  }
  console.log(`deleted ${ok} sign-in(s); the account-deletion trigger removes their profiles and teams within a minute or two`);
  if (errors.length) throw new Error(`${errors.length} sign-in(s) not deleted (${[...new Set(errors)].join(', ')})`);
}

if (require.main === module) {
  initAdmin();
  run(process.argv.includes('--apply')).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { planPrune, STORE_REASONS, MIN_AGE_MS };
