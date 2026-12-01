/**
 * Rebuild league round results that were scored while one of the league's teams was unlinked.
 *
 * Found in the owner's 2.11.0 check on 2026-12-01: a team whose `leagueId` was empty from R20 to
 * R24 was scored every weekend (its raceSnapshots exist, with `leagueId: null`) and its season total
 * is right, but it was not in its league's team query when Phase 4 wrote
 * `leagues/{id}/raceResults/{race}`. Those five round results list its manager as a nameless entry
 * on 0 points, which the round report and race wins read. The team was relinked on 2026-11-30.
 *
 * What it does, for every 2026 league result already stored: if a team now in that league has a
 * snapshot for that race taken while the team was in no league or another league, the result is
 * recomputed from the league's current teams and their snapshots, exactly as Phase 4 would
 * (`writeLeagueRaceResult`, which also re-syncs race wins). Nothing else is touched.
 *
 * It refuses a league round where any approved member's team has no snapshot for the race: Phase 4
 * fell back to race-day points for those, and this script cannot.
 *
 * The dry run prints the stored and the rebuilt entries side by side. After --apply it reads each
 * written result back and fails if it differs from the dry run's.
 *
 * Usage (aidlc op new uc-script -p script=rebuildUnlinkedLeagueRounds.js -p backup=leagues):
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
  lib = {
    ...require(path.join(dir, 'leagueRaceResults.js')),
    ...require(path.join(dir, 'leagueRaceResultsWriter.js')),
    ...require(path.join(dir, 'raceSnapshots.js')),
  };
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

const APPLY = process.argv.includes('--apply');

/** Mirrors writeLeagueRaceResult's entries (leagueRaceResultsWriter.ts) for a dry run; empty race-day fallback. */
function predict(teams, snaps, members) {
  const pointsByUser = new Map();
  const moonshotByUser = new Map();
  const teamNameByUser = new Map();
  teams.forEach((t, i) => {
    const team = t.data();
    const userId = team.userId;
    if (!userId) return;
    if (typeof team.name === 'string' && !teamNameByUser.has(userId)) teamNameByUser.set(userId, team.name);
    const snap = snaps[i];
    if (snap && snap.exists) {
      pointsByUser.set(userId, (pointsByUser.get(userId) ?? 0) + lib.snapshotWeekendPoints(snap.data()));
      for (const ms of Object.values(snap.data().moonshots ?? {})) {
        if (ms && ms.stakeCurrency === 'POINTS' && typeof ms.adjustmentAmount === 'number') moonshotByUser.set(userId, (moonshotByUser.get(userId) ?? 0) + ms.adjustmentAmount);
      }
    }
  });
  const rosterValueByUser = lib.rosterValuesByUser(teams.map((t, i) => ({ userId: t.data().userId, snapshot: snaps[i] && snaps[i].exists ? snaps[i].data() : null })));
  const approved = members.filter((m) => m.data().status !== 'pending');
  return lib.rankRaceEntries(approved.map((m) => ({
    userId: m.id,
    points: pointsByUser.get(m.id) ?? 0,
    moonshotPoints: moonshotByUser.get(m.id) ?? 0,
    displayName: lib.cleanName(m.data().displayName),
    teamName: lib.cleanName(teamNameByUser.get(m.id)),
    rosterValue: rosterValueByUser.get(m.id) ?? null,
  })));
}

const line = (e) => `${(e.teamName ?? '(no team)').padEnd(24)} ${String(e.racePoints ?? e.points).padStart(5)} P${e.rank}`;
const same = (a, b) => JSON.stringify(a.map((e) => [e.userId, e.points, e.moonshotPoints, e.rank, e.teamName ?? null, e.rosterValue ?? null]))
  === JSON.stringify(b.map((e) => [e.userId, e.points, e.moonshotPoints, e.rank, e.teamName ?? null, e.rosterValue ?? null]));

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
      const strays = teams.filter((t, i) => snaps[i].exists && snaps[i].data().leagueId !== league.id);
      if (strays.length === 0) continue;
      const label = `${lib.cleanName(league.data().name) || league.id} · ${raceId}`;
      const approvedIds = new Set(membersSnap.docs.filter((m) => m.data().status !== 'pending').map((m) => m.id));
      const missing = teams.filter((t, i) => approvedIds.has(t.data().userId) && !snaps[i].exists);
      if (missing.length > 0) { refused++; console.log(`\n${label}: REFUSED — ${missing.length} team(s) have no snapshot for this race`); continue; }
      const next = predict(teams, snaps, membersSnap.docs);
      const before = stored.data().entries ?? [];
      if (same(before, next.entries)) continue;
      console.log(`\n${label} (round ${stored.data().round}) — ${strays.length} team(s) scored outside this league`);
      const rows = Math.max(before.length, next.entries.length);
      for (let r = 0; r < rows; r++) console.log(`  ${before[r] ? line(before[r]) : ''.padEnd(36)}  →  ${next.entries[r] ? line(next.entries[r]) : ''}`);
      console.log(`  winners ${before.length ? (stored.data().winners ?? []).length : 0} → ${next.winners.length}, top ${stored.data().topPoints} → ${next.topPoints}`);
      planned.push({ league, raceId, stored: stored.data(), teams, members: membersSnap.docs, expect: next.entries });
    }
  }
  console.log(`\n${planned.length} league round(s) to rebuild, ${refused} refused.`);
  if (!APPLY) { console.log('DRY RUN — nothing written. Re-run with --apply.'); return; }
  let bad = 0;
  for (const p of planned) {
    await lib.writeLeagueRaceResult(db, p.league.id,
      { raceId: p.raceId, season: p.stored.season, round: p.stored.round, name: p.stored.raceName },
      p.teams, p.members, new Map());
    const back = (await p.league.ref.collection('raceResults').doc(p.raceId).get()).data();
    const ok = same(back.entries ?? [], p.expect);
    if (!ok) bad++;
    console.log(`== ${ok ? 'wrote' : 'MISMATCH'} ${p.league.id}/${p.raceId}`);
  }
  if (bad > 0) { console.error(`${bad} result(s) differ from the dry run`); process.exit(1); }
}

if (require.main === module) {
  initAdmin();
  main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
