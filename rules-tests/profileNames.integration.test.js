// F-221 on the Firestore emulator (`npm run test:rules`): choosing a name, carrying it to every
// league, and putting right what a released app writes.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('needs FIRESTORE_EMULATOR_HOST (run via npm run test:rules)');
const at = (p) => path.join(__dirname, '..', 'functions', p);
// Its own emulator project: the other test files clear or fill theirs in parallel.
const fft = require(at('node_modules/firebase-functions-test'))({ projectId: 'demo-uc-names', storageBucket: 'demo-uc-names.appspot.com' });
const admin = require(at('node_modules/firebase-admin'));
if (!admin.apps.length) admin.initializeApp({ projectId: 'demo-uc-names' });
const db = admin.firestore();
const { setProfileName, onProfileNameWritten } = require(at('lib/users/profileNameFunctions.js'));
const { publishProfileName, publicNameOf, profileNameKey, syncLeagueNames } = require(at('lib/users/profileNames.js'));
const { onLeagueMemberWritten } = require(at('lib/leagues/memberCount.js'));
const { onAnnouncementCreated, onAnnouncementReplyWritten, onChatMessageCreated } = require(at('lib/notifications/triggers.js'));
const { writeLeagueRaceResult } = require(at('lib/scoring/leagueRaceResultsWriter.js'));
const { run: hideRealNames } = require(at('scripts/hideRealNames.js'));
test.after(() => fft.cleanup());

const REAL = 'Ada Quill', OTHER = 'Bo Marsh';
const get = async (p) => (await db.doc(p).get()).data();
const choose = (uid, name) => setProfileName.run({ name }, { auth: { uid, token: {} }, app: {}, rawRequest: {} });
const code = (c) => (e) => e.code === c;
/** Deliver the member trigger for a write, as the platform would, until it stops writing. */
async function writeMember(p, data) {
  const ref = db.doc(p);
  for (let before = await ref.get(), n = 0; ; n++) {
    if (n === 0) await ref.set(data, { merge: true });
    const after = await ref.get();
    if (before.exists && before.updateTime.isEqual(after.updateTime)) return n;
    assert.ok(n < 4, 'the trigger must not loop');
    const [leagueId, memberId] = [ref.parent.parent.id, ref.id];
    await onLeagueMemberWritten.run({ data: { before, after }, params: { leagueId, memberId } });
    before = after;
  }
}

async function seed() {
  await Promise.all(['users', 'leagues', 'fantasyTeams', 'profileNames', 'config', 'moonshots', 'auth_handoff_limits', 'notifications'].map((c) => db.recursiveDelete(db.collection(c))));
  await db.doc('users/ada').set({ displayName: REAL, email: 'ada@example.com' });
  await db.doc('users/bo').set({ displayName: OTHER });
  for (const [id, owner] of [['L1', 'ada'], ['L2', 'bo']]) {
    await db.doc(`leagues/${id}`).set({ name: id, ownerId: owner, ownerName: owner === 'ada' ? REAL : OTHER, memberCount: 2, raceWins: 1 });
    await db.doc(`leagues/${id}/members/ada`).set({ userId: 'ada', displayName: REAL, status: 'approved', totalPoints: 40 });
    await db.doc(`leagues/${id}/members/bo`).set({ userId: 'bo', displayName: OTHER, status: 'approved', totalPoints: 30 });
    for (const r of ['r1', 'r2']) await db.doc(`leagues/${id}/raceResults/${r}`).set({
      raceId: r, topPoints: 40, winners: ['ada'],
      entries: [{ userId: 'ada', displayName: REAL, teamName: 'Box Box', points: 40, rank: 1 }, { userId: 'bo', displayName: OTHER, teamName: 'Late Brakers', points: 30, rank: 2 }, { userId: 'deleted-1', displayName: 'Deleted player', teamName: null, points: 0, rank: 3 }],
    });
    await db.doc(`leagues/${id}/seasons/2026`).set({ memberUserIds: ['ada', 'bo'], standings: [{ userId: 'ada', displayName: REAL }, { userId: 'bo', displayName: OTHER }], champions: [{ userId: 'ada', displayName: REAL }] });
    await db.doc(`fantasyTeams/${id}-ada`).set({ userId: 'ada', leagueId: id, name: 'Box Box' });
    await db.doc(`fantasyTeams/${id}-bo`).set({ userId: 'bo', leagueId: id, name: 'Late Brakers' });
  }
  await db.doc('leagues/L1/announcements/a1').set({ authorId: 'ada', authorName: REAL, message: 'hi' });
  await db.doc('leagues/L1/announcements/a1/replies/bo').set({ userId: 'bo', displayName: OTHER, message: 'yo' });
  await db.doc('leagues/L2/announcements/a2').set({ authorId: 'bo', authorName: OTHER, message: 'hi' });
  await db.doc('leagues/L2/announcements/a2/replies/ada').set({ userId: 'ada', displayName: REAL, message: 'yo' });
  await db.doc('leagues/L1/messages/m1').set({ senderId: 'ada', senderName: REAL, text: 'one' });
  await db.doc('leagues/L1/messages/m2').set({ senderId: 'bo', senderName: OTHER, text: 'two', replyTo: { messageId: 'm1', senderName: REAL, text: 'one' } });
}
/** Everything below the leagues, as one string: what other players can read. */
async function everythingPublic() {
  const walk = async (col) => (await Promise.all((await col.get()).docs.map(async (d) => [d.ref.path, d.data(), ...(await Promise.all((await d.ref.listCollections()).map(walk)))]))).sort();
  return JSON.stringify(await walk(db.collection('leagues')));
}
test.beforeEach(seed);

test('choosing a name reaches every league, table, owner name, announcement and message, and nobody else', async () => {
  assert.deepEqual(await choose('ada', '  Apex   Hunter '), { name: 'Apex Hunter' });
  assert.deepEqual([(await get('users/ada')).profileName, (await get('users/ada')).displayName, (await get('users/ada')).email], ['Apex Hunter', 'Apex Hunter', 'ada@example.com']);
  const claim = db.doc(`profileNames/${profileNameKey('Apex Hunter')}`);
  await onProfileNameWritten.run({ data: { before: {}, after: await claim.get() }, params: { key: claim.id } });

  const all = await everythingPublic();
  assert.ok(!all.includes(REAL));
  assert.equal((await get('leagues/L1')).ownerName, 'Apex Hunter');
  assert.equal((await get('leagues/L2')).ownerName, OTHER);
  for (const id of ['L1', 'L2']) {
    assert.deepEqual(await get(`leagues/${id}/members/ada`), { userId: 'ada', displayName: 'Apex Hunter', status: 'approved', totalPoints: 40 });
    assert.equal((await get(`leagues/${id}/members/bo`)).displayName, OTHER);
    for (const r of ['r1', 'r2']) {
      const t = await get(`leagues/${id}/raceResults/${r}`);
      assert.deepEqual(t.entries.map((e) => [e.displayName, e.teamName, e.points, e.rank]), [['Apex Hunter', 'Box Box', 40, 1], [OTHER, 'Late Brakers', 30, 2], ['Deleted player', null, 0, 3]]);
      assert.deepEqual(t.winners, ['ada']);
    }
  }
  assert.equal((await get('leagues/L1/messages/m2')).replyTo.senderName, 'Apex Hunter');

  // a retry writes nothing
  const stamp = (await db.doc('leagues/L1/raceResults/r1').get()).updateTime;
  await publishProfileName(db, 'ada');
  assert.ok((await db.doc('leagues/L1/raceResults/r1').get()).updateTime.isEqual(stamp));
  assert.equal(await everythingPublic(), all);
});

test('a run that stopped half way is finished by the retry; a run for an older name leaves the newer one', async () => {
  await choose('ada', 'First Pick');
  await db.doc('leagues/L1/members/ada').update({ displayName: 'First Pick' });
  await publishProfileName(db, 'ada');
  assert.ok(!(await everythingPublic()).includes(REAL));
  await choose('ada', 'Second Pick');
  await Promise.all([publishProfileName(db, 'ada'), publishProfileName(db, 'ada')]);
  const all = await everythingPublic();
  assert.ok(!all.includes('First Pick') && all.includes('Second Pick'));
});

test('one league that fails is reported for a retry and does not stop the others', async () => {
  await choose('ada', 'Apex Hunter');
  const real = db.runTransaction.bind(db);
  let broke = false;
  db.runTransaction = (fn, o) => { if (!broke) { broke = true; return Promise.reject(new Error('contention')); } return real(fn, o); };
  const quiet = console.error; console.error = () => {};
  try { await assert.rejects(publishProfileName(db, 'ada'), /1 league/); } finally { db.runTransaction = real; console.error = quiet; }
  await publishProfileName(db, 'ada');
  assert.ok(!(await everythingPublic()).includes(REAL));
});

test('a name belongs to one player; the old one is free after a rename; refusals write nothing', async () => {
  await choose('ada', 'Apex Hunter');
  await assert.rejects(choose('bo', 'APEX hunter'), code('already-exists'));
  assert.equal((await get('users/bo')).profileName, undefined);
  await choose('ada', 'APEX HUNTER');
  assert.equal((await db.collection('profileNames').get()).size, 1);
  await choose('ada', 'Tyre Whisperer');
  await choose('bo', 'Apex Hunter');
  const both = await Promise.allSettled([choose('ada', 'Same Idea'), choose('bo', 'Same Idea')]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  await db.doc('config/nameRules').set({ blockedWords: ['turnip'] });
  for (const bad of ['x', 'Turnip King', 'The owner']) await assert.rejects(choose('ada', bad), code('invalid-argument'), bad);
  await assert.rejects(setProfileName.run({ name: 'Nobody' }, { rawRequest: {} }), code('unauthenticated'));
});

test('a released app that writes its real name is put right, and the trigger stops', async () => {
  // no name chosen: others see the team only
  assert.equal(await writeMember('leagues/L2/members/ada', { displayName: 'Ada Q' }), 2);
  assert.equal((await get('leagues/L2/members/ada')).displayName, '');
  // it creates a league of its own: the owner's name too
  await db.doc('leagues/L3').set({ name: 'L3', ownerId: 'ada', ownerName: REAL, memberCount: 1 });
  await writeMember('leagues/L3/members/ada', { userId: 'ada', displayName: REAL, role: 'owner' });
  assert.deepEqual([(await get('leagues/L3')).ownerName, (await get('leagues/L3/members/ada')).displayName], ['The owner', '']);
  // a name chosen: that one
  await choose('ada', 'Apex Hunter');
  await writeMember('leagues/L3/members/ada', { displayName: REAL });
  assert.deepEqual([(await get('leagues/L3')).ownerName, (await get('leagues/L3/members/ada')).displayName], ['Apex Hunter', 'Apex Hunter']);
  // scoring's own writes to the row ask for nothing
  assert.equal(await writeMember('leagues/L3/members/ada', { totalPoints: 9 }), 1);

  const reply = db.doc('leagues/L2/announcements/a2/replies/ada');
  await onAnnouncementReplyWritten.run({ data: { before: { data: () => undefined }, after: await reply.get() }, params: { leagueId: 'L2', announcementId: 'a2', userId: 'ada' } });
  assert.equal((await reply.get()).data().displayName, 'Apex Hunter');
});

test('a sentence about a player uses the profile name, else the team in that league, else nothing', async () => {
  await db.doc('fantasyTeams/L2-ada').update({ name: 'Second Car' });
  assert.equal(await publicNameOf(db, 'ada', 'L2'), 'Second Car');
  assert.equal(await publicNameOf(db, 'nobody'), null);
  assert.equal(await publicNameOf(db, undefined), null);
  await choose('ada', 'Apex Hunter');
  assert.equal(await publicNameOf(db, 'ada', 'L2'), 'Apex Hunter');
});

test('the clean-up: a dry run writes nothing, an apply leaves no real name, a second apply finds nothing', async () => {
  await choose('bo', 'Box Of Bo');
  const before = await everythingPublic();
  const lines = [];
  const log = console.log; console.log = (l) => lines.push(l);
  let plan, done, again;
  try {
    plan = await hideRealNames(false, { db });
    assert.equal(await everythingPublic(), before);
    done = await hideRealNames(true, { db });
    again = await hideRealNames(true, { db });
  } finally { console.log = log; }
  assert.deepEqual(done, plan);
  assert.deepEqual(again, { members: 0, owners: 0, tables: 0, messages: 0 });
  const all = await everythingPublic();
  assert.ok(!all.includes(REAL) && !all.includes(OTHER));
  assert.deepEqual([(await get('leagues/L1')).ownerName, (await get('leagues/L2')).ownerName], ['The owner', 'Box Of Bo']);
  assert.deepEqual((await get('leagues/L1/raceResults/r1')).entries.map((e) => e.displayName), [null, 'Box Of Bo', 'Deleted player']);
  assert.equal((await get('leagues/L1/messages/m1')).senderName, 'Box Box');
  assert.ok(!lines.join('\n').includes(REAL) && !lines.join('\n').includes(OTHER));
  assert.match(lines.join('\n'), /backup=leagues\/L1,leagues\/L1\/members,leagues\/L1\/raceResults/);
  assert.equal((await get('users/ada')).displayName, REAL, 'the private record is not touched');
});

test('a name chosen while the clean-up runs is kept, not erased by the list it read at the start', async () => {
  await choose('ada', 'Apex Hunter');
  await publishProfileName(db, 'ada');
  await db.doc('leagues/L1/messages/m3').set({ senderId: 'gone', senderName: 'Gone Away', text: 'x', replyTo: { messageId: 'm1', senderName: REAL } });
  const all = await everythingPublic();
  // the list of names from before the choice
  await syncLeagueNames(db, 'L1', new Map(), { apply: true });
  const entries = (await get('leagues/L1/raceResults/r1')).entries;
  assert.equal(entries[0].displayName, 'Apex Hunter');
  assert.equal((await get('leagues/L1/seasons/2026')).champions[0].displayName, 'Apex Hunter');
  assert.deepEqual([(await get('leagues/L1/messages/m1')).senderName, (await get('leagues/L1/messages/m2')).replyTo.senderName, (await get('leagues/L1/messages/m3')).replyTo.senderName], ['Apex Hunter', 'Apex Hunter', 'Apex Hunter']);
  assert.equal((await get('leagues/L1/announcements/a1')).authorName, 'Apex Hunter');
  assert.equal((await get('leagues/L1/members/ada')).displayName, 'Apex Hunter');
  assert.ok(all.includes('Apex Hunter'));
});

test('saving the same name again writes the claim, so the trigger repairs a stale copy', async () => {
  await choose('ada', 'Apex Hunter');
  const claim = db.doc(`profileNames/${profileNameKey('Apex Hunter')}`);
  const before = await claim.get();
  await choose('ada', 'Apex Hunter');
  const after = await claim.get();
  assert.ok(!after.updateTime.isEqual(before.updateTime));
  await onProfileNameWritten.run({ data: { before, after }, params: { key: claim.id } });
  assert.ok(!(await everythingPublic()).includes(REAL));
});

test('one account holds one name, also after deleting its own users document, and changes are limited', async () => {
  for (const name of ['First Pick', 'Second Pick', 'Third Pick']) {
    await choose('ada', name);
    await db.doc('users/ada').delete();
  }
  assert.deepEqual((await db.collection('profileNames').get()).docs.map((d) => d.data().name), ['Third Pick']);
  for (let i = 3; i < 10; i++) await choose('ada', `Pick ${i}`);
  await assert.rejects(choose('ada', 'One Too Many'), code('resource-exhausted'));
  assert.equal((await get('users/ada')).profileName, 'Pick 9');
  assert.deepEqual(await choose('bo', 'Box Of Bo'), { name: 'Box Of Bo' });
});

test('a name that turns out to be taken is not counted as a change', async () => {
  await choose('bo', 'Box Of Bo');
  for (let i = 0; i < 11; i++) await assert.rejects(choose('ada', 'Box Of Bo'), code('already-exists'));
  assert.deepEqual(await choose('ada', 'First Pick'), { name: 'First Pick' });
});

test('scoring takes the name from the player, not from a member row a released app just wrote', async () => {
  await choose('bo', 'Box Of Bo');
  const teams = (await db.collection('fantasyTeams').where('leagueId', '==', 'L1').get()).docs;
  const members = (await db.collection('leagues/L1/members').get()).docs;
  await writeLeagueRaceResult(db, 'L1', { raceId: 'r3', season: '2026', round: 3, name: 'Harbour' }, teams, members, new Map([['ada', 9], ['bo', 5]]));
  assert.deepEqual((await get('leagues/L1/raceResults/r3')).entries.map((e) => [e.displayName, e.teamName]), [[null, 'Box Box'], ['Box Of Bo', 'Late Brakers']]);
});

test('a message and an announcement get the right names, also in the quote, and push once however often they retry', async (t) => {
  await choose('bo', 'Box Of Bo');
  await db.doc('users/ada').set({ pushToken: 'ExponentPushToken[ada]' }, { merge: true });
  await db.doc('users/bo').set({ pushToken: 'ExponentPushToken[bo]' }, { merge: true });
  const pushed = [];
  t.mock.method(global, 'fetch', async (_u, init) => { pushed.push(JSON.parse(init.body)); return { ok: true, json: async () => ({}) }; });
  const deliver = async (trigger, p, params) => trigger.run({ data: await db.doc(p).get(), params: { leagueId: 'L1', ...params } });

  await db.doc('leagues/L1/messages/n1').set({ senderId: 'bo', senderName: OTHER, text: 'hello', replyTo: { messageId: 'm1', senderName: REAL, text: 'one' } });
  // the first delivery fails before it writes: nothing is pushed, and the retry does all of it
  const real = db.runTransaction.bind(db);
  db.runTransaction = () => Promise.reject(new Error('contention'));
  try { await assert.rejects(deliver(onChatMessageCreated, 'leagues/L1/messages/n1', { messageId: 'n1' }), /contention/); } finally { db.runTransaction = real; }
  assert.equal(pushed.length, 0);
  for (let i = 0; i < 2; i++) await deliver(onChatMessageCreated, 'leagues/L1/messages/n1', { messageId: 'n1' });
  const n1 = await get('leagues/L1/messages/n1');
  assert.deepEqual([n1.senderName, n1.replyTo.senderName, n1.replyTo.text], ['Box Of Bo', 'Box Box', 'one']);
  assert.deepEqual(pushed.map((m) => [m.to, m.body]), [['ExponentPushToken[ada]', 'Box Of Bo: hello']]);

  await db.doc('leagues/L1/announcements/n2').set({ authorId: 'ada', authorName: REAL, message: 'grid', isActive: true });
  for (let i = 0; i < 2; i++) await deliver(onAnnouncementCreated, 'leagues/L1/announcements/n2', { announcementId: 'n2' });
  assert.equal((await get('leagues/L1/announcements/n2')).authorName, 'Box Box');
  assert.equal(pushed.length, 2);

  // taken down before the trigger ran: done, not retried for a day
  const gone = await db.doc('leagues/L1/announcements/n2').get();
  await gone.ref.delete();
  await onAnnouncementCreated.run({ data: gone, params: { leagueId: 'L1', announcementId: 'n2' } });
  const reply = await db.doc('leagues/L1/announcements/a1/replies/bo').get();
  await reply.ref.delete();
  await onAnnouncementReplyWritten.run({ data: { before: { data: () => undefined }, after: reply }, params: { leagueId: 'L1', announcementId: 'a1', userId: 'bo' } });
  assert.equal(pushed.length, 2);
});
