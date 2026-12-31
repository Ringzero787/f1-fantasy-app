// F-217: what applyLineupSecure accepts and checks for a save that may arrive late or twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const { NO_GUARD, alreadyApplied, checkGuard, parseGuard } = require('../lib/teams/saveGuard.js');

const now = (o = {}) => ({ ms: 1000, roster: ['nor', 'mcl'], priceOf: (id) => ({ nor: 300, pia: 280 })[id] ?? null, ...o });
const reason = (g, n) => { try { checkGuard({ ...NO_GUARD, ...g }, n ?? now()); return null; } catch (e) { return e.details; } };

test('an older app sends neither and is not checked', () => {
  assert.deepEqual(parseGuard({ teamId: 't' }), NO_GUARD);
  assert.equal(reason({}), null);
  assert.equal(alreadyApplied({}, NO_GUARD), false);
  assert.equal(alreadyApplied({ lastSaveId: null }, NO_GUARD), false);
});
test('malformed fields are refused', () => {
  for (const d of [{ saveId: 7 }, { saveId: 'short' }, { saveId: 'a/b/c/d/e' }, { expect: 'x' }, { expect: { roster: 'x' } }, { expect: { roster: [1] } },
    { expect: { prices: [1] } }, { expect: { prices: { a: '3' } } }, { expect: { before: 'soon' } }, { expect: { prices: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`d${i}`, 1])) } }]) {
    assert.throws(() => parseGuard(d), (e) => e.code === 'invalid-argument', JSON.stringify(d));
  }
});
test('each expectation that no longer holds is named', () => {
  assert.equal(reason({ before: 1001, roster: ['mcl', 'nor'], prices: { nor: 300 } }), null);
  assert.deepEqual(reason({ before: 1000 }), { reason: 'deadline' });
  assert.deepEqual(reason({ roster: ['nor'] }), { reason: 'roster' });
  assert.deepEqual(reason({ prices: { nor: 310, pia: 280 } }), { reason: 'prices', prices: { nor: 300 } });
  assert.equal(reason({ prices: { gone: 5 } }), null); // no price on file: the move itself is refused, or uses the held price
});
