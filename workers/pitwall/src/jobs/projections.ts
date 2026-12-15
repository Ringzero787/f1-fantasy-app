/**
 * The `projections` job (F-070): read our own game data, simulate the next round, publish the
 * portal payloads. Inputs are limited to the closed list in model/inputs.ts (ADR-001) and the
 * scoring comes from functions/src/scoring/scoringCore.ts, so a projection cannot drift from
 * real scoring.
 *
 * Writes (Admin SDK only, rules deny every client):
 *   pw_pages/{season}_{round}     full payload, read with the pass claim
 *   pw_public/{season}_{round}    the free look
 *   pw_projections/{season}_{round}_{sessionKey}  one snapshot per refresh, for the movement chart
 */
import { assertAllowedInputs } from '../model/inputs';
import { pointsToRise } from '../model/priceRules';
import { fetchForecast, sessionWeather, MET_ATTRIBUTION, type SessionWeather } from '../model/weather';
import { buildWeatherMap, fetchGrid, type WeatherMap } from '../model/weatherMap';
import { buildWire, teamVariants, type Article, type WireItem } from '../model/wire';
import { scoreWeekend } from '../model/scoreRace';
import { buildPayload, shortName, shortTeamName, type ConstructorMeta, type DriverMeta, type RoundMeta } from '../model/payload';
import { buildCircuitReport, buildPace, buildSeasonTable, computeSplits, driverMix, driverStarts, fitFor, type CircuitReport, type PaceRow, type SeasonRow } from '../model/splits';
import { traitsOf } from '../model/circuitTraits';
import { buildLeagueDoc, type LeagueDoc, type LeagueTeam } from '../model/league';
import type { RoundSchedule } from './schedule';
import { DEFAULT_SIM, simulate, type SimOptions } from '../model/simulate';
import { DEFAULT_FORM, estimateForm, type Entrant } from '../model/strength';
import { carryWindow, previousSeason, scoresFor, type Basis } from '../model/carry';
import { aceMaxPrice } from '../../../../functions/src/scoring/scoringCore';
import { baseTotalOf, seatsOf, usesExpectedModel } from '../../../../functions/src/pricing/boardSource';
import { historyRace, type HistoryRace } from '../../../../functions/src/pricing/expectedPrices';
import { raceSeason } from '../../../../functions/src/season/current';
import { GRID_SIZE } from '../../../../functions/src/scoring/scoringCore';
import { boardMover, currentBoard, holdFinishes, impliedPoints, type BoardContext } from '../model/boardPrices';
import type { HistRace, History, Projection } from '../model/types';

/**
 * The slice of the Admin SDK this job uses, typed structurally so the package keeps no
 * firebase-admin dependency (the CLI and the service pass the real Firestore in).
 */
interface Snap { id: string; data(): Record<string, unknown> }
interface Query { where(field: string, op: string, value: unknown): Query; limit?(n: number): Query; get(): Promise<{ docs: Snap[] }> }
interface Col extends Query { doc(id: string): { set(data: Record<string, unknown>): Promise<unknown>; get(): Promise<{ data(): Record<string, unknown> | undefined }> } }
export interface Db { collection(name: string): Col }
const toDate = (v: unknown): Date | null => (v && typeof (v as { toDate?: () => Date }).toDate === 'function' ? (v as { toDate: () => Date }).toDate() : null);
const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

export interface ProjectionRun {
  season: string;
  round: number;
  raceId: string;
  sessionKey: string;
  projections: Projection[];
  wrote: string[];
  counts: { drivers: number; constructors: number; pastRaces: number };
  weather: SessionWeather[];
  weatherMap: WeatherMap | null;
  news: WireItem[];
  circuit: CircuitReport | null;
  pace: PaceRow[];
  seasonTable: SeasonRow[];
  leagues: LeagueDoc[];
  basis: Basis;
}

/** The current round's session times, for the schedule: the round in progress, else the next one. */
export async function loadRound(db: Db, season: string): Promise<RoundSchedule | null> {
  const snap = await db.collection('races').where('seasonId', '==', season).get();
  const races = snap.docs.map((d: Snap) => ({ id: d.id, ...d.data() }) as Record<string, any>);
  const byRound = (a: Record<string, any>, b: Record<string, any>) => num(a.round) - num(b.round);
  const next = races.filter((r) => r.status === 'in_progress').sort(byRound)[0] ?? races.filter((r) => r.status === 'upcoming').sort(byRound)[0];
  if (!next) return null;
  const schedule = (next.schedule ?? {}) as Record<string, unknown>;
  const sessions = ['fp1', 'fp2', 'fp3', 'sprintQualifying', 'sprint', 'qualifying', 'race']
    .map((key) => ({ key, at: toDate(schedule[key]) }))
    .filter((x): x is { key: string; at: Date } => x.at !== null);
  return { season, round: num(next.round), sessions };
}

/** Everything the job reads, in one place, so the input list can be asserted. */
export async function loadProjectionInputs(db: Db, season: string) {
  assertAllowedInputs(['races', 'raceScores', 'priceHistory', 'drivers', 'constructors', 'raceCorrections', 'seasons']);
  const before = previousSeason(season);
  const [racesSnap, carriedSnap, scoresSnap, driversSnap, ctorsSnap, correctionsSnap, seasonSnap, completedSnap] = await Promise.all([
    db.collection('races').where('seasonId', '==', season).get(),
    // F-158: the season before, for a season that has few races of its own (model/carry.ts)
    before ? db.collection('races').where('seasonId', '==', before).get() : Promise.resolve({ docs: [] as Snap[] }),
    db.collection('raceScores').get(),
    db.collection('drivers').get(),
    db.collection('constructors').get(),
    // F-200: what the server's price board reads besides the races (functions/src/pricing/boardSource.ts)
    db.collection('raceCorrections').get(),
    db.collection('seasons').doc(season).get(),
    db.collection('races').where('status', '==', 'completed').get(),
  ]);
  const races = racesSnap.docs.map((d: Snap) => ({ id: d.id, ...d.data() }) as Record<string, any>);
  const completedOf = (rows: Array<Record<string, any>>): HistRace[] => rows
    .filter((r: Record<string, any>) => r.status === 'completed' && Array.isArray(r.results?.raceResults) && r.results.raceResults.length > 0)
    .map((r: Record<string, any>) => ({
      id: r.id, season: String(r.seasonId), circuitId: String(r.circuitId ?? ''), round: num(r.round), hasSprint: Array.isArray(r.results.sprintResults) && r.results.sprintResults.length > 0,
      totalLaps: num(r.totalLaps) || r.results.raceResults.reduce((m: number, x: Record<string, unknown>) => (x.status === 'finished' ? Math.max(m, num(x.laps)) : m), 0),
      raceResults: r.results.raceResults, qualifyingResults: r.results.qualifyingResults ?? [], sprintResults: r.results.sprintResults ?? [],
    }))
    .sort((a: HistRace, b: HistRace) => a.round - b.round);
  const completed = completedOf(races);
  const window = carryWindow(season, completed, completedOf(carriedSnap.docs.map((d: Snap) => ({ id: d.id, ...d.data() }) as Record<string, any>)));
  const byRound = (a: Record<string, any>, b: Record<string, any>) => num(a.round) - num(b.round);
  // The round being run is still the round people are deciding about: a weekend flips to
  // `in_progress` at the first session, days before it is scored, and jumping to the next race then
  // would abandon the one everyone is looking at. So the current round is the one in progress, and
  // only when there is none does it become the next upcoming one.
  const running = races.filter((r: Record<string, any>) => r.status === 'in_progress').sort(byRound);
  const upcoming = [...running, ...races.filter((r: Record<string, any>) => r.status === 'upcoming').sort(byRound)];
  const drivers: DriverMeta[] = driversSnap.docs.map((d: Snap) => { const x = d.data(); return { id: d.id, number: num(x.number), name: String(x.name ?? d.id), constructorId: String(x.constructorId ?? ''), price: num(x.price), isActive: x.isActive !== false }; });
  const constructors: ConstructorMeta[] = ctorsSnap.docs.map((d: Snap) => { const x = d.data(); return { id: d.id, name: String(x.name ?? d.id), price: num(x.price), colors: x.colors as ConstructorMeta['colors'] }; });
  const stored = scoresSnap.docs.map((d: Snap) => d.data() as never);
  // `history` is this season alone (the season table); `pages` is what the descriptive views read
  const history: History = { races: completed, scores: scoresFor(completed, stored), prices: [] };
  const pages: History = { races: window.pages, scores: scoresFor(window.pages, stored), prices: [] };
  // F-200: the same history, seats and season document the server prices the board from. Built
  // with the server's own functions, so "active" and "corrected" mean here what they mean there.
  const corrected = new Map(correctionsSnap.docs.map((d: Snap) => [d.id, d.data().raceResults] as [string, unknown]));
  // Selected as the server's loadHistory selects them: every completed race whose season (the
  // field, else the year its id ends in) is this one or the one before. The model's own races above
  // are found by the seasonId field alone, which would miss a race that carries no field.
  const boardSeasons = new Set([season, String(Number(season) - 1)]);
  const boardHistory = completedSnap.docs
    .filter((d: Snap) => boardSeasons.has(raceSeason(d.id, d.data().seasonId) ?? ''))
    .map((d: Snap) => historyRace(d.id, d.data(), corrected.get(d.id)))
    .filter((r): r is HistoryRace => r !== null);
  const seats = seatsOf(driversSnap.docs.map((d: Snap) => ({ id: d.id, data: d.data() })), ctorsSnap.docs.map((d: Snap) => ({ id: d.id, data: d.data() })));
  return { history, pages, modelRaces: window.model, basis: window.basis, upcoming, drivers, constructors, boardHistory, seats, seasonDoc: seasonSnap.data() };
}

/**
 * Headlines for the wire. Read here rather than in loadProjectionInputs on purpose: `articles` is
 * not a model input and the model's allowlist has to stay truthful (ADR-001).
 */
export async function loadWireArticles(db: Db, since: Date): Promise<Article[]> {
  // The worker's Firestore surface is deliberately small (no orderBy), so the window is applied
  // here and the ordering is done in memory; a week of feed items is a few hundred documents.
  // Bounded all the same: a week is ~100 items, so 600 is a ceiling nobody reaches, not a page size.
  const q = db.collection('articles').where('publishedAt', '>=', since);
  const snap = await (q.limit ? q.limit(600) : q).get();
  return snap.docs.map((d: Snap) => {
    const x = d.data() as Record<string, any>;
    const at: Date = typeof x.publishedAt?.toDate === 'function' ? x.publishedAt.toDate() : new Date(String(x.publishedAt ?? ''));
    return { title: String(x.title ?? ''), summary: String(x.summary ?? ''), url: String(x.sourceUrl ?? ''), source: String(x.source ?? ''), category: String(x.category ?? 'general'), publishedAt: at };
  });
}

/**
 * Every league's teams, for the per-league documents. Read outside the model's input allowlist:
 * lineups are not a model input, and the allowlist has to stay truthful (ADR-001).
 */
export async function loadLeagueTeams(db: Db): Promise<Array<{ league: { id: string; name: string }; teams: LeagueTeam[] }>> {
  const [leaguesSnap, teamsSnap] = await Promise.all([db.collection('leagues').get(), db.collection('fantasyTeams').get()]);
  const byLeague = new Map<string, LeagueTeam[]>();
  for (const d of teamsSnap.docs) {
    const x = d.data() as Record<string, any>;
    if (typeof x.leagueId !== 'string' || !x.leagueId) continue;
    const ctor = Object.getOwnPropertyDescriptor(x, 'constructor')?.value as Record<string, unknown> | null | undefined;
    const t: LeagueTeam = {
      id: d.id, userId: String(x.userId ?? ''), name: String(x.name ?? 'Team'),
      totalPoints: num(x.totalPoints), lastRacePoints: num(x.lastRacePoints), budget: num(x.budget), racesSinceTransfer: num(x.racesSinceTransfer),
      drivers: (Array.isArray(x.drivers) ? x.drivers : []).map((r: Record<string, unknown>) => String(r?.driverId ?? '')).filter(Boolean),
      ctor: ctor && typeof ctor === 'object' ? String(ctor.constructorId ?? '') : '', ace: typeof x.aceDriverId === 'string' ? x.aceDriverId : '',
    };
    (byLeague.get(x.leagueId) ?? byLeague.set(x.leagueId, []).get(x.leagueId)!).push(t);
  }
  const out: Array<{ league: { id: string; name: string }; teams: LeagueTeam[] }> = [];
  for (const d of leaguesSnap.docs) {
    const teams = byLeague.get(d.id);
    if (!teams || teams.length < 2) continue;   // a league of one has no rivals and no ownership to speak of
    out.push({ league: { id: d.id, name: String((d.data() as Record<string, unknown>).name ?? 'League') }, teams });
  }
  return out;
}

/** F-200: the board is rebuilt for every 4th run: 2,500 price samples of the default 10,000 runs. */
export const BOARD_PRICE_EVERY = 4;

export interface ProjectOptions { season: string; sessionKey: string; sim?: Partial<SimOptions>; apply: boolean; now?: Date }

export async function runProjections(db: Db, opts: ProjectOptions): Promise<ProjectionRun> {
  const { history, pages, modelRaces, basis, upcoming, drivers, constructors, boardHistory, seats, seasonDoc } = await loadProjectionInputs(db, opts.season);
  const next = upcoming[0];
  if (!next) throw new Error(`no round in progress or upcoming in season ${opts.season}`);
  const round = num(next.round);
  const active = drivers.filter((d) => d.isActive && d.constructorId);
  if (active.length === 0) throw new Error('no active drivers');

  // Entrants for the next round: the active grid. Form comes from every completed race of the
  // season, and from the season before at a reduced weight (model/carry.ts).
  const entrants: Entrant[] = active.map((d) => ({ driverId: d.id, constructorId: d.constructorId }));
  const form = estimateForm(modelRaces, entrants, DEFAULT_FORM, opts.season);
  // The price rule. A season on the expected-points board (F-195) is projected by asking the
  // server's own board function what each simulated race would do to the prices (F-200,
  // model/boardPrices.ts); any other season moves by the tier rule (priceRules.ts). The season
  // document is read with the other inputs, and an unreadable one fails the job there: guessing the
  // rule would publish numbers from the wrong one.
  const tierRule = !usesExpectedModel(seasonDoc);
  const prices = new Map<string, number>([...drivers.map((d) => [d.id, d.price] as [string, number]), ...constructors.map((c) => [c.id, c.price] as [string, number])]);
  const boardCtx: BoardContext | null = tierRule ? null : { season: opts.season, round, history: boardHistory, drivers: seats.drivers, constructors: seats.constructors, gridSize: GRID_SIZE, baseTotal: baseTotalOf(seasonDoc), prices };
  const lastRace = modelRaces[modelRaces.length - 1];
  const projections = simulate(form, {
    totalLaps: num(next.totalLaps) || traitsOf(String(next.circuitId ?? ''))?.laps || (lastRace ? lastRace.totalLaps : 57),
    round,
    seasonId: opts.season,
    hasSprint: next.hasSprint === true,
    prices,
    ...(boardCtx ? { priceMove: boardMover(boardCtx), priceEvery: BOARD_PRICE_EVERY } : {}),
  }, { ...DEFAULT_SIM, ...opts.sim });

  // Pricing points per entity per past race, re-scored with the real rule, so the price direction the
  // portal shows is the blended one the backtest measured.
  const pricingHistory = new Map<string, number[]>();
  for (const race of pages.races) {
    const scored = scoreWeekend(race.raceResults, race.qualifyingResults, race.sprintResults, { totalLaps: race.totalLaps, round: race.round, seasonId: race.season });
    for (const [id, pts] of scored.pricingPoints) {
      const arr = pricingHistory.get(id) ?? [];
      arr.push(pts);
      pricingHistory.set(id, arr);
    }
  }

  // per-driver points per completed round, oldest first: `byEntity` for the form the pages show
  // (it may include the season before), `ownSeason` for the season table (it never does)
  const perRound = (h: History): Map<string, number[]> => {
    const out = new Map<string, number[]>();
    const order = new Map(h.races.map((r, i) => [r.id, i]));
    const rows = h.scores.filter((s) => order.has(s.raceId)).sort((a, b) => (order.get(a.raceId) ?? 0) - (order.get(b.raceId) ?? 0));
    for (const s of rows) { const arr = out.get(s.entityId) ?? []; arr.push(s.totalPoints); out.set(s.entityId, arr); }
    return out;
  };
  const byEntity = perRound(pages);
  const ownSeason = perRound(history);

  const schedule = (next.schedule ?? {}) as Record<string, unknown>;
  const roundMeta: RoundMeta = {
    season: opts.season, round, raceId: String(next.id), name: String(next.name ?? ''), city: String(next.city ?? next.country ?? ''),
    circuit: String(next.circuitName ?? next.circuitId ?? ''), firstSession: toDate(schedule.fp1), hasSprint: next.hasSprint === true,
    lockAt: next.hasSprint === true ? toDate(schedule.sprintQualifying) ?? toDate(schedule.qualifying) : toDate(schedule.fp3) ?? toDate(schedule.qualifying),
  };
  const nextRounds = upcoming.slice(0, 6).map((r: Record<string, any>) => ({ round: num(r.round), label: String(r.circuitId ?? r.city ?? r.id).slice(0, 3).toUpperCase(), hasSprint: r.hasSprint === true, circuitId: String(r.circuitId ?? '') }));
  // Splits from our own classifications (F-072 first cut): fit per coming round, the circuit
  // report, where each driver starts and finishes, and where the season is heading.
  const splits = computeSplits(pages.races, pages.scores);
  const starts = driverStarts(pages.races);
  const ownStarts = driverStarts(history.races);
  const activeIds = active.map((d) => d.id);
  const fit = new Map(activeIds.map((id) => [id, nextRounds.map((r) => fitFor(splits.get(id), traitsOf(r.circuitId)))]));
  const circuit = buildCircuitReport(String(next.circuitId ?? ''), pages.races, pages.scores, activeIds, constructors.map((c) => c.id), splits);
  const pace = buildPace(activeIds, starts);
  const median = new Map(projections.map((p) => [p.entityId, p.median]));
  const seasonTable = buildSeasonTable(activeIds, ownSeason, median, upcoming.length, ownStarts);
  // What a pick has to score to be worth its price. Undercut has no neutral band: below this it falls.
  // Under the board a price stands for price / 5.25 / the budget scale points, by construction.
  const boardScale = boardCtx ? currentBoard(boardCtx).scale : 1;
  // Unrounded: the board's figure is fractional. It counts qualifying and the race only (the board
  // leaves the sprint and the fastest lap out), so on a sprint weekend a projection runs ahead of it.
  const priceImplied = boardCtx ? (price: number) => impliedPoints(price, boardScale) : pointsToRise;
  const holdAt = boardCtx ? holdFinishes(boardCtx) : undefined;
  // Conditions for each session of this round. A failure here is no weather, never a guess.
  const sessionTimes = ([
    ['fp1', 'FP1', schedule.fp1], ['fp2', 'FP2', schedule.fp2], ['fp3', 'FP3', schedule.fp3],
    ['sprintQualifying', 'Sprint quali', schedule.sprintQualifying], ['sprint', 'Sprint', schedule.sprint],
    ['qualifying', 'Qualifying', schedule.qualifying], ['race', 'Race', schedule.race],
  ] as Array<[string, string, unknown]>)
    .map(([key, label, at]) => ({ key, label, at: toDate(at) }))
    .filter((x): x is { key: string; label: string; at: Date } => x.at !== null);
  const now = opts.now ?? new Date();
  const forecast = await fetchForecast(String(next.circuitId ?? ''));
  const weather = sessionWeather(sessionTimes, forecast, now);
  // The grid around the circuit, so rain can be seen coming. Only for sessions still ahead.
  const ahead = sessionTimes.filter((x) => x.at.getTime() > now.getTime() - 3600000);
  const grid = ahead.length ? await fetchGrid(String(next.circuitId ?? '')) : null;
  const weatherMap = grid ? buildWeatherMap(grid.center, ahead, grid.cells, now) : null;
  // Headlines, tagged to whoever they name.
  const names = {
    drivers: Object.fromEntries(active.map((d) => [d.id, shortName(d.name)])),
    constructors: Object.fromEntries(constructors.map((c) => [c.id, teamVariants(c.name, shortTeamName(c.name, c.id))])),
  };
  // Thirty rather than eight: readers mark headlines read and they leave the page, so there has
  // to be a backlog for the next ten to come from.
  const news = buildWire(await loadWireArticles(db, new Date(now.getTime() - 7 * 86400000)).catch((err) => { console.warn('[pw] wire unavailable:', err instanceof Error ? err.message : err); return []; }), names, now, { limit: 30 });

  const { full, free } = buildPayload({ round: roundMeta, nextRounds, drivers, constructors, projections, form: byEntity, ownership: new Map(), priceImplied, pricingHistory, priceRule: tierRule ? 'tiers' : 'expected', holdAt, asOf: opts.now ?? new Date(), budget: 1000, weather, weatherSource: weather.length || weatherMap ? MET_ATTRIBUTION : null, weatherMap, news, fit, circuit, pace, season: seasonTable, splits, mix: new Map(activeIds.map((id) => [id, driverMix(history.scores, id)])), basis, aceMax: aceMaxPrice(opts.season) });

  // Per-league documents: ownership and rivals, for league members only (rules).
  const leagues: LeagueDoc[] = (await loadLeagueTeams(db).catch((err) => { console.warn('[pw] leagues unavailable:', err instanceof Error ? err.message : err); return []; }))
    .map(({ league, teams }) => buildLeagueDoc(league, teams, { season: opts.season, round, asOf: opts.now ?? new Date() }));

  const id = `${opts.season}_${round}`;
  const wrote: string[] = [];
  if (opts.apply) {
    await db.collection('pw_pages').doc(id).set(full);
    await db.collection('pw_public').doc(id).set(free);
    for (const l of leagues) await db.collection('pw_leagues').doc(`${l.leagueId}_${id}`).set(l as unknown as Record<string, unknown>);
    if (leagues.length) wrote.push(`pw_leagues (${leagues.length})`);
    await db.collection('pw_projections').doc(`${id}_${opts.sessionKey}`).set({ season: opts.season, round, sessionKey: opts.sessionKey, asOf: full.asOf, projections: projections.map((p) => ({ ...p })) });
    wrote.push(`pw_pages/${id}`, `pw_public/${id}`, `pw_projections/${id}_${opts.sessionKey}`);
  }
  return { season: opts.season, round, raceId: roundMeta.raceId, sessionKey: opts.sessionKey, projections, wrote, counts: { drivers: full.drivers.length, constructors: full.constructors.length, pastRaces: modelRaces.length }, weather, weatherMap, news, circuit, pace, seasonTable, leagues, basis };
}
