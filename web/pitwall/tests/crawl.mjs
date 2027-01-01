// F-220 browser crawl: opens every page of the PREVIEW build, uses every control on it once, and reports page errors,
// failed requests, NaN/undefined on screen, blank pages, sideways overflow, dialogs Escape does not close, and (when
// axe-core is found) accessibility faults. Run against the example-data build:
//   npm run build:preview && npm run test:crawl [chromium|firefox|webkit] [desktop|phone] [query, e.g. bare=1&free=1]
// Playwright and axe-core are not dependencies: PLAYWRIGHT_PATH / AXE_PATH name a node_modules folder that has them.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const pw = createRequire(import.meta.url)(path.join(process.env.PLAYWRIGHT_PATH ?? path.join(root, '..', '..', 'node_modules'), 'playwright'));
const [engine = 'chromium', size = 'desktop', query = ''] = process.argv.slice(2);
const axeFile = path.join(process.env.AXE_PATH ?? path.join(root, 'node_modules'), 'axe-core', 'axe.min.js');
const axe = existsSync(axeFile) ? readFileSync(axeFile, 'utf8') : null;
const PAGES = ['/', '/board', '/circuit', '/pace-lab', '/market', '/lineup-lab', '/league', '/season', '/wire'];
const CONTROLS = ['button', '[role=button]', '[role=tab]', 'main tbody tr', 'select', 'input'].map((s) => `${s}:visible`).join(', ');
const phone = size === 'phone';

const port = await new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, () => { const { port: p } = s.address(); s.close(() => ok(p)); }); });
const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 100; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

const faults = new Set();
let states = 0;
const browser = await pw[engine].launch();
try {
  const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: phone ? 'light' : 'dark', bypassCSP: true });
  const crawl = async (route) => {
    const page = await ctx.newPage();
    let where = 'load', leaving = false;
    const fault = (kind, text = '') => faults.add(`${kind} ${route} [${where}] ${text}`.slice(0, 240));
    page.on('pageerror', (e) => { if (!leaving) fault('PAGE ERROR', e.message); });
    page.on('console', (m) => { if (m.type() === 'error' && !leaving) fault('CONSOLE', m.text()); });
    page.on('response', (r) => { if (r.status() >= 400) fault('HTTP', `${r.status()} ${r.url()}`); });
    const load = async () => { leaving = true; await page.goto(`${base}${route}${query ? `?${query}` : ''}`); leaving = false; await page.waitForSelector('.page'); await page.waitForTimeout(60); };
    const check = async () => {
      states++;
      // a page that loads on demand gets its moment before it counts as blank
      await page.waitForFunction(() => (document.querySelector('main')?.innerText.length ?? 0) > 20, null, { timeout: 3000 }).catch(() => fault('BLANK'));
      const m = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, bad: (document.body.innerText.match(/\b(NaN|undefined|Infinity|\[object Object\])\b/g) ?? []).join() }));
      if (m.over > 1) fault('OVERFLOW', `${m.over}px`);
      if (m.bad) fault('BAD TEXT', m.bad);
    };
    await load(); await check();
    if (axe) {
      await page.waitForTimeout(300); await page.evaluate(axe);
      for (const v of await page.evaluate(() => globalThis.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] }).then((r) => r.violations.map((x) => `${x.id} x${x.nodes.length}, e.g. ${x.nodes[0].target.join(' ')}`)))) fault('A11Y', v);
    }
    const count = Math.min(await page.locator(CONTROLS).count(), 80);
    for (let i = 0; i < count; i++) {
      where = 'load'; await load();
      const el = page.locator(CONTROLS).nth(i);
      where = `control ${i}: ${((await el.getAttribute('aria-label')) || (await el.textContent()) || '').trim().slice(0, 40)}`;
      try {
        if (await el.isDisabled()) continue;
        const tag = await el.evaluate((e) => e.tagName);
        if (tag === 'INPUT') await el.fill('ver'); else if (tag === 'SELECT') await el.selectOption({ index: 0 }); else await el.click({ timeout: 8000 });
        await page.waitForTimeout(60); await check();
        if (await page.locator('[role=dialog]').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(80); if (await page.locator('[role=dialog]').count()) fault('DIALOG STAYS'); }
      } catch (e) { fault('CONTROL FAILED', e.message.split('\n')[0]); }
    }
    await page.close();
  };
  // three pages at a time: more starves the browser and turns slowness into false failures
  const queue = [...PAGES];
  await Promise.all([0, 1, 2].map(async () => { for (let r = queue.shift(); r; r = queue.shift()) await crawl(r).catch((e) => faults.add(`CRAWL ${r} ${e.message.split('\n')[0]}`)); }));
} finally { await browser.close(); server.kill(); }
console.log(`${engine} ${size} ${query || 'pass'}: ${states} states, ${faults.size} faults${axe ? '' : ' (axe-core not found: accessibility not checked)'}`);
for (const f of [...faults].sort()) console.log(`  ${f}`);
process.exit(faults.size ? 1 : 0);
