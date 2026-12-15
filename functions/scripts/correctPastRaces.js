/**
 * F-173: correct the classification of past 2026 races after the season, for the races the owner
 * decided on 2026-11-24 (post-race penalties scored on the provisional order). One run handles
 * every race in PAST_RACES, in order; each is checked and refused on its own.
 *
 * Differences from correctRaceResults.js (the latest race, F-168):
 *  - only each car's position and status come from the provider; the stored grid, laps, fastest
 *    lap, qualifying and sprint stay as scored (the provider's /starting_grid is gone for past races);
 *  - races/{id}.results is NOT written: Track Limits re-grades lineups and bets from it with today's
 *    tiers. The corrected classification goes to raceCorrections/{id} with an audit stamp;
 *  - leagues: season totals and rank only (previousRank, lastRacePoints, lastRaceId untouched),
 *    plus that race's weekend leaderboard and race wins (calculatePoints.syncLeaguesForPastRace);
 *  - prices, priceHistory and settled Moonshots are not touched (Moonshots are listed for review).
 * It refuses a race from a season that is not the current one, a race no team has a snapshot for,
 * and any run while a race weekend is under way.
 *
 * Usage (no arguments through the op; --race limits it to one race on the command line):
 *   node scripts/correctPastRaces.js           # dry run
 *   node scripts/correctPastRaces.js --apply
 * Needs `npm run build` first.
 */
const admin = require('firebase-admin');
const EXPECTED_PROJECT = 'f1-app-18077';
const PAST_RACES = ['azerbaijan_2026', 'mexico_2026'];
const WEEKEND_BEFORE_MS = 4 * 24 * 3600 * 1000;
const WEEKEND_AFTER_MS = 24 * 3600 * 1000;

const APPLY = process.argv.includes('--apply');
const raceArg = (() => { const i = process.argv.indexOf('--race'); return i > 0 ? process.argv[i + 1] : null; })();

let db;
function initAdmin() {
  const KEY = process.env.SA_KEY;
  if (!KEY) { console.error('SA_KEY must point at the service-account key (set by aidlc op from ~/.config/aidlc/env).'); process.exit(2); }
  const cred = require(KEY);
  if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
  admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });
  db = admin.firestore();
}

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
  if (stale.length) { console.error(`Refusing to run: functions/lib is older than src for ${stale.length} file(s) (${stale.slice(0, 3).join(', ')}…). Run \`npm --prefix functions run build\` first.`); process.exit(2); }
}

const ms = (v) => (v && typeof v.toMillis === 'function' ? v.toMillis() : typeof v === 'string' ? Date.parse(v) : NaN);
const fmt = (r) => (r ? `${r.status === 'finished' ? `P${r.position}` : `${String(r.status).toUpperCase()} (P${r.position})`}` : '—');

/** A race weekend under way anywhere in the season: one in progress, or one racing within a day either side of its window. */
function weekendUnderWay(races, now) {
  return races.find((r) => {
    if (r.status === 'in_progress') return true;
    if (r.status === 'completed' || r.status === 'cancelled') return false;
    const at = ms(r.schedule && r.schedule.race);
    return Number.isFinite(at) && at - now < WEEKEND_BEFORE_MS && now - at < WEEKEND_AFTER_MS;
  }) || null;
}

async function main() {
  const { fetchOfficialResults, candidateOf } = require('../lib/ingestion/checkResults.js');
  const { sessionsBySeason } = require('../lib/ingestion/season.js');
  const { fetchSessions } = require('../lib/ingestion/openf1Client.js');
  const { loadRoster } = require('../lib/ingestion/resolveCars.js');
  const { applyRaceCorrection, resultsSignature, classificationOnly, recomputeBestRace } = require('../lib/scoring/raceCorrection.js');
  const { syncLeaguesForPastRace } = require('../lib/scoring/calculatePoints.js');
  const { currentSeason } = require('../lib/season/current.js');

  const season = await currentSeason(db);
  const seasonRaces = (await db.collection('races').where('seasonId', '==', String(season)).get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const busy = weekendUnderWay(seasonRaces, Date.now());
  if (busy) { console.error(`REFUSED: a race weekend is under way (${busy.id}, ${busy.status}); correct past races between weekends`); process.exit(1); }

  const roster = await loadRoster(db);
  const races = raceArg ? PAST_RACES.filter((r) => r === raceArg) : PAST_RACES;
  if (!races.length) { console.error(`--race ${raceArg} is not one of ${PAST_RACES.join(', ')}`); process.exit(2); }
  let refused = 0;

  for (const raceId of races) {
    console.log(`\n===== ${raceId} =====`);
    const raceDoc = await db.collection('races').doc(raceId).get();
    if (!raceDoc.exists) { console.error(`REFUSED: races/${raceId} does not exist`); refused++; continue; }
    const race = raceDoc.data();
    if (String(race.seasonId) !== String(season)) { console.error(`REFUSED: ${raceId} is season ${race.seasonId}, the current season is ${season}`); refused++; continue; }
    if (race.status !== 'completed') { console.error(`REFUSED: ${raceId} is ${race.status}, not completed`); refused++; continue; }
    console.log(`race: ${raceId} (${race.name || ''}, season ${race.seasonId} round ${race.round})`);

    const candidate = candidateOf(raceDoc, 'Repair');
    if (!candidate) { console.error(`REFUSED: ${raceId} has no usable schedule.race / season for the provider lookup`); refused++; continue; }
    const warnings = [];
    const fetched = await fetchOfficialResults(candidate, sessionsBySeason(fetchSessions), roster, warnings);
    if (!fetched) { console.error(`REFUSED: the provider has no classification for ${raceId}`); refused++; continue; }
    const unmapped = warnings.filter((w) => /unmapped/i.test(w));
    if (unmapped.length) { console.error(`REFUSED: unmapped cars in the provider classification: ${unmapped.join('; ')}`); refused++; continue; }

    const old = race.results || {};
    const built = classificationOnly(old.raceResults || [], fetched.raceData.results.map((r) => ({ driverId: r.driverId, position: r.position, status: r.status })));
    if (built.refused) { console.error(`REFUSED: ${built.refused}`); refused++; continue; }
    const corrected = { ...old, raceResults: built.results };
    const newSig = resultsSignature(corrected);
    if (resultsSignature(old) === newSig) { console.log('the scored classification already matches the provider: nothing to correct'); continue; }

    const prior = await db.collection('raceCorrections').doc(raceId).get();
    if (prior.exists && prior.data().resultsSig === newSig) { console.log(`already corrected (raceCorrections/${raceId}, ${prior.data().appliedAt ? prior.data().appliedAt.toDate().toISOString() : 'no date'}): nothing to do`); continue; }

    const before = new Map((old.raceResults || []).map((r) => [r.driverId, r]));
    console.log('\nclassification changes (position and status only; grid, laps and fastest lap kept as scored):');
    for (const r of built.results) {
      const a = before.get(r.driverId);
      if (a.position !== r.position || a.status !== r.status) console.log(`  ${r.driverId.padEnd(14)} ${fmt(a)}  →  ${fmt(r)}`);
    }

    const summary = await applyRaceCorrection(db, raceId, race, old, corrected,
      { dryRun: !APPLY, pastRace: true, syncLeagues: syncLeaguesForPastRace, log: (m) => console.log(m) }, race.totalLaps);
    if (summary.refused) { console.error(`REFUSED: ${summary.refused}`); refused++; continue; }

    console.log('\npoints per pick (neutral, before the Ace):');
    for (const [id, d] of Object.entries(summary.entityDeltas)) console.log(`  ${id.padEnd(14)} race ${d.race >= 0 ? '+' : ''}${d.race}  quali ${d.quali >= 0 ? '+' : ''}${d.quali}  sprint ${d.sprint >= 0 ? '+' : ''}${d.sprint}`);
    const hist = new Map();
    summary.teams.forEach((t) => { const k = t.activeDelta + t.bankedDelta; hist.set(k, (hist.get(k) || 0) + 1); });
    const abs = summary.teams.reduce((s, t) => s + Math.abs(t.activeDelta + t.bankedDelta), 0);
    console.log(`\nteams with a snapshot: ${summary.snapshotsSeen}; teams that change: ${summary.teams.length} (${abs} points of absolute change)${summary.skippedAlreadyCorrected ? `; ${summary.skippedAlreadyCorrected} already corrected` : ''}${summary.skippedOutOfOrder ? `; ${summary.skippedOutOfOrder} on another results version, skipped: review` : ''}`);
    [...hist.entries()].sort((a, b) => a[0] - b[0]).forEach(([k, n]) => console.log(`  ${k >= 0 ? '+' : ''}${k} points: ${n} team(s)`));
    const leagues = [...new Set(summary.teams.map((t) => t.leagueId).filter(Boolean))];
    console.log(`leagues: ${leagues.length} (season totals and rank; previousRank, lastRacePoints and lastRaceId untouched)`);
    console.log(`backup paths: ${['fantasyTeams', 'raceScores', `raceCorrections/${raceId}`, ...leagues.flatMap((l) => [`leagues/${l}/members`, `leagues/${l}/raceResults/${raceId}`])].join(',')}`);
    console.log(`raceScores rows rewritten: ${summary.rows}`);
    if (summary.aceUnknown.length) console.log(`WARNING Ace without a pre-race price (corrected at ×1): ${summary.aceUnknown.map((a) => `${a.teamId}/${a.entityId}`).join(', ')}`);
    if (summary.moonshotsToReview.length) console.log(`REVIEW settled Moonshots on a moved driver (not re-settled): ${summary.moonshotsToReview.join(', ')}`);
    console.log(`not written: races/${raceId}.results (Track Limits does not re-grade), prices, priceHistory, Moonshot settlements`);

    if (!APPLY) continue;
    // A run stopped between the team transactions and this record: the teams it reached are
    // skipped as already corrected, so applyRaceCorrection neither re-checked their best race nor
    // synced their leagues. Do both for every team on the corrected version before the record
    // says "done". (A first run has none skipped, so this only runs on a resume.)
    let resumed = 0;
    if (summary.skippedAlreadyCorrected > 0) {
      const done = new Set(leagues);
      const updates = [];
      for (const t of (await db.collection('fantasyTeams').get()).docs) {
        const x = t.data();
        const s = await t.ref.collection('raceSnapshots').doc(raceId).get();
        if (!s.exists || s.data().resultsSig !== newSig) continue;
        if (!summary.teams.some((c) => c.teamId === t.id)) { await recomputeBestRace(t.ref); resumed++; }
        if (!x.leagueId || !x.userId) continue;
        updates.push({ leagueId: x.leagueId, userId: x.userId, points: (s.data().phases && s.data().phases.race && s.data().phases.race.points) || 0 });
      }
      const resynced = await syncLeaguesForPastRace(raceId, { season: race.seasonId, round: race.round, name: race.name ?? null }, updates.filter((u) => !done.has(u.leagueId)));
      if (resynced.length) console.log(`resumed: synced ${resynced.length} league(s) of teams corrected by an earlier, interrupted run`);
    }
    await db.collection('raceCorrections').doc(raceId).set({
      raceId, seasonId: race.seasonId ?? null, round: race.round ?? null,
      raceResults: built.results, resultsSig: newSig, previousSig: resultsSignature(old),
      teamsChanged: summary.teams.length, absolutePoints: abs, leagues,
      // on a resume these count this run only; resumedTeams were corrected by the interrupted run
      ...(resumed ? { resumedTeams: resumed } : {}),
      moonshotsToReview: summary.moonshotsToReview,
      source: 'provider classification (position and status), F-173 correctPastRaces.js',
      appliedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    console.log(`wrote raceCorrections/${raceId}`);
  }
  console.log(APPLY ? '\nAPPLIED.' : '\nDRY RUN — nothing written. Re-run with --apply.');
  if (refused) process.exit(1);
}

module.exports = { weekendUnderWay, PAST_RACES };

if (require.main === module) {
  requireFreshBuild();
  initAdmin();
  main().then(() => process.exit(0), (e) => { console.error(e.message || e); process.exit(1); });
}
