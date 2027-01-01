const test = require('node:test');
const assert = require('node:assert/strict');
const { DESIRED, run } = require('../scripts/setSeasonRules.js');
const { autoAceEnabled } = require('../lib/teams/autoAce.js');
const { secondHalfFromRound } = require('../lib/scoring/leagueRaceResults.js');
const fake = (live) => { const writes = []; return { writes, doc: (p) => ({ get: async () => ({ data: () => live }), set: async (d, o) => writes.push([p, d, o]) }) }; };

test('a dry run writes nothing; apply merges only the named keys; a second apply writes nothing', async () => {
  const dry = fake({ other: 1 });
  assert.equal(await run(dry, false), false);
  assert.equal(dry.writes.length, 0);
  const real = fake({ other: 1 });
  assert.equal(await run(real, true), true);
  assert.deepEqual(real.writes, [['config/gameRules', DESIRED, { merge: true }]]);
  const again = fake({ other: 1, ...DESIRED });
  assert.equal(await run(again, true), false);
});
test('the server reads the values the script writes', () => {
  assert.equal(autoAceEnabled(DESIRED), true);
  assert.equal(secondHalfFromRound(DESIRED), 13);
});
