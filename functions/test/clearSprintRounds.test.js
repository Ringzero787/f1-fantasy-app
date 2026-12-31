// F-157 follow-up: functions/scripts/clearSprintRounds.js removes one stale field and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const { run } = require('../scripts/clearSprintRounds.js');

const DELETE = Symbol('delete');
const admin = { firestore: { FieldValue: { delete: () => DELETE } } };

function fakeDb({ rules, app = { currentSeason: '2027' }, races }) {
  const writes = [];
  return {
    writes,
    doc: (path) => ({
      get: async () => ({ data: () => (path === 'config/gameRules' ? rules : app) }),
      update: async (patch) => { writes.push([path, patch]); },
    }),
    collection: () => ({
      where: (_f, _op, season) => ({
        get: async () => ({ docs: races.filter((r) => r.seasonId === season).map((r) => ({ data: () => r })) }),
      }),
    }),
  };
}
const RACES = [{ seasonId: '2027', round: 1, hasSprint: true }, { seasonId: '2027', round: 2, hasSprint: false }];

test('a dry run writes nothing', async () => {
  const db = fakeDb({ rules: { sprintRounds: [2, 6] }, races: RACES });
  assert.equal(await run(false, { db, admin }), false);
  assert.deepEqual(db.writes, []);
});

test('an apply deletes the one field', async () => {
  const db = fakeDb({ rules: { sprintRounds: [2, 6], budget: 1000 }, races: RACES });
  assert.equal(await run(true, { db, admin }), true);
  assert.deepEqual(db.writes, [['config/gameRules', { sprintRounds: DELETE }]]);
});

test('an unset field is left alone', async () => {
  const db = fakeDb({ rules: {}, races: RACES });
  assert.equal(await run(true, { db, admin }), false);
  assert.deepEqual(db.writes, []);
});

test('refuses when the season calendar has no sprint to fill the list from', async () => {
  const cancelled = [{ seasonId: '2027', round: 1, hasSprint: true, status: 'cancelled' }, { seasonId: '2026', round: 2, hasSprint: true }];
  const db = fakeDb({ rules: { sprintRounds: [2] }, races: cancelled });
  await assert.rejects(run(true, { db, admin }), /Nothing was written/);
  assert.deepEqual(db.writes, []);
});

test('refuses without a current season', async () => {
  const db = fakeDb({ rules: { sprintRounds: [2] }, app: {}, races: RACES });
  await assert.rejects(run(true, { db, admin }), /currentSeason/);
  assert.deepEqual(db.writes, []);
});
