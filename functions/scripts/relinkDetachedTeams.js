/**
 * Relink teams that lost their league link, and re-sync those leagues' member totals (F-185).
 *
 * A team's `leagueId` was set to null by the app while its owner stayed an approved member of
 * that league (seen 2026-11: team czVPem… in league D5932u…, detached from the USA round on).
 * Scoring syncs a league from the teams whose `leagueId` is that league, so the member's
 * total in the league table froze at the last race the team was linked for.
 *
 * A team is relinked only when all of these hold, so nothing is guessed:
 *   - its `leagueId` is null/missing;
 *   - its owner is an approved member of a league that none of the owner's teams link to;
 *   - one of the team's own raceSnapshots recorded that league (it really played there);
 *   - exactly one detached team of that owner matches that league.
 * Anything ambiguous is listed and skipped.
 *
 * Then, for each relinked league, member totalPoints and moonshotPoints are re-set from the
 * linked teams (memberSeasonTotal, the same definition as every scoring sync), and ranks are
 * recomputed without a raceId (rank only; the weekend's previousRank snapshot is untouched).
 * lastRacePoints/lastRaceId/raceWins are left as they are; the next scored race refreshes them.
 *
 * Usage:
 *   node scripts/relinkDetachedTeams.js            # dry run, writes nothing
 *   node scripts/relinkDetachedTeams.js --apply
 * Needs `npm run build` first. The dry run prints the exact backup paths for the op
 * (each relinked team doc and each touched league's members collection).
 */
const admin = require('firebase-admin');
const EXPECTED_PROJECT = 'f1-app-18077';
const APPLY = process.argv.includes('--apply');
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
 * @param memberships  [{ leagueId, userId }] approved memberships of existing, usable leagues
 * @param snapshotLeagues  Map teamId → Set of non-null leagueIds its raceSnapshots recorded
 * @returns { relinks: [{ teamId, userId, leagueId }], skipped: [{ teamId?, userId, leagueId?, reason }] }
 */
function planRelinks(teams, memberships, snapshotLeagues) {
  const teamsByUser = new Map();
  for (const t of teams) {
    if (!t.userId) continue;
    if (!teamsByUser.has(t.userId)) teamsByUser.set(t.userId, []);
    teamsByUser.get(t.userId).push(t);
  }
  const leaguesByUser = new Map();
  for (const m of memberships) {
    if (!leaguesByUser.has(m.userId)) leaguesByUser.set(m.userId, new Set());
    leaguesByUser.get(m.userId).add(m.leagueId);
  }

  const relinks = [];
  const skipped = [];
  for (const [userId, own] of teamsByUser) {
    const memberOf = leaguesByUser.get(userId);
    if (!memberOf) continue;
    const linked = new Set(own.map((t) => t.leagueId).filter(Boolean));
    const missing = [...memberOf].filter((l) => !linked.has(l));
    if (!missing.length) continue;
    const detached = own.filter((t) => !t.leagueId);
    for (const leagueId of missing) {
      const played = detached.filter((t) => (snapshotLeagues.get(t.id) || new Set()).has(leagueId));
      if (played.length === 1) relinks.push({ teamId: played[0].id, userId, leagueId });
      else if (played.length > 1) skipped.push({ userId, leagueId, reason: `${played.length} detached teams played in this league` });
      else if (detached.length) skipped.push({ userId, leagueId, reason: 'no detached team has a snapshot in this league' });
    }
  }
  // one team can only be relinked to one league
  const perTeam = new Map();
  for (const r of relinks) perTeam.set(r.teamId, (perTeam.get(r.teamId) || 0) + 1);
  const ok = relinks.filter((r) => perTeam.get(r.teamId) === 1);
  for (const r of relinks) if (perTeam.get(r.teamId) > 1) skipped.push({ ...r, reason: 'team matches more than one league' });
  return { relinks: ok, skipped };
}

/**
 * Member totals for one league from its linked teams (summed per user, as syncLeaguesForRace does).
 * @returns Map userId → { totalPoints, moonshotPoints }
 */
function memberTotals(leagueTeams, memberSeasonTotal, moonshotShare) {
  const out = new Map();
  for (const t of leagueTeams) {
    const prev = out.get(t.userId) || { totalPoints: 0, moonshotPoints: 0 };
    out.set(t.userId, { totalPoints: prev.totalPoints + memberSeasonTotal(t), moonshotPoints: prev.moonshotPoints + moonshotShare(t) });
  }
  return out;
}

const short = (id) => `${String(id).slice(0, 6)}…`;

/**
 * Approved = not pending, as on the server (charter/membership isApproved): member docs from before
 * join approval have no status at all, and requiring 'approved' hid their teams from this scan.
 */
const isApprovedMember = (m) => !!m && m.status !== 'pending';

async function main() {
  const { memberSeasonTotal, moonshotShare, rankWrites } = require('../lib/scoring/standingsFields.js');
  const { isUsableLeagueId } = require('../lib/utils/leagueId.js');

  const teamsSnap = await db.collection('fantasyTeams').get();
  const teams = teamsSnap.docs.map((d) => ({ id: d.id, userId: d.data().userId, leagueId: d.data().leagueId || null }));

  // collectionGroup + status filter needs an index production doesn't have; filter in memory
  const leagueExists = new Map();
  const memberships = [];
  for (const m of (await db.collectionGroup('members').get()).docs) {
    if (!isApprovedMember(m.data())) continue;
    const leagueRef = m.ref.parent.parent;
    if (!leagueRef || leagueRef.parent.id !== 'leagues' || !isUsableLeagueId(leagueRef.id)) continue;
    if (!leagueExists.has(leagueRef.id)) leagueExists.set(leagueRef.id, (await leagueRef.get()).exists);
    if (!leagueExists.get(leagueRef.id)) continue;
    memberships.push({ leagueId: leagueRef.id, userId: m.id });
  }

  // snapshots only for detached teams whose owner is in some league
  const members = new Set(memberships.map((m) => m.userId));
  const snapshotLeagues = new Map();
  for (const t of teams) {
    if (t.leagueId || !members.has(t.userId)) continue;
    const snaps = await db.collection('fantasyTeams').doc(t.id).collection('raceSnapshots').get();
    snapshotLeagues.set(t.id, new Set(snaps.docs.map((s) => s.data().leagueId).filter(Boolean)));
  }

  const { relinks, skipped } = planRelinks(teams, memberships, snapshotLeagues);
  for (const s of skipped) console.log(`  SKIP user ${short(s.userId)} league ${s.leagueId ? short(s.leagueId) : '-'}${s.teamId ? ` team ${short(s.teamId)}` : ''}: ${s.reason}`);
  if (!relinks.length) {
    console.log('0 team(s) to relink.');
    if (!APPLY) console.log('DRY RUN — nothing written.');
    return;
  }

  for (const r of relinks) {
    console.log(`  relink team ${short(r.teamId)} (user ${short(r.userId)}) → league ${short(r.leagueId)}`);
    if (APPLY) {
      await db.runTransaction(async (tx) => {
        const t = await tx.get(db.collection('fantasyTeams').doc(r.teamId));
        if (!t.exists || t.data().leagueId) throw new Error(`team ${short(r.teamId)} changed since planning; re-run the dry run`);
        tx.update(t.ref, { leagueId: r.leagueId });
      });
    }
  }

  for (const leagueId of [...new Set(relinks.map((r) => r.leagueId))]) {
    const leagueRef = db.collection('leagues').doc(leagueId);
    const linked = teamsSnap.docs
      .map((d) => ({ id: d.id, ...d.data() }))
      .filter((t) => t.leagueId === leagueId || relinks.some((r) => r.teamId === t.id && r.leagueId === leagueId));
    const totals = memberTotals(linked, memberSeasonTotal, moonshotShare);
    const membersSnap = await leagueRef.collection('members').get();
    const after = [];
    const writes = [];
    for (const m of membersSnap.docs) {
      const d = m.data();
      const tot = totals.get(m.id);
      if (tot && (tot.totalPoints !== d.totalPoints || tot.moonshotPoints !== (d.moonshotPoints || 0))) {
        console.log(`    league ${short(leagueId)} member ${short(m.id)}: totalPoints ${d.totalPoints} → ${tot.totalPoints}, moonshotPoints ${d.moonshotPoints || 0} → ${tot.moonshotPoints}`);
        writes.push({ ref: m.ref, data: { totalPoints: tot.totalPoints, moonshotPoints: tot.moonshotPoints } });
      }
      after.push({ id: m.id, totalPoints: tot ? tot.totalPoints : d.totalPoints, lastRacePoints: d.lastRacePoints, rank: d.rank, previousRankRaceId: d.previousRankRaceId });
    }
    const byId = new Map(membersSnap.docs.map((m) => [m.id, m]));
    for (const w of rankWrites(after)) {
      const m = byId.get(w.id);
      if (m.data().rank !== w.data.rank) {
        console.log(`    league ${short(leagueId)} member ${short(w.id)}: rank ${m.data().rank} → ${w.data.rank}`);
        writes.push({ ref: m.ref, data: w.data });
      }
    }
    if (APPLY && writes.length) {
      const batch = db.batch();
      writes.forEach((w) => batch.set(w.ref, w.data, { merge: true }));
      await batch.commit();
    }
    console.log(`  league ${short(leagueId)}: ${writes.length} member write(s)`);
  }
  const backup = [...relinks.map((r) => `fantasyTeams/${r.teamId}`), ...[...new Set(relinks.map((r) => r.leagueId))].map((l) => `leagues/${l}/members`)];
  console.log(`${relinks.length} team(s) ${APPLY ? 'relinked' : 'to relink'}; backup paths: ${backup.join(',')}`);
  if (!APPLY) console.log('DRY RUN — nothing written. Re-run with --apply.');
}

module.exports = { planRelinks, memberTotals, isApprovedMember };

if (require.main === module) {
  requireFreshBuild();
  initAdmin();
  main().then(() => process.exit(0), (e) => { console.error(e.message || e); process.exit(1); });
}
