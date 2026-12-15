// Runs against the compiled output: `npm --prefix functions run build && node --test functions/test`.
//
// F-196: the season wipe's plan. Who is deleted and who is never deleted, what every driver and
// constructor opens at, what the season switch writes, and when the run refuses.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/season/wipe.js');
const P = require('../lib/pricing/expectedPrices.js');
const F = require('./fixtures/pricing2026Tail.json');
const { splitArgs } = require('../scripts/seasonWipe.js');

const DAY = 864e5, NOW = Date.parse('2026-12-20T00:00:00Z');
const acct = (uid, over = {}) => ({ uid, providers: 1, hasClaims: false, createdMs: NOW - 200 * DAY, lastSignInMs: NOW - 100 * DAY, ...over });
const mark = (reason) => ({ testAccount: { reason, markedAt: 'T', by: 'op' } });
const plan = (over = {}) => W.planAccounts({ auth: [], profiles: {}, protectedUids: [], now: NOW, minEmptyAgeDays: 30, ...over });

test('accounts: a real player is kept; a store-test account goes with its sign-in', () => {
  const p = plan({ auth: [acct('real'), acct('farm'), acct('lab'), acct('rev')], profiles: { real: { testAccount: undefined }, farm: mark('tester-farm'), lab: mark('test-lab'), rev: mark('store-reviewer') } });
  assert.deepEqual(p.testers, ['farm', 'lab', 'rev']);
  assert.deepEqual(p.empty, []);
  assert.equal(p.kept.real, 1);
});

test('accounts: a sign-in with no Undercut profile is deleted only when nothing knows it', () => {
  const p = plan({
    auth: [acct('trackLimits'), acct('buyer'), acct('admin', { hasClaims: true }), acct('fresh', { createdMs: NOW - 3 * DAY, lastSignInMs: NOW - 3 * DAY }), acct('back', { lastSignInMs: NOW - 2 * DAY }), acct('anon', { providers: 0 }), acct('stale')],
    protectedUids: ['trackLimits', 'buyer'],
  });
  assert.deepEqual(p.empty, ['anon', 'stale']);
  assert.equal(p.kept.protectedNoProfile, 3);
  // created or signed in within 30 days: someone may be half way through signing up
  assert.equal(p.kept.recentNoProfile, 2);
});

test('accounts: a test account something else knows, or with an unknown mark, is kept whole and reported', () => {
  const p = plan({
    auth: [acct('tlTester'), acct('claimTester', { hasClaims: true }), acct('owner'), acct('legacy'), acct('demo')],
    profiles: { tlTester: mark('tester-farm'), claimTester: mark('tester-farm'), owner: mark('owner'), legacy: { testAccount: true }, demo: mark('demo') },
    protectedUids: ['tlTester'],
  });
  assert.deepEqual(p.testers, []);
  assert.deepEqual(p.testersKept.map((k) => k.uid).sort(), ['claimTester', 'demo', 'legacy', 'owner', 'tlTester']);
  assert.match(p.testersKept.find((k) => k.uid === 'owner').why, /"owner"/);
});

test('accounts: a test profile whose sign-in is already gone is still cleaned up; a real one is not', () => {
  const p = plan({ profiles: { ghost: mark('tester-farm'), realGhost: { testAccount: null }, tlGhost: mark('tester-farm') }, protectedUids: ['tlGhost'] });
  assert.deepEqual(p.testerProfilesWithoutAuth, ['ghost']);
});

test('nothing Track Limits, a purchase or an account owns is ever listed for deletion', () => {
  for (const c of ['tl_users', 'tl_garages', 'ben_lines', 'purchases', 'pw_grants', 'users', 'races', 'raceCorrections', 'drivers', 'constructors', 'seasons', 'config']) assert.ok(W.NEVER_DELETED.test(c), c);
  for (const c of [...W.RECURSIVE_COLLECTIONS, ...W.FLAT_COLLECTIONS]) assert.ok(!W.NEVER_DELETED.test(c), c);
  assert.ok(!W.FLAT_COLLECTIONS.some((c) => c.startsWith('tl_')));
});

const board = () => P.priceBoard({ season: '2027', round: 1, history: F.races, drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: null });
const entities = () => [
  ...F.drivers.map((d) => ({ coll: 'drivers', id: d.id, data: { constructorId: d.constructorId, isActive: true, price: 500, fantasyPoints: 321 } })),
  { coll: 'drivers', id: 'ocon', data: { constructorId: 'haas', isActive: false, price: 256, fantasyPoints: 40 } },
  ...F.constructors.map((c) => ({ coll: 'constructors', id: c, data: { isActive: true, price: 700, fantasyPoints: 999 } })),
];

test('prices: every active driver and constructor opens at its board price; an inactive one keeps his', () => {
  const { rows, ops } = W.planPrices(entities(), board(), '2027');
  assert.equal(ops.length, 34);
  const op = (id) => ops.find((o) => o.path.endsWith(`/${id}`)).data;
  assert.deepEqual(op('verstappen'), { price: 310, previousPrice: 310, tier: 'A', seasonPoints: 321, fantasyPoints: 0, pricedFor: '2027' });
  assert.equal(op('ferrari').price, 243);
  assert.deepEqual(op('ocon'), { price: 256, previousPrice: 256, tier: 'A', seasonPoints: 40, fantasyPoints: 0, pricedFor: '2027' });
  assert.match(rows.find((r) => r.id === 'ocon').basis, /inactive/);
  for (const o of ops) assert.equal(o.kind, 'update');
});

test('prices: a re-run leaves a stamped entity alone, so last season\'s points are not zeroed twice', () => {
  const es = entities().map((e) => (e.id === 'verstappen' ? { ...e, data: { ...e.data, price: 310, fantasyPoints: 0, seasonPoints: 321, pricedFor: '2027' } } : e));
  const { rows, ops } = W.planPrices(es, board(), '2027');
  assert.equal(ops.length, 33);
  assert.ok(!ops.some((o) => o.path === 'drivers/verstappen'));
  assert.equal(rows.find((r) => r.id === 'verstappen').to, 310);
});

const CAL = [{ id: 'bahrain_2027', round: 1, seasonId: '2027', schedule: { fp1: '2027-03-12T11:30:00.000Z', race: '2027-03-14T15:00:00.000Z' } }, { id: 'abu_dhabi_2027', round: 24, seasonId: '2027', schedule: { race: '2027-12-12T13:00:00.000Z' } }];

test('the switch: the season goes on the price model with its base, the ace line is written, the season moves last', () => {
  const b = board();
  const s = W.planSwitch({ from: '2026', to: '2027', calendar: CAL, existingRaces: ['abu_dhabi_2027'], board: b, baseTotal: null });
  assert.deepEqual(s.newRaces, ['bahrain_2027']);
  assert.equal(s.calendarOps[0].kind, 'create');
  const to = s.switchOps.find((o) => o.path === 'seasons/2027').data;
  assert.equal(to.priceModel, 'expected');
  assert.deepEqual(to.priceBase, { driverTotal: b.baseTotal, round: 1 });
  assert.equal(to.totalRaces, 2);
  assert.equal(to.startDate, '2027-03-12T11:30:00.000Z');
  assert.ok(to.newcomerPrice > 50 && to.newcomerPrice < 200);
  assert.equal(s.switchOps.find((o) => o.path === 'config/gameRules').data.aceMaxPrice, 149);
  assert.deepEqual(s.switchOps[s.switchOps.length - 1], { kind: 'merge', path: 'config/app', data: { currentSeason: '2027' } });
  assert.ok('wipedAt' in s.switchOps.find((o) => o.path === 'seasons/2026').data);
  // a re-run after the base was written keeps that base
  assert.equal(W.planSwitch({ from: '2026', to: '2027', calendar: CAL, existingRaces: [], board: b, baseTotal: 2999 }).switchOps[0].data.priceBase.driverTotal, 2999);
});

const pre = (over = {}) => ({
  from: '2026', to: '2027', now: NOW, settleHours: 24, fromSeason: {}, currentSeason: '2026',
  fromRaces: [{ id: 'abu_dhabi_2026', status: 'completed', raceTimeMs: NOW - 10 * DAY }, { id: 'saudi_2026', status: 'cancelled', raceTimeMs: NaN }],
  pendingResultIds: ['australia_2025'], calendarSize: 24, liveRaces: [], unpriced: [], boardDrivers: 22, activeDrivers: 22, ...over,
});

test('preconditions: go when the season is finished and settled, and each reason to wait is named', () => {
  assert.deepEqual(W.wipeBlockers(pre()), []);
  const one = (over, re) => { const b = W.wipeBlockers(pre(over)); assert.equal(b.length, 1, JSON.stringify(b)); assert.match(b[0], re); };
  one({ fromSeason: { wipedAt: 'T' } }, /already closed/);
  one({ fromSeason: { rolledOverAt: 'T' } }, /already closed/);
  one({ currentSeason: '2025' }, /currentSeason/);
  one({ fromRaces: [...pre().fromRaces, { id: 'qatar_2026', status: 'upcoming', raceTimeMs: NOW }] }, /not completed: qatar_2026/);
  one({ fromRaces: [{ id: 'abu_dhabi_2026', status: 'completed', raceTimeMs: NOW - 3600e3 }] }, /wait 24 h/);
  one({ pendingResultIds: ['abu_dhabi_2026'] }, /held for review/);
  one({ calendarSize: 0 }, /no 2027 races/);
  one({ liveRaces: ['bahrain_2027'] }, /in progress/);
  one({ unpriced: ['rookie'], boardDrivers: 21 }, /cannot price rookie/);
  one({ boardDrivers: 21 }, /no seat/);
  assert.equal(W.wipeBlockers(pre({ boardDrivers: 0, activeDrivers: 0 })).length, 1);
  assert.equal(W.wipeBlockers(pre({ fromRaces: [] })).length, 2);
  // the season already switched but not closed: a re-run after a late failure may finish
  assert.deepEqual(W.wipeBlockers(pre({ currentSeason: '2027' })), []);
});

test('the backup list names every subcollection by path, the test profiles and the new race documents', () => {
  const paths = W.wipeBackupPaths({ subcollections: ['fantasyTeams/t1/raceSnapshots', 'leagues/L1/members'], calendar: ['bahrain_2027'], to: '2027', testerUids: ['u9'] });
  for (const p of ['fantasyTeams', 'leagues', 'raceScores', 'notifications', 'fantasyTeams/t1/raceSnapshots', 'leagues/L1/members', 'drivers', 'constructors', 'seasons', 'config/app', 'config/gameRules', 'users/u9', 'avatarRateLimits/u9', 'races/bahrain_2027']) assert.ok(paths.includes(p), p);
  assert.ok(!paths.includes('users'));
});

test('the script\'s own flag: --auth-out', () => {
  assert.deepEqual(splitArgs(['--apply', '--auth-out=/x/y.json', '--paths-check=/p']), { own: { authOut: '/x/y.json' }, rest: ['--apply', '--paths-check=/p'] });
  assert.ok(splitArgs(['--auth-out']).error);
  assert.ok(splitArgs(['--auth-out=a', '--auth-out=b']).error);
});
