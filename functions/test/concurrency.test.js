// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
// F-184: the bounded-concurrency helper used by the lock sweep and the incomplete-team reminders.
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapWithConcurrency, chunk } = require('../lib/utils/concurrency.js');

const tick = (ms) => new Promise((r) => setTimeout(r, ms));

test('returns results in input order and never exceeds the limit', async () => {
  let inFlight = 0, max = 0;
  const out = await mapWithConcurrency([5, 1, 4, 2, 3, 0, 6], 3, async (n, i) => {
    inFlight++; max = Math.max(max, inFlight);
    await tick(n);
    inFlight--;
    return n * 10 + i;
  });
  assert.deepEqual(out, [50, 11, 42, 23, 34, 5, 66]);
  assert.equal(max, 3);
});

test('handles an empty list and a silly limit', async () => {
  assert.deepEqual(await mapWithConcurrency([], 10, async () => 1), []);
  assert.deepEqual(await mapWithConcurrency([1, 2], 0, async (n) => n), [1, 2]);
});

test('a throw rejects and starts no further items', async () => {
  const started = [];
  await assert.rejects(
    mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (n) => {
      started.push(n);
      await tick(1);
      if (n === 1) throw new Error('boom');
    }),
    /boom/,
  );
  assert.ok(started.length < 6, `started ${started}`);
});

test('chunk splits into consecutive slices', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 3), []);
  assert.deepEqual(chunk([1, 2], 0), [[1], [2]]);
});
