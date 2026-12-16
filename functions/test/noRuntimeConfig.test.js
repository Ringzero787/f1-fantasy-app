// Runs against the source and the compiled output: `npm --prefix functions run build && node --test functions/test/*.test.js`.
//
// F-160: Firebase retires `functions.config()` in March 2027. A deploy whose source still calls it
// fails or loses the value, in the month of the season opener. The last caller was `bootstrapAdmin`,
// a public HTTP endpoint that granted the admin claim for a shared secret; it was removed rather
// than moved to a declared secret, because the service-account script covers the same need.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = path.join(__dirname, '..', 'src');
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(ts|js|mjs|cjs)$/.test(e.name) ? [path.join(dir, e.name)] : []));

/** Source with comments blanked, so a note about the old API is allowed and a call is not. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

// The rule is wider than the one call: nothing in functions/src reads a member named `config` off
// anything (checked when this was written), so any `.config` is refused, whatever the namespace is
// called (`functions`, an alias, `require('firebase-functions')`) and however the call is laid out.
// So is importing `config` by name from the SDK.
const RUNTIME_CONFIG = [
  /\??\.\s*config\b(?!\s*:)/,
  /\[\s*['"`]config['"`]\s*\]/,
  /\bimport\s*\{[^}]*\bconfig\b[^}]*\}\s*from\s*['"]firebase-functions(\/v1)?['"]/,
  /\{[^}]*\bconfig\b[^}]*\}\s*=\s*require\(\s*['"]firebase-functions(\/v1)?['"]\s*\)/,
];
/** Where the retired API is used in `text`, as 1-based line numbers. */
const uses = (text) => {
  const body = code(text);
  const lines = [];
  for (const re of RUNTIME_CONFIG) {
    for (const m of body.matchAll(new RegExp(re.source, 'g'))) lines.push(body.slice(0, m.index).split('\n').length);
  }
  return [...new Set(lines)].sort((a, b) => a - b);
};

test('no source file reads the retired runtime config', () => {
  const all = files(SRC);
  assert.ok(all.length > 100, `scanned ${all.length} files`);
  const hits = all.flatMap((f) => uses(fs.readFileSync(f, 'utf8')).map((n) => `${path.relative(SRC, f)}:${n}`));
  assert.deepEqual(hits, [], 'functions.config() is retired in March 2027: declare a secret or a parameter instead');
});

test('the scan sees a use however it is written, and ignores a comment about one', () => {
  const hit = (text) => uses(text).length > 0;
  for (const use of [
    "const s = functions.config().admin?.bootstrap_secret;",
    "const s = functions\n  .config()",
    "import * as fn from 'firebase-functions';\nfn.config();",
    "import * as v1 from 'firebase-functions/v1';\nconst read = v1.config;",
    "require('firebase-functions').config()",
    "functions?.config()",
    "functions['config']()",
    "import { config } from 'firebase-functions';",
    "import { https, config as cfg } from 'firebase-functions/v1';",
    "const { config } = require('firebase-functions');",
    "const url = 'https://x.test/a'; functions.config();",
  ]) assert.equal(hit(use), true, use);
  for (const fine of [
    "// it lived in functions.config(), which is retired",
    "/**\n * It lived in `functions.config()`.\n */",
    "const config = await db.doc('config/app').get();",
    "import { onCall } from 'firebase-functions/v2/https';",
    "const remoteConfig = snap.data();",
  ]) assert.equal(hit(fine), false, fine);
  assert.deepEqual(uses("a\nb\nfunctions\n  .config()"), [4]);
});

test('the deployed surface has no endpoint that grants admin for a shared secret', () => {
  const admin = require('firebase-admin');
  if (admin.apps.length === 0) admin.initializeApp({ projectId: 'demo-f160' });
  const exported = require('../lib/admin/setAdminClaim.js');
  assert.deepEqual(Object.keys(exported).sort(), ['setAdminClaim']);
  const named = files(SRC).filter((f) => /\bbootstrapAdmin\b/.test(code(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(SRC, f));
  assert.deepEqual(named, [], 'bootstrapAdmin is not defined or exported anywhere');
});

test('granting or revoking admin keeps the account\'s other claims', () => {
  const { adminClaims } = require('../lib/admin/adminClaims.js');
  assert.deepEqual(adminClaims({ pw: 1800000000 }, true), { pw: 1800000000, admin: true });
  assert.deepEqual(adminClaims({ pw: 1800000000, admin: true }, false), { pw: 1800000000 });
  assert.deepEqual(adminClaims(undefined, true), { admin: true });
  assert.deepEqual(adminClaims(null, false), {});
  const before = { pw: 1 };
  adminClaims(before, true);
  assert.deepEqual(before, { pw: 1 }, 'the stored claims are not mutated');
  // both grant paths read the claims they are about to replace
  const callable = code(fs.readFileSync(path.join(SRC, 'admin', 'setAdminClaim.ts'), 'utf8'));
  assert.match(callable, /setCustomUserClaims\(targetUid, adminClaims\(target\.customClaims, isAdmin\)\)/);
  const script = code(fs.readFileSync(path.join(__dirname, '..', '..', 'scripts', 'setAdminClaim.ts'), 'utf8'));
  assert.match(script, /setCustomUserClaims\(user\.uid, \{ \.\.\.\(user\.customClaims \?\? \{\}\), admin: true \}\)/);
});
