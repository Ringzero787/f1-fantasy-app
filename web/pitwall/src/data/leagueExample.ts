/**
 * The League tab's EXAMPLE league (F-191): what the preview build and a reader without a sign-in
 * see, labelled EXAMPLE on the page. Every name here is invented (the "Sunday Drivers" league of
 * the F-114 tile); drivers and constructors are taken by position from the example payload the
 * rest of the portal already renders, so this file names none. Generated from a fixed seed, never
 * a request. Pure.
 */
import { exampleStandings, type LeagueStandings } from './leagueStandings';
import type { ActivityEntry, LeagueRaceResultDoc, RaceResultEntry } from './leagueResults';
import type { LeagueTeam, RaceSnapshot } from './leagueRivals';
import type { BoardCall } from './moonshot';

export interface LeagueExample {
  standings: LeagueStandings;
  /** newest first, as seasonResults returns them */
  results: LeagueRaceResultDoc[];
  activity: ActivityEntry[];
  teams: LeagueTeam[];
  ownership: Record<string, number>;
  board: BoardCall[];
  boardRound: number;
  snapshot: (teamId: string, raceId: string) => RaceSnapshot | null;
}

// the five rounds before the example payload's round 17, scaled so they sit inside the table's season totals
const ROUNDS: Array<[number, string]> = [[12, 'Harbourside'], [13, 'Night Street'], [14, 'High Plains'], [15, 'Lakeside'], [16, 'Old Forest']];
const raceIdOf = (round: number) => `example_r${round}_2026`;

/** The server's ranking (functions/src/scoring/leagueRaceResults.ts rankRaceEntries): points, then id; a tie shares the rank. */
function rankEntries(list: Array<Omit<RaceResultEntry, 'rank'>>): RaceResultEntry[] {
  const sorted = [...list].sort((a, b) => b.points - a.points || (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  const out: RaceResultEntry[] = [];
  sorted.forEach((e, i) => out.push({ ...e, rank: i > 0 && sorted[i - 1].points === e.points ? out[i - 1].rank : i + 1 }));
  return out;
}

/** `teams` above ten adds invented teams (the preview's `?big=1`, a full 22-team league for the scroll budget). */
export function leagueExample(entities: { drivers: string[]; constructors: string[] }, teamCount = 10): LeagueExample {
  let seed = 23;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
  const standings = exampleStandings(Math.max(0, teamCount - 10));
  const rows = standings.rows;
  const d = (i: number) => entities.drivers[i % Math.max(1, entities.drivers.length)] ?? `driver_${i}`;
  const c = (i: number) => entities.constructors[i % Math.max(1, entities.constructors.length)] ?? `team_${i}`;

  // Lineups: each team holds five drivers and a constructor, spread so ownership has a shape.
  const teams: LeagueTeam[] = rows.map((r, k) => {
    const picks = [0, 1, 2, 3, 4].map((j) => d((k * 3 + j * 4) % 18));
    return { id: r.teamId ?? r.userId, userId: r.userId, name: r.team, drivers: picks.map((id) => ({ id, name: '' })), ctor: { id: c(k % 6), name: '' }, aceDriverId: picks[(k + 2) % 5], aceConstructorId: null, seasonPoints: r.points };
  });
  const held = new Map<string, number>();
  for (const t of teams) for (const id of [...t.drivers.map((x) => x.id), t.ctor!.id]) held.set(id, (held.get(id) ?? 0) + 1);
  const ownership = Object.fromEntries([...held].map(([id, n]) => [id, Math.round((n / teams.length) * 100)]));

  // Results: the leaders score more on average, with enough noise that the order moves.
  const strength = new Map(rows.map((r, i) => [r.userId, 1.25 - i * 0.05]));
  // the same Undercut points the example table carries (Late Brakers +60, Backmarkers −40)
  const settled: Record<number, Record<string, number>> = { 15: { 'ex-t3': -40 }, 16: { 'ex-me': 60 } };
  const results: LeagueRaceResultDoc[] = ROUNDS.map(([round, raceName]) => {
    const entries = rankEntries(rows.map((r) => {
      const points = Math.round((strength.get(r.userId) ?? 1) * (5 + rnd() * 20));
      const moonshotPoints = settled[round]?.[r.userId] ?? 0;
      return { userId: r.userId, displayName: r.manager, teamName: r.team, points, racePoints: points, moonshotPoints, raceTotal: points + moonshotPoints, rosterValue: Math.round(880 + rnd() * 120) };
    }));
    const top = entries[0]?.points ?? 0;
    return { raceId: raceIdOf(round), season: '2026', round, raceName, entries, winners: top > 0 ? entries.filter((e) => e.points === top).map((e) => e.userId) : [], topPoints: top, estimated: false };
  }).reverse();

  const call = (id: string, round: number, userId: string, type: string, driver: string, predictionType: ActivityEntry['predictionType'], stakeAmount: number, multiplier: number, modelProbability: number, adjustmentAmount: number, finish: number | null): ActivityEntry => ({
    id, type, userId, driverId: driver, predictionType, predictionTarget: null, officialDriverFinish: finish, stakeCurrency: 'POINTS', stakeAmount, multiplier, modelProbability, adjustmentAmount,
    raceId: raceIdOf(round), roundNumber: round, raceName: ROUNDS.find(([n]) => n === round)?.[1] ?? null, createdAtMs: Date.UTC(2026, 7, round), settledOnDriverId: null,
  });
  const activity: ActivityEntry[] = [
    call('ex-a1', 16, 'ex-me', 'MOONSHOT_HIT', d(7), 'PODIUM', 20, 3, 0.14, 60, 3),
    { ...call('ex-a2', 16, 'ex-ana', 'MOONSHOT_MISSED', d(4), 'WIN', 50, 4, 0.2, -50, 6), stakeCurrency: 'CASH' },
    call('ex-a3', 16, 'ex-t2', 'MOONSHOT_VOID', d(12), 'TOP_5', 20, 3, 0.3, 0, null),
    call('ex-a4', 15, 'ex-t3', 'MOONSHOT_MISSED', d(9), 'PODIUM', 40, 4, 0.18, -40, 8),
  ];

  const boardRound = 17;
  const board: BoardCall[] = [
    { id: 'ex-b1', teamId: 'ex-t2', raceId: raceIdOf(boardRound), roundNumber: boardRound, driverId: d(10), predictionType: 'TOP_5', predictionTarget: null, stakeCurrency: 'POINTS', stakeAmount: 20, modelProbability: 0.31, rewardBand: 'BOLD', multiplier: 3, potentialReward: 60, ownsDriver: false, status: 'LOCKED', lockAtMs: null, result: null, officialDriverFinish: null, adjustmentAmount: null, userId: 'ex-t2', displayName: null, teamName: null },
    { id: 'ex-b2', teamId: 'ex-kai', raceId: raceIdOf(boardRound), roundNumber: boardRound, driverId: d(15), predictionType: 'PODIUM', predictionTarget: null, stakeCurrency: 'POINTS', stakeAmount: 10, modelProbability: 0.09, rewardBand: 'FULL SEND', multiplier: 5, potentialReward: 50, ownsDriver: false, status: 'LOCKED', lockAtMs: null, result: null, officialDriverFinish: null, adjustmentAmount: null, userId: 'ex-kai', displayName: null, teamName: null },
  ];

  // A round's lineup as scoring would have recorded it: the team's picks with points per pick.
  const snapshot = (teamId: string, raceId: string): RaceSnapshot | null => {
    const team = teams.find((t) => t.id === teamId);
    const res = results.find((r) => r.raceId === raceId);
    if (!team || !res) return null;
    let s = [...`${teamId}${raceId}`].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) % 2147483647, 7) || 7;
    const r2 = () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; };
    const entities: Record<string, number> = {};
    for (const x of team.drivers) entities[x.id] = Math.round(r2() * 30) * (x.id === team.aceDriverId ? 2 : 1);
    entities[team.ctor!.id] = Math.round(10 + r2() * 30);
    const points = Object.values(entities).reduce((a, b) => a + b, 0);
    return {
      raceId, round: res.round ?? null,
      drivers: team.drivers.map((x, i) => ({ id: x.id, racesHeld: 1 + i, isReservePick: false })),
      constructor: { id: team.ctor!.id, racesHeld: 3, isReservePick: false },
      aceDriverId: team.aceDriverId, aceConstructorId: null,
      phases: { race: { points, entities, adjustment: 0 } },
    };
  };

  return { standings, results, activity, teams, ownership, board, boardRound, snapshot };
}
