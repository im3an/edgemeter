#!/usr/bin/env node
// Films a scroll through the website for the README (docs/images/tour.webp) and takes the picture that is shown when somebody
// shares a link to it (docs/images/social.jpg).
//   npm run site && node scripts/tour.mjs
// Needs Playwright with Chromium, and ffmpeg. Everything in it is sample data.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const site = path.join(root, 'dist/site');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
  const file = path.join(site, path.normalize(new URL(req.url, 'http://x').pathname), req.url.endsWith('/') ? 'index.html' : '');
  if (!file.startsWith(site) || !fs.existsSync(file)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  res.end(fs.readFileSync(file));
}).listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
const open = async (options, css) => {
  const page = await browser.newPage(options);
  await page.route('https://api.github.com/**', (r) => r.abort());
  await page.goto(url);
  await page.addStyleTag({ content: css });
  return page;
};

async function social() {
  const page = await open({ viewport: { width: 1200, height: 630 }, reducedMotion: 'reduce' },
    ':root{--bar:0px!important}.menubar,.tap,.beat .get,.beat .fine,.beat .live{display:none!important}');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(root, 'docs/images/social.jpg'), type: 'jpeg', quality: 90 });
}

async function film() {
  const size = { width: 860, height: 640 };
  // Only the app and the headline of each part.
  const page = await open({ viewport: size, deviceScaleFactor: 1 },
    ':root{--bar:0px!important}html{scroll-behavior:auto!important}.menubar,.tap,.beat>:not(h1,h2){display:none!important}.beat{width:440px!important}.beat :is(h1,h2){font-size:46px!important}');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-tour-'));
  const frames = [];
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Page.screencastFrame', ({ data, sessionId, metadata }) => {
    const file = path.join(dir, `${frames.length}.jpg`);
    fs.writeFileSync(file, Buffer.from(data, 'base64'));
    frames.push({ file, at: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, everyNthFrame: 1 });
  for (const name of ['start', 'rings', 'permission', 'projects', 'insights', 'colours']) {
    // Its middle to the middle of the window, as somebody would scroll there.
    await page.evaluate(async (part) => {
      const { top, height } = document.querySelector(`[data-beat=${part}]`).getBoundingClientRect();
      const from = scrollY;
      const way = Math.max(0, from + top + height / 2 - innerHeight / 2) - from;
      const begin = performance.now();
      await new Promise((done) => {
        const step = (now) => {
          const t = Math.min(1, Math.max(0, now - begin) / 900);
          scrollTo(0, from + way * (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2));
          if (t < 1) requestAnimationFrame(step); else done();
        };
        requestAnimationFrame(step);
      });
    }, name);
    await page.waitForTimeout(2600);
  }
  await cdp.send('Page.stopScreencast');
  const list = frames.map((f, i) => `file '${f.file}'\nduration ${((frames[i + 1]?.at ?? f.at + 0.1) - f.at).toFixed(3)}`).join('\n');
  fs.writeFileSync(path.join(dir, 'list.txt'), list);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-vf', 'fps=15', '-c:v', 'libwebp_anim', '-quality', '72',
    '-compression_level', '4', '-loop', '0', path.join(root, 'docs/images/tour.webp')]);
  if (process.env.KEEP) fs.renameSync(dir, process.env.KEEP); else fs.rmSync(dir, { recursive: true });
  console.log(`${frames.length} pictures, ${Math.round(fs.statSync(path.join(root, 'docs/images/tour.webp')).size / 1024)} KB`);
}
await Promise.all([social(), film()]);
await browser.close();
server.close();
