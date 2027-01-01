const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const SCRIPT = path.join(__dirname, 'keep-awake.sh');
const run = (env, ...args) => new Promise((done) => {
  execFile('bash', [SCRIPT, ...args], { env: { ...process.env, ...env } }, (e, out) => done({ code: e ? e.code : 0, out }));
});

test('a ping is a bare preflight and leaves one line; a failure is recorded and exits 1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awake-'));
  const seen = [];
  let answer = 204;
  const server = http.createServer((req, res) => { seen.push(req); res.writeHead(answer).end(); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const env = { KEEP_AWAKE_URL: `http://127.0.0.1:${server.address().port}/x`, KEEP_AWAKE_LOG: path.join(dir, 'log') };
  try {
    assert.equal((await run(env)).code, 0);
    answer = 503;
    assert.equal((await run(env)).code, 1);
  } finally { server.close(); }
  assert.deepEqual(seen.map((r) => [r.method, r.headers.authorization]), [['OPTIONS', undefined], ['OPTIONS', undefined]]);
  const lines = fs.readFileSync(env.KEEP_AWAKE_LOG, 'utf8').trim().split('\n');
  assert.match(lines[0], /^\S+Z 204 \d+ \d+$/);
  assert.match(lines[1], /^\S+Z 503 0 0$/);
  fs.rmSync(dir, { recursive: true });
});

test('the report counts the last 24 hours only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awake-'));
  const log = path.join(dir, 'log');
  const at = (h) => new Date(Date.now() - h * 3600e3).toISOString().replace(/\.\d+Z/, 'Z');
  fs.writeFileSync(log, [`${at(30)} 204 999 9999`, `${at(3)} 204 20 60`, `${at(2)} 204 22 3400`, `${at(1)} 204 30 70`, `${at(0.5)} 503 0 0`].join('\n') + '\n');
  const { code, out } = await run({ KEEP_AWAKE_LOG: log }, '--report');
  assert.equal(code, 0);
  assert.match(out, /4 pings, 1 failed, 1 found the server asleep/);
  assert.match(out, /House to Google: typical 22 ms, slow \(1 in 20\) 30 ms, worst 30 ms/);
  assert.match(out, /Server answer: {3}typical 70 ms, slow \(1 in 20\) 3400 ms, worst 3400 ms/);
  fs.rmSync(dir, { recursive: true });
});
