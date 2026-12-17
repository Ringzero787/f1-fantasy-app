// F-208: a deleted league's subcollections go with it.
// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { deleteLeagueTree, deleteFilesUnder, chatFilesPrefix, isLeagueId, staleEvent, MAX_EVENT_AGE_MS, onLeagueDeleted } = require('../lib/leagues/leagueCleanup.js');

const recorder = () => {
  const calls = [];
  return { calls, doc: (p) => ({ path: p }), recursiveDelete: async (ref) => { calls.push(ref.path); } };
};

test('the whole tree below the league is deleted, by one recursive delete of its document path', async () => {
  const db = recorder();
  assert.equal(await deleteLeagueTree(db, 'AbC123_x-9'), true);
  assert.deepEqual(db.calls, ['leagues/AbC123_x-9']);
});

test('an id that is not one path segment deletes nothing', async () => {
  for (const bad of ['', 'a/b', '../users', 'a/members/b', '.', '..', undefined, null, 7, 'a'.repeat(1501)]) {
    const db = recorder();
    assert.equal(await deleteLeagueTree(db, bad), false);
    assert.deepEqual(db.calls, []);
    assert.equal(isLeagueId(bad), false);
  }
});

test('an odd but legal id is still cleaned up', async () => {
  for (const id of ['my.league', 'x y', 'ligue-été', '_under']) {
    const db = recorder();
    assert.equal(await deleteLeagueTree(db, id), true);
    assert.deepEqual(db.calls, [`leagues/${id}`]);
  }
});

test('an event older than fifteen minutes is dropped, as is one with no readable time', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.equal(staleEvent(new Date(now - 1000).toISOString(), now), false);
  assert.equal(staleEvent(new Date(now - MAX_EVENT_AGE_MS).toISOString(), now), false);
  assert.equal(staleEvent(new Date(now - MAX_EVENT_AGE_MS - 1).toISOString(), now), true);
  assert.equal(staleEvent(new Date(now + 5000).toISOString(), now), false); // a clock a little ahead
  for (const bad of [undefined, null, '', 'soon', 7]) assert.equal(staleEvent(bad, now), true);
  // and the handler checks it before deleting anything
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'leagues', 'leagueCleanup.ts'), 'utf8');
  assert.ok(src.indexOf('staleEvent(event.time') > 0 && src.indexOf('staleEvent(event.time') < src.indexOf('await deleteLeagueTree(admin.firestore()'));
});

test('a failed delete is not swallowed, so the trigger fails and is retried', async () => {
  const db = { doc: (p) => ({ path: p }), recursiveDelete: async () => { throw new Error('unavailable'); } };
  await assert.rejects(() => deleteLeagueTree(db, 'L1'), /unavailable/);
});

test('the trigger is on the deletion of a league document, retries, has the long timeout, and is exported for deploy', () => {
  // the deployed definition itself, as the Firebase CLI reads it
  const ep = onLeagueDeleted.__endpoint;
  assert.equal(ep.eventTrigger.eventType, 'google.cloud.firestore.document.v1.deleted');
  assert.equal(ep.eventTrigger.eventFilterPathPatterns.document, 'leagues/{leagueId}');
  assert.equal(ep.eventTrigger.retry, true);
  assert.equal(ep.timeoutSeconds, 540);
  const index = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8');
  assert.match(index, /export \{ onLeagueDeleted \} from '\.\/leagues\/leagueCleanup';/);
});

// ─── F-212: the league's chat photos ───

const fakeBucket = (names, { failOn } = {}) => {
  const files = new Set(names);
  return { files, getFiles: async ({ prefix }) => [[...files].filter((n) => n.startsWith(prefix)).map((n) => ({ delete: async () => { if (failOn && failOn(n)) throw new Error('unavailable'); files.delete(n); } }))] };
};

test('F-212: a deleted league takes its chat photos with it, and no other league\'s', async () => {
  const bucket = fakeBucket(['chat/L1/u1_1.jpg', 'chat/L1/u2_2.png', 'chat/L10/u1_3.jpg', 'avatars/u1/a.jpg']);
  assert.equal(chatFilesPrefix('L1'), 'chat/L1/');
  assert.equal(await deleteFilesUnder(bucket, chatFilesPrefix('L1')), 2);
  assert.deepEqual([...bucket.files].sort(), ['avatars/u1/a.jpg', 'chat/L10/u1_3.jpg']);
  assert.equal(await deleteFilesUnder(bucket, chatFilesPrefix('L1')), 0);
});

test('F-212: a photo that could not be deleted fails the run, so the trigger is retried; the others still go', async () => {
  const bucket = fakeBucket(['chat/L1/a.jpg', 'chat/L1/b.jpg'], { failOn: (n) => n.endsWith('a.jpg') });
  await assert.rejects(() => deleteFilesUnder(bucket, 'chat/L1/'), /1 of 2 files/);
  assert.deepEqual([...bucket.files], ['chat/L1/a.jpg']);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'leagues', 'leagueCleanup.ts'), 'utf8');
  assert.ok(src.indexOf('await deleteFilesUnder(admin.storage().bucket(), chatFilesPrefix(event.params.leagueId))') > src.indexOf('await deleteLeagueTree(admin.firestore()'));
});
