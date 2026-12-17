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
// Dry run by default: prints counts and uid prefixes, never a name or an address, and saves the plan
// (uids and paths only) on the ops share. `--apply` deletes what that plan lists and is still
// deletable now; it refuses without a plan from the last 24 hours.
// Run it through the uc-script op kind (backup=users,fantasyTeams,leagues). The backup is one level
// deep: it holds the profiles, teams and league documents, not what is below them (members, invites,
// race snapshots), and a deleted sign-in cannot be restored at all. So the rollback does not undo
// an apply; the dry run is the check, and every rule in planPrune errs toward keeping.
const admin = require('firebase-admin');
const path = require('path');
const fs = require('fs');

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
/**
 * Where a dry run leaves its plan, and where an apply looks for it. An apply deletes only what the
 * last dry run listed, which is what the owner was shown: an account that became deletable since
 * (it passed 48 hours, or it is new) waits for the next dry run.
 */
const PLAN_FILE = process.env.PRUNE_PLAN_FILE || '/mnt/smb/f1-app/aidlc-ops/prune-store-testers-plan.json';
/** An apply refuses a plan older than this. */
const PLAN_MAX_AGE_MS = 24 * 3600 * 1000;

const ms = (s) => (s ? Date.parse(s) || 0 : 0);
const hasKeys = (o) => !!o && typeof o === 'object' && Object.keys(o).length > 0;

/**
 * Pure: who goes and who stays.
 *   accounts  [{ uid, email, displayName, createdMs, lastActiveMs, hasClaims, disabled }] from Auth
 *   profiles  { uid: users document data } (absent for a sign-in with no profile)
 *   leagues   [{ id, ownerId, memberIds: [uid] }]
 *   buyers    Set of uids named by a purchase
 *   scorers   Set of uids with a team that has scored points
 *   classify  lib/users/testAccounts.js testAccountReason
 * Returns { remove: [{ uid, reason }], leagues: [id], kept: { why: count } }.
 */
function planPrune({ accounts, profiles, leagues, buyers, scorers = new Set(), classify, now, keep = KEEP }) {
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
    // a team with points was in a race: whatever the address looks like, somebody played
    if (scorers.has(a.uid)) { stay('has a team that scored'); continue; }
    if (!a.createdMs) { stay('no usable sign-in time'); continue; }
    if (now - a.createdMs < MIN_AGE_MS) { stay('younger than 48 hours'); continue; }
    if (a.lastActiveMs - a.createdMs >= 24 * 3600 * 1000) { stay('came back after the first day'); continue; }
    // the classifier's own caution, which a profile that is already marked would otherwise skip
    if (!a.lastActiveMs || a.lastActiveMs < a.createdMs) { stay('no usable sign-in time'); continue; }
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
      for (const u of inside) { candidates.delete(u); stay('shares a league with someone who is staying'); changed = true; }
    }
  }
  const doomed = leagues.filter((l) => l.ownerId && candidates.has(l.ownerId)).map((l) => l.id);
  return { remove: [...candidates].map(([uid, reason]) => ({ uid, reason })), leagues: doomed, kept };
}

/**
 * Pure: the invite records whose league document is gone. `leagues` is what listDocuments() gave,
 * and that includes a deleted league for as long as anything is left below it, which an invite
 * is. So "gone" is `exists: false`, never "not listed".
 *   invites  [{ leagueId, path }]
 */
function orphanInvites(leagues, invites) {
  const live = new Set(leagues.filter((l) => l.exists).map((l) => l.id));
  return invites.filter((i) => !live.has(i.leagueId)).map((i) => i.path);
}

/**
 * Pure: an apply's plan cut down to what the dry run listed. Anything in `current` the dry run
 * did not list is returned under `unseen` and left alone.
 */
function boundToPlan(current, approved) {
  const cut = (now, ok) => { const set = new Set(ok || []); return { keep: now.filter((x) => set.has(x)), unseen: now.filter((x) => !set.has(x)) }; };
  const uids = cut(current.uids, approved.uids);
  const leagues = cut(current.leagues, approved.leagues);
  const invites = cut(current.invites, approved.invites);
  return { uids: uids.keep, leagues: leagues.keep, invites: invites.keep, unseen: uids.unseen.length + leagues.unseen.length + invites.unseen.length };
}

/** Pure: why a saved plan cannot be applied, or null. */
function planProblem(saved, now) {
  if (!saved || typeof saved !== 'object' || !Array.isArray(saved.uids) || !Array.isArray(saved.leagues) || !Array.isArray(saved.invites)) return 'no dry-run plan was found';
  const age = now - Date.parse(saved.madeAt);
  if (!(age >= 0)) return 'the dry-run plan has no usable time';
  if (age > PLAN_MAX_AGE_MS) return `the dry-run plan is ${Math.floor(age / 3600000)} hours old (limit ${PLAN_MAX_AGE_MS / 3600000})`;
  return null;
}

/** Pure: whether a league read again just before its delete still holds nobody but accounts being deleted. */
function stillRobotsOnly(league, removing) {
  const people = [...new Set([league.ownerId, ...league.memberIds].filter(Boolean))];
  return !!league.ownerId && people.every((u) => removing.has(u));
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
        uid: u.uid, email: u.email, displayName: u.displayName,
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
  for (const ref of await db.collection('leagues').listDocuments()) leagues.push(await readLeague(ref));
  const buyers = new Set();
  for (const d of (await db.collection('purchases').get()).docs) {
    const p = d.data();
    for (const u of [p.userId, p.uid, p.ownerId]) if (typeof u === 'string') buyers.add(u);
  }
  const teams = new Map();
  const scorers = new Set();
  for (const d of (await db.collection('fantasyTeams').get()).docs) {
    const t = d.data();
    if (typeof t.userId !== 'string') continue;
    teams.set(t.userId, (teams.get(t.userId) || 0) + 1);
    if (Number(t.totalPoints) > 0 || Number(t.lockedPoints) > 0) scorers.add(t.userId);
  }
  // only invites directly under a league: leagues/{id}/invites/{id}
  const invites = (await db.collectionGroup('invites').get()).docs
    .filter((d) => d.ref.path.split('/').length === 4 && d.ref.path.startsWith('leagues/'))
    .map((d) => ({ leagueId: d.ref.parent.parent.id, path: d.ref.path }));
  return { accounts, profiles, leagues, buyers, scorers, teams, classify: testAccountReason, orphans: orphanInvites(leagues, invites) };
}

async function readLeague(ref) {
  const [doc, members] = await Promise.all([ref.get(), ref.collection('members').get()]);
  return { id: ref.id, exists: doc.exists, ownerId: doc.exists ? doc.data().ownerId : null, memberIds: members.docs.map((m) => m.data().userId || m.id) };
}

async function run(apply) {
  const input = await read();
  const plan = planPrune({ ...input, now: Date.now() });

  const byReason = {};
  for (const r of plan.remove) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  console.log(`sign-ins: ${input.accounts.length}; profiles: ${Object.keys(input.profiles).length}; leagues: ${input.leagues.filter((l) => l.exists).length}`);
  console.log(`to delete: ${plan.remove.length} account(s) ${JSON.stringify(byReason)}, ${plan.leagues.length} league(s) they own, ${input.orphans.length} invite record(s) of deleted leagues`);
  console.log(`recognised as store testers but kept: ${JSON.stringify(plan.kept)}`);
  const created = new Map(input.accounts.map((a) => [a.uid, a.createdMs]));
  for (const r of plan.remove) {
    console.log(`  delete ${r.uid.slice(0, 6)}… ${r.reason}, signed up ${new Date(created.get(r.uid)).toISOString().slice(0, 10)}, ${input.profiles[r.uid] ? 'profile' : 'no profile'}, ${input.teams.get(r.uid) || 0} team(s)`);
  }
  for (const id of plan.leagues) console.log(`  delete league ${id.slice(0, 6)}…`);
  const current = { uids: plan.remove.map((r) => r.uid), leagues: plan.leagues, invites: input.orphans };

  if (!apply) {
    fs.writeFileSync(PLAN_FILE, JSON.stringify({ madeAt: new Date().toISOString(), ...current }), { mode: 0o600 });
    console.log(`dry run: nothing deleted. The plan is saved; an apply within ${PLAN_MAX_AGE_MS / 3600000} hours deletes this list and nothing that is not on it.`);
    return;
  }

  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(PLAN_FILE, 'utf8')); } catch { /* reported below */ }
  const problem = planProblem(saved, Date.now());
  if (problem) throw new Error(`Nothing was deleted: ${problem}. Run the dry run again and show it to the owner.`);
  const todo = boundToPlan(current, saved);
  if (todo.unseen) console.log(`${todo.unseen} item(s) became deletable after the dry run: left for the next run`);

  // each league is read again first: someone may have joined since the plan was made. Such a
  // league stays, and so does every account in it.
  const removing = new Set(todo.uids);
  let leaguesDeleted = 0;
  for (const id of todo.leagues) {
    const ref = db.collection('leagues').doc(id);
    const now = await readLeague(ref);
    if (!stillRobotsOnly(now, removing)) {
      for (const u of [now.ownerId, ...now.memberIds]) removing.delete(u);
      console.log(`  league ${id.slice(0, 6)}… changed since the plan: kept, with its accounts`);
      continue;
    }
    await db.recursiveDelete(ref);
    leaguesDeleted++;
  }
  console.log(`deleted ${leaguesDeleted} league(s)`);
  for (const p of todo.invites) await db.doc(p).delete();
  console.log(`deleted ${todo.invites.length} invite record(s)`);
  const gone = [];
  const errors = [];
  // one at a time, on purpose: the bulk deleteUsers() does not fire the account-deletion trigger,
  // and the trigger is what removes the profile and the teams
  for (const uid of todo.uids.filter((u) => removing.has(u))) {
    try { await admin.auth().deleteUser(uid); gone.push(uid); } catch (e) { errors.push(e.code || 'error'); }
  }
  console.log(`deleted ${gone.length} sign-in(s)`);

  // the trigger works after the fact and swallows its own errors: look for what it left
  let left = gone;
  for (let tries = 0; tries < 12 && left.length; tries++) {
    await new Promise((r) => setTimeout(r, 5000));
    const still = [];
    for (const uid of left) {
      const [profile, team] = await Promise.all([db.doc(`users/${uid}`).get(), db.collection('fantasyTeams').where('userId', '==', uid).limit(1).get()]);
      if (profile.exists || !team.empty) still.push(uid);
    }
    left = still;
  }
  console.log(left.length ? `after a minute ${left.length} deleted account(s) still have a profile or a team: ${left.map((u) => `${u.slice(0, 6)}…`).join(' ')}` : 'their profiles and teams are gone');
  if (errors.length) throw new Error(`${errors.length} sign-in(s) not deleted (${[...new Set(errors)].join(', ')})`);
  if (left.length) throw new Error('the account-deletion trigger left data behind; see the line above');
}

if (require.main === module) {
  initAdmin();
  run(process.argv.includes('--apply')).then(() => process.exit(0)).catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { planPrune, orphanInvites, stillRobotsOnly, boundToPlan, planProblem, STORE_REASONS, MIN_AGE_MS, PLAN_MAX_AGE_MS };
