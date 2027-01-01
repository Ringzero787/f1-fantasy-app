// The app-version floor the gate script would write can never be above the version this
// checkout ships: config/app.minVersion hard-blocks every device below it with no dismiss, so a
// floor above the current build would lock every player out until a rollback op (F-112).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const semver = (s) => s.split('.').map((n) => parseInt(n, 10));
const lte = (a, b) => { for (let i = 0; i < 3; i++) { if (a[i] !== b[i]) return a[i] < b[i]; } return true; };

test('setAppVersionGate.js: DESIRED.minVersion is a full version no newer than app.config.js ships', () => {
  const floor = read('functions/scripts/setAppVersionGate.js').match(/minVersion:\s*'(\d+\.\d+\.\d+)'/);
  assert.ok(floor, 'DESIRED.minVersion must be MAJOR.MINOR.PATCH');
  const shipping = read('app.config.js').match(/^\s*version:\s*"(\d+\.\d+\.\d+)"/m);
  assert.ok(shipping, 'app.config.js version not found');
  assert.ok(lte(semver(floor[1]), semver(shipping[1])), `floor ${floor[1]} is above the shipping version ${shipping[1]}`);
});

test('setAppVersionGate.js: the floor is not above the OLDEST store that is live', () => {
  // The shipping-version check above is necessary but not sufficient: it compares the floor to what
  // this checkout BUILDS, while the floor blocks what users have INSTALLED, store by store. A floor
  // above the oldest live store hard-blocks those users — and on Amazon they cannot even reach
  // their own store, because AppUpdateGate.openStore has no Amazon branch and opens the Play url.
  //
  // Amazon has no API, so the live set is declared by hand in KNOWN_LIVE. It is read here as
  // STRUCTURED DATA, per store. An earlier version of this test scraped the script's header prose
  // for version-shaped substrings, which could be made to pass vacuously: mention the floor near
  // the declaration and it becomes its own "oldest live store".
  const gate = require('../functions/scripts/setAppVersionGate.js');
  for (const store of gate.STORES) {
    assert.match(gate.KNOWN_LIVE[store] ?? '', /^\d+\.\d+\.\d+$/,
      `KNOWN_LIVE.${store} must be the version live in that store`);
  }
  assert.match(gate.KNOWN_LIVE.asOf ?? '', /^\d{4}-\d{2}-\d{2}$/, 'KNOWN_LIVE.asOf must be a date');
  const floor = read('functions/scripts/setAppVersionGate.js').match(/minVersion:\s*'(\d+\.\d+\.\d+)'/)[1];
  assert.ok(lte(semver(floor), gate.oldestLive()),
    `floor ${floor} is above the oldest live store (${gate.oldestLive().join('.')}) — those users `
    + 'would be blocked with no way to update, Amazon users to a store they cannot open');
});

test('setAppVersionGate.js: the script itself refuses a floor that locks a store out', () => {
  // Not only the test: the op applies by running this script, so the refusal has to live in the
  // script or a hand run with --minVersion walks straight past it.
  const gate = require('../functions/scripts/setAppVersionGate.js');
  const oldest = gate.oldestLive().join('.');
  const above = [...gate.oldestLive()];
  above[2] += 1;
  const run = (floor) => {
    const r = require('node:child_process').spawnSync(process.execPath,
      [path.join(ROOT, 'functions/scripts/setAppVersionGate.js'), `--minVersion=${floor}`],
      { encoding: 'utf8', env: { ...process.env, SA_KEY: '' } });
    return { code: r.status, err: (r.stderr || '') + (r.stdout || '') };
  };
  const bad = run(above.join('.'));
  assert.equal(bad.code, 2, 'a floor above the oldest live store must refuse');
  assert.match(bad.err, /Refusing to write minVersion/);
  // A substring check, not a RegExp built from a string: hand-escaping only the dots is the
  // incomplete-sanitization pattern CodeQL flags, and nothing here needs a pattern anyway.
  assert.ok(bad.err.includes(`oldest live store is ${oldest}`),
    `the refusal must name the oldest live store; got: ${bad.err}`);
  // And it refuses BEFORE connecting: no SA_KEY is set, so a script that got as far as initAdmin
  // would complain about the key instead.
  assert.doesNotMatch(bad.err, /SA_KEY must point at/,
    'the lockout refusal must happen before initAdmin, so it cannot be skipped by a missing key');
});

test('setAppVersionGate.js: the banner version is live in every store and not below the floor', () => {
  const gate = require('../functions/scripts/setAppVersionGate.js');
  const src = read('functions/scripts/setAppVersionGate.js');
  const latest = src.match(/latestVersion:\s*'(\d+\.\d+\.\d+)'/);
  assert.ok(latest, 'DESIRED.latestVersion must be MAJOR.MINOR.PATCH');
  const floor = src.match(/minVersion:\s*'(\d+\.\d+\.\d+)'/)[1];
  assert.ok(lte(semver(latest[1]), gate.oldestLive()), `banner ${latest[1]} is above the oldest live store`);
  assert.ok(lte(semver(floor), semver(latest[1])), `banner ${latest[1]} is below the floor ${floor}`);
  const shipping = read('app.config.js').match(/^\s*version:\s*"(\d+\.\d+\.\d+)"/m)[1];
  assert.ok(lte(semver(latest[1]), semver(shipping)), `banner ${latest[1]} is above the shipping version ${shipping}`);
});

test('setAppVersionGate.js: the script itself refuses a banner ahead of a store or below the floor', () => {
  const gate = require('../functions/scripts/setAppVersionGate.js');
  const above = [...gate.oldestLive()];
  above[2] += 1;
  const run = (...args) => {
    const r = require('node:child_process').spawnSync(process.execPath,
      [path.join(ROOT, 'functions/scripts/setAppVersionGate.js'), ...args],
      { encoding: 'utf8', env: { ...process.env, SA_KEY: '' } });
    return { code: r.status, err: (r.stderr || '') + (r.stdout || '') };
  };
  const ahead = run(`--latestVersion=${above.join('.')}`);
  assert.equal(ahead.code, 2);
  assert.match(ahead.err, /Refusing to write latestVersion .*oldest live store/);
  assert.doesNotMatch(ahead.err, /SA_KEY must point at/, 'the refusal must come before initAdmin');
  const below = run('--minVersion=2.3.2', '--latestVersion=2.3.1');
  assert.equal(below.code, 2);
  assert.match(below.err, /Refusing to write latestVersion 2\.3\.1: it is below minVersion 2\.3\.2/);
  // a valid banner gets past both refusals and stops only at the missing key
  assert.match(run().err, /SA_KEY must point at/);
});

test('setAppVersionGate.js: the floor stays at a version iPhones on iOS 15.1 to 16.3 can install', () => {
  // 2.13.0 (Expo SDK 58) needs iOS 16.4. The gate in every build before it knows nothing about the
  // system version, so a higher floor shows those phones an "Update Required" they can never satisfy
  // or dismiss. The App Store still offers them the last version that supports them. Raise this only
  // if a later SDK 55 build goes live in the App Store, or the owner decides to cut those phones off.
  const LAST_FOR_OLD_IOS = '2.11.0';
  const floor = read('functions/scripts/setAppVersionGate.js').match(/minVersion:\s*'(\d+\.\d+\.\d+)'/)[1];
  assert.ok(lte(semver(floor), semver(LAST_FOR_OLD_IOS)),
    `floor ${floor} would lock out iOS 15.1 to 16.3, which cannot go past ${LAST_FOR_OLD_IOS} (F-161)`);
});
