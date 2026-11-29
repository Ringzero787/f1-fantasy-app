// node --test scripts/ops/*.test.js — F-178: an ops alert also reaches the owner's phone as an
// Undercut app notification, through the app's own Expo push token. Email and phone are
// independent; the alert counts as sent when either gets through.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { sendPush, pushMessage, pushBody, isExpoToken, readPushToken, loadCredential, EXPO_PUSH_URL } = require('./alert-push');

const TOKEN = 'ExponentPushToken[abcDEF123]';
const SEND = {
  kind: 'new',
  subject: 'Undercut ops check FAILED: scoring',
  body: 'The Undercut ops check failed at 2026-11-29T19:33:04.000Z (seen on 2 runs in a row).\n\n- **scoring** qatar_2026 results are held\n',
};
const ok = async () => ({ ok: true, status: 200, json: async () => ({ data: { status: 'ok', id: 't1' } }) });

test('tokens: only Expo push tokens are accepted', () => {
  assert.ok(isExpoToken(TOKEN));
  assert.ok(isExpoToken('ExpoPushToken[x-y_z]'));
  for (const bad of [undefined, null, '', 'abc', 'ExponentPushToken[]', 'ExponentPushToken[a b]', 'fcm:token', 'ExponentPushToken[a]x']) assert.ok(!isExpoToken(bad), String(bad));
});

test('the message: alert subject as title, markdown-free capped body, high priority on the app channel', () => {
  const m = pushMessage(TOKEN, SEND);
  assert.equal(m.to, TOKEN);
  assert.equal(m.title, SEND.subject);
  assert.equal(m.priority, 'high');
  assert.equal(m.channelId, 'default');
  assert.equal(m.sound, 'default');
  assert.deepEqual(m.data, { type: 'ops_alert', kind: 'new' });
  assert.doesNotMatch(m.body, /\*\*|\n/);
  assert.match(m.body, /• scoring qatar_2026 results are held$/);
  assert.equal(pushBody('x'.repeat(1000)).length, 240);
  assert.ok(pushMessage(TOKEN, { subject: 'y'.repeat(500), body: '' }).title.length <= 100);
});

test('sendPush: reads the token for the uid, posts to Expo, and needs an ok ticket', async () => {
  const calls = [];
  const reads = [];
  await sendPush(SEND, { uid: 'Abc123', saKey: '/k.json' }, async (url, init) => { calls.push([url, JSON.parse(init.body)]); return ok(); }, async (uid, key) => { reads.push([uid, key]); return TOKEN; });
  assert.deepEqual(reads, [['Abc123', '/k.json']]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], EXPO_PUSH_URL);
  assert.equal(calls[0][1].to, TOKEN);

  const token = async () => TOKEN;
  await assert.rejects(sendPush(SEND, { uid: 'u1' }, async () => ({ ok: false, status: 500 }), token), /Expo push answered 500/);
  await assert.rejects(sendPush(SEND, { uid: 'u1' }, async () => ({ ok: true, json: async () => ({ data: { status: 'error', details: { error: 'DeviceNotRegistered' } } }) }), token), /DeviceNotRegistered/);
  await assert.rejects(sendPush(SEND, { uid: 'u1' }, async () => ({ ok: true, json: async () => { throw new Error('not json'); } }), token), /no ok ticket/);
  await assert.rejects(sendPush(SEND, { uid: 'u1' }, ok, async () => undefined), /no push token/);
  await assert.rejects(sendPush(SEND, { uid: 'u1' }, ok, async () => 'not-a-token'), /not an Expo token/);
  // a uid that is not a plain Firestore id never reaches the read (no path traversal into another doc)
  for (const uid of [undefined, '', '../pw_status/worker', 'a/b', 'x'.repeat(200)]) {
    await assert.rejects(sendPush(SEND, { uid }, ok, async () => { throw new Error('must not read'); }), /not a valid user id/);
  }
});

test('the token is never in an error message', async () => {
  try {
    await sendPush(SEND, { uid: 'u1' }, async () => ({ ok: true, json: async () => ({ data: { status: 'error', message: `bad ${TOKEN}` } }) }), async () => TOKEN);
    assert.fail('should reject');
  } catch (e) {
    assert.doesNotMatch(e.message, /abcDEF123/);
  }
});

// The sender with both channels: a FAIL seen twice is sent; email and phone succeed or fail apart.
const FAIL = '# Pit Wall check · 2026-11-29T19:33:04.000Z · FAIL\n\n- ✗ **scoring** qatar_2026 results are held\n';

async function senderRun(envText, fetchImpl, readToken, extraEnv = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alert-push-'));
  const rep = path.join(dir, 'r.md');
  fs.writeFileSync(rep, FAIL);
  const env = path.join(dir, 'alert.env');
  fs.writeFileSync(env, envText, { mode: 0o600 });
  const saved = Object.fromEntries(['PW_ALERT_STATE', 'PW_ALERT_ENV', 'PW_ALERT_SYSLOG', 'SA_KEY'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { PW_ALERT_STATE: path.join(dir, 'state.json'), PW_ALERT_ENV: env, PW_ALERT_SYSLOG: '0' }, extraEnv);
  delete require.cache[require.resolve('./pitwall-alert.js')];
  const { main } = require('./pitwall-alert.js');
  const quiet = console.log, loud = console.error;
  const errors = [];
  console.log = () => {}; console.error = (m) => errors.push(String(m));
  try {
    assert.equal(await main([rep], async () => { throw new Error('first run must not send'); }), 0);   // candidate only
    const code = await main([rep], fetchImpl, readToken);
    const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    return { code, state, errors };
  } finally {
    console.log = quiet; console.error = loud;
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

const router = (resend, expo) => async (url, init) => (url === EXPO_PUSH_URL ? expo(url, init) : resend(url, init));
const resendOk = async () => ({ ok: true, status: 200 });
const refused = async () => ({ ok: false, status: 403 });

test('sender: email and phone both sent; the state is stored once', async () => {
  const urls = [];
  const r = await senderRun('RESEND_API_KEY=k\nALERT_TO=a@example.com\nALERT_PUSH_UID=Abc123\nSA_KEY=/k.json\n',
    router(async (u) => { urls.push(u); return resendOk(); }, async (u) => { urls.push(u); return ok(); }), async () => TOKEN);
  assert.equal(r.code, 0);
  assert.deepEqual(urls, ['https://api.resend.com/emails', EXPO_PUSH_URL]);
  assert.ok(r.state.fingerprint);
});

test('sender: phone only (no Resend settings) is enough to send', async () => {
  const r = await senderRun('ALERT_PUSH_UID=Abc123\n', router(async () => { throw new Error('no email configured'); }, ok), async () => TOKEN);
  assert.equal(r.code, 0);
  assert.ok(r.state.fingerprint);
});

test('sender: one channel failing still sends the other, and the failure is reported', async () => {
  const phoneDown = await senderRun('RESEND_API_KEY=k\nALERT_TO=a@example.com\nALERT_PUSH_UID=Abc123\n', router(resendOk, ok), async () => undefined);
  assert.equal(phoneDown.code, 0);
  assert.ok(phoneDown.state.fingerprint);
  assert.ok(phoneDown.errors.some((e) => /phone send FAILED: .*no push token/.test(e)));
  const emailDown = await senderRun('RESEND_API_KEY=k\nALERT_TO=a@example.com\nALERT_PUSH_UID=Abc123\n', router(refused, ok), async () => TOKEN);
  assert.equal(emailDown.code, 0);
  assert.ok(emailDown.errors.some((e) => /email send FAILED: Resend answered 403/.test(e)));
});

test('sender: every channel failing exits 6 and keeps the state unsent, so the next run retries', async () => {
  const r = await senderRun('RESEND_API_KEY=k\nALERT_TO=a@example.com\nALERT_PUSH_UID=Abc123\n', router(refused, ok), async () => undefined);
  assert.equal(r.code, 6);
  assert.equal(r.state.fingerprint, undefined);
  assert.ok(r.state.candidate);
});

test('sender: SA_KEY from the environment wins over the env file', async () => {
  const keys = [];
  const read = async (uid, key) => { keys.push(key); return TOKEN; };
  await senderRun('ALERT_PUSH_UID=Abc123\nSA_KEY=/from-file.json\n', router(resendOk, ok), read, { SA_KEY: '/from-env.json' });
  await senderRun('ALERT_PUSH_UID=Abc123\nSA_KEY=/from-file.json\n', router(resendOk, ok), read, { SA_KEY: '' });
  assert.deepEqual(keys, ['/from-env.json', '/from-file.json']);
});

// readPushToken itself, with a key file on disk and a stand-in firebase-admin
function keyFile(obj) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alert-key-')), 'k.json');
  fs.writeFileSync(f, JSON.stringify(obj), { mode: 0o600 });
  return f;
}
const GOOD_KEY = { type: 'service_account', project_id: 'f1-app-18077' };
function fakeAdmin(get) {
  const reads = [];
  const app = { name: 'alert-push', firestore: () => ({ doc: (p) => { reads.push(p); return { get }; } }) };
  return { reads, sdk: { apps: [], initializeApp: () => app, credential: { cert: (c) => c } } };
}

test('readPushToken: the key is read as JSON data and must be this project\'s service account', () => {
  assert.throws(() => loadCredential(undefined), /SA_KEY is not set/);
  assert.throws(() => loadCredential('/nonexistent/k.json'), /not a readable JSON key file/);
  // a .js "key" is never executed
  const js = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'alert-key-')), 'k.js');
  fs.writeFileSync(js, 'global.__ran = true; module.exports = { type: "service_account", project_id: "f1-app-18077" };');
  assert.throws(() => loadCredential(js), /not a readable JSON key file/);
  assert.equal(global.__ran, undefined);
  assert.throws(() => loadCredential(keyFile({ project_id: 'f1-app-18077' })), /not a service-account key/);
  assert.throws(() => loadCredential(keyFile({ type: 'service_account', project_id: 'other' })), /project other/);
  assert.deepEqual(loadCredential(keyFile(GOOD_KEY)), GOOD_KEY);
});

test('readPushToken: reads users/{uid}.pushToken; a missing doc is no token; errors and hangs never name the uid', async () => {
  const key = keyFile(GOOD_KEY);
  const hit = fakeAdmin(async () => ({ exists: true, get: (f) => (f === 'pushToken' ? TOKEN : undefined) }));
  assert.equal(await readPushToken('Abc123', key, hit.sdk), TOKEN);
  assert.deepEqual(hit.reads, ['users/Abc123']);
  assert.equal(await readPushToken('Abc123', key, fakeAdmin(async () => ({ exists: false })).sdk), undefined);
  const err = Object.assign(new Error('NOT_FOUND: users/Abc123 is gone'), { code: 5 });
  await assert.rejects(readPushToken('Abc123', key, fakeAdmin(async () => { throw err; }).sdk), (e) => /push token read failed \(5\)/.test(e.message) && !/Abc123/.test(e.message));
  await assert.rejects(readPushToken('Abc123', key, fakeAdmin(() => new Promise(() => {})).sdk, 20), /timed out/);
});
