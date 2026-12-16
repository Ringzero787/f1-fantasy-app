/**
 * Run the projections job against production. READ-ONLY unless --apply is given.
 *
 *   SA_KEY=… node dist/workers/pitwall/src/cli/project.js [--apply] [--session=fp1] [--season=YYYY]
 *
 * Without --season it runs the server's current season (jobs/season.ts, F-158).
 *
 * Reads only the collections in model/inputs.ts (ADR-001). With --apply it writes the two payload
 * documents and one projection snapshot, all in pw_* collections that no client can touch.
 */
import { runProjections } from '../jobs/projections';
import { resolveSeason } from '../jobs/season';

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => (args.find((a) => a.startsWith(`--${name}=`)) ?? `--${name}=${fallback}`).split('=')[1];
const apply = args.includes('--apply');
const seasonFlag = flag('season', '');
const sessionKey = flag('session', 'daily');

const EXPECTED_PROJECT = 'f1-app-18077';
const key = process.env.SA_KEY;
if (!key) { console.error('SA_KEY must point at the service-account key (aidlc op loads it from ~/.config/aidlc/env).'); process.exit(2); }
// eslint-disable-next-line @typescript-eslint/no-var-requires
const cred = require(key) as { project_id: string };
if (cred.project_id !== EXPECTED_PROJECT) { console.error(`Refusing to run: key is for project ${cred.project_id}, expected ${EXPECTED_PROJECT}.`); process.exit(2); }
// firebase-admin lives in functions/node_modules; the worker keeps no dependency of its own.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const admin = require(require.resolve('firebase-admin', { paths: ['/data/f1-app/functions/node_modules'] }));
admin.initializeApp({ credential: admin.credential.cert(cred), projectId: EXPECTED_PROJECT });

(async () => {
  // a season reaches pw_* document ids on --apply: a year or nothing
  if (seasonFlag && !/^\d{4}$/.test(seasonFlag)) { console.error(`--season must be a four-digit year, got "${seasonFlag}".`); process.exit(2); }
  const season = seasonFlag || await resolveSeason(admin.firestore());
  if (!season) { console.error('No season: config/app.currentSeason is not set and there is no race to read it from.'); process.exit(2); }
  const run = await runProjections(admin.firestore(), { season, sessionKey, apply });
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log(`${apply ? 'APPLY' : 'DRY RUN'} · season ${run.season} round ${run.round} (${run.raceId}) · session ${run.sessionKey}`);
  console.log(`${run.counts.pastRaces} completed races used (${run.basis.races} of ${run.basis.season}${run.basis.carriedSeason ? `, ${run.basis.carriedRaces} carried from ${run.basis.carriedSeason}` : ''}) · ${run.counts.drivers} drivers · ${run.counts.constructors} constructors\n`);
  const drivers = run.projections.filter((p) => p.entityType === 'driver').sort((a, b) => b.median - a.median);
  console.log('DRIVER        FLOOR   MED  CEIL   WIN  PODIUM  TOP10   DNF   d$   RISE  FALL   d$ 15-85%');
  for (const p of drivers) console.log(`${p.entityId.padEnd(12)} ${pad(p.floor.toFixed(0), 5)} ${pad(p.median.toFixed(0), 5)} ${pad(p.ceiling.toFixed(0), 5)} ${pad((p.pWin * 100).toFixed(0) + '%', 5)} ${pad((p.pPodium * 100).toFixed(0) + '%', 7)} ${pad((p.pTop10 * 100).toFixed(0) + '%', 6)} ${pad((p.pDnf * 100).toFixed(0) + '%', 5)} ${pad(p.expectedPriceChange.toFixed(0), 4)} ${pad((p.pRise * 100).toFixed(0) + '%', 6)} ${pad((p.pFall * 100).toFixed(0) + '%', 5)}   ${p.priceLow === undefined ? '' : `${p.priceLow.toFixed(0)} to ${p.priceHigh?.toFixed(0)}`}`);
  const ctors = run.projections.filter((p) => p.entityType === 'constructor').sort((a, b) => b.median - a.median);
  console.log('\nCONSTRUCTOR   FLOOR   MED  CEIL   d$');
  for (const p of ctors) console.log(`${p.entityId.padEnd(12)} ${pad(p.floor.toFixed(0), 5)} ${pad(p.median.toFixed(0), 5)} ${pad(p.ceiling.toFixed(0), 5)} ${pad(p.expectedPriceChange.toFixed(0), 4)}`);
  console.log(run.weather.length ? '\nWEATHER       SKY            TEMP   RAIN   WIND' : '\nWEATHER: none for this round (no forecast within range, or no coordinates)');
  for (const w of run.weather) console.log(`${w.label.padEnd(13)} ${(w.sky ?? '—').padEnd(14)} ${pad(w.tempC === null ? '—' : `${w.tempC}°`, 5)} ${pad(w.rainMm === null ? '—' : `${w.rainMm}mm`, 6)} ${pad(w.windKph === null ? '—' : `${w.windKph}kph`, 6)}`);
  if (run.weatherMap) {
    const m = run.weatherMap;
    console.log(`\nWEATHER MAP  ${2 * m.radius + 1}x${2 * m.radius + 1} cells at ${m.spacingKm} km · ${m.sessions.map((x) => `${x.label} (${x.frames.length} frames)`).join(', ')}`);
    for (const sess of m.sessions) for (const f of sess.frames) {
      const wet = f.rainMm.filter((v) => v !== null && v > 0).length;
      console.log(`  ${sess.label.padEnd(12)} ${f.offsetH >= 0 ? '+' : ''}${f.offsetH}h  wet cells ${wet}/${f.rainMm.length}  wind ${f.windFromDeg === null ? '—' : `${f.windFromDeg}°`} ${f.windKph === null ? '' : `${f.windKph}kph`}`);
    }
  } else console.log('\nWEATHER MAP: none');
  console.log(run.news.length ? `\nWIRE (${run.news.length})` : '\nWIRE: no headlines in the window');
  for (const n of run.news) console.log(`  ${n.kind.padEnd(11)} ${n.tone} ${(n.entity ?? '—').padEnd(12)} ${n.text.slice(0, 80)}`);
  if (run.circuit) {
    console.log(`\nCIRCUIT  ${run.circuit.name} · ${run.circuit.classes.join(', ')} · ${run.circuit.racesInClass} race(s) of the same class this season`);
    console.log(`  fit ranking  ${run.circuit.fitRanking.map((f) => `${f.id} ${f.fit}`).join(' · ')}`);
    for (const d of run.circuit.likeThis.slice(0, 5)) console.log(`  ${d.id.padEnd(12)} ${String(d.n).padStart(2)} race(s) like this · ${String(d.avgPts).padStart(5)} pts · avg P${d.avgFinish}`);
  } else console.log('\nCIRCUIT: no characteristics for this venue');
  console.log(`\nPACE (${run.pace.length})  driver · starts · avg grid · avg finish · gained · finished`);
  for (const r of run.pace.slice(0, 8)) console.log(`  ${r.id.padEnd(12)} ${String(r.starts).padStart(2)}   ${String(r.avgGrid).padStart(5)}   ${String(r.avgFinish).padStart(5)}   ${String(r.gained).padStart(5)}   ${r.finishRate}%`);
  console.log(`\nLEAGUES (${run.leagues.length})  name · teams · most held`);
  for (const l of run.leagues) console.log(`  ${l.name.slice(0, 24).padEnd(24)} ${String(l.size).padStart(3)}   ${Object.entries(l.ownership).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([id, pct]) => `${id} ${pct}%`).join(' · ')}`);
  console.log(`\nSEASON (${run.seasonTable.length})  driver · points · projected`);
  for (const r of run.seasonTable.slice(0, 8)) console.log(`  ${r.id.padEnd(12)} ${String(r.points).padStart(5)}   ${String(r.projected).padStart(5)}`);
  console.log(run.wrote.length ? `\nWrote: ${run.wrote.join(', ')}` : '\nNothing was written.');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
