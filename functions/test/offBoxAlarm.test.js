// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test/*.test.js`.
//
// F-162. The worker, the hourly check and both mailers live on one box; when it goes dark they go
// quiet together. The off-box alarm is the watcher that does not live there. These drive its rules
// and one run with fake I/O: when it speaks, when it stays silent, and that a notice which reached
// nobody is never recorded as told.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  decide, quietNow, lastHeard, readState, freshContacts, runAlarm, isUid,
  WORKER_QUIET_MS, CHECK_QUIET_MS, REMIND_MS, CONTACTS_KEEP_MS, MAX_CONTACTS,
} = require('../lib/ops/deadMan.js');

const MIN = 60 * 1000;
const NOW = Date.parse('2027-03-13T05:00:00Z');
const fresh = { worker: NOW - 4 * MIN, check: NOW - 27 * MIN };

test('a beat is quiet past its limit, and when it is missing, malformed or dated in the future', () => {
  assert.deepEqual(quietNow(fresh, NOW), {});
  assert.deepEqual(quietNow({ ...fresh, worker: NOW - WORKER_QUIET_MS }, NOW), {}, 'at the limit is still heard');
  assert.deepEqual(quietNow({ ...fresh, worker: NOW - WORKER_QUIET_MS - 1 }, NOW), { worker: NOW - WORKER_QUIET_MS - 1 });
  assert.deepEqual(quietNow({ ...fresh, check: NOW - CHECK_QUIET_MS - 1 }, NOW), { check: NOW - CHECK_QUIET_MS - 1 });
  for (const junk of [undefined, null, 0, -5, NaN, '1700000000000', {}, NOW + 60 * MIN]) {
    assert.equal(lastHeard(junk, NOW), null, String(junk));
    assert.deepEqual(quietNow({ worker: junk, check: junk }, NOW), { worker: null, check: null });
  }
  assert.equal(lastHeard(NOW + 5 * MIN, NOW), NOW + 5 * MIN, 'a few minutes of clock difference is a beat');
});

test('a parked worker is not an alarm, but only while the check is heard', () => {
  const beats = { worker: NOW - 40 * 24 * 60 * MIN, check: NOW - 27 * MIN };
  assert.deepEqual(quietNow(beats, NOW, true), {});
  assert.deepEqual(Object.keys(quietNow(beats, NOW, false)), ['worker']);
  const both = { worker: beats.worker, check: NOW - CHECK_QUIET_MS - MIN };
  assert.deepEqual(Object.keys(quietNow(both, NOW, true)).sort(), ['check', 'worker'], 'a quiet check cannot vouch for a parked worker');
});

test('nothing quiet and nothing told: no notice, and the state is left alone', () => {
  const state = {};
  const d = decide(fresh, state, NOW);
  assert.equal(d.notice, null);
  assert.equal(d.next, state);
});

test('the whole box quiet: one notice that says the game is not affected and where to look', () => {
  const beats = { worker: NOW - 50 * MIN, check: NOW - 200 * MIN };
  const d = decide(beats, {}, NOW);
  assert.equal(d.notice.kind, 'quiet');
  assert.equal(d.notice.subject, 'Undercut: the build box has gone quiet');
  assert.match(d.notice.body, /Pit Wall worker last heard: 2027-03-13 04:10 UTC \(50 min ago\)\./);
  assert.match(d.notice.body, /Hourly ops check last ran: 2027-03-13 01:40 UTC \(3 h ago\)\./);
  assert.match(d.notice.body, /Locks, results and scoring run in Cloud Functions and do not need the box\./);
  assert.match(d.notice.body, /no op can be run/);
  assert.deepEqual(d.next, { quiet: { worker: beats.worker, check: beats.check }, lastSentAt: NOW });
});

test('one source quiet: the notice names it and says the box itself is up', () => {
  const w = decide({ worker: NOW - 45 * MIN, check: NOW - 55 * MIN }, {}, NOW).notice;
  assert.equal(w.subject, 'Undercut: the Pit Wall worker has gone quiet');
  // the check last ran before the worker was last heard: nothing shows the box is still up
  assert.match(w.body, /The hourly ops check has not run since then \(last 2027-03-13 04:05 UTC; it runs once an hour\), so this may be the whole box\./);
  assert.match(w.body, /First look: is the box on, and does it have a network connection\?/);
  assert.equal(/so the box is up/.test(w.body), false);
  // the check ran after the worker's last tick: the box is up, the worker is what stopped
  const up = decide({ worker: NOW - 45 * MIN, check: NOW - 10 * MIN }, {}, NOW).notice;
  assert.match(up.body, /The hourly ops check has run since then \(2027-03-13 04:50 UTC\), so the box is up and it is the worker that stopped\./);
  assert.match(up.body, /sudo systemctl restart pitwall-worker/);
  const c = decide({ ...fresh, check: null }, {}, NOW).notice;
  assert.equal(c.subject, 'Undercut: the hourly ops check has stopped running');
  assert.match(c.body, /Hourly ops check last ran: never\./);
  assert.match(c.body, /crontab -l/);
});

test('told once, then silent until the picture changes, a day passes, or it comes back', () => {
  const quiet = { ...fresh, worker: NOW - 45 * MIN };
  const told = decide(quiet, {}, NOW).next;
  const later = NOW + 15 * MIN;
  const same = decide({ worker: quiet.worker, check: later - 5 * MIN }, told, later);
  assert.equal(same.notice, null);
  assert.equal(same.next, told, 'no send, no state change');

  const worse = decide({ worker: quiet.worker, check: later - CHECK_QUIET_MS - MIN }, told, later);
  assert.equal(worse.notice.kind, 'changed');
  assert.equal(worse.notice.subject, 'Undercut: the build box has gone quiet');

  const day = NOW + REMIND_MS;
  const still = decide({ worker: quiet.worker, check: day - 5 * MIN }, told, day);
  assert.equal(still.notice.kind, 'reminder');
  assert.equal(still.notice.subject, 'Undercut: the Pit Wall worker has gone quiet (still)');
  assert.equal(decide({ worker: quiet.worker, check: day - MIN - 5 * MIN }, told, day - MIN).notice, null, 'not before the day is up');

  const back = decide({ worker: later - MIN, check: later - 5 * MIN }, told, later);
  assert.equal(back.notice.kind, 'back');
  assert.equal(back.notice.subject, 'Undercut: the build box is reporting again');
  assert.deepEqual(back.next, { quiet: {}, lastSentAt: later });
  assert.equal(decide({ worker: later, check: later }, back.next, later + 15 * MIN).notice, null, 'back is said once');
});

test('a stored state that is not what the alarm writes reads as "nothing told yet"', () => {
  assert.deepEqual(readState(undefined), { quiet: {} });
  assert.deepEqual(readState({ quiet: 'worker', lastSentAt: 'yesterday' }), { quiet: {} });
  assert.deepEqual(readState({ quiet: { worker: 5, check: 'x', other: 9 }, lastSentAt: 7, contacts: {} }), { quiet: { worker: 5, check: null }, lastSentAt: 7 });
  // a quiet source with no record of a send is reminded, not left silent for ever
  assert.equal(decide({ ...fresh, worker: null }, readState({ quiet: { worker: null } }), NOW).notice.kind, 'reminder');
});

test('who to tell: a remembered list is used for a day, and junk in it is dropped', () => {
  assert.deepEqual(freshContacts({ uids: ['abc', 'a/b', 7, 'def'], at: NOW - MIN }, NOW), { uids: ['abc', 'def'], at: NOW - MIN });
  assert.equal(freshContacts({ uids: ['abc'], at: NOW - CONTACTS_KEEP_MS - 1 }, NOW), null);
  assert.equal(freshContacts({ uids: ['abc'], at: NOW + 60 * MIN }, NOW), null);
  assert.equal(freshContacts({ uids: [], at: NOW }, NOW), null);
  assert.equal(freshContacts({ uids: 'abc', at: NOW }, NOW), null);
  assert.equal(freshContacts(undefined, NOW), null);
  assert.equal(freshContacts({ uids: Array.from({ length: 9 }, (_, i) => `u${i}`), at: NOW }, NOW).uids.length, MAX_CONTACTS);
  assert.equal(isUid('../users'), false);
  assert.equal(isUid(''), false);
});

// ---- one run, with fake I/O ----
function makeRun({ worker, check, offbox, admins = ['admin1'], adminsFail = false, channels = 2, sendFails = false, now = NOW }) {
  const calls = { writes: [], sends: [], lookups: 0, errors: [], logs: [] };
  const deps = {
    now: () => now,
    read: async () => ({ worker, check, offbox }),
    findAdmins: async () => { calls.lookups++; if (adminsFail) throw new Error('auth unavailable'); return admins; },
    send: async (uid, notice) => { calls.sends.push({ uid, kind: notice.kind }); if (sendFails) throw new Error('smtp down'); return channels; },
    write: async (data) => { calls.writes.push(data); },
    log: { log: (m) => calls.logs.push(m), error: (m) => calls.errors.push(m) },
  };
  return { deps, calls };
}
const okDocs = { worker: { lastTickAt: NOW - 3 * MIN }, check: { lastRunAt: NOW - 20 * MIN, exit: 0, workerUnit: 'enabled' } };

test('a healthy run tells nobody; the first one looks up who it would tell and remembers them', async () => {
  const first = makeRun({ ...okDocs, offbox: undefined, admins: ['admin1', 'not/a/uid'] });
  assert.deepEqual(await runAlarm(first.deps), { quiet: [], notice: null, delivered: 0, contacts: 0 });
  assert.deepEqual(first.calls.writes, [{ contacts: { uids: ['admin1'], at: NOW }, lastRunAt: NOW }]);
  assert.equal(first.calls.sends.length, 0);

  const next = makeRun({ ...okDocs, offbox: { contacts: { uids: ['admin1'], at: NOW - 60 * MIN } } });
  await runAlarm(next.deps);
  assert.equal(next.calls.lookups, 0, 'a fresh list is not looked up again');
  assert.deepEqual(next.calls.writes, [{ lastRunAt: NOW }], 'the alarm leaves its own heartbeat');
});

test('a healthy run with no admin account says so in the log: an alarm would reach nobody', async () => {
  const r = makeRun({ ...okDocs, offbox: undefined, admins: [] });
  await runAlarm(r.deps);
  assert.deepEqual(r.calls.writes, [{ lastRunAt: NOW }], 'it ran, and says so; it remembers nobody');
  assert.match(r.calls.errors[0], /no account holds the admin claim/);
});

test('the box goes quiet: every admin is told and the state records it', async () => {
  const r = makeRun({
    worker: { lastTickAt: NOW - 50 * MIN }, check: { lastRunAt: NOW - 200 * MIN, workerUnit: 'enabled' },
    offbox: { contacts: { uids: ['admin1', 'admin2'], at: NOW - 60 * MIN } },
  });
  const res = await runAlarm(r.deps);
  assert.deepEqual(res, { quiet: ['worker', 'check'], notice: 'quiet', delivered: 4, contacts: 2 });
  assert.deepEqual(r.calls.sends, [{ uid: 'admin1', kind: 'quiet' }, { uid: 'admin2', kind: 'quiet' }]);
  assert.equal(r.calls.writes.length, 1);
  assert.deepEqual(r.calls.writes[0].quiet, { worker: NOW - 50 * MIN, check: NOW - 200 * MIN });
  assert.equal(r.calls.writes[0].lastSentAt, NOW);
  assert.equal(r.calls.writes[0].lastNotice, 'quiet');
  assert.equal(JSON.stringify(r.calls.logs).includes('admin1'), false, 'no uid in the log');
});

test('a notice that reached nobody is not recorded as told, so the next run sends it again', async () => {
  const docs = { worker: { lastTickAt: NOW - 50 * MIN }, check: okDocs.check, offbox: { contacts: { uids: ['admin1'], at: NOW - MIN } } };
  for (const failing of [{ sendFails: true }, { channels: 0 }]) {
    const r = makeRun({ ...docs, ...failing });
    const res = await runAlarm(r.deps);
    assert.equal(res.delivered, 0);
    assert.equal(res.notice, 'quiet');
    assert.deepEqual(r.calls.writes, [{ lastRunAt: NOW }], 'only its own heartbeat: nothing is recorded as told');
    assert.match(r.calls.errors.at(-1), /reached nobody; it will be tried again on the next run/);
  }
});

test('with something to say and no fresh list, an old list is used when the lookup fails', async () => {
  const old = { contacts: { uids: ['admin1'], at: NOW - 3 * CONTACTS_KEEP_MS } };
  const r = makeRun({ worker: { lastTickAt: NOW - 50 * MIN }, check: okDocs.check, offbox: old, adminsFail: true });
  const res = await runAlarm(r.deps);
  assert.equal(res.delivered, 2);
  assert.deepEqual(r.calls.sends, [{ uid: 'admin1', kind: 'quiet' }]);
  assert.equal('contacts' in r.calls.writes[0], false, 'the old list keeps its old date, so the lookup is tried again');

  const none = makeRun({ worker: { lastTickAt: NOW - 50 * MIN }, check: okDocs.check, offbox: undefined, adminsFail: true });
  assert.deepEqual(await runAlarm(none.deps), { quiet: ['worker'], notice: 'quiet', delivered: 0, contacts: 0 });
  assert.match(none.calls.errors.at(-1), /there is nobody to tell/);
  assert.deepEqual(none.calls.writes, [{ lastRunAt: NOW }]);
});

test('a worker the check reports as parked is not reported; it is once the check goes quiet too', async () => {
  const parked = { worker: { lastTickAt: NOW - 30 * 24 * 60 * MIN }, offbox: { contacts: { uids: ['admin1'], at: NOW - MIN } } };
  const quietly = makeRun({ ...parked, check: { lastRunAt: NOW - 20 * MIN, workerUnit: 'disabled' } });
  assert.equal((await runAlarm(quietly.deps)).notice, null);
  const dark = makeRun({ ...parked, check: { lastRunAt: NOW - 300 * MIN, workerUnit: 'disabled' } });
  assert.deepEqual((await runAlarm(dark.deps)).quiet, ['worker', 'check']);
});

test('coming back is said once, and clears what was recorded as quiet', async () => {
  const r = makeRun({ ...okDocs, offbox: { quiet: { worker: NOW - 90 * MIN }, lastSentAt: NOW - 60 * MIN, contacts: { uids: ['admin1'], at: NOW - MIN } } });
  assert.equal((await runAlarm(r.deps)).notice, 'back');
  assert.deepEqual(r.calls.writes[0].quiet, {});
});

test('the function is exported, runs off the box every 15 minutes, and replaces `quiet` whole', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ops', 'offBoxAlarm.ts'), 'utf8');
  assert.match(src, /schedule: 'every 15 minutes'/);
  assert.match(src, /mergeFields: Object\.keys\(data\)/, 'a plain merge would keep a source that came back');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'index.ts'), 'utf8'), /export \{ opsOffBoxAlarm \} from '\.\/ops\/offBoxAlarm';/);
  // no address, uid or token is written into the source or passed to a log call
  assert.equal(/console\.(log|error|warn)\([^)]*\b(uid|token|to)\b[^)]*\)/.test(src.replace(/\$\{e\.message\}/g, '')), false);
});

test('a source that came back leaves the stored `quiet`, run to run, through the stored state', async () => {
  // run 1: both quiet. The fake store applies each write as mergeFields does: named fields whole.
  let offbox = { contacts: { uids: ['admin1'], at: NOW - MIN } };
  const step = async (docs, now) => {
    const r = makeRun({ ...docs, offbox, now });
    const res = await runAlarm(r.deps);
    for (const w of r.calls.writes) offbox = { ...offbox, ...w };
    return res;
  };
  const old = NOW - 50 * MIN;
  assert.equal((await step({ worker: { lastTickAt: old }, check: { lastRunAt: NOW - 200 * MIN } }, NOW)).notice, 'quiet');
  assert.deepEqual(Object.keys(offbox.quiet).sort(), ['check', 'worker']);
  // run 2: the check is back, the worker is not
  const t2 = NOW + 15 * MIN;
  assert.equal((await step({ worker: { lastTickAt: old }, check: { lastRunAt: t2 - MIN, workerUnit: 'enabled' } }, t2)).notice, 'changed');
  assert.deepEqual(offbox.quiet, { worker: old });
  // run 3: nothing new, nothing sent
  const t3 = t2 + 15 * MIN;
  assert.equal((await step({ worker: { lastTickAt: old }, check: { lastRunAt: t2 - MIN, workerUnit: 'enabled' } }, t3)).notice, null);
  assert.equal(offbox.lastSentAt, t2);
  assert.equal(offbox.lastRunAt, t3);
  // run 4: the next check finds the worker parked on purpose: that reads as back, once
  const t4 = t3 + 15 * MIN;
  assert.equal((await step({ worker: { lastTickAt: old }, check: { lastRunAt: t4 - MIN, workerUnit: 'disabled' } }, t4)).notice, 'back');
  assert.deepEqual(offbox.quiet, {});
});

test('a state write that fails after a send is logged, not thrown: the notice repeats rather than vanishes', async () => {
  const r = makeRun({ worker: { lastTickAt: NOW - 50 * MIN }, check: okDocs.check, offbox: { contacts: { uids: ['admin1'], at: NOW - MIN } } });
  r.deps.write = async () => { throw new Error('unavailable'); };
  const res = await runAlarm(r.deps);
  assert.equal(res.delivered, 2);
  assert.match(r.calls.errors.at(-1), /could not save state: unavailable/);
});
