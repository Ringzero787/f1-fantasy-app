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

test('look-alikes, punctuation, spaces and invisible characters do not make a new name', () => {
  const same = (a, b) => assert.equal(profileNameKey(a), profileNameKey(b), `${a} / ${b}`);
  for (const like of ['Ada\u3164', 'A d a', 'Ada.', '\u0410da', '\u0410d\u0430', 'Ad\u00e1', 'A\u034fda', 'Ada\u2800']) same('Ada', like);
  same('Late Braker', 'Late_Braker');
  same('Ioan', 'loan');
  for (const bad of ['\u0410dmin', 'Admin.', 'Under cut', 'Adm1n', '\u0440\u04cf\u0430\u0443\u0435\u0433', '\u3164\u3164\u3164', '\u2800\u2800', 'Ad\u0430 Quill']) assert.equal(acceptProfileName(bad), null, bad);
  assert.equal(acceptProfileName('Ada\u3164'), 'Ada');
  assert.equal(acceptProfileName('T.u_rnip', ['turnip']), null);
  assert.equal(acceptProfileName('Bat Urnip', ['turnip']), 'Bat Urnip', 'a blocked word does not reach across a space');
});

test('genuine names in other alphabets are kept, and differ from each other', () => {
  const names = ['\u0418\u0432\u0430\u043d GP', '\u0395\u03bb\u03ad\u03bd\u03b7', '\u901f\u3044\u8eca Racing', 'F\u901f\u5ea6', '\u0930\u093e\u092e', '\u0930\u0940\u092e\u093e', '\u0645\u0631\u064a\u0645', '\uc9c0\uc6b0', '\u304b\u304d', '\u304c\u304d', 'Zo\u00eb'];
  for (const n of names) assert.equal(acceptProfileName(n), n);
  assert.equal(new Set(names.map(profileNameKey)).size, names.length);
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
