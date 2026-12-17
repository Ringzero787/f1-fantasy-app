// F-208: a deleted league's subcollections go with it.
// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deleteLeagueTree, isLeagueId } = require('../lib/leagues/leagueCleanup.js');

const recorder = () => {
  const calls = [];
  return { calls, doc: (p) => ({ path: p }), recursiveDelete: async (ref) => { calls.push(ref.path); } };
};

test('the whole tree below the league is deleted, by one recursive delete of its document path', async () => {
  const db = recorder();
  assert.equal(await deleteLeagueTree(db, 'AbC123_x-9'), true);
  assert.deepEqual(db.calls, ['leagues/AbC123_x-9']);
});

test('an id that is not one plain segment deletes nothing', async () => {
  for (const bad of ['', 'a/b', '../users', 'a/members/b', 'x y', undefined, null, 7, 'a'.repeat(129)]) {
    const db = recorder();
    assert.equal(await deleteLeagueTree(db, bad), false);
    assert.deepEqual(db.calls, []);
    assert.equal(isLeagueId(bad), false);
  }
});

test('a failed delete is thrown, so the trigger retries', async () => {
  const db = { doc: (p) => ({ path: p }), recursiveDelete: async () => { throw new Error('unavailable'); } };
  await assert.rejects(() => deleteLeagueTree(db, 'L1'), /unavailable/);
});

test('the trigger is on the league document, retries, and is exported for deploy', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'leagues', 'leagueCleanup.ts'), 'utf8');
  assert.match(src, /onDocumentDeleted\(\s*\{ document: 'leagues\/\{leagueId\}', retry: true \}/);
  const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8');
  assert.match(index, /export \{ onLeagueDeleted \} from '\.\/leagues\/leagueCleanup';/);
});
