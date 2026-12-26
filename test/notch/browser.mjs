// A static server for the repository and a page whose clock is under our control.
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export async function loadPlaywright() {
  try { return createRequire(import.meta.url)('playwright'); } catch { return null; }
}

export async function serve() {
  const server = http.createServer(async (req, res) => {
    const file = path.join(ROOT, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try {
      if (!file.startsWith(ROOT + path.sep)) throw new Error('outside');
      const body = await fs.readFile(file);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${server.address().port}/test/notch/page.html`, close: () => server.close() };
}

/** Time only passes through page.pass(ms), CSS transitions included. */
export async function openPage(browser, url, { query = '', width = 1512, height = 982, scale = 1, reduced = false, touch = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: touch, locale: 'en-IE', timezoneId: 'Europe/Berlin' });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.location().url)) page.errors.push(m.text()); });
  await page.clock.install({ time: new Date('2026-12-26T12:40:00+01:00') });
  await page.goto(`${url}?${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await page.clock.pauseAt(new Date('2026-12-26T12:41:00+01:00'));
  page.pass = async (ms, step = 1000 / 60) => {
    for (let t = 0; t < ms - 0.01; t += step) {
      const dt = Math.min(step, ms - t);
      await page.clock.runFor(dt);
      await page.evaluate((d) => {
        window.seen ??= new WeakSet();
        for (const a of document.getAnimations()) {
          if (!window.seen.has(a)) { window.seen.add(a); a.pause(); a.currentTime ??= 0; }
          const { endTime } = a.effect.getComputedTiming();
          if (a.currentTime + d >= endTime) a.finish(); else a.currentTime += d;
        }
      }, dt);
    }
  };
  page.look = () => page.evaluate(() => { const { shape, ...more } = window.mock.inspect(); return { ...more, g: shape.g }; });
  page.calls = (name) => page.evaluate((n) => window.mock.calls.filter((c) => c[0] === n).map((c) => c.slice(1)), name);
  page.goState = async (state, ms = 1500) => { await page.evaluate((s) => { window.mock.sidebar.goto(s); }, state); await page.pass(ms, 1000 / 30); };
  await page.pass(600);
  return page;
}
