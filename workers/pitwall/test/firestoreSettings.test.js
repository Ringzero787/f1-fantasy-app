// node --test test/*.test.js — the worker's Firestore connection notices when it is dead.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { FIRESTORE_SETTINGS } = require('../dist/workers/pitwall/src/jobs/firestoreSettings.js');

test('a dead connection is found inside the shortest call (60 s, a write), without pinging more than twice a minute', () => {
  const time = FIRESTORE_SETTINGS['grpc.keepalive_time_ms'];
  const timeout = FIRESTORE_SETTINGS['grpc.keepalive_timeout_ms'];
  assert.ok(time + timeout < 60 * 1000);
  assert.ok(time >= 30 * 1000);
});

test('an idle worker sends no pings', () => {
  assert.equal(FIRESTORE_SETTINGS['grpc.keepalive_permit_without_calls'], undefined);
});

test('the worker loop applies the settings before its first Firestore call', () => {
  const src = readFileSync(join(__dirname, '../src/cli/serve.ts'), 'utf8');
  const applied = src.search(/^db\.settings\(FIRESTORE_SETTINGS\);/m);
  assert.ok(applied > 0);
  assert.ok(applied < src.indexOf('new FirestoreJobStore(db)'));
});
