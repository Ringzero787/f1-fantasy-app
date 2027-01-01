// F-221: take real names out of everything other players can read.
//
// Until F-221 every sign-in copied the account's own name (Google, Apple, Amazon) into league
// memberships, the league owner's name, race tables, announcements and messages. This puts the
// player's chosen profile name there instead, and no name where none is chosen (the apps then show
// the team name). It also finishes any rename that never reached a league. Run it AFTER the F-221
// functions are live: before that, an app would write the old names back.
//
// Not touched: `users/{uid}.displayName` and the sign-in record (only the player and an admin can
// read those), and team names. Team names that contain the account's name are counted, not changed.
//
// Raise a `uc-script` op with script=hideRealNames.js and the backup list the dry run prints.
// Dry run by default. `--apply` writes. Running it again changes nothing. No name is printed.
const EXPECTED_PROJECT = 'f1-app-18077';

let db;
function initAdmin() {
  const admin = require('firebase-admin');
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

/** Teams whose name holds the account's own name, as in "Ada Quill's Team". Pure. */
function teamsNamedAfterAccount(teams, users) {
  const fold = (v) => (typeof v === 'string' ? v.toLowerCase().replace(/\s+/g, ' ').trim() : '');
  return teams.filter((t) => {
    const u = users.get(t.userId);
    const real = u && !u.profileName ? fold(u.displayName) : '';
    return real.length >= 4 && fold(t.name).includes(real);
  }).map((t) => t.id);
}

async function run(apply, deps = {}) {
  if (deps.db) db = deps.db;
  // after initAdmin: this module opens Firestore when it loads
  const { chosenName, syncLeagueNames } = require('../lib/users/profileNames.js');
  const users = new Map((await db.collection('users').select('profileName', 'displayName').get()).docs.map((d) => [d.id, d.data()]));
  const names = new Map([...users].map(([uid, u]) => [uid, chosenName(u)]).filter(([, n]) => n));
  const leagues = await db.collection('leagues').select().get();
  console.log(`REAL NAMES · project ${EXPECTED_PROJECT} · ${apply ? 'APPLY' : 'dry run'}`);
  console.log(`  ${users.size} players, ${names.size} with a profile name; ${leagues.size} leagues`);

  const total = { members: 0, owners: 0, tables: 0, messages: 0 };
  const backup = [];
  for (const l of leagues.docs) {
    const c = await syncLeagueNames(db, l.id, names, { apply });
    if (!Object.values(c).some(Boolean)) continue;
    for (const k of Object.keys(total)) total[k] += c[k];
    console.log(`  ${l.id}: ${c.members} member(s), ${c.owners} owner name, ${c.tables} table(s), ${c.messages} message(s)`);
    if (c.owners) backup.push(`leagues/${l.id}`);
    if (c.members) backup.push(`leagues/${l.id}/members`);
    if (c.tables) backup.push(`leagues/${l.id}/raceResults`, `leagues/${l.id}/seasons`);
    if (c.messages) {
      backup.push(`leagues/${l.id}/announcements`, `leagues/${l.id}/messages`);
      for (const a of (await l.ref.collection('announcements').select().get()).docs) backup.push(`${a.ref.path}/replies`);
    }
  }
  const teams = (await db.collection('fantasyTeams').select('userId', 'name').get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const named = teamsNamedAfterAccount(teams, users);
  console.log(`  total: ${JSON.stringify(total)}`);
  console.log(`  team names that contain the account's own name (not changed): ${named.length}${named.length ? ` (${named.join(', ')})` : ''}`);
  if (!apply) {
    if (backup.length) console.log(`  op backup: backup=${backup.join(',')}`);
    console.log('  dry run: nothing written (add --apply)');
  } else console.log('  ✔ done');
  return total;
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

module.exports = { run, teamsNamedAfterAccount };
