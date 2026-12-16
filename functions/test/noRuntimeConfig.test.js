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
  .flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.ts$/.test(e.name) ? [path.join(dir, e.name)] : []));

/** Source with comments blanked, so a note about the old API is allowed and a call is not. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

// `functions.config()`, `config().x` off a destructured import, and the import itself.
const RUNTIME_CONFIG = [/\bfunctions\s*\.\s*config\s*\(/, /\bimport\s*\{[^}]*\bconfig\b[^}]*\}\s*from\s*['"]firebase-functions(\/v1)?['"]/, /\bfunctionsV1\s*\.\s*config\s*\(/];

test('no source file calls the retired runtime config', () => {
  const all = files(SRC);
  assert.ok(all.length > 100, `scanned ${all.length} files`);
  const hits = [];
  for (const f of all) {
    const lines = code(fs.readFileSync(f, 'utf8')).split('\n');
    lines.forEach((line, i) => { if (RUNTIME_CONFIG.some((re) => re.test(line))) hits.push(`${path.relative(SRC, f)}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], 'functions.config() is retired in March 2027: declare a secret or a parameter instead');
});

test('the scan sees a call and ignores a comment about one', () => {
  const hit = (text) => code(text).split('\n').some((line) => RUNTIME_CONFIG.some((re) => re.test(line)));
  assert.equal(hit("const s = functions.config().admin?.bootstrap_secret;"), true);
  assert.equal(hit("const s = functions\n  .config()"), false, 'known limit: a call split over two lines is not seen');
  assert.equal(hit("import { config } from 'firebase-functions';"), true);
  assert.equal(hit("// it lived in functions.config(), which is retired"), false);
  assert.equal(hit("/**\n * It lived in `functions.config()`.\n */"), false);
  assert.equal(hit("const url = 'https://x.test/a'; functions.config();"), true, 'a // inside a string does not hide the call');
});

test('the deployed surface has no endpoint that grants admin for a shared secret', () => {
  const admin = require('firebase-admin');
  if (admin.apps.length === 0) admin.initializeApp({ projectId: 'demo-f160' });
  const exported = require('../lib/admin/setAdminClaim.js');
  assert.deepEqual(Object.keys(exported).sort(), ['setAdminClaim']);
  const named = files(SRC).filter((f) => /\bbootstrapAdmin\b/.test(code(fs.readFileSync(f, 'utf8')))).map((f) => path.relative(SRC, f));
  assert.deepEqual(named, [], 'bootstrapAdmin is not defined or exported anywhere');
});
