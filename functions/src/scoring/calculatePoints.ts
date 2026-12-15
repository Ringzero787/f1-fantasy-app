import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';
// F-104: `leagues.doc(id)` throws synchronously on an unusable id, and these sync loops feed
// it straight from a client-written field. The rule and createTeamSecure stop new ones; this
// is so a row predating them cannot abort scoring for every league after it in the scan.
import { isUsableLeagueId as leagueIdIsUsable } from '../utils/leagueId';
/**
 * Skipping a league keeps scoring alive for everyone else, but silently it would show up only
 * as member totals drifting from team totals — so say it.
 */
const keepUsableLeague = (id: string): boolean => {
  if (leagueIdIsUsable(id)) return true;
  console.error('[Scoring] Skipping league sync for an unusable leagueId: %j', id);
  return false;
};
import { rebuildMarketCache } from '../cache/marketCache';
import {
  RACE_POINTS,
  SPRINT_POINTS,
  SPRINT_DNF_PENALTY,
  GRID_SIZE,
  aceMaxPrice,
  calculateLockBonus,
  calculateQualifyingPoints,
  calculateDriverPoints,
  RaceResult,
  SprintResult,
  QualifyingResult,
} from './scoringCore';
import { rankWrites, bestRaceUpdate, memberSeasonTotal, moonshotShare } from './standingsFields';
import { buildRaceSnapshot } from './raceSnapshots';
import { buildRaceScoreRows } from './raceScoreRows';
import { applyRaceCorrection, resultsSignature } from './raceCorrection';
import { writeLeagueRaceResult, type RaceMeta } from './leagueRaceResultsWriter';
import { settleMoonshotsForRace } from '../moonshot/settlement';
import { completedRaceCount, currentSeason, raceSeason, refusePastSeason, seasonRaces } from '../season/current';
import { loadExpectedBoard, seatsOf } from '../pricing/boardSource';

const db = admin.firestore();

// Price tier thresholds
const TIER_A_THRESHOLD = 240;
const TIER_B_THRESHOLD = 120;

// PPM thresholds for pricing
const PPM_GREAT = 0.06;
const PPM_GOOD = 0.04;
const PPM_POOR = 0.02;

const PRICE_CHANGES = {
  A_TIER: { great: 36, good: 12, poor: -12, terrible: -36 },
  B_TIER: { great: 24, good: 7, poor: -7, terrible: -24 },
  C_TIER: { great: 12, good: 5, poor: -5, terrible: -12 },
};

const MIN_PRICE = 5;
const MAX_PRICE = 700;
const DIMINISH_FLOOR = 400;
const DIMINISH_MIN_FACTOR = 0.25;

const DNF_PRICE_PENALTY_MAX = 24;
const DNF_PRICE_PENALTY_MIN = 2;

// Contract system
const CONTRACT_LENGTH_DEFAULT = 3;
const CONTRACT_LOCKOUT_RACES = 1;

// Firestore batch limit
const BATCH_OP_LIMIT = 499;

interface FantasyDriver {
  driverId: string;
  name: string;
  shortName: string;
  constructorId: string;
  purchasePrice: number;
  currentPrice: number;
  pointsScored: number;
  racesHeld: number;
  purchasedAtRaceId?: string;
  contractLength?: number;
  isReservePick?: boolean;
  addedAtRace?: number;
}

interface FantasyConstructor {
  constructorId: string;
  name: string;
  purchasePrice: number;
  currentPrice: number;
  pointsScored: number;
  racesHeld: number;
  contractLength?: number;
  isReservePick?: boolean;
  addedAtRace?: number;
}

interface FantasyTeam {
  userId: string;
  leagueId: string;
  drivers: FantasyDriver[];
  constructor: FantasyConstructor | null;
  totalPoints: number;
  budget: number;
  isLocked: boolean;
  lockStatus: {
    isSeasonLocked: boolean;
    canModify: boolean;
    lockReason?: string;
    nextUnlockTime?: FirebaseFirestore.Timestamp;
    [key: string]: unknown;
  };
  aceDriverId?: string;
  aceConstructorId?: string;
  lastTransferRaceId?: string;
  racesSinceTransfer: number;
  driverLockouts?: Record<string, number>;
  lockedPoints?: number;
  totalSpent?: number;
  scoredRaces?: string[];
  // F-054: best single race weekend (Phase 1 keeps it current)
  bestRacePoints?: number;
  bestRaceId?: string;
}

type PerformanceTier = 'great' | 'good' | 'poor' | 'terrible';

/**
 * Safely read a team's fantasy constructor.
 *
 * `team.constructor` (and equally `team['constructor']`) on a doc with NO
 * constructor field returns Object.prototype.constructor — a truthy function —
 * which then flows NaN into scoring math. Validate the shape before trusting it.
 */
function getTeamCtor(team: Record<string, any>): FantasyConstructor | null {
  const c = Object.prototype.hasOwnProperty.call(team, 'constructor') ? team['constructor'] : null;
  if (c && typeof c === 'object' && !Array.isArray(c) && typeof c.constructorId === 'string') {
    return c as FantasyConstructor;
  }
  return null;
}

// ─── Helper functions ───
// Pure scoring math (constants, calculateLockBonus, calculateQualifyingPoints,
// calculateDriverPoints, result types) now lives in ./scoringCore and is imported
// above, so the live pipeline and the diagnostic share one source of truth.

function getPerformanceTier(ppm: number): PerformanceTier {
  if (ppm >= PPM_GREAT) return 'great';
  if (ppm >= PPM_GOOD) return 'good';
  if (ppm >= PPM_POOR) return 'poor';
  return 'terrible';
}

function applyDiminishingReturns(change: number, currentPrice: number): number {
  if (change <= 0) return change;
  if (currentPrice <= DIMINISH_FLOOR) return change;
  const progress = Math.min(1, (currentPrice - DIMINISH_FLOOR) / (MAX_PRICE - DIMINISH_FLOOR));
  const factor = 1 - progress * (1 - DIMINISH_MIN_FACTOR);
  return Math.round(change * factor);
}

function calculatePriceChange(points: number, currentPrice: number): number {
  const ppm = currentPrice === 0 ? 0 : points / currentPrice;
  const performanceTier = getPerformanceTier(ppm);
  const priceChangeMap = currentPrice > TIER_A_THRESHOLD
    ? PRICE_CHANGES.A_TIER
    : currentPrice > TIER_B_THRESHOLD
      ? PRICE_CHANGES.B_TIER
      : PRICE_CHANGES.C_TIER;
  const rawChange = priceChangeMap[performanceTier];
  return applyDiminishingReturns(rawChange, currentPrice);
}

function calculateDnfPricePenalty(dnfLap: number, totalLaps: number): number {
  if (totalLaps <= 1) return DNF_PRICE_PENALTY_MIN;
  if (dnfLap <= 0) return DNF_PRICE_PENALTY_MAX;
  if (dnfLap >= totalLaps) return DNF_PRICE_PENALTY_MIN;
  const progress = (dnfLap - 1) / (totalLaps - 1);
  const penalty = DNF_PRICE_PENALTY_MIN +
    (DNF_PRICE_PENALTY_MAX - DNF_PRICE_PENALTY_MIN) * (1 - progress);
  return Math.ceil(penalty);
}

/**
 * Commit writes in batches respecting the 500-op Firestore limit.
 */
/**
 * Recursively sanitize data before writing to Firestore.
 * Replaces NaN with 0 and undefined with null to prevent Firestore write failures.
 */
function sanitizeForFirestore(obj: any): any {
  if (obj === undefined) return null;
  if (typeof obj === 'number' && isNaN(obj)) {
    // Last-resort guard. If this ever fires, an upstream calculation produced
    // NaN (e.g. a malformed result row) — writing 0 here can CLOBBER a stored
    // total, so treat any occurrence as a data bug to investigate immediately.
    console.error('[sanitize] DATA BUG: replaced NaN with 0 in Firestore write — upstream calculation produced NaN');
    return 0;
  }
  if (obj === null || typeof obj !== 'object') return obj;
  // Preserve FieldValue sentinels (increment, arrayUnion, serverTimestamp, etc.)
  if (obj.constructor && obj.constructor.name !== 'Object' && !Array.isArray(obj)) return obj;
  if (Array.isArray(obj)) return obj.map(sanitizeForFirestore);
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(obj)) {
    result[key] = sanitizeForFirestore(value);
  }
  return result;
}

/**
 * Turn update()-style dotted keys into the nested maps set({merge:true}) needs.
 *
 * commitInBatches writes with set/merge, where a key like
 * 'lockStatus.nextUnlockTime' is a literal field name rather than a path — the
 * write lands somewhere nothing reads, silently. Under merge:true a nested map
 * is deep-merged, so expanding here is exactly equivalent to what update()
 * would have done, and callers can use either style safely.
 */
function expandDottedKeys(data: Record<string, any>): Record<string, any> {
  if (!Object.keys(data).some(k => k.includes('.'))) return data;

  const out: Record<string, any> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!key.includes('.')) {
      out[key] = value;
      continue;
    }
    console.warn(`[commitInBatches] expanded dotted key "${key}" into a nested map (set/merge does not treat dots as paths)`);
    const parts = key.split('.');
    let cursor = out;
    for (let p = 0; p < parts.length - 1; p++) {
      const part = parts[p];
      if (typeof cursor[part] !== 'object' || cursor[part] === null || Array.isArray(cursor[part])) {
        cursor[part] = {};
      }
      cursor = cursor[part];
    }
    cursor[parts[parts.length - 1]] = value;
  }
  return out;
}

async function commitInBatches(
  ops: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }>
): Promise<void> {
  for (let i = 0; i < ops.length; i += BATCH_OP_LIMIT) {
    const batch = db.batch();
    const chunk = ops.slice(i, i + BATCH_OP_LIMIT);
    for (const op of chunk) {
      batch.set(op.ref, sanitizeForFirestore(expandDottedKeys(op.data)), { merge: true });
    }
    await batch.commit();
  }
}

/**
 * Deterministic league ranking (see standingsFields.orderMembers): totalPoints
 * desc, lastRacePoints desc, then member id asc as a stable final tiebreak.
 * Pass the weekend's raceId so the first ranking pass of that weekend
 * snapshots previousRank for the client's ▲/▼ movement (F-054).
 */
async function rankLeagueMembers(leagueId: string, raceId?: string): Promise<void> {
  const membersSnap = await db.collection('leagues').doc(leagueId).collection('members').get();
  const refs = new Map(membersSnap.docs.map((d) => [d.id, d.ref]));
  const writes = rankWrites(
    membersSnap.docs.map((d) => {
      const m = d.data();
      return { id: d.id, totalPoints: m.totalPoints, lastRacePoints: m.lastRacePoints, rank: m.rank, previousRankRaceId: m.previousRankRaceId };
    }),
    raceId,
  );
  await commitInBatches(writes.map((w) => ({ ref: refs.get(w.id)!, data: w.data })));
}

// ─── Qualifying scoring (standalone) ───

/**
 * Score qualifying results independently of race completion.
 * Awards quarter-rate position bonus via calculateQualifyingPoints (top 16 only).
 * Runs on every weekend, including sprint weekends.
 */
export async function handleQualifyingScoring(
  raceId: string,
  raceData: FirebaseFirestore.DocumentData,
): Promise<null> {
  if (await refusePastSeason(db, raceId, raceData.seasonId, 'Qualifying')) return null;
  const qualifyingResults: QualifyingResult[] = raceData.results?.qualifyingResults;
  if (!qualifyingResults || qualifyingResults.length === 0) {
    console.log(`[Qualifying] No qualifying results for ${raceId}`);
    return null;
  }

  console.log(`[Qualifying] Scoring qualifying for ${raceId} (${qualifyingResults.length} drivers)`);

  const qualifyingResultsMap = new Map<string, QualifyingResult>();
  qualifyingResults.forEach((r) => qualifyingResultsMap.set(r.driverId, r));

  // Pre-fetch driver/constructor prices for ace validation
  const [driverPriceSnap, ctorPriceSnap] = await Promise.all([
    db.collection('drivers').get(),
    db.collection('constructors').get(),
  ]);
  const driverPriceMap = new Map<string, number>();
  driverPriceSnap.docs.forEach((d) => driverPriceMap.set(d.id, d.data().price || 0));
  const ctorPriceMap = new Map<string, number>();
  ctorPriceSnap.docs.forEach((d) => ctorPriceMap.set(d.id, d.data().price || 0));

  const qualiScoredKey = `quali_${raceId}`;
  const teamsSnapshot = await db.collection('fantasyTeams').get();
  const pointsUpdates: { leagueId: string; userId: string; points: number }[] = [];

  for (const teamDoc of teamsSnapshot.docs) {
    const team = teamDoc.data() as FantasyTeam;

    // Idempotency guard: skip teams already scored for this qualifying
    if (team.scoredRaces && team.scoredRaces.includes(qualiScoredKey)) {
      console.log(`[Qualifying] Skipping team ${teamDoc.id} — already scored for ${qualiScoredKey}`);
      continue;
    }

    // Half-created shell teams can have drivers === undefined; iterating it
    // threw "Cannot read properties of undefined (reading 'map')" and aborted
    // the ENTIRE scoring run (this is what silently dropped monaco_2026). Skip
    // teams with no roster — they have nothing to score.
    if (!Array.isArray(team.drivers)) {
      console.log(`[Qualifying] Skipping team ${teamDoc.id} — no drivers array (empty/half-created)`);
      continue;
    }

    let teamPoints = 0;
    const aceDriverId = team.aceDriverId;

    // Score driver qualifying points
    const updatedDrivers = team.drivers.map((driver) => {
      let isAce = driver.driverId === aceDriverId;
      if (isAce) {
        const price = driverPriceMap.get(driver.driverId) || 0;
        if (price > aceMaxPrice(raceSeason(raceId, raceData.seasonId))) isAce = false;
      }

      const qualiResult = qualifyingResultsMap.get(driver.driverId);
      let qualiPoints = qualiResult ? calculateQualifyingPoints(qualiResult.position) : 0;
      if (isAce) qualiPoints *= 2;

      teamPoints += qualiPoints;
      return {
        ...driver,
        pointsScored: (driver.pointsScored || 0) + qualiPoints,
      };
    });

    // Score constructor qualifying points
    const teamCtor = getTeamCtor(team as Record<string, any>);
    let updatedConstructor = teamCtor;
    if (teamCtor) {
      const ctor = teamCtor;
      let isAceConstructor = team.aceConstructorId === ctor.constructorId;
      if (isAceConstructor) {
        const price = ctorPriceMap.get(ctor.constructorId) || 0;
        if (price > aceMaxPrice(raceSeason(raceId, raceData.seasonId))) isAceConstructor = false;
      }

      let ctorQualiPoints = 0;
      const ctorQualiResults = qualifyingResults.filter(
        (r) => r.constructorId === ctor.constructorId,
      );
      for (const qr of ctorQualiResults) {
        ctorQualiPoints += calculateQualifyingPoints(qr.position);
      }
      if (isAceConstructor) ctorQualiPoints *= 2;

      teamPoints += ctorQualiPoints;
      updatedConstructor = {
        ...ctor,
        pointsScored: (ctor.pointsScored || 0) + ctorQualiPoints,
      };
    }

    // F-098: written for every team, not only the ones that scored. The marker in
    // scoredRaces is what the idempotency guard above reads AND what reopens the ace for
    // the gap between qualifying and the race (firestore.rules `aceIsFrozen`), so a
    // zero-point session used to cost that player the window and leave them re-scored on
    // every run. increment(0) is a no-op and the snapshot of a blank session is still
    // the roster as fielded, which is what F-029 is for.
    {
      const updateData: Record<string, any> = {
        drivers: updatedDrivers,
        // increment() instead of snapshot + add: the snapshot may be minutes
        // stale by write time, so a concurrent writer's points would be lost.
        totalPoints: admin.firestore.FieldValue.increment(teamPoints),
        scoredRaces: admin.firestore.FieldValue.arrayUnion(qualiScoredKey),
      };
      if (updatedConstructor) {
        updateData['constructor'] = updatedConstructor;
      }

      try {
        // F-029: the roster as fielded and this phase's points, in the same commit as the team update.
        const batch = db.batch();
        batch.set(teamDoc.ref, updateData, { merge: true });
        batch.set(teamDoc.ref.collection('raceSnapshots').doc(raceId), sanitizeForFirestore(buildRaceSnapshot({
          teamId: teamDoc.id, team, constructorBefore: teamCtor, raceId,
          season: raceData.seasonId, round: raceData.round, phase: 'qualifying', teamPoints,
          driversAfter: updatedDrivers, constructorAfter: updatedConstructor,
          scoredAt: admin.firestore.FieldValue.serverTimestamp(),
        })), { merge: true });
        await batch.commit();
      } catch (err) {
        console.error(`[Qualifying] Failed to update team ${teamDoc.id}:`, err);
        continue;
      }

      pointsUpdates.push({
        leagueId: team.leagueId,
        userId: team.userId,
        points: teamPoints,
      });
    }
  }

  console.log(`[Qualifying] Scored ${pointsUpdates.length} teams for ${raceId}`);

  // Sync league member totalPoints from team docs (authoritative source)
  const affectedLeagues = [...new Set(pointsUpdates.map((u) => u.leagueId).filter(Boolean))]
    .filter(keepUsableLeague);
  for (const leagueId of affectedLeagues) {
    const leagueTeamsSnap = await db.collection('fantasyTeams').where('leagueId', '==', leagueId).get();
    // F-107: the same total as Phase 4 — totalPoints + lockedPoints + moonshotPoints — or the
    // table would drop every Moonshot between the race and the next qualifying.
    const teamPtsByUser = new Map<string, number>();
    const moonshotByUser = new Map<string, number>();
    leagueTeamsSnap.docs.forEach(d => {
      const t = d.data();
      const ms = moonshotShare(t);
      const pts = memberSeasonTotal(t);
      teamPtsByUser.set(t.userId, (teamPtsByUser.get(t.userId) || 0) + pts);
      moonshotByUser.set(t.userId, (moonshotByUser.get(t.userId) || 0) + ms);
    });
    const membersSnap = await db.collection('leagues').doc(leagueId).collection('members').get();
    const memberOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    membersSnap.docs.forEach(d => {
      const pts = teamPtsByUser.get(d.id);
      if (pts !== undefined) memberOps.push({ ref: d.ref, data: { totalPoints: pts, moonshotPoints: moonshotByUser.get(d.id) || 0 } });
    });
    await commitInBatches(memberOps);
    await rankLeagueMembers(leagueId, raceId);
  }

  console.log(`[Qualifying] Updated rankings for ${affectedLeagues.length} leagues`);
  return null;
}

// ─── Sprint scoring (standalone, scored after sprint ends on Saturday) ───

/**
 * Score sprint results independently before the main race.
 * Awards sprint points: [5, 4, 3, 3, 2, 2, 1, 1] for top 8.
 * DNF/DSQ: -3 points. Ace 2x applies.
 */
export async function handleSprintScoring(
  raceId: string,
  sprintResults: SprintResult[],
  // F-029: season and round for the race snapshot; optional so older callers keep working
  raceData: { seasonId?: string | number | null; round?: number | null } = {},
): Promise<null> {
  if (await refusePastSeason(db, raceId, raceData.seasonId, 'Sprint')) return null;
  if (!sprintResults || sprintResults.length === 0) {
    console.log(`[Sprint] No sprint results for ${raceId}`);
    return null;
  }

  console.log(`[Sprint] Scoring sprint for ${raceId} (${sprintResults.length} drivers)`);

  const sprintResultsMap = new Map<string, SprintResult>();
  sprintResults.forEach((r) => sprintResultsMap.set(r.driverId, r));

  // Pre-fetch driver prices for ace validation
  const driverPriceSnap = await db.collection('drivers').get();
  const driverPriceMap = new Map<string, number>();
  driverPriceSnap.docs.forEach((d) => driverPriceMap.set(d.id, d.data().price || 0));

  const sprintScoredKey = `sprint_${raceId}`;
  const teamsSnapshot = await db.collection('fantasyTeams').get();
  const pointsUpdates: { leagueId: string; userId: string; points: number }[] = [];

  for (const teamDoc of teamsSnapshot.docs) {
    const team = teamDoc.data() as FantasyTeam;

    // Idempotency guard
    if (team.scoredRaces && team.scoredRaces.includes(sprintScoredKey)) {
      console.log(`[Sprint] Skipping team ${teamDoc.id} — already scored for ${sprintScoredKey}`);
      continue;
    }

    // Skip shell teams with no roster (drivers === undefined) — see the
    // qualifying handler note; an unguarded map() here aborted the whole run.
    if (!Array.isArray(team.drivers)) {
      console.log(`[Sprint] Skipping team ${teamDoc.id} — no drivers array (empty/half-created)`);
      continue;
    }

    let teamPoints = 0;
    const aceDriverId = team.aceDriverId;

    // Score each driver's sprint result
    const updatedDrivers = team.drivers.map((driver) => {
      let isAce = driver.driverId === aceDriverId;
      if (isAce) {
        const price = driverPriceMap.get(driver.driverId) || 0;
        if (price > aceMaxPrice(raceSeason(raceId, raceData.seasonId))) isAce = false;
      }

      const sr = sprintResultsMap.get(driver.driverId);
      let sprintPts = 0;
      if (sr) {
        if (sr.status === 'finished'
            && sr.position >= 1 && sr.position <= SPRINT_POINTS.length) {
          sprintPts = SPRINT_POINTS[sr.position - 1];
        } else if (sr.status === 'dnf' || sr.status === 'dsq') {
          sprintPts = SPRINT_DNF_PENALTY;
        }
      }
      if (isAce) sprintPts *= 2;

      teamPoints += sprintPts;
      return {
        ...driver,
        pointsScored: (driver.pointsScored || 0) + sprintPts,
      };
    });

    // F-098: written for every team — see the qualifying handler. The marker gates both
    // the idempotency guard and the ace freeze, so it cannot depend on having scored.
    {
      const updateData: Record<string, any> = {
        drivers: updatedDrivers,
        // increment() — see qualifying handler note on stale snapshots.
        totalPoints: admin.firestore.FieldValue.increment(teamPoints),
        scoredRaces: admin.firestore.FieldValue.arrayUnion(sprintScoredKey),
      };

      try {
        // F-029: see the qualifying handler. Constructors do not score in sprints.
        const sprintCtor = getTeamCtor(team as Record<string, any>);
        const batch = db.batch();
        batch.set(teamDoc.ref, updateData, { merge: true });
        batch.set(teamDoc.ref.collection('raceSnapshots').doc(raceId), sanitizeForFirestore(buildRaceSnapshot({
          teamId: teamDoc.id, team, constructorBefore: sprintCtor, raceId,
          season: raceData.seasonId, round: raceData.round, phase: 'sprint', teamPoints,
          driversAfter: updatedDrivers, constructorAfter: sprintCtor,
          scoredAt: admin.firestore.FieldValue.serverTimestamp(),
        })), { merge: true });
        await batch.commit();
      } catch (err) {
        console.error(`[Sprint] Failed to update team ${teamDoc.id}:`, err);
        continue;
      }

      pointsUpdates.push({
        leagueId: team.leagueId,
        userId: team.userId,
        points: teamPoints,
      });
    }
  }

  console.log(`[Sprint] Scored ${pointsUpdates.length} teams for ${raceId}`);

  // Sync league member totalPoints from team docs (authoritative source)
  const affectedLeagues = [...new Set(pointsUpdates.map((u) => u.leagueId).filter(Boolean))]
    .filter(keepUsableLeague);
  for (const leagueId of affectedLeagues) {
    const leagueTeamsSnap = await db.collection('fantasyTeams').where('leagueId', '==', leagueId).get();
    // F-107: the same total as Phase 4 — totalPoints + lockedPoints + moonshotPoints — or the
    // table would drop every Moonshot between the race and the next qualifying.
    const teamPtsByUser = new Map<string, number>();
    const moonshotByUser = new Map<string, number>();
    leagueTeamsSnap.docs.forEach(d => {
      const t = d.data();
      const ms = moonshotShare(t);
      const pts = memberSeasonTotal(t);
      teamPtsByUser.set(t.userId, (teamPtsByUser.get(t.userId) || 0) + pts);
      moonshotByUser.set(t.userId, (moonshotByUser.get(t.userId) || 0) + ms);
    });
    const membersSnap = await db.collection('leagues').doc(leagueId).collection('members').get();
    const memberOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    membersSnap.docs.forEach(d => {
      const pts = teamPtsByUser.get(d.id);
      if (pts !== undefined) memberOps.push({ ref: d.ref, data: { totalPoints: pts, moonshotPoints: moonshotByUser.get(d.id) || 0 } });
    });
    await commitInBatches(memberOps);
    await rankLeagueMembers(leagueId, raceId);
  }

  console.log(`[Sprint] Updated rankings for ${affectedLeagues.length} leagues`);
  return null;
}

// ─── Main trigger ───

/**
 * Single trigger fired when a race transitions to 'completed'.
 * Performs all 5 phases:
 *   1. Score fantasy teams
 *   2. Update driver/constructor market prices
 *   3. Update currentPrices in fantasy team docs + recalc budgets
 *   4. Update league rankings
 *   5. Unlock non-season-locked teams
 */
/**
 * Phase 4 of race scoring, also run by the result-correction path (F-168): set each affected
 * league's member totals from the authoritative team docs, re-rank, and rewrite the weekend's
 * league race result. `pointsUpdates` is this race's race-phase points per team; it supplies
 * lastRacePoints and the weekend leaderboard. Returns the leagues it synced.
 */
export async function syncLeaguesForRace(
  raceId: string,
  race: Omit<RaceMeta, 'raceId'>,
  pointsUpdates: { leagueId: string; userId: string; points: number }[],
): Promise<string[]> {
  const affectedLeagues = [...new Set(pointsUpdates.map((u) => u.leagueId).filter(Boolean))]
  .filter(keepUsableLeague);

  for (const leagueId of affectedLeagues) {
    // Get all teams in this league
    const leagueTeamsSnap = await db
      .collection('fantasyTeams')
      .where('leagueId', '==', leagueId)
      .get();

    // This race's points per user: sum each team's entry exactly once.
    // (The old find()-per-team approach returned the FIRST matching entry for
    // every team a user owned, double-counting lastRacePoints for two-team users.)
    const lastRaceByUser = new Map<string, number>();
    for (const u of pointsUpdates) {
      if (u.leagueId !== leagueId) continue;
      lastRaceByUser.set(u.userId, (lastRaceByUser.get(u.userId) || 0) + u.points);
    }

    // Build userId → totalPoints from authoritative team docs
    const teamPointsByUser = new Map<string, { totalPoints: number; lastRacePoints: number; moonshotPoints: number }>();
    for (const teamDoc of leagueTeamsSnap.docs) {
      const team = teamDoc.data();
      const userId = team.userId;
      // F-107: season standings order by totalPoints + lockedPoints + moonshotPoints; the
      // Moonshot share is also written on the member so the table can show it as its own column.
      const moonshotPoints = moonshotShare(team);
      const teamTotal = memberSeasonTotal(team);

      // If user has multiple teams in same league, sum team totals;
      // lastRacePoints comes from the per-user map (already summed).
      const existing = teamPointsByUser.get(userId);
      if (existing) {
        teamPointsByUser.set(userId, {
          totalPoints: existing.totalPoints + teamTotal,
          lastRacePoints: lastRaceByUser.get(userId) ?? 0,
          moonshotPoints: existing.moonshotPoints + moonshotPoints,
        });
      } else {
        teamPointsByUser.set(userId, {
          totalPoints: teamTotal,
          lastRacePoints: lastRaceByUser.get(userId) ?? 0,
          moonshotPoints,
        });
      }
    }

    // SET league member totalPoints from team data (authoritative, no drift)
    const membersSnapshot = await db
      .collection('leagues')
      .doc(leagueId)
      .collection('members')
      .get();

    const memberOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    for (const memberDoc of membersSnapshot.docs) {
      const userId = memberDoc.id;
      const teamData = teamPointsByUser.get(userId);

      if (teamData) {
        memberOps.push({
          ref: memberDoc.ref,
          data: {
            totalPoints: teamData.totalPoints,
            lastRacePoints: teamData.lastRacePoints,
            lastRaceId: raceId,
            moonshotPoints: teamData.moonshotPoints,
          },
        });
      }
    }

    await commitInBatches(memberOps);

    // Recalculate rankings (deterministic, with tiebreaks)
    await rankLeagueMembers(leagueId, raceId);

    // F-062: this weekend's leaderboard and race winners. A failure here must not
    // undo scoring, so it is logged and the next scored race re-syncs race wins.
    try {
      await writeLeagueRaceResult(db, leagueId,
        { raceId, ...race },
        leagueTeamsSnap.docs, membersSnapshot.docs, lastRaceByUser);
    } catch (err) {
      console.error(`[Phase 4] race result for league ${leagueId} failed:`, err);
    }
  }

  return affectedLeagues;
}

/**
 * F-173: league standings after a correction to a race that is NOT the latest scored one. Season
 * totals come from the team docs and every member is re-ranked, but without a raceId, so
 * `previousRank` and the movement arrows (which belong to the newest race) stay as they are, and
 * `lastRacePoints` / `lastRaceId` are not touched. The corrected race's own weekend leaderboard is
 * rewritten (only where the league already has one) and race wins re-counted. A user whose team has
 * no snapshot for the race keeps the points the stored leaderboard gave them.
 */
export async function syncLeaguesForPastRace(
  raceId: string,
  race: Omit<RaceMeta, 'raceId'>,
  pointsUpdates: { leagueId: string; userId: string; points: number }[],
): Promise<string[]> {
  const leagues = [...new Set(pointsUpdates.map((u) => u.leagueId).filter(Boolean))].filter(keepUsableLeague);
  for (const leagueId of leagues) {
    const leagueRef = db.collection('leagues').doc(leagueId);
    const [teamsSnap, membersSnap, stored] = await Promise.all([
      db.collection('fantasyTeams').where('leagueId', '==', leagueId).get(),
      leagueRef.collection('members').get(),
      leagueRef.collection('raceResults').doc(raceId).get(),
    ]);
    const totals = new Map<string, { totalPoints: number; moonshotPoints: number }>();
    for (const t of teamsSnap.docs) {
      const team = t.data();
      if (!team.userId) continue;
      const cur = totals.get(team.userId) ?? { totalPoints: 0, moonshotPoints: 0 };
      totals.set(team.userId, { totalPoints: cur.totalPoints + memberSeasonTotal(team), moonshotPoints: cur.moonshotPoints + moonshotShare(team) });
    }
    const memberOps = membersSnap.docs.filter((m) => totals.has(m.id)).map((m) => ({ ref: m.ref, data: totals.get(m.id)! }));
    await commitInBatches(memberOps);
    await rankLeagueMembers(leagueId); // no raceId: rank only, previousRank stays the newest race's
    if (stored.exists) {
      const fallback = new Map<string, number>();
      for (const e of (stored.data()?.entries ?? []) as Array<{ userId?: string; points?: number }>) {
        if (e && typeof e.userId === 'string' && typeof e.points === 'number') fallback.set(e.userId, e.points);
      }
      const freshMembers = await leagueRef.collection('members').get();
      await writeLeagueRaceResult(db, leagueId, { raceId, ...race }, teamsSnap.docs, freshMembers.docs, fallback);
    }
  }
  return leagues;
}

export const onRaceCompleted = functions
  .runWith({ timeoutSeconds: 540 })
  .firestore.document('races/{raceId}')
  .onUpdate(async (change, context) => {
    const raceId = context.params.raceId;
    const beforeData = change.before.data();
    const afterData = change.after.data();

    // NOTE: standalone qualifying scoring is NOT handled here. checkQualifyingResults
    // calls handleQualifyingScoring() directly after setting qualifyingScored=true.
    // This trigger previously ALSO fired on that flag transition, so two concurrent
    // executions raced the non-transactional scoredRaces guard and double-scored
    // qualifying for whichever teams the second run snapshotted before the first
    // run's writes landed. The direct call is the single intended path.

    // F-168: a completed race whose results changed (a stewards' correction re-approved by the
    // ingestion's correction pass, or the correctRaceResults.js repair) is applied to the teams
    // as a delta. Without this the race-scoring guard (scoredRaces) skipped every team and the
    // correction reached only Track Limits. Idempotent per team via the snapshot's resultsSig.
    if (beforeData.status === 'completed' && afterData.status === 'completed') {
      if (resultsSignature(beforeData.results) === resultsSignature(afterData.results)) return null;
      if (await refusePastSeason(db, raceId, afterData.seasonId, 'Correction')) return null;
      try {
        await applyRaceCorrection(db, raceId, afterData, beforeData.results || {}, afterData.results || {}, {
          dryRun: false, syncLeagues: syncLeaguesForRace,
        }, beforeData.totalLaps);
      } catch (err) {
        console.error(`[Correction] ${raceId} failed:`, err);
      }
      return null;
    }

    // Only process when race just completed
    if (beforeData.status === 'completed' || afterData.status !== 'completed') {
      return null;
    }

    // F-151: a race from a season before the current one never scores into today's teams (after the
    // rollover they are 2027 teams; a re-approved 2026 race would add 2026 points to them)
    if (await refusePastSeason(db, raceId, afterData.seasonId, 'Scoring')) return null;

    const results = afterData.results;
    if (!results || !results.raceResults) {
      console.log('No race results found');
      return null;
    }

    const raceResults: RaceResult[] = results.raceResults;
    const sprintResults: SprintResult[] | null = results.sprintResults || null;
    const qualifyingResults: QualifyingResult[] | null = results.qualifyingResults || null;

    // Skip qualifying if already scored independently (via checkQualifyingResults)
    const qualifyingAlreadyScored = afterData.qualifyingScored === true && beforeData.qualifyingScored === true;
    const scoreQualifying = !qualifyingAlreadyScored
      && !!qualifyingResults && qualifyingResults.length > 0;

    // Build lookup maps
    const raceResultsMap = new Map<string, RaceResult>();
    raceResults.forEach((r) => raceResultsMap.set(r.driverId, r));

    const sprintResultsMap = new Map<string, SprintResult>();
    if (sprintResults) {
      sprintResults.forEach((r) => sprintResultsMap.set(r.driverId, r));
    }

    // Always build the quali map so the per-driver raceScores breakdown (Phase 0.5)
    // reflects qualifying points even when qualifying was already scored standalone
    // on Saturday. Team scoring (Phase 1) still gates quali on `scoreQualifying` to
    // avoid double-counting — only the breakdown display reads the map unconditionally.
    const qualifyingResultsMap = new Map<string, QualifyingResult>();
    if (qualifyingResults) {
      qualifyingResults.forEach((r) => qualifyingResultsMap.set(r.driverId, r));
    }

    // Pre-fetch all driver and constructor prices for ace validation
    const driverPriceSnap = await db.collection('drivers').get();
    const driverPriceMap = new Map<string, number>();
    driverPriceSnap.docs.forEach((d) => driverPriceMap.set(d.id, d.data().price || 0));

    const ctorPriceSnap = await db.collection('constructors').get();
    const ctorPriceMap = new Map<string, number>();
    ctorPriceSnap.docs.forEach((d) => ctorPriceMap.set(d.id, d.data().price || 0));

    // ─── PHASE 0.5: Write per-driver/constructor race scores ───
    console.log(`[Phase 0.5] Writing race scores for ${raceId}`);
    // F-168: the rows come from buildRaceScoreRows (raceScoreRows.ts), the same function the
    // result-correction path uses, so a corrected race is re-derived by identical rules.
    const raceScoreOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> =
      buildRaceScoreRows(raceResults, sprintResults, qualifyingResults, {
        raceId, seasonId: afterData.seasonId ?? null, round: afterData.round || 0, totalLaps: afterData.totalLaps,
      }).map((row) => ({
        ref: db.collection('raceScores').doc(`${raceId}__${row.entityId}`),
        data: { ...row, timestamp: admin.firestore.FieldValue.serverTimestamp() },
      }));

    await commitInBatches(raceScoreOps);
    console.log(`[Phase 0.5] Wrote ${raceScoreOps.length} race scores`);

    // Neutral per-entity point components (race/sprint/quali, no ace/lock/stale)
    // from the breakdown, used for the Phase 1 reconciliation guard below.
    const neutralByEntity = new Map<string, { racePoints: number; sprintPoints: number; qualiPoints: number }>();
    for (const op of raceScoreOps) {
      neutralByEntity.set(op.data.entityId, {
        racePoints: op.data.racePoints || 0,
        sprintPoints: op.data.sprintPoints || 0,
        qualiPoints: op.data.qualiPoints || 0,
      });
    }

    // ─── PHASE 1: Score fantasy teams ───
    console.log(`[Phase 1] Scoring teams for race ${raceId}`);

    const teamsSnapshot = await db.collection('fantasyTeams').get();
    const teamOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    const pointsUpdates: { leagueId: string; userId: string; points: number }[] = [];
    // Double-entry guard: each team's scored points, re-derived independently from
    // the neutral breakdown, must equal the team-scored points. A mismatch means the
    // breakdown (Phase 0.5) and team scoring (Phase 1) have diverged — the exact bug
    // class that hid qualifying points from players.
    const reconMismatches: Array<{ teamId: string; expected: number; got: number }> = [];

    for (const teamDoc of teamsSnapshot.docs) {
      const team = teamDoc.data() as FantasyTeam;

      // Idempotency guard: skip teams already scored for this race
      if (team.scoredRaces && team.scoredRaces.includes(raceId)) {
        console.log(`[Phase 1] Skipping team ${teamDoc.id} — already scored for ${raceId}`);
        continue;
      }

      // Shell teams with no roster (drivers === undefined) crashed the
      // `for (const driver of team.drivers)` below with "team.drivers is not
      // iterable", aborting Phase 1 for EVERY team and leaving the race
      // unscored (root cause of monaco_2026 never scoring). Skip them.
      if (!Array.isArray(team.drivers)) {
        console.log(`[Phase 1] Skipping team ${teamDoc.id} — no drivers array (empty/half-created)`);
        continue;
      }

      let teamPoints = 0;
      let reconTeamPoints = 0;
      const aceDriverId = team.aceDriverId;

      // Skip sprint in race scoring if already scored independently
      const sprintAlreadyScored = team.scoredRaces?.includes(`sprint_${raceId}`) ?? false;

      // Calculate driver points
      const updatedDrivers: FantasyDriver[] = [];
      for (const driver of team.drivers) {
        const raceResult = raceResultsMap.get(driver.driverId);
        const sprintResult = sprintAlreadyScored ? null : (sprintResultsMap.get(driver.driverId) || null);
        let isAce = driver.driverId === aceDriverId;

        // Server-side ace price validation: drivers over $200 cannot be ace
        if (isAce) {
          const driverPrice = driverPriceMap.get(driver.driverId) || 0;
          if (driverPrice > aceMaxPrice(raceSeason(raceId, afterData.seasonId))) {
            console.warn(`Invalid ace: driver ${driver.driverId} price $${driverPrice} > $${aceMaxPrice(raceSeason(raceId, afterData.seasonId))}`);
            isAce = false;
          }
        }

        let driverPoints = 0;
        if (raceResult) {
          driverPoints = calculateDriverPoints(raceResult, sprintResult, driver.racesHeld, isAce, {
            totalLaps: afterData.totalLaps,
            round: afterData.round,
            seasonId: afterData.seasonId,
          });
        }

        // Qualifying points (quarter-rate bonus, all weekends) — only when quali
        // wasn't already scored standalone on Saturday (scoreQualifying gate).
        if (scoreQualifying) {
          const qualiResult = qualifyingResultsMap.get(driver.driverId);
          if (qualiResult) {
            let qualiPoints = calculateQualifyingPoints(qualiResult.position);
            if (isAce) qualiPoints *= 2;
            driverPoints += qualiPoints;
          }
        }

        teamPoints += driverPoints;

        // Re-derive the same points from the neutral breakdown, mirroring the gates
        // above (sprint excluded if already scored Saturday; quali only when scored
        // at race time; ace doubles base, lock bonus added after).
        const dn = neutralByEntity.get(driver.driverId);
        if (dn) {
          const base = dn.racePoints
            + (sprintAlreadyScored ? 0 : dn.sprintPoints)
            + (scoreQualifying ? dn.qualiPoints : 0);
          reconTeamPoints += base * (isAce ? 2 : 1) + calculateLockBonus(driver.racesHeld);
        }

        updatedDrivers.push({
          ...driver,
          pointsScored: (driver.pointsScored || 0) + driverPoints,
          racesHeld: (driver.racesHeld || 0) + 1,
        });
      }

      // Calculate constructor points
      let updatedConstructor: FantasyConstructor | null = null;
      const phase1Ctor = getTeamCtor(team as Record<string, any>);
      if (phase1Ctor) {
        const ctor = phase1Ctor;
        let isAceConstructor = team.aceConstructorId === ctor.constructorId;

        // Server-side ace constructor price validation: constructors over $200 cannot be ace
        if (isAceConstructor) {
          const ctorPrice = ctorPriceMap.get(ctor.constructorId) || 0;
          if (ctorPrice > aceMaxPrice(raceSeason(raceId, afterData.seasonId))) {
            console.warn(`Invalid ace constructor: ${ctor.constructorId} price $${ctorPrice} > $${aceMaxPrice(raceSeason(raceId, afterData.seasonId))}`);
            isAceConstructor = false;
          }
        }

        let constructorPoints = 0;

        const constructorDriverResults = raceResults.filter(
          (r) => r.constructorId === ctor.constructorId
        );
        for (const result of constructorDriverResults) {
          if (result.status === 'finished') {
            if (result.position >= 1 && result.position <= RACE_POINTS.length) {
              constructorPoints += RACE_POINTS[result.position - 1];
            }
            // Position bonus for each constructor driver
            if (result.position >= 1 && result.position <= GRID_SIZE) {
              constructorPoints += GRID_SIZE + 1 - result.position;
            }
          }
        }
        // Qualifying points for constructor: sum both drivers' half-rate qualifying bonus
        if (scoreQualifying && qualifyingResults) {
          const ctorQualiResults = qualifyingResults.filter(
            (r) => r.constructorId === ctor.constructorId
          );
          for (const qr of ctorQualiResults) {
            constructorPoints += calculateQualifyingPoints(qr.position);
          }
        }

        if (isAceConstructor) {
          constructorPoints *= 2;
        }
        // Lock bonus is loyalty-based and is NOT doubled by ace (per scoring spec).
        constructorPoints += calculateLockBonus(ctor.racesHeld);

        teamPoints += constructorPoints;

        // Re-derive constructor points from the neutral breakdown (no sprint for
        // constructors; quali only when scored at race time).
        const cn = neutralByEntity.get(ctor.constructorId);
        if (cn) {
          const base = cn.racePoints + (scoreQualifying ? cn.qualiPoints : 0);
          reconTeamPoints += base * (isAceConstructor ? 2 : 1) + calculateLockBonus(ctor.racesHeld);
        }

        updatedConstructor = {
          ...ctor,
          pointsScored: (ctor.pointsScored || 0) + constructorPoints,
          racesHeld: (ctor.racesHeld || 0) + 1,
        };
      }

      // Stale roster penalty
      const racesSinceTransfer = team.racesSinceTransfer || 0;
      if (racesSinceTransfer > 5) {
        const stalePenalty = (racesSinceTransfer - 5) * 5;
        teamPoints -= stalePenalty;
        reconTeamPoints -= stalePenalty;
      }

      // Backstop: a non-finite teamPoints (from legacy-damaged roster data)
      // fed to FieldValue.increment() throws and aborts the ENTIRE batch — one
      // bad team would block scoring for everyone (same failure class as the
      // shell-team crash). Coerce to 0 and log loudly instead of crashing.
      if (!Number.isFinite(teamPoints)) {
        console.error(`[Phase 1] team ${teamDoc.id} produced non-finite points (${teamPoints}) — coercing to 0; investigate roster data (likely missing racesHeld/pointsScored)`);
        teamPoints = 0;
      }

      if (reconTeamPoints !== teamPoints) {
        reconMismatches.push({ teamId: teamDoc.id, expected: reconTeamPoints, got: teamPoints });
      }

      teamOps.push({
        ref: teamDoc.ref,
        data: {
          drivers: updatedDrivers,
          constructor: updatedConstructor,
          // increment() — the collection snapshot may be minutes stale by the
          // time batches commit; snapshot+add would drop concurrent updates.
          totalPoints: admin.firestore.FieldValue.increment(teamPoints),
          racesSinceTransfer: admin.firestore.FieldValue.increment(1),
          scoredRaces: admin.firestore.FieldValue.arrayUnion(raceId),
          // F-054: best race-day score for the Profile's BEST card (Phase 1's
          // teamPoints — qualifying/sprint count only when not scored standalone)
          ...bestRaceUpdate(team, raceId, teamPoints),
        },
      });

      // F-029: roster as fielded plus the race phase's points. Same commit run as the
      // team update; only reached for teams the scoredRaces guard let through.
      teamOps.push({
        ref: teamDoc.ref.collection('raceSnapshots').doc(raceId),
        data: buildRaceSnapshot({
          teamId: teamDoc.id, team, constructorBefore: getTeamCtor(team as Record<string, any>), raceId,
          season: afterData.seasonId, round: afterData.round, phase: 'race', teamPoints,
          driversAfter: updatedDrivers, constructorAfter: updatedConstructor,
          scoredAt: admin.firestore.FieldValue.serverTimestamp(),
        }),
      });

      pointsUpdates.push({
        leagueId: team.leagueId,
        userId: team.userId,
        points: teamPoints,
      });
    }

    await commitInBatches(teamOps);
    console.log(`[Phase 1] Scored ${teamsSnapshot.size} teams`);

    // Reconciliation guard: breakdown must match team scoring.
    if (reconMismatches.length > 0) {
      console.error(`[Phase 1][RECONCILE] ${reconMismatches.length} team(s) failed breakdown reconciliation — ` +
        `the raceScores breakdown does not match team scoring (the two paths have diverged):`);
      for (const m of reconMismatches.slice(0, 20)) {
        console.error(`[Phase 1][RECONCILE]   team ${m.teamId}: breakdown-derived=${m.expected} vs team-scored=${m.got}`);
      }
    } else {
      console.log(`[Phase 1][RECONCILE] OK — all ${teamOps.length} scored teams reconcile with the raceScores breakdown`);
    }

    // ─── PHASE 1.5: Moonshot settlement (F-107) ───
    // Every open call on this race is settled from the official classification, each in its
    // own transaction keyed by settlementId, so a repeat run pays or takes nothing twice. It
    // runs before Phase 4 so moonshotPoints is on the team docs the standings are built from.
    // A failure here must not undo scoring; a replay (calculatePointsManually re-fires this
    // trigger, repairTeamScoring calls settlement directly) settles what is left.
    try {
      await settleMoonshotsForRace(db, raceId, afterData);
    } catch (err) {
      console.error('[Phase 1.5] moonshot settlement failed:', err);
    }

    // ─── Idempotency gate for the market phases (2, 3, 3.5) ───
    // Team scoring (Phase 1) is per-team idempotent via scoredRaces, but the
    // market phases are not per-entity guarded: re-running them (manual recalc
    // via calculatePointsManually, or at-least-once trigger redelivery) used to
    // compound price changes, double-count season fantasyPoints, and re-run
    // contract expiry. Claim a per-race stamp transactionally; for races priced
    // before the stamp existed, fall back to detecting their priceHistory rows.
    // If a run crashes after claiming the stamp, prices stay un-applied (admin
    // can clear `pricesApplied` on the race doc and recalc) — strictly better
    // than the old failure mode of applying them twice.
    const raceRef = change.after.ref;
    let runMarketPhases = await db.runTransaction(async (tx) => {
      const snap = await tx.get(raceRef);
      if (snap.data()?.pricesApplied === true) return false;
      tx.update(raceRef, { pricesApplied: true });
      return true;
    });
    if (runMarketPhases) {
      const priorHistory = await db.collection('priceHistory')
        .where('raceId', '==', raceId).limit(1).get();
      if (!priorHistory.empty) {
        console.log(`[Phase 2] Market phases already applied for ${raceId} (pre-stamp priceHistory found) — skipping`);
        runMarketPhases = false;
      }
    }

    if (!runMarketPhases) {
      console.log(`[Phase 2/3/3.5] Skipped — prices already applied for ${raceId}`);
    } else {
    // NOTE: the phase 2/3/3.5 bodies below intentionally keep their original
    // indentation level to keep this gating change reviewable as a small diff.

    // ─── PHASE 2: Update market prices ───
    console.log(`[Phase 2] Updating market prices`);

    // Pricing-specific points calculation (uses different point values from scoring)
    const PRICING_RACE_POINTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
    const PRICING_SPRINT_POINTS = [8, 7, 6, 5, 4, 3, 2, 1];

    const driverPricingPoints = new Map<string, number>();
    const constructorPricingPoints = new Map<string, number>();
    const driverDnfPenalties = new Map<string, number>();
    const constructorDnfPenalties = new Map<string, number>();

    let totalLaps = afterData.totalLaps || 0;
    if (!totalLaps) {
      for (const result of raceResults) {
        if (result.status === 'finished' && (result.laps || 0) > totalLaps) {
          totalLaps = result.laps || 0;
        }
      }
    }

    for (const result of raceResults) {
      let points = 0;
      // position >= 1 gate (see scoringCore) — a P0 'finished' glitch must not
      // earn phantom positions-gained pricing points.
      if (result.status === 'finished' && result.position >= 1) {
        if (result.position <= PRICING_RACE_POINTS.length) {
          points = PRICING_RACE_POINTS[result.position - 1];
        }
        const positionsGained = result.gridPosition - result.position;
        if (positionsGained > 0) points += positionsGained;
        if (result.fastestLap && result.position <= 10) points += 1;
        // Position bonus for pricing
        if (result.position <= GRID_SIZE) {
          points += GRID_SIZE + 1 - result.position;
        }
      } else if (result.status === 'dnf' && totalLaps > 0) {
        const dnfLap = result.laps || 1;
        const dnfPenalty = calculateDnfPricePenalty(dnfLap, totalLaps);
        driverDnfPenalties.set(result.driverId, dnfPenalty);
        const existing = constructorDnfPenalties.get(result.constructorId) || 0;
        constructorDnfPenalties.set(result.constructorId, existing + dnfPenalty);
      }

      driverPricingPoints.set(result.driverId, (driverPricingPoints.get(result.driverId) || 0) + points);
      constructorPricingPoints.set(
        result.constructorId,
        (constructorPricingPoints.get(result.constructorId) || 0) + points
      );
    }

    if (sprintResults) {
      for (const result of sprintResults) {
        if (result.status === 'finished'
            && result.position >= 1 && result.position <= PRICING_SPRINT_POINTS.length) {
          const points = PRICING_SPRINT_POINTS[result.position - 1];
          driverPricingPoints.set(result.driverId, (driverPricingPoints.get(result.driverId) || 0) + points);
        }
      }
    }

    // Entities that actually took part in the race: drivers with a non-DNS
    // result row, and their constructors. Drivers absent from the results
    // (injury, mid-season replacement) and DNS drivers must NOT be re-priced —
    // previously they were treated as scoring 0 → 'terrible' tier → bled
    // -12/-24/-36 per race without turning a wheel.
    const participatingDrivers = new Set<string>();
    const participatingCtors = new Set<string>();
    for (const result of raceResults) {
      if (result.status === 'dns' || result.status === 'nc') continue;
      participatingDrivers.add(result.driverId);
      participatingCtors.add(result.constructorId);
    }

    // Update driver prices
    // Reuse pre-fetched driver data, filter to active only
    const driversSnapshot = { docs: driverPriceSnap.docs.filter(d => d.data().isActive === true), size: 0 };
    driversSnapshot.size = driversSnapshot.docs.length;
    const driverPriceOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];

    const priceHistoryOps: Array<{ id: string; data: Record<string, any> }> = [];

    // F-195: a season on the expected-points model is priced as a whole board for the NEXT round,
    // from every driver's recent results including this race. The board replaces the per-race
    // step below; a driver it could not price (no history, nobody to fill from) keeps his price.
    // A season not on the model (2026 and before) gets null and the step runs as it always did.
    const boardSeason = raceSeason(raceId, afterData.seasonId);
    const expectedBoard = boardSeason
      ? await loadExpectedBoard(db, boardSeason, (afterData.round || 0) + 1, seatsOf(
        driverPriceSnap.docs.map((d) => ({ id: d.id, data: d.data() })),
        ctorPriceSnap.docs.map((d) => ({ id: d.id, data: d.data() }))))
      : null;
    const boardDriverPrice = new Map<string, number>((expectedBoard?.drivers ?? []).map((d) => [d.id, d.price]));
    const boardCtorPrice = new Map<string, number>((expectedBoard?.constructors ?? []).map((c) => [c.id, c.price]));
    if (expectedBoard) {
      console.log(`[Phase 2] Expected-points board for round ${expectedBoard.round}: ${expectedBoard.drivers.length} drivers, total $${expectedBoard.targetTotal}, scale ${expectedBoard.scale.toFixed(4)}`);
      if (expectedBoard.unpriced.length) console.warn(`[Phase 2] Not priced by the board, price kept: ${expectedBoard.unpriced.join(', ')}`);
    }

    for (const driverDoc of driversSnapshot.docs) {
      const driver = driverDoc.data();
      const boardPrice = boardDriverPrice.get(driverDoc.id);
      // the board moves every driver it priced (the budget path shifts all of them), raced or not;
      // without a board only a driver who took part is re-priced
      if (boardPrice === undefined && (expectedBoard || !participatingDrivers.has(driverDoc.id))) continue;
      const points = driverPricingPoints.get(driverDoc.id) || 0;
      // Defensive: a missing/NaN stored price would otherwise propagate NaN.
      const basePrice = typeof driver.price === 'number' && !isNaN(driver.price)
        ? driver.price : MIN_PRICE;
      const performanceChange = boardPrice !== undefined ? boardPrice - basePrice : calculatePriceChange(points, basePrice);
      const dnfPenalty = boardPrice !== undefined ? 0 : driverDnfPenalties.get(driverDoc.id) || 0;
      const totalPriceChange = performanceChange - dnfPenalty;
      const newPrice = boardPrice !== undefined ? boardPrice : Math.min(MAX_PRICE, Math.max(MIN_PRICE, basePrice + totalPriceChange));
      // History records the change actually applied (post-clamp) so
      // previousPrice + change === price always holds for charting.
      const appliedChange = newPrice - basePrice;

      driverPriceOps.push({
        ref: driverDoc.ref,
        data: {
          previousPrice: basePrice,
          price: newPrice,
          fantasyPoints: admin.firestore.FieldValue.increment(points),
          tier: newPrice > TIER_A_THRESHOLD ? 'A' : newPrice > TIER_B_THRESHOLD ? 'B' : 'C',
        },
      });

      priceHistoryOps.push({
        // Deterministic id: re-runs overwrite instead of appending duplicates.
        id: `${raceId}__${driverDoc.id}`,
        data: {
          entityId: driverDoc.id,
          entityType: 'driver',
          price: newPrice,
          previousPrice: basePrice,
          change: appliedChange,
          performanceChange,
          dnfPenalty,
          points,
          raceId,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        },
      });
    }

    await commitInBatches(driverPriceOps);

    // Update constructor prices
    const constructorsSnapshot = { docs: ctorPriceSnap.docs.filter(d => d.data().isActive === true), size: 0 };
    constructorsSnapshot.size = constructorsSnapshot.docs.length;
    const ctorPriceOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];

    for (const ctorDoc of constructorsSnapshot.docs) {
      const ctor = ctorDoc.data();
      const boardPrice = boardCtorPrice.get(ctorDoc.id);
      if (boardPrice === undefined && (expectedBoard || !participatingCtors.has(ctorDoc.id))) continue;
      const points = constructorPricingPoints.get(ctorDoc.id) || 0;
      const basePrice = typeof ctor.price === 'number' && !isNaN(ctor.price)
        ? ctor.price : MIN_PRICE;
      const performanceChange = boardPrice !== undefined ? boardPrice - basePrice : calculatePriceChange(points, basePrice);
      const dnfPenalty = boardPrice !== undefined ? 0 : constructorDnfPenalties.get(ctorDoc.id) || 0;
      const totalPriceChange = performanceChange - dnfPenalty;
      const newPrice = boardPrice !== undefined ? boardPrice : Math.min(MAX_PRICE, Math.max(MIN_PRICE, basePrice + totalPriceChange));
      const appliedChange = newPrice - basePrice;

      ctorPriceOps.push({
        ref: ctorDoc.ref,
        data: {
          previousPrice: basePrice,
          price: newPrice,
          fantasyPoints: admin.firestore.FieldValue.increment(points),
          tier: newPrice > TIER_A_THRESHOLD ? 'A' : newPrice > TIER_B_THRESHOLD ? 'B' : 'C',
        },
      });

      priceHistoryOps.push({
        id: `${raceId}__${ctorDoc.id}`,
        data: {
          entityId: ctorDoc.id,
          entityType: 'constructor',
          price: newPrice,
          previousPrice: basePrice,
          change: appliedChange,
          performanceChange,
          dnfPenalty,
          points,
          raceId,
          timestamp: admin.firestore.FieldValue.serverTimestamp(),
        },
      });
    }

    await commitInBatches(ctorPriceOps);

    // Batch write price history (deterministic ids — idempotent on re-run)
    for (let i = 0; i < priceHistoryOps.length; i += BATCH_OP_LIMIT) {
      const batch = db.batch();
      const chunk = priceHistoryOps.slice(i, i + BATCH_OP_LIMIT);
      for (const op of chunk) {
        batch.set(db.collection('priceHistory').doc(op.id), op.data);
      }
      await batch.commit();
    }

    console.log(`[Phase 2] Updated ${driversSnapshot.size} driver + ${constructorsSnapshot.size} constructor prices`);

    // Rebuild market cache after price updates (non-blocking)
    rebuildMarketCache().catch((e) => console.warn('Market cache rebuild failed:', e));

    // ─── PHASE 3: Update currentPrices in fantasy teams + recalc budgets ───
    console.log(`[Phase 3] Refreshing team currentPrices`);

    // Build updated price maps from Phase 2 results (no re-query needed)
    const driverPrices = new Map<string, number>();
    for (const op of driverPriceOps) {
      driverPrices.set(op.ref.id, op.data.price);
    }
    // Include inactive drivers that weren't in driverPriceOps
    driverPriceSnap.docs.forEach((d) => {
      if (!driverPrices.has(d.id)) driverPrices.set(d.id, d.data().price || 0);
    });

    const ctorPrices = new Map<string, number>();
    for (const op of ctorPriceOps) {
      ctorPrices.set(op.ref.id, op.data.price);
    }
    ctorPriceSnap.docs.forEach((d) => {
      if (!ctorPrices.has(d.id)) ctorPrices.set(d.id, d.data().price || 0);
    });

    // Re-read teams (they were updated in phase 1)
    const freshTeamsSnap = await db.collection('fantasyTeams').get();
    const teamPriceOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];

    for (const teamDoc of freshTeamsSnap.docs) {
      const team = teamDoc.data() as Record<string, unknown>;
      const drivers = (team.drivers || []) as FantasyDriver[];
      const teamCtor = getTeamCtor(team as Record<string, any>);

      const updatedDrivers = drivers.map((driver) => ({
        ...driver,
        currentPrice: driverPrices.get(driver.driverId) || driver.currentPrice,
      }));

      let updatedConstructor = teamCtor;
      if (teamCtor) {
        updatedConstructor = {
          ...teamCtor,
          currentPrice: ctorPrices.get(teamCtor.constructorId) || teamCtor.currentPrice,
        };
      }

      // Budget is intentionally NOT touched here. It is a cash ledger owned by
      // the roster callables (addDriverSecure/removeDriverSecure/etc.) and by
      // Phase 3.5's expiry sale-proceeds/auto-fill accounting. The old formula
      // (1000 - totalSpent + unrealized value change) recomputed budget from a
      // totalSpent that nothing maintained, resetting every team to ~$1000 of
      // spendable cash each race and double-counting unrealized gains.
      teamPriceOps.push({
        ref: teamDoc.ref,
        data: {
          drivers: updatedDrivers,
          constructor: updatedConstructor,
        },
      });
    }

    await commitInBatches(teamPriceOps);
    console.log(`[Phase 3] Updated prices for ${freshTeamsSnap.size} teams`);

    // ─── PHASE 3.5: Contract expiry (seats stay open; auto-fill moved to autoLockTeams, F-044) ───
    // Expiry frees the seat and banks the points; it no longer re-buys the
    // cheapest car on the grid. Open seats stay open — the incomplete-team
    // reminders nudge the owner, and autoLockTeams fills whatever is still
    // empty at the lock with the best-value cars the bank affords (F-044).
    console.log(`[Phase 3.5] Processing contract expiry`);

    // F-151: the current season's completed races — the clock purchases stamp addedAtRace and
    // lockouts on (teamOperations getCompletedRaceCount); all-time, 2027 contracts would expire wrong
    const completedRaceCountNow = await completedRaceCount(db);

    // Reuse freshTeamsSnap from Phase 3 (no re-query needed; prices re-applied per team below)
    const contractOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];


    let totalExpiredDrivers = 0;
    let totalExpiredConstructors = 0;

    for (const teamDoc of freshTeamsSnap.docs) {
      const team = teamDoc.data() as FantasyTeam & Record<string, unknown>;
      // F-168: freshTeamsSnap was read before Phase 3 committed the post-race prices, so the
      // rosters here still carry the pre-race currentPrice. Apply the same price maps Phase 3
      // wrote: an expiry sells at the post-race market price, and the contract write below
      // keeps the refreshed prices on the remaining roster instead of reverting them
      // (Las Vegas 2026: one team credited 53 too much, another 47 too little).
      let drivers = ((team.drivers || []) as FantasyDriver[]).map((d) => ({
        ...d,
        currentPrice: driverPrices.get(d.driverId) || d.currentPrice,
      }));
      const ctorBeforeRefresh = getTeamCtor(team as Record<string, any>);
      let teamCtor = ctorBeforeRefresh
        ? { ...ctorBeforeRefresh, currentPrice: ctorPrices.get(ctorBeforeRefresh.constructorId) || ctorBeforeRefresh.currentPrice }
        : ctorBeforeRefresh;
      let budget = (team.budget as number) ?? 0;
      let aceDriverId = team.aceDriverId;
      let aceConstructorId = team.aceConstructorId;
      let lockedPoints = team.lockedPoints || 0;
      // Points banked THIS pass (newly-expired entities). These must be subtracted
      // from totalPoints — they move into lockedPoints, and the leaderboard/client
      // display totalPoints + lockedPoints, so leaving them in both double-counts.
      let newlyBanked = 0;
      const lockouts: Record<string, number> = { ...(team.driverLockouts || {}) };

      let saleReturns = 0;
      const expiredDriverIds: string[] = [];
      let constructorExpired = false;

      // (a) Driver contract expiry
      const remainingDrivers: FantasyDriver[] = [];
      for (const driver of drivers) {
        const contractLen = driver.contractLength || CONTRACT_LENGTH_DEFAULT;
        if (driver.racesHeld >= contractLen) {
          // Expired: sell at current price, bank points, add lockout
          saleReturns += driver.currentPrice; // SALE_COMMISSION_RATE is 0
          lockedPoints += driver.pointsScored;
          newlyBanked += driver.pointsScored;
          lockouts[driver.driverId] = completedRaceCountNow + CONTRACT_LOCKOUT_RACES;
          expiredDriverIds.push(driver.driverId);
          if (aceDriverId === driver.driverId) aceDriverId = undefined;
          totalExpiredDrivers++;
        } else {
          remainingDrivers.push(driver);
        }
      }
      drivers = remainingDrivers;

      // (b) Constructor contract expiry
      if (teamCtor) {
        const cContractLen = teamCtor.contractLength || CONTRACT_LENGTH_DEFAULT;
        if (teamCtor.racesHeld >= cContractLen) {
          saleReturns += teamCtor.currentPrice;
          lockedPoints += teamCtor.pointsScored;
          newlyBanked += teamCtor.pointsScored;
          if (aceConstructorId === teamCtor.constructorId) aceConstructorId = undefined;
          teamCtor = null;
          constructorExpired = true;
          totalExpiredConstructors++;
        }
      }

      // Skip if nothing expired
      if (expiredDriverIds.length === 0 && !constructorExpired) {
        // Still prune expired lockouts even if no new expirations
        let lockoutsChanged = false;
        for (const [dId, expiresAt] of Object.entries(lockouts)) {
          if (completedRaceCountNow >= expiresAt) {
            delete lockouts[dId];
            lockoutsChanged = true;
          }
        }
        if (lockoutsChanged) {
          contractOps.push({
            ref: teamDoc.ref,
            data: {
              driverLockouts: Object.keys(lockouts).length > 0 ? lockouts : admin.firestore.FieldValue.delete(),
            },
          });
        }
        continue;
      }

      // (c) Prune expired lockouts
      for (const [dId, expiresAt] of Object.entries(lockouts)) {
        if (completedRaceCountNow >= expiresAt) {
          delete lockouts[dId];
        }
      }


      // (d) Budget = original budget + sale returns (seats stay open)
      const newBudget = budget + saleReturns;

      // (e) Ace auto-clear if price > $200
      if (aceDriverId) {
        const aceDriver = drivers.find(d => d.driverId === aceDriverId);
        if (aceDriver && aceDriver.currentPrice > aceMaxPrice(raceSeason(raceId, afterData.seasonId))) {
          aceDriverId = undefined;
        }
      }
      if (aceConstructorId && teamCtor) {
        if (teamCtor.currentPrice > aceMaxPrice(raceSeason(raceId, afterData.seasonId))) {
          aceConstructorId = undefined;
        }
      }

      contractOps.push({
        ref: teamDoc.ref,
        data: {
          drivers,
          constructor: teamCtor,
          budget: Math.round(newBudget),
          aceDriverId: aceDriverId ?? admin.firestore.FieldValue.delete(),
          aceConstructorId: aceConstructorId ?? admin.firestore.FieldValue.delete(),
          driverLockouts: Object.keys(lockouts).length > 0 ? lockouts : admin.firestore.FieldValue.delete(),
          // F-168: banked points can be negative (a pick that only lost points); dropping them
          // would hand the team those points back. Only an exact zero clears the field.
          lockedPoints: lockedPoints !== 0 ? lockedPoints : admin.firestore.FieldValue.delete(),
          // Remove newly-banked points from totalPoints so totalPoints stays =
          // active-roster points only (no overlap with lockedPoints).
          totalPoints: admin.firestore.FieldValue.increment(-newlyBanked),
        },
      });
    }

    await commitInBatches(contractOps);
    console.log(`[Phase 3.5] Expired ${totalExpiredDrivers} drivers, ${totalExpiredConstructors} constructors (seats left open for the owner)`);
    } // end market phases (2, 3, 3.5) idempotency gate

    // ─── PHASE 4: Update league rankings ───
    // Re-read all teams to get authoritative totalPoints (includes quali, sprint, race)
    // and SET league member totalPoints (not increment) to prevent drift.
    console.log(`[Phase 4] Syncing league member points from team totals`);

    const affectedLeagues = await syncLeaguesForRace(raceId,
      { season: afterData.seasonId, round: afterData.round, name: afterData.name }, pointsUpdates);

    console.log(`[Phase 4] Synced rankings for ${affectedLeagues.length} leagues`);

    // ─── PHASE 5: Schedule delayed unlock (1 hour after race completion) ───
    // F-136: was 3 hours. The buffer exists for result corrections, and since F-121/F-134 the
    // ingestion holds a race it cannot map rather than approving it, so the extra two hours
    // only kept players out of the picker on a Sunday night (autoUnlockTeams sweeps every
    // 30 minutes, so the real reopen is up to 30 minutes after this stamp).
    const UNLOCK_DELAY_MS = 60 * 60 * 1000; // 1 hour
    const unlockTime = admin.firestore.Timestamp.fromMillis(Date.now() + UNLOCK_DELAY_MS);
    console.log(`[Phase 5] Scheduling team unlock for ${unlockTime.toDate().toISOString()}`);

    const lockedTeamsSnap = await db
      .collection('fantasyTeams')
      .where('isLocked', '==', true)
      .get();

    const unlockOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];

    for (const teamDoc of lockedTeamsSnap.docs) {
      const team = teamDoc.data();
      if (team.lockStatus?.isSeasonLocked) continue;

      unlockOps.push({
        ref: teamDoc.ref,
        // NESTED, not dotted: commitInBatches writes with set({merge:true}),
        // which does NOT expand dot paths the way update() does — a key of
        // 'lockStatus.nextUnlockTime' becomes a LITERAL field of that name and
        // the real lockStatus.nextUnlockTime keeps autoLockTeams' race+24h
        // failsafe, so autoUnlockTeams (which queries the nested path) never
        // sees the real unlock time. That left every team locked ~18h past the
        // intended completion+1h. merge:true deep-merges maps, so canModify and
        // isSeasonLocked survive this write untouched.
        data: {
          lockStatus: {
            nextUnlockTime: unlockTime,
            lockReason: 'Results processed — unlocking soon',
          },
        },
      });
    }

    await commitInBatches(unlockOps);
    console.log(`[Phase 5] Scheduled unlock for ${unlockOps.length} teams`);

    // F-118: this weekend is over, so stop telling firestore.rules it is live.
    //
    // config/lockState is what lets the rules — which cannot run a query — see that a weekend is
    // in progress, so a team created after the sweep is created locked with the ace window rather
    // than free to pick a roster and an ace with the results already known. It is bounded by its
    // own aceLockUntil (race + 24h) and so expires on its own; clearing it here is what makes it
    // stop mattering at scoring time instead, which is hours earlier. Without this, a team created
    // between now and race + 24h would be created locked and then wait for the failsafe rather
    // than the completion + 1h unlock every other team just received.
    //
    // Only this race's marker: a document from another weekend is not ours to delete, and deleting
    // the wrong one would unfreeze a live weekend's aces.
    const lockStateRef = db.doc('config/lockState');
    const lockStateSnap = await lockStateRef.get();
    if (lockStateSnap.exists && lockStateSnap.data()?.raceId === raceId) {
      await lockStateRef.delete();
      console.log('[Phase 5] Cleared config/lockState for %s', raceId);
    }

    // F-168: the correction pass (checkResults) leaves a race alone until this stamp exists. A
    // correction approved while this run was still scoring would re-grade only the teams already
    // scored, and this run would then score the rest on the old results.
    await change.after.ref.update({ scoringCompletedAt: admin.firestore.FieldValue.serverTimestamp() });

    console.log(`Race ${raceId} fully processed: scored, priced, ranked, unlocked`);
    return null;
  });

/**
 * HTTP function to manually trigger points calculation
 */
export const calculatePointsManually = functions.https.onCall(async (data, context) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
  }
  if (!context.auth.token.admin) {
    throw new functions.https.HttpsError('permission-denied', 'Admin access required');
  }
  warnIfNoAppCheck(context, 'calculatePointsManually');

  const { raceId } = data;
  if (!raceId) {
    throw new functions.https.HttpsError('invalid-argument', 'raceId is required');
  }

  const raceDoc = await db.collection('races').doc(raceId).get();
  if (!raceDoc.exists) {
    throw new functions.https.HttpsError('not-found', 'Race not found');
  }

  const raceData = raceDoc.data();
  if (!raceData?.results) {
    throw new functions.https.HttpsError('failed-precondition', 'Race has no results');
  }

  // Toggle status to re-trigger the onUpdate
  await raceDoc.ref.update({ status: 'in_progress' });
  await raceDoc.ref.update({ status: 'completed' });

  return { success: true, message: 'Points calculation triggered' };
});

/**
 * Repair function: recalculates team scoring.
 *
 * Two modes:
 *  • FULL rebuild (default, no fromRound): recomputes every team's total from
 *    scratch over all completed races, re-applies contract expiry/auto-fill, and
 *    rewrites lockouts. Use this to fix corruption — note it WILL shift standings
 *    if scoring rules changed since races were originally scored.
 *  • INCREMENTAL (fromRound set): preserves the stored total and all rounds
 *    < fromRound exactly as-is, and only scores races with round >= fromRound that
 *    are not already in the team's scoredRaces, adding them on top with the current
 *    (corrected) logic. Roster, lockouts, and lockedPoints are left untouched. Use
 *    this to apply a scoring fix "going forward only" without disturbing history.
 *    Incremental mode never rescores an already-scored race; to correct one, run a
 *    full rebuild.
 *
 * Params: { dryRun?: boolean, fromRound?: number }
 * Admin-only, callable. Invoke from admin panel or Firebase console.
 */
export const repairTeamScoring = functions
  .runWith({ timeoutSeconds: 300, memory: '512MB' })
  .https.onCall(async (data, context) => {
    if (!context.auth) {
      throw new functions.https.HttpsError('unauthenticated', 'Must be authenticated');
    }
    if (!context.auth.token.admin) {
      throw new functions.https.HttpsError('permission-denied', 'Admin access required');
    }

    const dryRun = data?.dryRun === true;

    // Optional round cutoff: when set, run in incremental mode (preserve history
    // before fromRound, only score not-yet-scored races from fromRound onward).
    let fromRound: number | null = null;
    if (data?.fromRound !== undefined && data?.fromRound !== null) {
      fromRound = Number(data.fromRound);
      if (!Number.isInteger(fromRound) || fromRound < 1) {
        throw new functions.https.HttpsError('invalid-argument', 'fromRound must be a positive integer');
      }
    }
    const incremental = fromRound !== null;

    if (!incremental) {
      // Full rebuild is mathematically unsound with the data we store and has
      // corrupted totals before (the "repairTeamScoring landmine"):
      //  • it replays every completed race against the CURRENT roster, ignoring
      //    addedAtRace / purchase history — a driver bought last week is
      //    retroactively scored for the whole season;
      //  • it drops qualifying for races where quali was scored as part of race
      //    completion (the qualifyingScored flag is only set by standalone
      //    Saturday scoring, so those races fail the flag check here);
      //  • it drops stale-roster penalties while resetting the baseline to 0;
      //  • it validates ace via purchasePrice while live scoring uses the
      //    market price at scoring time.
      // Until per-race roster history exists, only incremental mode is allowed.
      throw new functions.https.HttpsError(
        'failed-precondition',
        'Full rebuild is disabled (known-unsound — see code comment). Pass fromRound to run incremental mode.'
      );
    }

    console.log(`[Repair] Starting team scoring repair (dryRun=${dryRun}, mode=incremental from round ${fromRound})`);

    // ─── Load this season's completed races (F-151: rounds repeat every season) ───
    const repairSeason = await currentSeason(db);
    const racesSnap = await seasonRaces(db, repairSeason, 'completed');

    if (racesSnap.empty) {
      return { success: true, message: 'No completed races found', teamsFixed: 0 };
    }

    // Sort by round locally to avoid needing a composite index
    const sortedRaceDocs = racesSnap.docs.sort(
      (a, b) => (a.data().round || 0) - (b.data().round || 0)
    );

    const completedRaces: Array<{
      raceId: string;
      round: number;
      seasonId: unknown;
      totalLaps: number;
      hasSprint: boolean;
      qualifyingScored: boolean;
      raceResults: RaceResult[];
      sprintResults: SprintResult[] | null;
      qualifyingResults: QualifyingResult[] | null;
      fastestLap: string | null;
    }> = [];

    for (const raceDoc of sortedRaceDocs) {
      const rd = raceDoc.data();
      completedRaces.push({
        raceId: raceDoc.id,
        round: rd.round,
        seasonId: rd.seasonId,
        // Needed by the proportional DNF penalty so a repair replays a race
        // with the same inputs live scoring had.
        totalLaps: rd.totalLaps || 0,
        hasSprint: rd.hasSprint === true,
        qualifyingScored: rd.qualifyingScored === true,
        raceResults: rd.results?.raceResults || [],
        sprintResults: rd.results?.sprintResults || null,
        qualifyingResults: rd.results?.qualifyingResults || null,
        fastestLap: rd.results?.fastestLap || null,
      });
    }

    // F-107: settle any Moonshot still open on a completed race before the team docs are read
    // below, so the member totals this repair writes include it. Idempotent: settled calls are
    // skipped inside their own transaction, so a replay pays and takes nothing twice.
    for (const raceDoc of sortedRaceDocs) {
      try {
        await settleMoonshotsForRace(db, raceDoc.id, raceDoc.data());
      } catch (err) {
        console.error(`[Repair] moonshot settlement for ${raceDoc.id} failed:`, err);
      }
    }

    const completedRaceCount = completedRaces.length;

    // In incremental mode, only races from the cutoff onward are (re)scored.
    const racesToScore = incremental
      ? completedRaces.filter((r) => r.round >= fromRound!)
      : completedRaces;
    console.log(`[Repair] Found ${completedRaceCount} completed race(s); scoring ${racesToScore.length}`);

    // ─── Load driver/constructor prices for ace validation ───
    const [driverPriceSnap, ctorPriceSnap] = await Promise.all([
      db.collection('drivers').get(),
      db.collection('constructors').get(),
    ]);
    const driverPriceMap = new Map<string, number>();
    driverPriceSnap.docs.forEach((d) => driverPriceMap.set(d.id, d.data().price || 0));
    const ctorPriceMap = new Map<string, number>();
    ctorPriceSnap.docs.forEach((d) => ctorPriceMap.set(d.id, d.data().price || 0));

    // Build sorted driver/constructor lists for auto-fill

    // ─── Process each team ───
    const teamsSnap = await db.collection('fantasyTeams').get();
    const teamOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    const leagueMemberOps: Array<{ ref: FirebaseFirestore.DocumentReference; data: Record<string, any> }> = [];
    const affectedLeagueIds = new Set<string>();
    const repairLog: Array<{ teamId: string; name: string; oldTotal: number; newTotal: number; changes: string[] }> = [];

    for (const teamDoc of teamsSnap.docs) {
      const team = teamDoc.data() as FantasyTeam & Record<string, unknown>;
      const changes: string[] = [];

      // Start from the team's original roster (before any scoring)
      // We'll reconstruct what the drivers array looked like at team creation
      let drivers = [...(team.drivers || [])] as FantasyDriver[];
      let teamCtor = getTeamCtor(team as Record<string, any>);

      // FULL mode rebuilds from scratch; INCREMENTAL mode keeps the stored
      // pointsScored/racesHeld/total/scoredRaces as the preserved baseline.
      if (!incremental) {
        drivers = drivers.map(d => ({ ...d, pointsScored: 0, racesHeld: 0 }));
        if (teamCtor) {
          teamCtor = { ...teamCtor, pointsScored: 0, racesHeld: 0 };
        }
      }

      let totalPoints = incremental ? (team.totalPoints || 0) : 0;
      let aceDriverId = team.aceDriverId;
      let aceConstructorId = team.aceConstructorId;
      const scoredRaceIds: string[] = incremental ? [...((team.scoredRaces as string[]) || [])] : [];

      // ─── Score each race in range ───
      for (const race of racesToScore) {
        const raceResultsMap = new Map<string, RaceResult>();
        race.raceResults.forEach((r) => raceResultsMap.set(r.driverId, r));

        const sprintResultsMap = new Map<string, SprintResult>();
        if (race.sprintResults) {
          race.sprintResults.forEach((r) => sprintResultsMap.set(r.driverId, r));
        }

        const qualifyingResultsMap = new Map<string, QualifyingResult>();
        if (race.qualifyingResults) {
          race.qualifyingResults.forEach((r) => qualifyingResultsMap.set(r.driverId, r));
        }

        // ── Qualifying scoring (quarter-rate, standalone) ──
        // Runs on every weekend including sprint rounds, matching live scoring.
        // Skip if already banked (incremental mode preserves prior scoring).
        if (race.qualifyingScored && race.qualifyingResults
            && !scoredRaceIds.includes(`quali_${race.raceId}`)) {
          let qualiTeamPts = 0;

          drivers = drivers.map(driver => {
            let isAce = driver.driverId === aceDriverId;
            // Use purchasePrice for ace validation — reflects pre-race price
            if (isAce && (driver.purchasePrice || 0) > aceMaxPrice(raceSeason(race.raceId, race.seasonId))) {
              isAce = false;
            }

            const qr = qualifyingResultsMap.get(driver.driverId);
            let qualiPts = qr ? calculateQualifyingPoints(qr.position) : 0;
            if (isAce) qualiPts *= 2;

            qualiTeamPts += qualiPts;
            return { ...driver, pointsScored: (driver.pointsScored || 0) + qualiPts };
          });

          if (teamCtor) {
            let isAceCtor = aceConstructorId === teamCtor.constructorId;
            if (isAceCtor && (teamCtor.purchasePrice || 0) > aceMaxPrice(raceSeason(race.raceId, race.seasonId))) {
              isAceCtor = false;
            }

            let ctorQualiPts = 0;
            const ctorQualiResults = race.qualifyingResults.filter(
              (r) => r.constructorId === teamCtor!.constructorId
            );
            for (const qr of ctorQualiResults) {
              ctorQualiPts += calculateQualifyingPoints(qr.position);
            }
            if (isAceCtor) ctorQualiPts *= 2;
            qualiTeamPts += ctorQualiPts;
            teamCtor = { ...teamCtor, pointsScored: (teamCtor.pointsScored || 0) + ctorQualiPts };
          }

          totalPoints += qualiTeamPts;
          scoredRaceIds.push(`quali_${race.raceId}`);
        }

        // ── Race scoring ── (skip if already banked, for incremental mode)
        if (!scoredRaceIds.includes(race.raceId)) {
        let raceTeamPts = 0;

        // Mirror live scoring's gates exactly:
        //  • sprint is folded into race scoring ONLY if it wasn't already
        //    scored standalone on Saturday (sprint_<raceId> banked) — feeding
        //    it in unconditionally double-counted sprints in repair;
        //  • quali is folded into race scoring ONLY if it was never scored
        //    standalone (live's scoreQualifying path) — omitting it
        //    under-counted quali for races scored at race-completion time.
        const sprintBanked = scoredRaceIds.includes(`sprint_${race.raceId}`);
        const qualiBanked = scoredRaceIds.includes(`quali_${race.raceId}`);
        const includeQuali = !race.qualifyingScored && !qualiBanked
          && !!race.qualifyingResults && race.qualifyingResults.length > 0;

        drivers = drivers.map(driver => {
          const raceResult = raceResultsMap.get(driver.driverId);
          const sprintResult = sprintBanked ? null : (sprintResultsMap.get(driver.driverId) || null);
          let isAce = driver.driverId === aceDriverId;
          // Use purchasePrice for ace validation — reflects pre-race price
          if (isAce && (driver.purchasePrice || 0) > aceMaxPrice(raceSeason(race.raceId, race.seasonId))) {
            isAce = false;
          }

          let driverPts = 0;
          if (raceResult) {
            driverPts = calculateDriverPoints(raceResult, sprintResult, driver.racesHeld, isAce, {
              totalLaps: race.totalLaps,
              round: race.round,
              seasonId: race.seasonId,
            });
          }

          if (includeQuali) {
            const qr = qualifyingResultsMap.get(driver.driverId);
            if (qr) {
              let qPts = calculateQualifyingPoints(qr.position);
              if (isAce) qPts *= 2;
              driverPts += qPts;
            }
          }

          raceTeamPts += driverPts;
          return {
            ...driver,
            pointsScored: (driver.pointsScored || 0) + driverPts,
            racesHeld: (driver.racesHeld || 0) + 1,
          };
        });

        // Constructor race scoring
        if (teamCtor) {
          let isAceCtor = aceConstructorId === teamCtor.constructorId;
          if (isAceCtor && (teamCtor.purchasePrice || 0) > aceMaxPrice(raceSeason(race.raceId, race.seasonId))) {
            isAceCtor = false;
          }

          let ctorPts = 0;
          const ctorDriverResults = race.raceResults.filter(
            (r) => r.constructorId === teamCtor!.constructorId
          );
          for (const result of ctorDriverResults) {
            if (result.status === 'finished') {
              if (result.position >= 1 && result.position <= RACE_POINTS.length) {
                ctorPts += RACE_POINTS[result.position - 1];
              }
              if (result.position >= 1 && result.position <= GRID_SIZE) {
                ctorPts += GRID_SIZE + 1 - result.position;
              }
            }
          }

          // Constructors do not earn sprint points (matches live scoring + spec).

          // Quali folded into race scoring when not scored standalone — mirrors
          // live's scoreQualifying constructor path (added before ace doubling).
          if (includeQuali && race.qualifyingResults) {
            const ctorQualiResults = race.qualifyingResults.filter(
              (r) => r.constructorId === teamCtor!.constructorId
            );
            for (const qr of ctorQualiResults) {
              ctorPts += calculateQualifyingPoints(qr.position);
            }
          }

          if (isAceCtor) ctorPts *= 2;
          // Lock bonus is loyalty-based and is NOT doubled by ace (per scoring spec).
          ctorPts += calculateLockBonus(teamCtor.racesHeld);

          raceTeamPts += ctorPts;
          teamCtor = {
            ...teamCtor,
            pointsScored: (teamCtor.pointsScored || 0) + ctorPts,
            racesHeld: (teamCtor.racesHeld || 0) + 1,
          };
        }

        // NOTE: the per-race stale-roster penalty applied by live scoring is NOT
        // reapplied here. `racesSinceTransfer` is a single current snapshot, not
        // per-race history — multiplying it across every completed race (as the old
        // code did) massively over-penalized rebuilt totals. Live scoring remains the
        // source of truth for the stale penalty; repair leaves the already-applied
        // penalties intact via the team's stored totalPoints baseline.

        totalPoints += raceTeamPts;
        scoredRaceIds.push(race.raceId);
        }
      }

      // ─── Contract expiry (Phase 3.5 equivalent) — full rebuild only ───
      // Preserved baselines: used as-is in incremental mode, recomputed in full mode.
      let lockedPoints = (team.lockedPoints as number) || 0;
      let existingLockouts: Record<string, number> = { ...((team.driverLockouts as Record<string, number>) || {}) };

      if (!incremental) {
      lockedPoints = 0;
      const lockouts: Record<string, number> = {};
      let budget = (team.budget as number) ?? 0;

      // First, undo the budget changes from the corrupted state
      // We need the original budget. Approximate: current budget + (expired driver sale returns already applied)
      // Actually, just recalculate budget from totalSpent
      const totalSpent = (team.totalSpent as number) ?? 0;
      // F-112: a settled cash Moonshot moved `budget` outside the roster economy; rebuilding from
      // totalSpent alone would refund every cash miss and erase every cash hit, and settlement will
      // not re-apply (settledAt). Full mode is already refused above ('Full rebuild is disabled');
      // this is the belt for the day it is switched back on: such a team is only repaired incrementally.
      const cashRisked = (team.moonshotStats as { cashRisked?: unknown } | undefined)?.cashRisked;
      if (typeof cashRisked === 'number' && cashRisked > 0) {
        throw new functions.https.HttpsError('failed-precondition', `Team ${teamDoc.id} has settled cash Moonshots; a full rebuild would erase them. Use fromRound.`);
      }
      budget = 1000 - totalSpent; // Reset to original budget (BUDGET = 1000)

      let saleReturns = 0;
      const expiredDriverIds: string[] = [];

      const remainingDrivers: FantasyDriver[] = [];
      for (const driver of drivers) {
        const contractLen = driver.contractLength || CONTRACT_LENGTH_DEFAULT;
        if (driver.racesHeld >= contractLen) {
          // Expired
          const currentPrice = driverPriceMap.get(driver.driverId) || driver.currentPrice;
          saleReturns += currentPrice;
          lockedPoints += driver.pointsScored;
          lockouts[driver.driverId] = completedRaceCount + CONTRACT_LOCKOUT_RACES;
          expiredDriverIds.push(driver.driverId);
          if (aceDriverId === driver.driverId) aceDriverId = undefined;
          changes.push(`Expired driver ${driver.shortName} (pts=${driver.pointsScored}, price=$${currentPrice})`);
        } else {
          // Update price to current market price
          remainingDrivers.push({
            ...driver,
            currentPrice: driverPriceMap.get(driver.driverId) || driver.currentPrice,
          });
        }
      }
      drivers = remainingDrivers;

      if (teamCtor) {
        const cContractLen = teamCtor.contractLength || CONTRACT_LENGTH_DEFAULT;
        if (teamCtor.racesHeld >= cContractLen) {
          const currentPrice = ctorPriceMap.get(teamCtor.constructorId) || teamCtor.currentPrice;
          saleReturns += currentPrice;
          lockedPoints += teamCtor.pointsScored;
          if (aceConstructorId === teamCtor.constructorId) aceConstructorId = undefined;
          changes.push(`Expired constructor ${teamCtor.name} (pts=${teamCtor.pointsScored}, price=$${currentPrice})`);
          teamCtor = null;
        } else if (teamCtor) {
          teamCtor = {
            ...teamCtor,
            currentPrice: ctorPriceMap.get(teamCtor.constructorId) || teamCtor.currentPrice,
          };
        }
      }


      // Seats freed by expiry stay open (auto-fill happens at lock, F-044).
      // newBudget computed but not written — manual recalc is read-only for roster/budget
      void (budget + saleReturns);
      // Ace auto-clear if price exceeded
      if (aceDriverId) {
        const aceDriver = drivers.find(d => d.driverId === aceDriverId);
        if (aceDriver && aceDriver.currentPrice > aceMaxPrice(repairSeason)) {
          changes.push(`Cleared ace ${aceDriverId} (price $${aceDriver.currentPrice} > $${aceMaxPrice(repairSeason)})`);
          aceDriverId = undefined;
        }
      }
      if (aceConstructorId && teamCtor) {
        if (teamCtor.currentPrice > aceMaxPrice(repairSeason)) {
          changes.push(`Cleared ace constructor ${aceConstructorId}`);
          aceConstructorId = undefined;
        }
      }

      // Prune expired lockouts
      existingLockouts = { ...(team.driverLockouts || {}), ...lockouts };
      for (const [dId, expiresAt] of Object.entries(existingLockouts)) {
        if (completedRaceCount >= expiresAt) {
          delete existingLockouts[dId];
        }
      }
      } // end full-rebuild contract expiry

      // ─── Compare with current state and build update ───
      const oldTotal = team.totalPoints || 0;
      const oldLocked = (team.lockedPoints as number) || 0;

      if (totalPoints !== oldTotal) {
        changes.push(`totalPoints: ${oldTotal} → ${totalPoints}`);
      }
      if (lockedPoints !== oldLocked) {
        changes.push(`lockedPoints: ${oldLocked} → ${lockedPoints}`);
      }

      // Check if any driver pointsScored differ
      for (const driver of drivers) {
        const oldDriver = (team.drivers || []).find((d: FantasyDriver) => d.driverId === driver.driverId);
        if (oldDriver && (oldDriver.pointsScored || 0) !== driver.pointsScored) {
          changes.push(`${driver.shortName} pointsScored: ${oldDriver.pointsScored || 0} → ${driver.pointsScored}`);
        }
      }

      repairLog.push({
        teamId: teamDoc.id,
        name: (team as any).name || 'Unknown',
        oldTotal,
        newTotal: totalPoints,
        changes,
      });

      if (changes.length === 0) continue; // No changes needed

      // Build update data — SAFE: only update points and scoring records.
      // NEVER overwrite drivers, constructor, budget, lockedPoints, or ace settings.
      // Those are managed by the live scoring pipeline (onRaceCompleted) only.
      const updateData: Record<string, any> = {
        totalPoints,
        scoredRaces: scoredRaceIds,
      };

      // Lockouts are only recomputed/rewritten in full mode; incremental mode
      // preserves the stored driverLockouts exactly.
      if (!incremental) {
        if (Object.keys(existingLockouts).length > 0) {
          updateData.driverLockouts = existingLockouts;
        } else {
          updateData.driverLockouts = admin.firestore.FieldValue.delete();
        }
      }

      teamOps.push({ ref: teamDoc.ref, data: updateData });

      // Fix league member totalPoints. Member totals are ALWAYS
      // totalPoints + lockedPoints (matching the live pipeline's Phase 4 and
      // the quali/sprint syncs) — writing bare totalPoints here used to drop
      // every member with banked points down the leaderboard until the next
      // race resynced them.
      // F-104: `leagueIdIsUsable` here too. This is the fourth dereference of a client-written
      // field, and the one I missed when the spec said "all three" — without it a single bad row
      // throws and the repair tool is unusable exactly when it is needed to clean that row up.
      // `keepUsableLeague`, not the bare predicate: this is the tool used to clean such a row
      // up, and it writes the team doc while skipping the member doc — manufacturing exactly the
      // team-versus-member drift that is the only other symptom. It should say so.
      if (team.leagueId && team.userId && keepUsableLeague(team.leagueId)) {
        const memberRef = db
          .collection('leagues')
          .doc(team.leagueId)
          .collection('members')
          .doc(team.userId);
        // F-107: the same definition every sync uses, read from the team doc as settled above
        leagueMemberOps.push({
          ref: memberRef,
          data: { totalPoints: memberSeasonTotal({ totalPoints, lockedPoints, moonshotPoints: team.moonshotPoints }), moonshotPoints: moonshotShare(team as { moonshotPoints?: unknown }) },
        });
        affectedLeagueIds.add(team.leagueId);
      }
    }

    console.log(`[Repair] ${teamOps.length} teams need fixing out of ${teamsSnap.size}`);
    for (const log of repairLog) {
      if (log.changes.length > 0) {
        console.log(`[Repair] ${log.name} (${log.teamId}): ${log.changes.join(', ')}`);
      }
    }

    if (!dryRun) {
      await commitInBatches(teamOps);
      await commitInBatches(leagueMemberOps);
      // Re-rank affected leagues so member ranks reflect the repaired totals.
      for (const leagueId of affectedLeagueIds) {
        await rankLeagueMembers(leagueId);
      }
      console.log(`[Repair] Committed ${teamOps.length} team updates + ${leagueMemberOps.length} league member updates`);
    }

    return {
      success: true,
      dryRun,
      mode: incremental ? 'incremental' : 'full',
      fromRound,
      racesScored: racesToScore.length,
      teamsFixed: teamOps.length,
      leagueMembersFixed: leagueMemberOps.length,
      details: repairLog.filter(l => l.changes.length > 0).map(l => ({
        name: l.name,
        oldTotal: l.oldTotal,
        newTotal: l.newTotal,
        changes: l.changes,
      })),
    };
  });
