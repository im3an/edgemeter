// A static server for the repo and a Chromium, or null when Playwright is not installed.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

export async function launch() {
  let chromium;
  try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { return null; }
  let browser;
  try { browser = await chromium.launch(); } catch { return null; }
  const server = http.createServer(async (req, res) => {
    const file = path.join(ROOT, path.normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    try {
      if (!file.startsWith(ROOT)) throw new Error('outside');
      const body = await readFile(file);
      // The same style policy the app uses must be enough for the panel.
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    /** `area`: the test folder whose page.html is opened. */
    async page(query = '', { area = 'settings', ...options } = {}) {
      const context = await browser.newContext({ viewport: { width: 480, height: 760 }, ...options });
      const page = await context.newPage();
      page.errors = [];
      page.on('pageerror', (e) => page.errors.push(e.message));
      page.on('console', (m) => { if (m.type() === 'error' && !/favicon|404/.test(m.text())) page.errors.push(m.text()); });
      await page.goto(`${origin}/test/${area}/page.html?${query}`);
      await page.waitForSelector('html[data-ready]', { timeout: 5000 });
      return page;
    },
    async close() { await browser.close(); server.closeAllConnections?.(); await new Promise((r) => server.close(r)); },
  };
}
