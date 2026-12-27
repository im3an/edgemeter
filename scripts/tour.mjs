#!/usr/bin/env node
// Films the live tour of the website for the README (docs/images/tour.webp) and takes the picture that is shown when somebody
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
  const page = await browser.newPage({ colorScheme: 'dark', ...options });
  await page.route('https://api.github.com/**', (r) => r.abort());
  await page.goto(url);
  await page.addStyleTag({ content: css });
  return page;
};

async function social() {
  const page = await open({ viewport: { width: 1200, height: 630 }, reducedMotion: 'reduce' },
    '.menubar,.try,.tap,.get,.fine,main>:not(.hero),footer{display:none!important}.hero{height:630px!important;min-height:0!important}.pitch{padding-bottom:0!important}');
  await page.waitForTimeout(2500);
  await page.screenshot({ path: path.join(root, 'docs/images/social.jpg'), type: 'jpeg', quality: 90 });
}

async function film() {
  const size = { width: 860, height: 640 };
  // On the still wallpaper: drifting folds would make the film ten times as big. Only the app and the line that explains the step.
  const page = await open({ viewport: size, deviceScaleFactor: 1 },
    `.wall,.menubar,.pitch,.steps,.tap,main>:not(.hero),footer{display:none!important}.hero{display:block!important;height:${size.height}px!important;min-height:0!important}
     .try{position:absolute!important;left:44px!important;bottom:auto!important;top:240px;width:320px!important;padding:0!important}.try p{font-size:27px!important;line-height:1.3;font-weight:600;letter-spacing:-.015em}
     .screen{position:absolute!important;inset:0 0 0 auto!important;width:480px!important;height:auto!important}`);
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
  await page.waitForTimeout(5 * 6500 + 400);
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
