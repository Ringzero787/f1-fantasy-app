// F-196: the season wipe, end to end on the Firestore emulator (`npm --prefix functions run test:emulator`).
// Its own demo project: the emulator files run side by side and each clears its whole project.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const EMU = process.env.FIRESTORE_EMULATOR_HOST;
const PROJECT = 'demo-f196';
if (!EMU) {
  test('season wipe on the Firestore emulator', { skip: 'FIRESTORE_EMULATOR_HOST is not set — run `npm run test:emulator`' }, () => {});
  return;
}

const admin = require('firebase-admin');
admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const { Timestamp } = admin.firestore;
const { run: wipe } = require('../../scripts/seasonWipe.js');
const P = require('../../lib/pricing/expectedPrices.js');
const F = require('../fixtures/pricing2026Tail.json');

const CAL = [
  { id: 'bahrain_2027', seasonId: '2027', round: 1, name: 'Bahrain Grand Prix', status: 'upcoming', hasSprint: true, schedule: { fp1: '2027-03-12T11:30:00.000Z', race: '2027-03-14T15:00:00.000Z' } },
  { id: 'saudi_2027', seasonId: '2027', round: 2, name: 'Saudi Arabian Grand Prix', status: 'upcoming', hasSprint: false, schedule: { race: '2027-03-21T18:00:00.000Z' } },
];
const open = P.priceBoard({ season: '2027', round: 1, history: F.races, drivers: F.drivers, constructors: F.constructors, gridSize: 22, baseTotal: null });
const mark = (reason) => ({ reason, markedAt: 'T', by: 'op' });

async function clearEmulator() {
  const res = await fetch(`http://${EMU}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  assert.equal(res.status, 200);
}

async function seed() {
  await clearEmulator();
  const w = db.batch();
  w.set(db.doc('config/app'), { currentSeason: '2026', minVersion: '2.3.2' });
  w.set(db.doc('config/gameRules'), { aceMaxPrice: 200, budget: 1000 });
  w.set(db.doc('seasons/2026'), { id: '2026', isActive: true });
  for (const r of F.races) {
    w.set(db.doc(`races/${r.raceId}`), { seasonId: '2026', round: r.round, status: 'completed', name: r.raceId, schedule: { race: Timestamp.fromDate(new Date('2026-12-06T13:00:00Z')) }, results: { raceResults: r.race, qualifyingResults: r.qualifying } });
  }
  for (const d of F.drivers) w.set(db.doc(`drivers/${d.id}`), { constructorId: d.constructorId, isActive: true, price: 500, previousPrice: 480, fantasyPoints: 300, tier: 'A' });
  w.set(db.doc('drivers/ocon'), { constructorId: 'haas', isActive: false, price: 256, fantasyPoints: 40 });
  for (const c of F.constructors) w.set(db.doc(`constructors/${c}`), { isActive: true, price: 700, fantasyPoints: 900, tier: 'A' });
  // teams and leagues with history below them
  for (const t of ['t1', 't2']) {
    w.set(db.doc(`fantasyTeams/${t}`), { userId: t === 't1' ? 'real' : 'farm', name: t, totalPoints: 900, constructor: { constructorId: 'mclaren' } });
    w.set(db.doc(`fantasyTeams/${t}/raceSnapshots/abu_dhabi_2026`), { raceId: 'abu_dhabi_2026' });
  }
  w.set(db.doc('leagues/L1'), { name: 'Family', ownerId: 'real' });
  w.set(db.doc('leagues/L1/members/real'), { userId: 'real', totalPoints: 900 });
  w.set(db.doc('leagues/L1/raceResults/abu_dhabi_2026'), { raceId: 'abu_dhabi_2026' });
  w.set(db.doc('leagues/L1/messages/m1'), { text: 'hello' });
  for (const c of ['raceScores', 'priceHistory', 'transactions', 'moonshots', 'moonshotQuotes', 'moonshotTokens', 'moonshotModels', 'notifications', 'pendingResults', 'pw_leagues']) w.set(db.doc(`${c}/x1`), { a: 1 });
  // accounts and what must survive
  w.set(db.doc('users/real'), { displayName: 'Real', pass: { season: '2026' } });
  w.set(db.doc('users/farm'), { displayName: 'Farm', testAccount: mark('tester-farm') });
  w.set(db.doc('users/owner'), { displayName: 'Owner', testAccount: mark('owner') });
  w.set(db.doc('avatarRateLimits/farm'), { n: 1 });
  w.set(db.doc('purchases/p1'), { userId: 'real' });
  w.set(db.doc('pw_grants/real'), { uid: 'real' });
  w.set(db.doc('tl_users/tl1'), { name: 'TL player' });
  w.set(db.doc('tl_garages/tl1'), { cars: 2 });
  // a later season's call model, a profile's own subcollection, and Track Limits naming an account only below a league
  w.set(db.doc('moonshotModels/bahrain_2027'), { seeded: true });
  w.set(db.doc('moonshotModels/abu_dhabi_2026'), { seeded: true });
  w.set(db.doc('users/farm/pitwall/wire'), { read: {} });
  w.set(db.doc('tl_leagues/TL1/members/tlOnly'), { role: 'member' });
  w.set(db.doc('tl_garages/g2/transactions/t1'), { fromUserId: 'tlPayer' });
  w.set(db.doc('raceCorrections/mexico_2026'), { raceResults: F.races.find((r) => r.raceId === 'mexico_2026').race });
  await w.commit();
}

const conn = (over = {}) => ({ apply: false, failAfter: null, pathsOut: null, pathsCheck: null, emulator: EMU, useKey: false, ...over });
const run = async (over = {}, own = {}, deps = {}) => {
  const log = console.log, err = console.error;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  console.error = (...a) => out.push(a.join(' '));
  try { await wipe(conn(over), own, { admin, calendar: CAL, ...deps }); } finally { console.log = log; console.error = err; }
  return out.join('\n');
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-'));
/** What the op's backup step writes, for the paths the dry run listed (collections: their own documents only). */
async function backupOf(pathsFile) {
  const docs = {};
  for (const p of fs.readFileSync(pathsFile, 'utf8').trim().split('\n')) {
    if (p.split('/').length % 2 === 0) { const d = await db.doc(p).get(); docs[p] = d.exists ? d.data() : null; } else for (const d of (await db.collection(p).get()).docs) docs[d.ref.path] = d.data();
  }
  const file = path.join(path.dirname(pathsFile), 'backup.json');
  fs.writeFileSync(file, JSON.stringify({ taken_at: 'T', docs }));
  return file;
}
// a stand-in for Firebase Auth: the sign-ins of the seeded world, and a record of what was deleted
const DAY = 864e5;
function fakeAuth() {
  const old = (uid, extra = {}) => ({ uid, hasClaims: false, createdMs: Date.now() - 300 * DAY, lastActiveMs: Date.now() - 300 * DAY + 3600e3, record: { toJSON: () => ({ uid, email: `${uid}@example.test`, passwordHash: 'HASH', passwordSalt: 'SALT' }) }, ...extra });
  const users = [old('real', { lastActiveMs: Date.now() - DAY }), old('farm'), old('owner'), old('tl1'), old('tlOnly'), old('tlPayer'), old('nobody'), old('justNow', { createdMs: Date.now() - DAY, lastActiveMs: Date.now() - DAY })];
  const deleted = [];
  return { deleted, list: async () => users.filter((u) => !deleted.includes(u.uid)), deleteUsers: async (uids) => { deleted.push(...uids); return { successCount: uids.length, errors: [] }; } };
}
const exists = async (p) => (await db.doc(p).get()).exists;
const count = async (c) => (await db.collection(c).count().get()).data().count;
const data = async (p) => (await db.doc(p).get()).data();

test('dry run: reports the plan, writes the path list and changes nothing', async () => {
  await seed();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-')), 'paths.txt');
  const out = await run({ pathsOut: file });
  assert.match(out, /preconditions: met/);
  assert.match(out, /fantasyTeams\s+2 documents and 2 below them/);
  assert.match(out, /dry run: nothing written or deleted/);
  const paths = fs.readFileSync(file, 'utf8').trim().split('\n');
  for (const p of ['fantasyTeams', 'fantasyTeams/t1/raceSnapshots', 'leagues/L1/members', 'leagues/L1/messages', 'users/farm', 'users/farm/pitwall', 'races/bahrain_2027']) assert.ok(paths.includes(p), p);
  assert.match(out, /moonshotModels\s+2 documents \(1 of a later season kept\)/);
  assert.ok(!paths.some((p) => p.startsWith('tl_') || p === 'users' || p === 'users/real' || p === 'users/owner'));
  assert.equal(await count('fantasyTeams'), 2);
  assert.equal((await data('drivers/verstappen')).price, 500);
  assert.equal((await data('config/app')).currentSeason, '2026');
});

async function assertWiped() {
  for (const c of ['fantasyTeams', 'leagues', 'raceScores', 'priceHistory', 'transactions', 'moonshots', 'moonshotQuotes', 'moonshotTokens', 'notifications', 'pendingResults', 'pw_leagues']) assert.equal(await count(c), 0, c);
  assert.deepEqual((await db.collection('moonshotModels').get()).docs.map((d) => d.id), ['bahrain_2027'], 'next season\'s model is kept');
  for (const p of ['users/farm/pitwall/wire', 'moonshotModels/x1', 'fantasyTeams/t1/raceSnapshots/abu_dhabi_2026', 'leagues/L1/members/real', 'leagues/L1/raceResults/abu_dhabi_2026', 'leagues/L1/messages/m1', 'users/farm', 'avatarRateLimits/farm']) assert.equal(await exists(p), false, p);
  // kept: the real player with their pass, an account with a mark that is not a store-test kind, payments, Track Limits, the races
  for (const p of ['users/real', 'users/owner', 'purchases/p1', 'pw_grants/real', 'tl_users/tl1', 'tl_garages/tl1', 'tl_leagues/TL1/members/tlOnly', 'tl_garages/g2/transactions/t1', 'raceCorrections/mexico_2026', 'races/abu_dhabi_2026', 'seasons/2026']) assert.equal(await exists(p), true, p);
  assert.deepEqual((await data('users/real')).pass, { season: '2026' });
  for (const d of open.drivers) {
    const x = await data(`drivers/${d.id}`);
    assert.deepEqual([x.pricedFor, x.fantasyPoints, x.seasonPoints], ['2027', 0, 300], d.id);
  }
  assert.equal((await data('drivers/ocon')).price, 256);
  const s27 = await data('seasons/2027');
  assert.equal(s27.priceModel, 'expected');
  assert.equal(s27.totalRaces, 2);
  assert.ok(s27.startDate instanceof Timestamp);
  assert.ok((await data('seasons/2026')).wipedAt);
  assert.equal((await data('config/gameRules')).aceMaxPrice, 149);
  assert.equal((await data('config/gameRules')).budget, 1000);
  assert.deepEqual([(await data('config/app')).currentSeason, (await data('config/app')).minVersion], ['2027', '2.3.2']);
  const r1 = await data('races/bahrain_2027');
  assert.equal(r1.seasonId, '2027');
  assert.ok(r1.schedule.race instanceof Timestamp);
}

test('apply: everything of the season goes, accounts and Track Limits stay, the board opens the new season', async () => {
  await seed();
  // the corrected Mexico classification on record is what the board reads
  const out = await run({ apply: true });
  assert.match(out, /done: 3 teams and leagues/);
  await assertWiped();
  const s27 = await data('seasons/2027');
  const drivers = new Map((await db.collection('drivers').get()).docs.map((d) => [d.id, d.data().price]));
  assert.equal(drivers.get('verstappen'), 310);
  const total = open.drivers.reduce((n, d) => n + drivers.get(d.id), 0);
  assert.ok(Math.abs(total - s27.priceBase.driverTotal) <= 11, `prices sum to ${total}, base ${s27.priceBase.driverTotal}`);
  // a second apply refuses: the season is closed
  await assert.rejects(run({ apply: true }), /precondition/);
});

test('a run that dies half way is finished by running it again, and switches the season only then', async () => {
  await seed();
  await assert.rejects(run({ apply: true, failAfter: 4 }), /fail-after/);
  assert.equal((await data('config/app')).currentSeason, '2026', 'no switch on a run that died');
  assert.equal(await exists('seasons/2027'), false);
  assert.equal((await data('drivers/verstappen')).pricedFor, '2027');
  assert.ok(await count('raceScores') > 0, 'the flat collections were not reached');
  await run({ apply: true });
  await assertWiped();
  assert.equal((await data('drivers/verstappen')).seasonPoints, 300, 'last season\'s points were moved once, not zeroed by the second run');
});

test('apply refuses a path the backup list does not hold (something created since the dry run)', async () => {
  await seed();
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'wipe-')), 'paths.txt');
  await run({ pathsOut: file });
  await db.doc('fantasyTeams/t1/seasons/2026').set({ archived: true }); // a subcollection the dry run never saw
  await assert.rejects(run({ apply: true, pathsCheck: file }), /not in the backup list/);
  assert.equal(await count('fantasyTeams'), 2);
  fs.appendFileSync(file, 'fantasyTeams/t1/seasons\n');
  await run({ apply: true, pathsCheck: file });
  await assertWiped();
});

test('sign-ins: only what the dry run listed and nothing names; records saved without password hashes', async () => {
  await seed();
  const dir = tmp(), file = path.join(dir, 'paths.txt'), authOut = path.join(dir, 'auth-deleted.json');
  const auth = fakeAuth();
  const dry = await run({ pathsOut: file }, {}, { auth });
  // farm: a store-test account. nobody: a sign-in nothing names. Kept: the real player, the owner's mark,
  // Track Limits players (one named only below a league, one only in a garage transaction), yesterday's sign-up.
  assert.deepEqual(fs.readFileSync(`${file}.signins`, 'utf8').trim().split('\n').sort(), ['farm', 'nobody']);
  assert.match(dry, /deleted: 1 test accounts .* 1 sign-ins nothing names/);
  assert.match(dry, /kept: 1 real players .* 3 sign-ins with no Undercut profile .* 1 unknown sign-ins/);
  assert.match(dry, /kept 1 marked account\(s\): its test mark is "owner"/);
  assert.ok(!/example\.test|tlOnly|tlPayer/.test(dry), 'no address or uid in the report');
  const backup = await backupOf(file);
  // production rules, on the emulator: no --auth-out, no deletion
  await assert.rejects(run({ apply: true, pathsCheck: file }, { backupCheck: backup }, { auth }), /--auth-out/);
  assert.deepEqual(auth.deleted, []);
  // a sign-in that appears after the dry run is never deleted, however deletable it looks
  const listNow = auth.list;
  auth.list = async () => [...(await listNow()), { uid: 'appeared', hasClaims: false, createdMs: Date.now() - 300 * DAY, lastActiveMs: Date.now() - 299 * DAY, record: { toJSON: () => ({ uid: 'appeared' }) } }];
  const out = await run({ apply: true, pathsCheck: file }, { backupCheck: backup, authOut }, { auth });
  assert.match(out, /1 sign-in\(s\) this run would delete were not in the dry run's list: left alone/);
  assert.deepEqual(auth.deleted.sort(), ['farm', 'nobody']);
  const saved = JSON.parse(fs.readFileSync(authOut, 'utf8'));
  assert.deepEqual(saved.map((r) => r.uid).sort(), ['farm', 'nobody']);
  assert.ok(saved.every((r) => !('passwordHash' in r) && !('passwordSalt' in r)));
  await assertWiped();
});

test('a document created after the backup is not deleted: its step fails and the season is not switched', async () => {
  await seed();
  const file = path.join(tmp(), 'paths.txt');
  await run({ pathsOut: file });
  const backup = await backupOf(file);
  await db.doc('notifications/afterBackup').set({ a: 1 });
  await db.doc('leagues/L1/messages/afterBackup').set({ text: 'late' });
  await assert.rejects(run({ apply: true, pathsCheck: file }, { backupCheck: backup }), /2 step\(s\) failed.*season switch was NOT made/s);
  for (const p of ['notifications/afterBackup', 'notifications/x1', 'leagues/L1', 'leagues/L1/messages/afterBackup', 'leagues/L1/members/real']) assert.equal(await exists(p), true, p);
  assert.equal(await count('fantasyTeams'), 0, 'the steps whose documents were all backed up went ahead');
  assert.equal((await data('config/app')).currentSeason, '2026');
  // a new op: a fresh backup that holds them, and the run finishes
  const file2 = path.join(tmp(), 'paths.txt');
  await run({ pathsOut: file2 });
  await run({ apply: true, pathsCheck: file2 }, { backupCheck: await backupOf(file2) });
  await assertWiped();
});

test('refuses while a race of the season is not completed', async () => {
  await seed();
  await db.doc('races/qatar_2026').update({ status: 'upcoming' });
  const out = await run();
  assert.match(out, /NOT MET/);
  await assert.rejects(run({ apply: true }), /precondition/);
  assert.equal(await count('fantasyTeams'), 2);
});
