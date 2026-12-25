// node --test scripts/ops/pitwall-worker-deploy.test.js — the deploy's key step (F-214). Runs that
// one line of the script against dummy files; nothing else of the deploy is run.
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const script = fs.readFileSync(path.join(__dirname, 'pitwall-worker-deploy.sh'), 'utf8');
const steps = script.split('\n').filter((l) => l.includes('install -m 600 "$SA_KEY"'));

function run(t, prepare) {
  assert.equal(steps.length, 1, 'the key step is one line of the script');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-deploy-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dest = path.join(dir, 'dest');
  const placed = path.join(dest, 'sa.json');
  fs.mkdirSync(dest);
  const key = prepare(dir, placed);
  const r = spawnSync('bash', ['-euo', 'pipefail', '-c', steps[0]], { encoding: 'utf8', env: { PATH: process.env.PATH, SA_KEY: key, DEST: dest } });
  return { code: r.status, placed };
}
const mode = (f) => fs.statSync(f).mode & 0o777;

test('a key that is already in place is kept, with tight permissions', (t) => {
  const { code, placed } = run(t, (_, p) => { fs.writeFileSync(p, 'dummy', { mode: 0o644 }); return p; });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(placed, 'utf8'), 'dummy');
  assert.equal(mode(placed), 0o600);
});

test('a key from elsewhere is copied over the old one, with tight permissions', (t) => {
  const { code, placed } = run(t, (dir, p) => { fs.writeFileSync(p, 'old'); const k = path.join(dir, 'k'); fs.writeFileSync(k, 'new'); return k; });
  assert.equal(code, 0);
  assert.equal(fs.readFileSync(placed, 'utf8'), 'new');
  assert.equal(mode(placed), 0o600);
});

test('a link to the key never passes for a copy', (t) => {
  const { code, placed } = run(t, (dir, p) => { const k = path.join(dir, 'k'); fs.writeFileSync(k, 'dummy'); fs.symlinkSync(k, p); return k; });
  // install either refuses the link or replaces it with a real file, depending on its version
  assert.ok(code !== 0 || !fs.lstatSync(placed).isSymbolicLink());
});

test('a missing key stops the deploy', (t) => {
  assert.notEqual(run(t, (dir) => path.join(dir, 'none')).code, 0);
});
