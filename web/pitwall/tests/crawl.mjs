// F-220 browser crawl: opens every page of the PREVIEW build, uses every control on it once, and fails on a page or
// console error, a failed request, NaN/undefined on screen, a blank page, sideways overflow, a dialog Escape does not
// close, or an accessibility fault (checked on each page and after each control).
//   npm run build:preview && npm run test:crawl                      all three browsers, desktop and phone
//   npm run test:crawl -- firefox phone "bare=1&free=1" [light|dark]  one of them, with a preview query
// Run it where Playwright's browsers are installed. PLAYWRIGHT_PATH and AXE_PATH name a node_modules folder that has
// Playwright and axe-core; NO_AXE=1 runs without the accessibility check.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { loadPlaywright, moduleRoots, startPreview } from './preview.mjs';

const pw = loadPlaywright();
const [engineArg, sizeArg, query = '', schemeArg] = process.argv.slice(2);
const axeFile = moduleRoots(process.env.AXE_PATH).map((r) => path.join(r, 'axe-core', 'axe.min.js')).find(existsSync);
if (!axeFile && !process.env.NO_AXE) throw new Error('axe-core not found. Set AXE_PATH to a node_modules folder that has it, or NO_AXE=1 to skip the accessibility check.');
const axe = axeFile && !process.env.NO_AXE ? readFileSync(axeFile, 'utf8') : null;
const PAGES = ['/', '/board', '/circuit', '/pace-lab', '/market', '/lineup-lab', '/league', '/season', '/wire'];
const CONTROLS = ['button', '[role=button]', '[role=tab]', 'main tbody tr', 'select', 'input', 'summary'].map((s) => `${s}:visible`).join(', ');
const MOST = 120;
// the owner's light-theme gold is below AA on purpose (docs/design/pitwall/briefing/HANDOFF.md, "Accent")
const ACCEPTED = 'rgb(160, 126, 15)';

async function run(engine, size, base) {
  const phone = size === 'phone', scheme = schemeArg ?? (phone ? 'light' : 'dark');
  const faults = new Set();
  let states = 0;
  const browser = await pw[engine].launch();
  try {
    const ctx = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, colorScheme: scheme, bypassCSP: true });
    const crawl = async (route) => {
      const page = await ctx.newPage();
      let where = 'load', leaving = false;
      const fault = (kind, text = '') => faults.add(`${kind} ${route} [${where}] ${text}`.slice(0, 260));
      // only what the old document says while it is being replaced is ignored; the new one counts from its first line
      page.on('framenavigated', (f) => { if (f === page.mainFrame()) leaving = false; });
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
        if (!axe) return;
        if (!(await page.evaluate(() => !!globalThis.axe))) await page.evaluate(axe);
        const found = await page.evaluate(async (accepted) => {
          // colours are judged once any fade has finished
          await Promise.all(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {})));
          const { violations } = await globalThis.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa'] });
          return violations.map((v) => ({ id: v.id, at: v.nodes.map((n) => n.target.join(' ')).filter((t) => {
            if (v.id !== 'color-contrast') return true;
            const el = document.querySelector(t), css = el && getComputedStyle(el);
            return css?.color !== accepted && css?.fill !== accepted;
          }) })).filter((v) => v.at.length);
        }, ACCEPTED);
        for (const v of found) fault('A11Y', `${v.id} x${v.at.length}, e.g. ${v.at[0]}`);
      };
      await load(); await check();
      const found = await page.locator(CONTROLS).count();
      if (found > MOST) fault('TOO MANY CONTROLS', `${found} found, only ${MOST} used`);
      for (let i = 0; i < Math.min(found, MOST); i++) {
        where = 'load'; await load();
        const el = page.locator(CONTROLS).nth(i);
        try {
          where = `control ${i}: ${((await el.getAttribute('aria-label')) || (await el.textContent()) || '').trim().slice(0, 40)}`;
          if (await el.isDisabled()) continue;
          const tag = await el.evaluate((e) => e.tagName);
          if (tag === 'SELECT') {
            const options = await el.locator('option').count();
            // from a fresh page each time: a choice can add or remove the controls around it
            for (let k = 0; k < options; k++) { if (k) await load(); await el.selectOption({ index: k }); await page.waitForTimeout(60); await check(); }
            continue;
          }
          if (tag === 'INPUT') await el.fill('ver'); else await el.click({ timeout: 8000 });
          await page.waitForTimeout(60); await check();
          if (await page.locator('[role=dialog]').count()) { await page.keyboard.press('Escape'); await page.waitForTimeout(80); if (await page.locator('[role=dialog]').count()) fault('DIALOG STAYS'); }
        } catch (e) { fault('CONTROL FAILED', e.message.split('\n')[0]); }
      }
      await page.close();
    };
    // three pages at a time: more starves the browser and turns slowness into false failures
    const queue = [...PAGES];
    await Promise.all([0, 1, 2].map(async () => { for (let r = queue.shift(); r; r = queue.shift()) await crawl(r).catch((e) => faults.add(`CRAWL ${r} ${e.message.split('\n')[0]}`)); }));
  } finally { await browser.close(); }
  console.log(`${engine} ${size} ${scheme} ${query || 'pass'}: ${states} states, ${faults.size} faults${axe ? '' : ' (accessibility not checked)'}`);
  for (const f of [...faults].sort()) console.log(`  ${f}`);
  return faults.size;
}

const { base } = await startPreview();
const jobs = (engineArg ? [engineArg] : ['chromium', 'firefox', 'webkit']).flatMap((e) => (sizeArg ? [sizeArg] : ['desktop', 'phone']).map((s) => [e, s]));
let bad = 0;
// two browsers at a time, for the same reason
await Promise.all([0, 1].map(async () => { for (let j = jobs.shift(); j; j = jobs.shift()) bad += await run(...j, base); }));
process.exit(bad ? 1 : 0);
