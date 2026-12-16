// node --test scripts/ops/*.test.js — F-162: the hourly check's own heartbeat for the off-box alarm.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { beatDoc, workerUnitState } = require('./check-beat');

test('the beat holds a time, the check\'s exit code and a systemd word, and nothing else', () => {
  assert.deepEqual(beatDoc('1', 'enabled', 1234), { lastRunAt: 1234, exit: 1, workerUnit: 'enabled' });
  assert.deepEqual(beatDoc(0, 'disabled', 5), { lastRunAt: 5, exit: 0, workerUnit: 'disabled' });
  for (const junk of [undefined, 'x', '-1', '1.5', '999']) assert.equal(beatDoc(junk, 'enabled', 1).exit, null, String(junk));
  for (const junk of [null, '', 'Failed to connect to bus', 'disabled; rm -rf']) assert.equal(beatDoc(0, junk, 1).workerUnit, null, String(junk));
});

test('the unit state is read as the check reads it, and a unit name can never be a flag', () => {
  const seen = [];
  const spawn = (cmd, args) => { seen.push([cmd, ...args]); return { stdout: 'disabled\n' }; };
  assert.equal(workerUnitState({}, spawn), 'disabled');
  assert.equal(workerUnitState({ PW_WORKER_UNIT: 'pitwall-worker@2' }, spawn), 'disabled');
  assert.deepEqual(seen, [['systemctl', 'is-enabled', 'pitwall-worker'], ['systemctl', 'is-enabled', 'pitwall-worker@2']]);
  assert.equal(workerUnitState({ PW_WORKER_UNIT: '--now' }, spawn), null);
  assert.equal(seen.length, 2);
  assert.equal(workerUnitState({}, () => ({ stdout: null, error: new Error('ENOENT') })), null);
});

// The shell wrapper: the beat runs from the exit trap on every path that has a key, with the
// check's own exit code, and never changes that code.
function runCheck({ checkExit, report = '# report\n', beatExit = 0, env = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beat-'));
  const ops = path.join(dir, 'scripts', 'ops');
  fs.mkdirSync(ops, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'pitwall-check.sh'), path.join(ops, 'pitwall-check.sh'));
  fs.writeFileSync(path.join(ops, 'check.js'), `process.stdout.write(${JSON.stringify(report)}); process.exit(${checkExit});`);
  fs.writeFileSync(path.join(ops, 'pitwall-alert.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'alerts'))}, process.argv.slice(2).join(' ') + '\\n');`);
  fs.writeFileSync(path.join(ops, 'check-beat.js'), `require('fs').appendFileSync(${JSON.stringify(path.join(dir, 'beats'))}, process.argv[2] + '\\n'); process.exit(${beatExit});`);
  const out = path.join(dir, 'out');
  const r = spawnSync('bash', [path.join(ops, 'pitwall-check.sh')], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: dir, SA_KEY: '/nonexistent/key.json', PW_CHECK_JS: path.join(ops, 'check.js'), PW_CHECK_DIR: out, PW_CHECK_QUIET: '1', PW_CHECK_TRIAGE: '0', AIDLC_ENV: path.join(dir, 'no-env'), ...env },
  });
  const beats = fs.existsSync(path.join(dir, 'beats')) ? fs.readFileSync(path.join(dir, 'beats'), 'utf8').trim().split('\n') : [];
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: r.status, beats, stdout: r.stdout };
}

test('pitwall-check.sh beats once per run with the check\'s exit code: OK, WARN, FAIL and a collection error', () => {
  for (const code of [0, 2, 1]) {
    const r = runCheck({ checkExit: code });
    assert.equal(r.status, code);
    assert.deepEqual(r.beats, [String(code)]);
  }
  const broken = runCheck({ checkExit: 3, report: '' });
  assert.equal(broken.status, 3);
  assert.deepEqual(broken.beats, ['3']);
});

test('a failing beat is logged and never changes the check\'s exit code', () => {
  const r = runCheck({ checkExit: 0, beatExit: 1 });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /check-beat exit 1 \(the off-box alarm will read this run as missed\)/);
});

test('no beat without a key, and none when PW_CHECK_BEAT=0', () => {
  const noKey = runCheck({ checkExit: 0, env: { SA_KEY: '' } });
  assert.equal(noKey.status, 4);
  assert.deepEqual(noKey.beats, []);
  const off = runCheck({ checkExit: 0, env: { PW_CHECK_BEAT: '0' } });
  assert.equal(off.status, 0);
  assert.deepEqual(off.beats, []);
});
