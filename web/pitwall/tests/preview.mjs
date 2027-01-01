// What both browser tests need: Playwright from wherever it is installed, and the preview build on a free port.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

/** node_modules folders to look in: Playwright and axe-core are not dependencies of this package. */
export const moduleRoots = (own) => [own, ...(process.env.NODE_PATH ?? '').split(path.delimiter), path.join(root, 'node_modules'), path.join(root, '..', '..', 'node_modules')].filter(Boolean);

export function loadPlaywright() {
  for (const r of moduleRoots(process.env.PLAYWRIGHT_PATH)) { try { return require(path.join(r, 'playwright')); } catch { /* next */ } }
  throw new Error('playwright not found. Set PLAYWRIGHT_PATH or NODE_PATH to a node_modules folder that has it.');
}

/** Starts `vite preview` and waits for it; it stops with this process. */
export async function startPreview() {
  // a free port every run: a fixed one collides with any preview server left running on the box
  const port = await new Promise((resolve, reject) => { const srv = createServer(); srv.once('error', reject); srv.listen(0, () => { const { port: p } = srv.address(); srv.close(() => resolve(p)); }); });
  // 127.0.0.1 on both sides: `localhost` can resolve to IPv6 for the browser and IPv4 for the server, which showed up as a rare refused connection
  const base = `http://127.0.0.1:${port}`;
  const server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
  const stop = () => { try { server.kill(); } catch { /* gone */ } };
  process.on('exit', stop);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(130));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(base)).ok) return { base, stop }; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 250)); }
  stop();
  throw new Error('preview server did not start');
}
