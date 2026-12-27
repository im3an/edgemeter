#!/usr/bin/env node
// Takes the still pictures of the wallpaper (preview/wallpaper.js): preview/wall.jpg and preview/wall-light.jpg.
// Needs Playwright with Chromium.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { START } from '../preview/wallpaper.js';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = process.argv[2] ?? path.join(root, 'preview');
const times = process.argv.slice(3).map(Number);
const code = Buffer.from(readFileSync(path.join(root, 'preview/wallpaper.js'))).toString('base64');
const browser = await chromium.launch();
const page = await browser.newPage();
for (const [name, light] of [['wall', 0], ['wall-light', 1]]) {
  for (const time of times.length ? times : [START]) {
    const url = await page.evaluate(async ([js, l, t]) => {
      const { createPainter } = await import(`data:text/javascript;base64,${js}`);
      const canvas = Object.assign(document.createElement('canvas'), { width: 1600, height: 1000 });
      createPainter(canvas)(t, l, 0);
      return canvas.toDataURL('image/jpeg', 0.86);
    }, [code, light, time]);
    const bytes = Buffer.from(url.split(',')[1], 'base64');
    writeFileSync(path.join(out, `${name}${times.length ? `-${time}` : ''}.jpg`), bytes);
    console.log(name, time, `${Math.round(bytes.length / 1024)} KB`);
  }
}
await browser.close();
