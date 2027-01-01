// F-221: the pure rules of profile names. The writes run on the emulator: rules-tests/profileNames.integration.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId: 'demo-f221' });
const { acceptProfileName, profileNameKey, renameRows, chosenName } = require('../lib/users/profileNames.js');
const { teamsNamedAfterAccount } = require('../scripts/hideRealNames.js');

test('a name is cleaned, 2 to 30 characters, and holds a letter or a number', () => {
  assert.equal(acceptProfileName('  Late   Braker '), 'Late Braker');
  assert.equal(acceptProfileName('Zoë 7'), 'Zoë 7');
  for (const bad of [null, 7, '', 'x', 'x'.repeat(31), '!!!', '\u200b\u200b\u200b']) assert.equal(acceptProfileName(bad), null, String(bad));
});

test('stand-ins and blocked words are refused in any case or width', () => {
  for (const bad of ['Player', 'the OWNER', 'Deleted player', 'Ｕｎｄｅｒｃｕｔ']) assert.equal(acceptProfileName(bad), null, bad);
  assert.equal(acceptProfileName('Big Turnip Fan', ['turnip']), null);
  assert.equal(acceptProfileName('Player One', ['', '  ', 4]), 'Player One');
  assert.equal(acceptProfileName('Player One', 'not a list'), 'Player One');
});

test('names that differ only in case are one name, and the key is a safe document id', () => {
  assert.equal(profileNameKey('Late Braker'), profileNameKey('LATE braker'));
  assert.notEqual(profileNameKey('Late Braker'), profileNameKey('Late Brakers'));
  assert.match(profileNameKey('../a/b'), /^[0-9a-f]{64}$/);
});

test('a table row is renamed without touching the others; nothing to do is null', () => {
  const doc = { entries: [{ userId: 'a', displayName: 'Ada Quill', points: 9 }, { userId: 'b', displayName: 'Bo', points: 3 }], winners: ['a'] };
  const only = (name) => (uid) => (uid === 'a' ? name : undefined);
  assert.deepEqual(renameRows(doc, only('Apex')), { entries: [{ userId: 'a', displayName: 'Apex', points: 9 }, { userId: 'b', displayName: 'Bo', points: 3 }] });
  assert.equal(renameRows(doc, only('Ada Quill')), null);
  assert.equal(renameRows({ entries: [{ userId: 'a' }, null, 4] }, only(null)), null);
  assert.equal(renameRows({ entries: 'x' }, only('Apex')), null);
  assert.equal(renameRows(undefined, only('Apex')), null);
});

test('the sign-in name is never taken for a chosen one', () => {
  assert.equal(chosenName({ displayName: 'Ada Quill' }), '');
  assert.equal(chosenName(undefined), '');
  assert.equal(chosenName({ displayName: 'Ada Quill', profileName: 'Apex' }), 'Apex');
});

test('the clean-up counts team names that hold the account name, and prints no name', () => {
  const users = new Map([['a', { displayName: 'Ada Quill' }], ['b', { displayName: 'Bo' }], ['c', { displayName: 'Cy Marsh', profileName: 'Cy Marsh' }]]);
  const teams = [{ id: 't1', userId: 'a', name: "ADA QUILL's Team" }, { id: 't2', userId: 'b', name: 'Bo Racing' }, { id: 't3', userId: 'c', name: 'Cy Marsh GP' }, { id: 't4', userId: 'gone', name: 'x' }];
  assert.deepEqual(teamsNamedAfterAccount(teams, users), ['t1']);
  const code = fs.readFileSync(path.join(__dirname, '..', 'scripts', 'hideRealNames.js'), 'utf8');
  for (const line of code.split('\n').filter((l) => l.includes('console.log('))) assert.doesNotMatch(line, /displayName|profileName|\.name\b/);
});

test('sign-in hands no real name to the app, and the sentences others read take the public name', () => {
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  for (const f of ['auth/amazonAccount.ts', 'auth/amazonWebSignIn.ts', 'auth/signInWithAmazon.ts', 'auth/appleWebSignIn.ts']) assert.doesNotMatch(src(f), /profile\.name|src\.user/, f);
  assert.match(src('charter/functions.ts'), /requestMail\(cleanText\(await publicNameOf\(db, memberId, leagueId\)/);
  assert.match(src('invites/sendInviteEmail.ts'), /ownerName = cleanText\(await publicNameOf\(/);
  assert.doesNotMatch(src('notifications/triggers.ts'), /data\.(senderName|displayName|authorName)/);
});
