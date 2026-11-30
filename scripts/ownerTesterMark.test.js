// node --test scripts/*.test.js
// The owner tester mark (functions/scripts/lib/ownerTesterMark.js) against a fake firebase-admin:
// it acts only on the single admin-claim account, and `off` never removes another reason's mark.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const { run, REASON } = require(path.join(__dirname, '..', 'functions', 'scripts', 'lib', 'ownerTesterMark.js'));

const DELETE = Symbol('delete');
function fakeAdmin(users, docs) {
  const writes = [];
  const firestore = () => ({
    collection: (c) => ({
      doc: (id) => ({
        get: async () => ({ exists: Object.prototype.hasOwnProperty.call(docs, id), data: () => docs[id] }),
        update: async (patch) => {
          writes.push({ c, id, patch });
          for (const [k, v] of Object.entries(patch)) {
            if (v === DELETE) delete docs[id][k]; else docs[id][k] = v;
          }
        },
      }),
    }),
  });
  firestore.FieldValue = { serverTimestamp: () => 'ts', delete: () => DELETE };
  return {
    writes,
    auth: () => ({ listUsers: async () => ({ users, pageToken: undefined }) }),
    firestore,
  };
}
const owner = { uid: 'owner1', customClaims: { admin: true, pw: true } };
const player = { uid: 'player1', customClaims: {} };
const quiet = (fn) => async () => { const log = console.log; console.log = () => {}; try { await fn(); } finally { console.log = log; } };

test('on marks the one admin account, only with --apply', quiet(async () => {
  const docs = { owner1: {}, player1: {} };
  const a = fakeAdmin([owner, player], docs);
  assert.ok((await run(a, 'on', false)).done);
  assert.equal(a.writes.length, 0, 'dry run writes nothing');
  assert.ok((await run(a, 'on', true)).done);
  assert.deepEqual(a.writes.map((w) => [w.c, w.id]), [['users', 'owner1']]);
  assert.equal(docs.owner1.testAccount.reason, REASON);
  assert.equal(docs.player1.testAccount, undefined);
}));

test('refuses with no admin account or with more than one, writing nothing', quiet(async () => {
  for (const users of [[player], [owner, { uid: 'owner2', customClaims: { admin: true } }]]) {
    const a = fakeAdmin(users, { owner1: {}, owner2: {}, player1: {} });
    assert.ok((await run(a, 'on', true)).refused);
    assert.ok((await run(a, 'off', true)).refused);
    assert.equal(a.writes.length, 0);
  }
}));

test('off removes only its own reason; a store-tester mark is left alone', quiet(async () => {
  const theirs = { owner1: { testAccount: { reason: 'tester-farm' } } };
  const a = fakeAdmin([owner], theirs);
  assert.ok((await run(a, 'off', true)).refused);
  assert.equal(a.writes.length, 0);
  assert.equal(theirs.owner1.testAccount.reason, 'tester-farm');

  const ours = { owner1: { testAccount: { reason: REASON } } };
  const b = fakeAdmin([owner], ours);
  assert.ok((await run(b, 'off', true)).done);
  assert.equal(ours.owner1.testAccount, undefined);
}));

test('on leaves an existing mark as it is', quiet(async () => {
  const docs = { owner1: { testAccount: { reason: 'tester-farm' } } };
  const a = fakeAdmin([owner], docs);
  assert.ok((await run(a, 'on', true)).done);
  assert.equal(a.writes.length, 0);
}));
