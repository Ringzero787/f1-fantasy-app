// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-184. notifyIncompleteTeams wrote its dedupe stamps only after the last team, so a run that hit
// its timeout stamped nobody and every reminder went out again thirty minutes later. These drive
// the per-team run with fake I/O: stamps land per send, a run stops at its time budget, and the
// next run sends only what is left.
const test = require('node:test');
const assert = require('node:assert/strict');
const { remindIncompleteTeams, decideReminder, reminderStamp, isReadableDocId } = require('../lib/notifications/incompleteReminderRun.js');

const silent = { log() {}, warn() {}, error() {} };
const RACE = { id: 'abu_dhabi_2026', name: 'Abu Dhabi', sessionLabel: 'Qualifying', stage: 'early' };
const partial = (userId, extra = {}) => ({ userId, drivers: [{ driverId: 'd1' }], constructor: null, isLocked: false, ...extra });

function makeStore(teams) {
  const docs = new Map(Object.entries(teams));
  return {
    docs,
    // Read once, like a query snapshot: later writes and deletes do not change it.
    snapshot: () => [...docs.keys()].map((id) => { const d = JSON.stringify(docs.get(id)); return { id, ref: id, data: () => JSON.parse(d) }; }),
  };
}

function makeDeps(store, users, opts = {}) {
  const calls = { push: [], email: [], stamps: [], userReads: [] };
  let clock = 0;
  const deps = {
    log: silent,
    concurrency: opts.concurrency ?? 1,
    userChunk: opts.userChunk,
    deadlineMs: opts.deadlineMs ?? Infinity,
    now: () => clock,
    getUsers: async (ids) => {
      calls.userReads.push(ids);
      if (opts.usersFail) throw new Error('unavailable');
      return new Map(ids.filter((id) => users[id]).map((id) => [id, users[id]]));
    },
    sendPush: async (userId, title, body, data) => {
      clock += opts.msPerSend ?? 0;
      if (opts.pushFails?.includes(userId)) throw new Error('expo down');
      calls.push.push({ userId, title, body, data });
    },
    sendEmail: opts.noEmail ? null : async (userId, subject) => {
      clock += opts.msPerSend ?? 0;
      if (opts.noAddress?.includes(userId)) return false;
      calls.email.push({ userId, subject });
      return true;
    },
    writeStamp: async (ref, data) => {
      // The stamp must land right after its own send, before the next team is sent.
      calls.stamps.push({ ref, afterSends: calls.push.length + calls.email.length });
      if (opts.stampFails?.includes(ref)) throw new Error('write failed');
      store.docs.set(ref, { ...store.docs.get(ref), ...data });
    },
  };
  return { deps, calls };
}

test('skips complete, pristine, already-reminded, owner-less and opted-out teams; pushes or emails the rest', async () => {
  const store = makeStore({
    done: { userId: 'u1', drivers: [1, 2, 3, 4, 5].map((n) => ({ driverId: `d${n}` })), constructor: { constructorId: 'c' } },
    pristine: { userId: 'u2', drivers: [], constructor: null },
    sent: partial('u3', { incompleteReminder: { raceId: 'abu_dhabi_2026', early: true, last: false } }),
    noUser: partial(undefined),
    optedOut: partial('u4'),
    pushMe: partial('u5'),
    mailMe: partial('u6'),
    oldStamp: partial('u7', { incompleteReminder: { raceId: 'qatar_2026', early: true, last: true } }),
  });
  const users = { u4: { pushToken: 'x', notificationPrefs: { incompleteTeamReminder: false } }, u5: { pushToken: 'x' }, u6: {}, u7: { pushToken: 'y' } };
  const { deps, calls } = makeDeps(store, users);
  const res = await remindIncompleteTeams(RACE, store.snapshot(), deps);
  assert.deepEqual(res, { pushed: 2, emailed: 1, skipped: 2, stampFailed: 0, deferred: 0, timedOut: false });
  assert.deepEqual(calls.push.map((p) => p.userId).sort(), ['u5', 'u7']);
  assert.deepEqual(calls.email.map((p) => p.userId), ['u6']);
  assert.deepEqual(calls.push.find((p) => p.userId === 'u5').data, { type: 'incomplete_team', raceId: 'abu_dhabi_2026', teamId: 'pushMe', stage: 'early' });
  assert.equal(calls.push[0].body, 'Abu Dhabi Qualifying locks soon. Add 4 drivers and a constructor to earn points.');
  assert.deepEqual(store.docs.get('oldStamp').incompleteReminder, { raceId: 'abu_dhabi_2026', early: true, last: false });
});

test('the last-call stamp keeps the early flag; a failed push falls back to email; no delivery means no stamp', async () => {
  const store = makeStore({
    a: partial('u1', { incompleteReminder: { raceId: 'abu_dhabi_2026', early: true, last: false } }),
    b: partial('u2'),
    c: partial('u3'),
  });
  const users = { u1: { pushToken: 'x' }, u2: { pushToken: 'x' }, u3: {} };
  const { deps, calls } = makeDeps(store, users, { pushFails: ['u2'], noAddress: ['u3'] });
  const res = await remindIncompleteTeams({ ...RACE, stage: 'last' }, store.snapshot(), deps);
  assert.equal(res.pushed, 1);
  assert.equal(res.emailed, 1);
  assert.equal(calls.push[0].title, 'Last call — Abu Dhabi locks soon');
  assert.deepEqual(calls.email, [{ userId: 'u2', subject: 'Last call: Abu Dhabi locks soon' }]);
  assert.deepEqual(store.docs.get('a').incompleteReminder, { raceId: 'abu_dhabi_2026', early: true, last: true });
  assert.deepEqual(store.docs.get('b').incompleteReminder, { raceId: 'abu_dhabi_2026', early: false, last: true });
  assert.equal(store.docs.get('c').incompleteReminder, undefined);
});

test('each stamp is written straight after its own send', async () => {
  const store = makeStore({ a: partial('u1'), b: partial('u2'), c: partial('u3') });
  const users = { u1: { pushToken: 'x' }, u2: { pushToken: 'x' }, u3: { pushToken: 'x' } };
  const { deps, calls } = makeDeps(store, users);
  await remindIncompleteTeams(RACE, store.snapshot(), deps);
  assert.deepEqual(calls.stamps.map((s) => s.afterSends), [1, 2, 3]);
});

test('stops at the time budget, and the next run sends only the teams it did not reach', async () => {
  const teams = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`t${i}`, partial(`u${i}`)]));
  const users = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`u${i}`, { pushToken: 'x' }]));
  const store = makeStore(teams);

  // Each send costs 10 "ms"; the budget runs out after the fourth.
  const first = makeDeps(store, users, { msPerSend: 10, deadlineMs: 40, userChunk: 3 });
  const r1 = await remindIncompleteTeams(RACE, store.snapshot(), first.deps);
  assert.equal(r1.timedOut, true);
  assert.equal(r1.pushed, 4);
  assert.equal(r1.deferred, 6);
  assert.equal(first.calls.stamps.length, 4);
  assert.ok(first.calls.userReads.every((ids) => ids.length <= 3));

  const second = makeDeps(store, users);
  const r2 = await remindIncompleteTeams(RACE, store.snapshot(), second.deps);
  assert.equal(r2.timedOut, false);
  assert.equal(r2.pushed, 6);
  const firstIds = new Set(first.calls.push.map((p) => p.userId));
  assert.ok(second.calls.push.every((p) => !firstIds.has(p.userId)), 'nobody is reminded twice');

  const third = makeDeps(store, users);
  const r3 = await remindIncompleteTeams(RACE, store.snapshot(), third.deps);
  assert.equal(r3.pushed, 0);
});

test('a failed user read sends nothing to that group and leaves it for the next run', async () => {
  const store = makeStore({ a: partial('u1'), b: partial('u2') });
  const { deps, calls } = makeDeps(store, { u1: { pushToken: 'x' }, u2: { pushToken: 'x' } }, { usersFail: true });
  const res = await remindIncompleteTeams(RACE, store.snapshot(), deps);
  assert.equal(res.deferred, 2);
  assert.equal(calls.push.length + calls.email.length, 0);
});

test('a failed stamp is counted and does not stop the run', async () => {
  const store = makeStore({ a: partial('u1'), b: partial('u2') });
  const { deps, calls } = makeDeps(store, { u1: { pushToken: 'x' }, u2: { pushToken: 'x' } }, { stampFails: ['a'], concurrency: 5 });
  const res = await remindIncompleteTeams(RACE, store.snapshot(), deps);
  assert.equal(res.stampFailed, 1);
  assert.equal(calls.push.length, 2);
  assert.ok(store.docs.get('b').incompleteReminder);
});

test('decideReminder and reminderStamp keep the original dedupe rules', () => {
  assert.equal(decideReminder(partial('u', { incompleteReminder: { raceId: 'r', early: true } }), 'r', 'early').kind, 'alreadySent');
  assert.equal(decideReminder(partial('u', { incompleteReminder: { raceId: 'r', early: true } }), 'r', 'last').kind, 'remind');
  assert.equal(decideReminder({ userId: 'u', drivers: [], scoredRaces: ['x'] }, 'r', 'early').kind, 'remind');
  assert.deepEqual(reminderStamp('r', 'early', false, true), { incompleteReminder: { raceId: 'r', early: true, last: true } });
});

test('isReadableDocId refuses ids db.doc() would throw on', () => {
  for (const bad of ['', 'a/b', '.', '..', '__x__', null, 42]) assert.equal(isReadableDocId(bad), false, String(bad));
  assert.equal(isReadableDocId('abcUID123'), true);
});
