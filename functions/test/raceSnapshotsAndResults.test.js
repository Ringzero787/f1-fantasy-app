// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildRaceSnapshot, entityPhasePoints, snapshotWeekendPoints } = require('../lib/scoring/raceSnapshots.js');
const { rankRaceEntries, countRaceWins, memberResultWrites, secondHalfTotals, secondHalfFromRound, snapshotRosterValue, rosterValuesByUser } = require('../lib/scoring/leagueRaceResults.js');

const D = (driverId, pointsScored, extra = {}) => ({ driverId, constructorId: 'team_a', purchasePrice: 100, currentPrice: 110, contractLength: 5, racesHeld: 2, pointsScored, ...extra });
const team = { userId: 'u1', leagueId: 'L1', aceDriverId: 'avery', budget: 42, drivers: [D('avery', 50), D('blake', 20, { isReservePick: true })] };
const ctorBefore = { constructorId: 'team_a', purchasePrice: 300, currentPrice: 320, contractLength: 4, racesHeld: 1, pointsScored: 80 };

function raceSnapshot(teamPoints = 61) {
  return buildRaceSnapshot({
    teamId: 't1', team, constructorBefore: ctorBefore, raceId: 'round_9', season: 2026, round: 9, phase: 'race', teamPoints,
    driversAfter: [D('avery', 86), D('blake', 25)], constructorAfter: { ...ctorBefore, pointsScored: 105 }, scoredAt: 'T',
  });
}

test('snapshot captures the roster as fielded, the Ace, and per-entity points from pointsScored deltas', () => {
  const s = raceSnapshot(36 + 5 + 25 - 5);
  assert.equal(s.season, '2026');
  assert.equal(s.round, 9);
  assert.deepEqual(s.roster.drivers.map((d) => [d.driverId, d.isReservePick, d.racesHeld]), [['avery', false, 2], ['blake', true, 2]]);
  assert.equal(s.roster.aceDriverId, 'avery');
  assert.equal(s.roster.aceConstructorId, null);
  assert.equal(s.roster.constructor.constructorId, 'team_a');
  assert.deepEqual(s.phases.race.entities, { avery: 36, blake: 5, team_a: 25 });
  assert.equal(s.phases.race.points, 61);
  // 61 scored, 66 earned by entities: the stale-roster penalty shows up as the adjustment
  assert.equal(s.phases.race.adjustment, -5);
});

test('a phase document only carries its own phase, so merging keeps the others', () => {
  const quali = buildRaceSnapshot({ teamId: 't1', team, constructorBefore: ctorBefore, raceId: 'round_9', season: '2026', round: 9, phase: 'qualifying', teamPoints: 7,
    driversAfter: [D('avery', 54), D('blake', 23)], constructorAfter: ctorBefore, scoredAt: 'T' });
  assert.deepEqual(Object.keys(quali.phases), ['qualifying']);
  assert.equal(quali.phases.qualifying.adjustment, undefined);
  const merged = { ...quali, phases: { ...quali.phases, ...raceSnapshot().phases } };
  assert.equal(snapshotWeekendPoints(merged), 7 + 61);
});

test('no constructor, a swapped constructor and damaged numbers are handled', () => {
  const none = buildRaceSnapshot({ teamId: 't', team: { drivers: [] }, constructorBefore: null, raceId: 'r', season: null, round: undefined, phase: 'sprint', teamPoints: NaN, driversAfter: [], constructorAfter: null, scoredAt: 'T' });
  assert.equal(none.roster.constructor, null);
  assert.equal(none.phases.sprint.points, 0);
  assert.equal(none.season, null);
  assert.equal(none.round, null);
  // a different constructor after than before starts from zero, not from the old one's total
  assert.deepEqual(entityPhasePoints([], [], { constructorId: 'old', pointsScored: 90 }, { constructorId: 'new', pointsScored: 12 }), { new: 12 });
  assert.equal(snapshotWeekendPoints(null), 0);
  assert.equal(snapshotWeekendPoints({ phases: { race: { points: 'x' }, sprint: { points: 4 } } }), 4);
});

test('race entries rank by points with shared ranks, and every tied leader wins', () => {
  const r = rankRaceEntries([{ userId: 'c', points: 40 }, { userId: 'a', points: 88 }, { userId: 'b', points: 88, displayName: 'Bee' }, { userId: 'd', points: -3 }]);
  assert.deepEqual(r.entries.map((e) => [e.userId, e.rank]), [['a', 1], ['b', 1], ['c', 3], ['d', 4]]);
  assert.deepEqual(r.winners, ['a', 'b']);
  assert.equal(r.topPoints, 88);
  assert.equal(r.entries[1].displayName, 'Bee');
});

test('a weekend nobody scored in has no winner', () => {
  assert.deepEqual(rankRaceEntries([{ userId: 'a', points: 0 }, { userId: 'b', points: 0 }]).winners, []);
  assert.deepEqual(rankRaceEntries([]).winners, []);
  assert.equal(rankRaceEntries([]).topPoints, null);
});

test('race wins are counted from stored results, so a repeated scoring run cannot double count', () => {
  const stored = [
    { season: '2026', winners: ['a', 'b'] },
    { season: '2026', winners: ['a'] },
    { season: '2026', winners: ['c'], estimated: true }, // backfilled estimate: never counts
    { season: '2025', winners: ['b'] },
    { season: '2026', winners: 'corrupt' },
  ];
  const once = countRaceWins(stored, '2026');
  assert.deepEqual([...once].sort(), [['a', 2], ['b', 1]]);
  // scoring the same race again rewrites the same document: the count is identical
  const again = countRaceWins(stored, '2026');
  assert.deepEqual([...again].sort(), [...once].sort());
  // writes only where the stored number is wrong, and a lost win goes back to 0
  const writes = memberResultWrites([['a', 2], ['b', 0], ['c', 1], ['d', undefined]].map(([id, raceWins]) => ({ id, data: () => ({ raceWins }) })), once, null);
  assert.deepEqual(writes, [{ id: 'b', raceWins: 1 }, { id: 'c', raceWins: 0 }, { id: 'd', raceWins: 0 }]);
});

// ── F-219: the second-half table ──
test('the second half adds up race totals from its first round, for this season, without estimates', () => {
  const e = (userId, points, moonshotPoints = 0) => ({ userId, points, raceTotal: points + moonshotPoints });
  const stored = [
    { season: '2027', round: 12, entries: [e('a', 500)] },
    { season: '2027', round: 13, entries: [e('a', 100), e('b', 80, 300)] },
    { season: '2027', round: 14, entries: [e('a', -20), { userId: 'b', points: 50 }, null, { points: 9 }] },
    { season: '2027', round: 15, estimated: true, entries: [e('a', 999)] },
    { season: '2026', round: 20, entries: [e('a', 999)] },
  ];
  assert.deepEqual([...secondHalfTotals(stored, '2027', 13)].sort(), [['a', 80], ['b', 430]]);
  assert.equal(secondHalfTotals(stored.slice(0, 1), '2027', 13), null, 'nothing before its first result');
  assert.equal(secondHalfTotals(stored, '2027', 0), null, 'switched off');
});

test('the second half starts at round 13 unless the server says otherwise', () => {
  for (const v of [undefined, null, {}, { secondHalfFromRound: '9' }, { secondHalfFromRound: 9.5 }, { secondHalfFromRound: -1 }]) assert.equal(secondHalfFromRound(v), 13);
  assert.equal(secondHalfFromRound({ secondHalfFromRound: 12 }), 12);
  assert.equal(secondHalfFromRound({ secondHalfFromRound: 0 }), 0);
});

test('member writes carry the second half only once it has begun, and only when something changed', () => {
  const m = (id, data) => ({ id, data: () => data });
  const wins = new Map([['a', 1]]);
  const members = [m('a', { raceWins: 1, secondHalfPoints: 80 }), m('b', { raceWins: 0 })];
  assert.deepEqual(memberResultWrites(members, wins, undefined), [], 'not known this run: left alone');
  assert.deepEqual(memberResultWrites(members, wins, new Map([['a', 80]])), [{ id: 'b', raceWins: 0, half: 0 }]);
  // switched off: what was stored goes, so no table is left frozen and no title is archived from it
  assert.deepEqual(memberResultWrites(members, wins, null), [{ id: 'a', raceWins: 1, half: 'remove' }]);
});

// ── retirement penalty: which rounds use the lap-proportional rule ──
const { calculateDnfPenalty, DNF_PROPORTIONAL_FROM_ROUND, DNF_PENALTY } = require('../lib/scoring/scoringCore.js');
const { cleanName } = require('../lib/scoring/leagueRaceResultsWriter.js');

test('rounds already banked with the flat retirement penalty stay flat; the proportional rule starts at round 17', () => {
  assert.equal(DNF_PROPORTIONAL_FROM_ROUND, 17);
  // Italy (15) and Madrid (16) were scored before the rule was deployed: a repair replay must reproduce -5
  for (const round of [1, 14, 15, 16]) assert.equal(calculateDnfPenalty(1, 53, round), DNF_PENALTY);
  assert.equal(calculateDnfPenalty(0, 57, 17), -8);
  assert.equal(calculateDnfPenalty(57, 57, 17), -2);
  assert.equal(calculateDnfPenalty(29, 57, 17), -5);
  // missing lap data never softens the penalty
  assert.equal(calculateDnfPenalty(undefined, 57, 17), DNF_PENALTY);
  assert.equal(calculateDnfPenalty(10, 0, 17), DNF_PENALTY);
});

test('names copied into server-owned results are single-line and at most 60 characters', () => {
  assert.equal(cleanName('  Avery\nLine\tTwo  '), 'Avery Line Two');
  assert.equal(cleanName('x'.repeat(200)).length, 60);
  assert.equal(cleanName(''), undefined);
  assert.equal(cleanName(42), undefined);
});

const fullRoster = (prices, ctor = 200) => ({ drivers: prices.map((p, i) => ({ driverId: `d${i}`, currentPrice: p })), constructor: ctor === null ? null : { constructorId: 'x', currentPrice: ctor } });

test('F-120: roster value at lock is a full lineup at that weekend\'s prices, and unknown is never zero', () => {
  assert.equal(snapshotRosterValue({ roster: fullRoster([120, 80, 100, 50, 150]) }), 700);
  // what was paid stands in where no market price was recorded
  const paid = fullRoster([120, 0, 100, 50, 150]); paid.drivers[1].purchasePrice = 80;
  assert.equal(snapshotRosterValue({ roster: paid }), 700);
  // one pick with no price at all makes the whole roster unknown, not $0 cheaper
  assert.equal(snapshotRosterValue({ roster: fullRoster([120, 0, 100, 50, 150]) }), null);
  assert.equal(snapshotRosterValue({ roster: fullRoster([120, 80, 100, 50, 150], 0) }), null);
  assert.equal(snapshotRosterValue({ moonshots: {} }), null);        // a snapshot Moonshot settlement created, with no roster
  assert.equal(snapshotRosterValue(null), null);
  assert.equal(snapshotRosterValue({ roster: { drivers: [{ currentPrice: NaN, purchasePrice: -5 }] } }), null);
});

test('F-120: only a full lineup has a value: one $5 driver is not a roster to compare on points per dollar', () => {
  assert.equal(snapshotRosterValue({ roster: { drivers: [{ driverId: 'a', currentPrice: 5 }], constructor: null } }), null);
  assert.equal(snapshotRosterValue({ roster: fullRoster([58, 101, 192]) }), null);                 // three drivers and a constructor
  assert.equal(snapshotRosterValue({ roster: fullRoster([17, 5, 70, 113, 216], null) }), null);    // five drivers, no constructor
  assert.equal(snapshotRosterValue({ roster: { drivers: fullRoster([17, 5, 70, 113, 216]).drivers } }), null);   // no constructor key: not Object's own
  assert.equal(snapshotRosterValue({ roster: { drivers: [], constructor: null } }), null);
  assert.equal(snapshotRosterValue({ roster: fullRoster([17, 5, 70, 113, 216], 21) }), 442);
  assert.equal(snapshotRosterValue({ roster: fullRoster([17, 5, 70, 113, 216, 50], 21) }), null);   // more than a lineup is not one either
});

test('F-120: race entries carry the roster value through, as null when it is missing or not a positive number', () => {
  const r = rankRaceEntries([{ userId: 'a', points: 88, rosterValue: 950 }, { userId: 'b', points: 40 }, { userId: 'c', points: 10, rosterValue: 0 }, { userId: 'd', points: 5, rosterValue: null }]);
  assert.deepEqual(r.entries.map((e) => e.rosterValue), [950, null, null, null]);
  // nothing in a stored entry may be undefined: Firestore rejects it
  for (const e of r.entries) for (const v of Object.values(e)) assert.notEqual(v, undefined);
});

test('F-120: a manager\'s teams are summed, and one unknown team makes the whole value unknown', () => {
  const priced = (v) => ({ roster: fullRoster([v - 100, 20, 20, 20, 20], 20) });
  const m = rosterValuesByUser([
    { userId: 'a', snapshot: priced(400) }, { userId: 'a', snapshot: priced(500) },
    { userId: 'b', snapshot: priced(300) }, { userId: 'b', snapshot: null },
    { userId: 'c', snapshot: null }, { userId: 'c', snapshot: priced(300) },
    { userId: 'd', snapshot: priced(250) },
    { userId: null, snapshot: priced(999) }, { snapshot: priced(999) },
  ]);
  assert.deepEqual([...m.entries()].sort(), [['a', 900], ['b', null], ['c', null], ['d', 250]]);
  assert.equal(rosterValuesByUser([]).size, 0);
});

test('F-120 backfill: only the roster value changes on an entry, and an untouched document is left alone', () => {
  const { withRosterValues } = require('../scripts/backfillRaceResultRosterValue.js');
  const entries = [{ userId: 'a', points: 88, rank: 1, displayName: 'A' }, { userId: 'b', points: 40, rank: 2 }, { userId: 'c', points: 5, rank: 3, rosterValue: 700 }];
  const next = withRosterValues(entries, new Map([['a', 950], ['b', null], ['c', 700]]));
  assert.deepEqual(next, [{ userId: 'a', points: 88, rank: 1, displayName: 'A', rosterValue: 950 }, { userId: 'b', points: 40, rank: 2, rosterValue: null }, { userId: 'c', points: 5, rank: 3, rosterValue: 700 }]);
  assert.equal(next[2], entries[2]);                                  // already had one: the same object
  assert.equal(withRosterValues(next, new Map([['a', 950], ['b', null], ['c', 700]])), null);   // a second run writes nothing
  // What scoring recorded at the time is never overwritten by today's recomputation: a team deleted
  // since has lost its snapshot, and would turn a correct value into null or part of one.
  const scored = [{ userId: 'a', points: 1, rank: 1, rosterValue: 950 }, { userId: 'b', points: 1, rank: 1, rosterValue: null }];
  assert.equal(withRosterValues(scored, new Map([['a', null], ['b', 400]])), null);
  assert.deepEqual(withRosterValues([{ userId: 'z', points: 1, rank: 1 }], new Map()), [{ userId: 'z', points: 1, rank: 1, rosterValue: null }]);
  assert.equal(withRosterValues(undefined, new Map()), null);
});
