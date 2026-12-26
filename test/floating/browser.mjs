// Shared by the browser tests of the floating ring: a static server and a page whose clock is under our control.
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

export function loadPlaywright() {
  try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
}
export async function serve() {
  const server = http.createServer(async (req, res) => {
    const file = path.join(ROOT, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try {
      if (!/^\/(src|test\/floating)\//.test(file.slice(ROOT.length))) throw new Error('outside');
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'text/plain', 'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:" });
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${server.address().port}/test/floating/page.html`, close: () => server.close() };
}
export async function openPage(browser, url, { query = '', width = 900, height = 620, scale = 1, reduced = false, touch = false, real = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: touch });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e.stack ?? e)));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  await page.clock.install({ time: new Date('2026-12-26T12:40:00+01:00') });
  await page.goto(`${real ? url.replace('page.html', 'real.html') : url}?${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 8000 }).catch((e) => { throw new Error(`${e.message}\n${page.errors.join('\n')}`); });
  await page.clock.pauseAt(new Date('2026-12-26T12:41:00+01:00'));
  page.pass = async (ms, step = 1000 / 60) => {
    for (let t = 0; t < ms - 0.01; t += step) await page.clock.runFor(Math.min(step, ms - t));
  };
  /** Moves the pointer along points [x, y] at one frame each; `each` is called after every frame. */
  page.drag = async (points, each = async () => {}, ms = 1000 / 60) => {
    for (const [x, y] of points) {
      await page.mouse.move(x, y);
      await page.clock.runFor(ms);
      await each(x, y);
    }
  };
  page.middle = (id) => page.locator(`.stage [data-id="${id}"]`).evaluate((n) => { const b = n.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
  page.list = () => page.evaluate(() => window.test.layer.floats.list());
  return page;
}
export const line = ([x0, y0], [x1, y1], frames, ease = (t) => t) => Array.from({ length: frames }, (_, i) => { const t = ease((i + 1) / frames); return [x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]; });
