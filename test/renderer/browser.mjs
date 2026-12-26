// Shared by the browser tests: a static server for src/ and a page whose clock is under our control.
import fs from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export async function loadPlaywright() {
  try {
    return createRequire(import.meta.url)('playwright');
  } catch {
    return null;
  }
}

export async function serve() {
  const server = http.createServer(async (req, res) => {
    const fixture = { '/renderer/embed.html': [EMBED, 'text/html'], '/renderer/embed.js': [EMBED_JS, 'text/javascript'], '/renderer/embed.css': [EMBED_CSS, 'text/css'],
      '/renderer/desktop.html': [DESKTOP, 'text/html'], '/renderer/desktop.js': [DESKTOP_JS, 'text/javascript'] }[req.url.split('?')[0]];
    if (fixture) { res.writeHead(200, { 'content-type': fixture[1] }); res.end(fixture[0]); return; }
    const file = path.join(SRC, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try {
      if (!file.startsWith(SRC + path.sep)) throw new Error('outside');
      const body = await fs.readFile(file);
      res.writeHead(200, {
        'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream',
        // The same rules the app's own protocol sets.
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:",
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  return { url: `http://127.0.0.1:${server.address().port}/renderer/index.html`, close: () => server.close() };
}

// The sidebar inside another page: its stage is offset, small, scaled, and the page has styles of its own.
const EMBED = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="embed.css"><link rel="stylesheet" href="surfaces/sidebar.css">
<link rel="stylesheet" href="panels/settings.css"><link rel="stylesheet" href="panels/welcome.css"><link rel="stylesheet" href="parts/media.css"><h1>Page</h1><input id="other"><div id="box"><div id="here"></div></div><script type="module" src="embed.js"></script>`;
const EMBED_CSS = `body { margin: 0; height: 1200px; background: #345; font: 20px serif; } h1 { margin: 10px; }
#box { position: absolute; left: 100px; top: 60px; width: 600px; height: 640px; transform: scale(.75); transform-origin: 0 0; background: #567; }
#here { position: absolute; top: 0; bottom: 0; right: 0; width: 420px; }`;
const EMBED_JS = `import { createSidebar } from './surfaces/sidebar.js'; import { createMock } from './mock/mock-bridge.js'; import { mountSettings } from './panels/settings.js';
const { edge, mock } = createMock({ scenario: 'demo', settings: { edge: 'right' }, anchorY: 300 });
const sidebar = createSidebar({ stage: document.getElementById('here'), edge, loadSettings: async () => mountSettings,
  loadWelcome: () => import('./panels/welcome.js').then((m) => m.mountWelcome), loadRequests: () => import('./panels/requests.js').then((m) => m.mountRequests) });
edge.onSnapshot((s) => sidebar.setSnapshot(s)); edge.onSettings((p) => sidebar.setSettings(p.settings, p.anchorY)); edge.onCommand((c) => sidebar.command(c)); edge.onRequests((l) => sidebar.setRequests(l));
window.mock = Object.assign(mock, { sidebar, inspect: sidebar.inspect });
await sidebar.start(await edge.getState()); document.documentElement.dataset.ready = '1';`;

// A drawn desktop, as in the preview: rings can be dragged off onto it.
const DESKTOP = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="surfaces/sidebar.css"><link rel="stylesheet" href="surfaces/notch.css"><link rel="stylesheet" href="surfaces/float.css"><link rel="stylesheet" href="parts/media.css">
<body style="margin:0"><div id="desk" style="position:relative;height:100vh;background:#234"><div id="here" style="position:absolute;top:0;bottom:0;right:0;width:480px"></div></div><script type="module" src="desktop.js"></script>`;
const DESKTOP_JS = `import { createSidebar } from './surfaces/sidebar.js'; import { createNotch } from './surfaces/notch.js'; import { createMock } from './mock/mock-bridge.js'; import { createFloatLayer } from './surfaces/float.js';
const query = new URLSearchParams(location.search); const left = query.get('edge') === 'left'; const stage = document.getElementById('here');
const notch = query.get('place') === 'notch'; if (left) stage.style.right = 'auto';
if (notch) { stage.className = ''; Object.assign(stage.style, { left: 'calc(50% - 320px)', right: 'auto', width: '640px' }); }
const { edge, mock } = createMock({ scenario: query.get('scenario') ?? 'demo', settings: { edge: left ? 'left' : 'right', place: notch ? 'notch' : 'edge' }, anchorY: 340 });
const layer = createFloatLayer({ root: document.getElementById('desk'), edge });
const sidebar = (notch ? createNotch : createSidebar)({ stage, edge, loadSettings: () => import('./panels/settings.js').then((m) => m.mountSettings), loadRequests: () => import('./panels/requests.js').then((m) => m.mountRequests) });
edge.onRequests((list) => sidebar.setRequests(list));
edge.onSnapshot((s) => sidebar.setSnapshot(s)); edge.onSettings((p) => sidebar.setSettings(p.settings, p.anchorY));
window.mock = Object.assign(mock, { sidebar, layer, inspect: sidebar.inspect });
await sidebar.start(await edge.getState()); document.documentElement.dataset.ready = '1';`;

/** Opens the mock page. With `frozen`, time only passes through page.pass(ms). */
export async function openPage(browser, base, { query = '', width = 480, height = 760, scale = 1, frozen = false, embed = false, desktop = false, reduced = false, touch = false } = {}) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: scale, reducedMotion: reduced ? 'reduce' : 'no-preference', hasTouch: touch, locale: 'en-IE', timezoneId: 'Europe/Berlin',
  });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') page.errors.push(m.text()); });
  if (frozen) await page.clock.install({ time: new Date('2026-12-26T12:40:00+01:00') });
  await page.goto(desktop ? `${base.replace('index.html', 'desktop.html')}?1${query}` : embed ? base.replace('index.html', 'embed.html') : `${base}?mock=1${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  if (frozen) await page.clock.pauseAt(new Date('2026-12-26T12:41:00+01:00'));
  // CSS transitions do not follow the fake clock, so they are stepped by hand.
  page.pass = async (ms, step = 1000 / 60) => {
    if (!frozen) { await page.waitForTimeout(ms); return; }
    for (let t = 0; t < ms - 0.01; t += step) {
      const dt = Math.min(step, ms - t);
      await page.clock.runFor(dt);
      await page.evaluate((d) => {
        window.__seen ??= new WeakSet();
        for (const a of document.getAnimations()) {
          if (!window.__seen.has(a)) { window.__seen.add(a); a.pause(); a.currentTime ??= 0; }
          const end = a.effect.getComputedTiming().endTime;
          if (a.currentTime + d >= end) a.finish(); else a.currentTime += d;
        }
      }, dt);
    }
  };
  page.look = () => page.evaluate(() => {
    const { shape, ...rest } = window.mock.inspect();
    return { ...rest, g: shape.g };
  });
  return page;
}
