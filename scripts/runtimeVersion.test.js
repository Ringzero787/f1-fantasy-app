// An over-the-air bundle loads into every binary with the same runtime version, which follows the app
// version. So a new Expo SDK (new native code) needs an app version no older-SDK binary ever carried,
// test builds included (F-161).
const test = require('node:test');
const assert = require('node:assert/strict');
const { expo } = require('../app.config.js');
const pkg = require('../package.json');

// Every SDK with the last app version built on it, oldest first; the SDK in use comes last, without one.
// When you change SDK: fill in `last` for the old one, add the new one, and move the app version past it.
const SDKS = [
  { sdk: 55, last: '2.12.0' }, // Play internal and TestFlight builds; the stores stopped at 2.11.0
  { sdk: 58 },
];

const newer = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

test('the runtime version follows the app version', () => {
  assert.deepEqual(expo.runtimeVersion, { policy: 'appVersion' });
});

test('a new Expo SDK comes with an app version no older-SDK build used', () => {
  const sdk = Number(pkg.dependencies.expo.match(/\d+/)[0]);
  assert.equal(sdk, SDKS[SDKS.length - 1].sdk, `package.json is on Expo SDK ${sdk}: update SDKS in this test and the app version`);
  for (const old of SDKS.slice(0, -1)) {
    assert.ok(old.last, `SDK ${old.sdk} needs the last app version built on it`);
    assert.ok(newer(expo.version, old.last), `app version ${expo.version} was already built on SDK ${old.sdk}`);
  }
});
