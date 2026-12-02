/**
 * Link a league owner's only team to the one-member league they created (F-186).
 *
 * The simple UI creates every team with no league (src/simple/hooks/useSimpleTeam.ts createTeam
 * passes null and ignores the LEAGUE CODE field), and creating a league with no team links
 * nothing (GridLeagueManager attachTeam returns on a null team). So a player who made a league
 * first and a team second has a team that was never in their league: scoring syncs a league from
 * the teams whose leagueId is that league, and their own table shows them on 0 all season.
 *
 * relinkDetachedTeams.js (F-185) cannot see these: it relinks only a team whose snapshots
 * recorded the league, and these never did. So the rule here is narrower instead, and nothing is
 * guessed. A team is linked only when all of these hold:
 *   - its owner has exactly one team, and that team's leagueId is empty;
 *   - none of that team's raceSnapshots recorded any league;
 *   - the owner is an approved member of exactly one league, which they own;
 *   - that league exists and its only member doc is the owner's;
 *   - the owner is not marked as a test account (users/{uid}.testAccount), unless --include-test.
 * Anything else is listed and skipped. The team's own points are not touched. The apply transaction
 * re-reads all of it (bar the owner's memberships in other leagues, a planning-time check) and the
 * team's and member's points, and refuses on any change.
 *
 * Then the league's member totalPoints/moonshotPoints are re-set from the linked team with
 * memberSeasonTotal/moonshotShare and ranks recomputed (the same write as relinkDetachedTeams).
 * Past rounds (leagues/{id}/raceResults) are not built: these leagues have none, and a
 * one-member leaderboard adds nothing. Abu Dhabi scores them as usual.
 *
 * Usage:
 *   node scripts/relinkSoloOwnerTeams.js            # dry run, writes nothing
 *   node scripts/relinkSoloOwnerTeams.js --apply
 * Needs `npm run build` first. The dry run prints the exact backup paths for the op.
 */
const admin = require('firebase-admin');
const { isApprovedMember } = require('./relinkDetachedTeams.js');

const EXPECTED_PROJECT = 'f1-app-18077';
const APPLY = process.argv.includes('--apply');
const INCLUDE_TEST = process.argv.includes('--include-test');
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

/** The compiled code must be current: a stale ../lib would run old standings code against production. */
function requireFreshBuild() {
  const fs = require('fs');
  const path = require('path');
  const src = path.join(__dirname, '..', 'src');
  const lib = path.join(__dirname, '..', 'lib');
  const stale = [];
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    if (!e.name.endsWith('.ts')) return;
    const out = path.join(lib, path.relative(src, p)).replace(/\.ts$/, '.js');
    if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(p).mtimeMs) stale.push(path.relative(src, p));
  });
  walk(src);
  if (stale.length) {
    console.error(`Refusing to run: functions/lib is older than src for ${stale.length} file(s) (${stale.slice(0, 3).join(', ')}…). Run \`npm --prefix functions run build\` first.`);
    process.exit(2);
  }
}

/**
 * Pure planner.
 * @param teams        [{ id, userId, leagueId }]
 * @param leagues      Map leagueId → { ownerId, members: [{ userId, status }] } for every existing league
 * @param snapshotLeagues  Map teamId → Set of non-null leagueIds its raceSnapshots recorded
 * @param testUsers    Set of userIds marked testAccount
 * @param includeTest  link test accounts too
 * @returns { links: [{ teamId, userId, leagueId }], skipped: [{ userId, teamId?, leagueId?, reason }] }
 */
function planSoloLinks(teams, leagues, snapshotLeagues, testUsers, includeTest = false) {
  const teamsByUser = new Map();
  for (const t of teams) {
    if (!t.userId) continue;
    if (!teamsByUser.has(t.userId)) teamsByUser.set(t.userId, []);
    teamsByUser.get(t.userId).push(t);
  }
  const memberOf = new Map();
  const ownerOf = new Map();
  for (const [leagueId, l] of leagues) {
    if (l.ownerId) {
      if (!ownerOf.has(l.ownerId)) ownerOf.set(l.ownerId, []);
      ownerOf.get(l.ownerId).push(leagueId);
    }
    for (const m of l.members) {
      if (!isApprovedMember(m)) continue;
      if (!memberOf.has(m.userId)) memberOf.set(m.userId, []);
      memberOf.get(m.userId).push(leagueId);
    }
  }

  const links = [];
  const skipped = [];
  for (const [userId, own] of teamsByUser) {
    const detached = own.filter((t) => !t.leagueId);
    if (!detached.length) continue;
    const owned = ownerOf.get(userId) || [];
    if (!owned.length) continue; // not a league owner: not this repair's case
    const inLeagues = memberOf.get(userId) || [];
    const skip = (reason) => skipped.push({ userId, teamId: detached[0].id, leagueId: owned[0], reason });
    if (own.length !== 1) { skip(`owner has ${own.length} teams`); continue; }
    if (owned.length !== 1) { skip(`owner owns ${owned.length} leagues`); continue; }
    if (!inLeagues.includes(owned[0])) { skip("owner's own member doc is missing or pending"); continue; }
    if (inLeagues.length !== 1) { skip(`owner is in ${inLeagues.length} leagues`); continue; }
    const league = leagues.get(owned[0]);
    if (league.members.length !== 1) { skip(`league has ${league.members.length} member docs`); continue; }
    if ((snapshotLeagues.get(detached[0].id) || new Set()).size) { skip('a snapshot recorded a league (F-185 relink case)'); continue; }
    if (testUsers.has(userId) && !includeTest) { skip('test account'); continue; }
    links.push({ teamId: detached[0].id, userId, leagueId: owned[0] });
  }
  return { links, skipped };
}

const short = (id) => `${String(id).slice(0, 6)}…`;

/**
 * Everything the transaction re-reads, checked against the plan: any difference refuses the link.
 * Pure so the test can hold it. The owner's memberships in OTHER leagues are not re-read (that needs a
 * collection-group query); they are checked at planning time only.
 */
function linkStillValid(r, planned, now) {
  const { team, league, members, userTeams, snapshots, user } = now;
  if (!team || team.leagueId) return 'team missing or now linked';
  if (!league || league.ownerId !== r.userId) return 'league missing or owner changed';
  if (members.length !== 1 || members[0].userId !== r.userId || !isApprovedMember(members[0])) return 'league membership changed';
  if (userTeams !== 1) return 'owner team count changed';
  if (snapshots.some((x) => x.leagueId)) return 'a snapshot now records a league';
  if (user?.testAccount && !planned.includeTest) return 'owner is now a test account';
  for (const k of ['totalPoints', 'lockedPoints', 'moonshotPoints']) if ((team[k] ?? 0) !== (planned.team[k] ?? 0)) return `team ${k} changed`;
  for (const k of ['totalPoints', 'moonshotPoints', 'rank']) if ((members[0][k] ?? null) !== (planned.member[k] ?? null)) return `member ${k} changed`;
  return null;
}

async function main() {
  const { memberSeasonTotal, moonshotShare, rankWrites } = require('../lib/scoring/standingsFields.js');
  const { isUsableLeagueId } = require('../lib/utils/leagueId.js');

  const teamsSnap = await db.collection('fantasyTeams').get();
  const teams = teamsSnap.docs.map((d) => ({ id: d.id, userId: d.data().userId, leagueId: d.data().leagueId || null }));
  const teamById = new Map(teamsSnap.docs.map((d) => [d.id, d]));

  // every existing league with its member docs (any status: a pending second member still blocks)
  const leagues = new Map();
  const leaguesSnap = await db.collection('leagues').get();
  for (const l of leaguesSnap.docs) {
    if (!isUsableLeagueId(l.id)) continue;
    const ms = await l.ref.collection('members').get();
    leagues.set(l.id, { ownerId: l.data().ownerId, members: ms.docs.map((m) => ({ userId: m.id, status: m.data().status })) });
  }

  // snapshots and test marks only for the candidates: owners with a detached team
  const owners = new Set([...leagues.values()].map((l) => l.ownerId));
  const snapshotLeagues = new Map();
  const testUsers = new Set();
  for (const t of teams) {
    if (t.leagueId || !owners.has(t.userId)) continue;
    const snaps = await db.collection('fantasyTeams').doc(t.id).collection('raceSnapshots').get();
    snapshotLeagues.set(t.id, new Set(snaps.docs.map((s) => s.data().leagueId).filter(Boolean)));
    if ((await db.collection('users').doc(t.userId).get()).data()?.testAccount) testUsers.add(t.userId);
  }

  const { links, skipped } = planSoloLinks(teams, leagues, snapshotLeagues, testUsers, INCLUDE_TEST);
  for (const s of skipped) console.log(`  SKIP user ${short(s.userId)} team ${short(s.teamId)} league ${short(s.leagueId)}: ${s.reason}`);
  if (!links.length) {
    console.log('0 team(s) to link.');
    if (!APPLY) console.log('DRY RUN — nothing written.');
    return;
  }

  for (const r of links) {
    const team = { id: r.teamId, ...teamById.get(r.teamId).data() };
    const tot = { totalPoints: memberSeasonTotal(team), moonshotPoints: moonshotShare(team) };
    const leagueRef = db.collection('leagues').doc(r.leagueId);
    const memberRef = leagueRef.collection('members').doc(r.userId);
    const member = (await memberRef.get()).data() || {};
    const rank = rankWrites([{ id: r.userId, totalPoints: tot.totalPoints, lastRacePoints: member.lastRacePoints, rank: member.rank, previousRankRaceId: member.previousRankRaceId }])[0];
    const memberData = { ...tot, ...(rank && member.rank !== rank.data.rank ? rank.data : {}) };
    const rankAfter = memberData.rank ?? member.rank ?? null;
    console.log(`  link team ${short(r.teamId)} (user ${short(r.userId)}${testUsers.has(r.userId) ? ', test' : ''}) → league ${short(r.leagueId)}; member totalPoints ${member.totalPoints ?? 0} → ${tot.totalPoints}, moonshotPoints ${member.moonshotPoints ?? 0} → ${tot.moonshotPoints}, rank ${member.rank ?? '-'} → ${rankAfter ?? '-'}`);
    if (!APPLY) continue;
    await db.runTransaction(async (tx) => {
      const teamRef = db.collection('fantasyTeams').doc(r.teamId);
      const [t, l, ms, userTeams, snaps, u] = await Promise.all([
        tx.get(teamRef),
        tx.get(leagueRef),
        tx.get(leagueRef.collection('members')),
        tx.get(db.collection('fantasyTeams').where('userId', '==', r.userId)),
        tx.get(teamRef.collection('raceSnapshots')),
        tx.get(db.collection('users').doc(r.userId)),
      ]);
      const why = linkStillValid(r, { team, member, includeTest: INCLUDE_TEST }, {
        team: t.exists ? t.data() : null,
        league: l.exists ? l.data() : null,
        members: ms.docs.map((m) => ({ userId: m.id, ...m.data() })),
        userTeams: userTeams.size,
        snapshots: snaps.docs.map((x) => x.data()),
        user: u.exists ? u.data() : null,
      });
      if (why) throw new Error(`team ${short(r.teamId)} / league ${short(r.leagueId)}: ${why} since planning; re-run the dry run`);
      tx.update(teamRef, { leagueId: r.leagueId });
      tx.set(memberRef, memberData, { merge: true });
    });
    const [t2, m2] = await Promise.all([db.collection('fantasyTeams').doc(r.teamId).get(), memberRef.get()]);
    const back = m2.data() || {};
    if (t2.data().leagueId !== r.leagueId || back.totalPoints !== tot.totalPoints || (back.moonshotPoints ?? 0) !== tot.moonshotPoints || (back.rank ?? null) !== rankAfter) {
      throw new Error(`read-back mismatch for team ${short(r.teamId)}; stop and restore from the backup`);
    }
    console.log(`    read back OK: leagueId set, member totalPoints ${back.totalPoints}, moonshotPoints ${back.moonshotPoints ?? 0}, rank ${back.rank ?? '-'}`);
  }
  const backup = [...links.map((r) => `fantasyTeams/${r.teamId}`), ...links.map((r) => `leagues/${r.leagueId}/members`)];
  console.log(`${links.length} team(s) ${APPLY ? 'linked' : 'to link'}; backup paths: ${backup.join(',')}`);
  if (!APPLY) console.log('DRY RUN — nothing written. Re-run with --apply.');
}

module.exports = { planSoloLinks, linkStillValid };

if (require.main === module) {
  requireFreshBuild();
  initAdmin();
  main().then(() => process.exit(0), (e) => { console.error(e.message || e); process.exit(1); });
}
