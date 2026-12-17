/**
 * Rebuild league round results that were scored while one of the league's teams was unlinked.
 *
 * Found in the owner's 2.11.0 check on 2026-12-01: a team whose `leagueId` was empty from R20 to
 * R24 was scored every weekend (its raceSnapshots exist, with `leagueId: null`) and its season total
 * is right, but it was not in its league's team query when Phase 4 wrote
 * `leagues/{id}/raceResults/{race}`. Those round results list its manager as a nameless entry on
 * 0 points, which the round report and race wins read. The team was relinked on 2026-11-30.
 *
 * What it does, for every 2026 league result already stored and scored (not estimated): if a team
 * now in that league has a snapshot for that race with `leagueId: null` (scored in no league), the
 * result is recomputed with `computeLeagueRaceResult` and written with `writeLeagueRaceResult`,
 * exactly as Phase 4 would (the writer also re-syncs the league's race wins). A snapshot from
 * ANOTHER league is never a reason to rebuild: those points already count in that league.
 *
 * It refuses a league round when:
 *   - an approved member's team has no snapshot for the race (Phase 4 fell back to race-day
 *     points for those, and this cannot);
 *   - the rebuilt result's managers differ from the stored result's (someone joined or left since,
 *     and a rebuild would rewrite who took part in that round).
 *
 * The dry run prints the stored and rebuilt entries side by side and the backup paths for the op.
 * --apply writes one round at a time, reads each back, compares the whole result (entries,
 * winners, top score) with the plan, and stops at the first difference.
 *
 * Usage (aidlc op new uc-script -p script=rebuildUnlinkedLeagueRounds.js
 *        -p backup=leagues/<id>/raceResults,leagues/<id>/members — the dry run prints the paths):
 *   node scripts/rebuildUnlinkedLeagueRounds.js            # dry run, writes nothing
 *   node scripts/rebuildUnlinkedLeagueRounds.js --apply    # write
 */
const fs = require('fs');
const path = require('path');
const admin = require('firebase-admin');

const EXPECTED_PROJECT = 'f1-app-18077';
const SEASON = '2026';

let db;
let lib;

function initAdmin() {
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  const dir = path.join(__dirname, '..', 'lib', 'scoring');
  if (!fs.existsSync(path.join(dir, 'leagueRaceResultsWriter.js'))) { console.error('functions/lib is not built. Run: npm --prefix functions run build'); process.exit(2); }
  lib = require(path.join(dir, 'leagueRaceResultsWriter.js'));
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

const APPLY = process.argv.includes('--apply');

/** A snapshot scored while its team was in no league. Pure; exported for the test. */
function isUnlinkedSnapshot(snap) {
  return !!snap && snap.exists === true && snap.data().leagueId === null;
}

/** The fields the round report and race wins read, in a stable shape for comparison. Pure. */
function resultKey(r) {
  return JSON.stringify({
    entries: (r.entries ?? []).map((e) => [e.userId, e.displayName ?? null, e.teamName ?? null, e.points, e.racePoints, e.moonshotPoints, e.raceTotal, e.rank, e.rosterValue ?? null]),
    winners: [...(r.winners ?? [])].sort(),
    topPoints: r.topPoints ?? null,
  });
}

/** Same managers in both results, in any order. Pure. */
function sameManagers(a, b) {
  const ids = (r) => (r.entries ?? []).map((e) => e.userId).sort().join('|');
  return ids(a) === ids(b);
}

const line = (e) => `${(e.teamName ?? '(no team)').padEnd(24)} ${String(e.racePoints ?? e.points).padStart(5)} P${e.rank}`;

async function main() {
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} · season ${SEASON}`);
  const leagues = await db.collection('leagues').get();
  const planned = [];
  let refused = 0;
  for (const league of leagues.docs) {
    const resultIds = league.data().raceResultIds ?? [];
    if (resultIds.length === 0) continue;
    const [teamsSnap, membersSnap] = await Promise.all([
      db.collection('fantasyTeams').where('leagueId', '==', league.id).get(),
      league.ref.collection('members').get(),
    ]);
    const teams = teamsSnap.docs;
    for (const raceId of resultIds) {
      const stored = await league.ref.collection('raceResults').doc(raceId).get();
      if (!stored.exists || String(stored.data().season) !== SEASON || stored.data().estimated === true) continue;
      const snaps = teams.length > 0 ? await db.getAll(...teams.map((t) => t.ref.collection('raceSnapshots').doc(raceId))) : [];
      const strays = teams.filter((t, i) => isUnlinkedSnapshot(snaps[i]));
      if (strays.length === 0) continue;
      const label = `${lib.cleanName(league.data().name) || league.id} · ${raceId}`;
      const approvedIds = new Set(membersSnap.docs.filter((m) => m.data().status !== 'pending').map((m) => m.id));
      const missing = teams.filter((t, i) => approvedIds.has(t.data().userId) && !snaps[i].exists);
      if (missing.length > 0) { refused++; console.log(`\n${label}: REFUSED — ${missing.length} team(s) have no snapshot for this race`); continue; }
      const next = lib.computeLeagueRaceResult(teams, snaps, membersSnap.docs, new Map());
      const before = stored.data();
      if (!sameManagers(before, next)) { refused++; console.log(`\n${label}: REFUSED — the league's managers changed since this round`); continue; }
      if (resultKey(before) === resultKey(next)) continue;
      console.log(`\n${label} (round ${before.round}) — ${strays.length} team(s) scored while unlinked`);
      const b = before.entries ?? [];
      const rows = Math.max(b.length, next.entries.length);
      for (let r = 0; r < rows; r++) console.log(`  ${b[r] ? line(b[r]) : ''.padEnd(36)}  →  ${next.entries[r] ? line(next.entries[r]) : ''}`);
      console.log(`  winners ${(before.winners ?? []).length} → ${next.winners.length}, top ${before.topPoints} → ${next.topPoints}`);
      planned.push({ league, raceId, stored: before, teams, members: membersSnap.docs, expect: resultKey(next) });
    }
  }
  const backup = [...new Set(planned.map((p) => p.league.id))].flatMap((id) => [`leagues/${id}/raceResults`, `leagues/${id}/members`]);
  console.log(`\n${planned.length} league round(s) to rebuild, ${refused} refused.`);
  if (backup.length) console.log(`backup paths: ${backup.join(',')}`);
  if (!APPLY) { console.log('DRY RUN — nothing written. Re-run with --apply.'); return; }
  for (const p of planned) {
    await lib.writeLeagueRaceResult(db, p.league.id,
      { raceId: p.raceId, season: p.stored.season, round: p.stored.round, name: p.stored.raceName },
      p.teams, p.members, new Map());
    const back = await p.league.ref.collection('raceResults').doc(p.raceId).get();
    if (!back.exists || resultKey(back.data()) !== p.expect) {
      console.error(`== MISMATCH ${p.league.id}/${p.raceId} — stopping; nothing after this was written. The writer leaves out a member, and skips a league, deleted since the plan was printed (F-211): run the dry run again.`);
      process.exit(1);
    }
    console.log(`== wrote ${p.league.id}/${p.raceId}`);
  }
}

module.exports = { isUnlinkedSnapshot, resultKey, sameManagers };

if (require.main === module) {
  initAdmin();
  main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
