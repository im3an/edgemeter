#!/usr/bin/env node
// Takes the pictures in docs/images from the preview page, so that they always show the real interface.
//   node preview/build.mjs && node scripts/screenshots.mjs [name ...]
// The pictures of the website are taken on the light wallpaper too: name-light.
// Needs Playwright with Chromium. Everything in the pictures is sample data.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/images');
const page = pathToFileURL(path.join(root, 'dist/preview/index.html')).href;

const CROP = { x: 1000, y: 0, width: 440, height: 700 }; // the right edge of the screen
const WIDE = { x: 400, y: 0, width: 1040, height: 600 };
/** name: [buttons of the preview to press, picture area, wait after the last one] */
const SHOTS = {
  hero: [['Right edge', 'Several', 'Card'], WIDE, 1800],
  card: [['Card'], CROP, 1800],
  sessions: [['Several'], CROP, 2400],
  permission: [['File change'], CROP, 3600],
  board: [['Project board'], CROP, 4200],
  project: [['Project card'], CROP, 3400],
  insights: [['Heatmap'], CROP, 2600],
  settings: [['Settings'], CROP, 1800],
  mcp: [['MCP servers'], CROP, 1800],
  notch: [['Notch', 'Card'], { x: 360, y: 0, width: 720, height: 310 }, 1800],
  prompt: [['Quick prompt'], CROP, 1800],
  update: [['New version'], { x: 1000, y: 0, width: 440, height: 340 }, 1800],
  floating: [['Pull one out'], CROP, 2600],
};

mkdirSync(out, { recursive: true });
const LIGHT = ['sessions', 'permission', 'board', 'insights', 'notch'];
const all = [...Object.entries(SHOTS).map(([name, shot]) => [name, shot, 'dark']), ...LIGHT.map((name) => [`${name}-light`, SHOTS[name], 'light'])];
const wanted = process.argv.slice(2);
const browser = await chromium.launch();
await Promise.all(all.filter(([name]) => !wanted.length || wanted.includes(name)).map(async ([name, [presses, clip, wait], colorScheme]) => {
  const tab = await browser.newPage({ viewport: { width: 1440, height: 810 }, deviceScaleFactor: 2, locale: 'en-GB', colorScheme });
  tab.on('pageerror', (error) => { console.error(`${name}: ${error.message}`); process.exitCode = 1; });
  await tab.goto(page);
  // Only the desktop: the controls of the preview are pressed, not shown.
  await tab.addStyleTag({ content: '.p-side{display:none!important}.p-desk{grid-template:34px minmax(0,1fr)/minmax(0,1fr)!important}.p-desk .p-bar,.p-desk .p-notch{grid-area:1/1!important}.p-desk .p-screen{grid-area:1/1/3/2!important}.p-desk:not([data-place=notch]) .p-screen{grid-area:2/1!important}#now{display:none}' });
  await tab.waitForTimeout(1200);
  for (const press of presses) {
    await tab.locator('.p-side').getByRole('button', { name: press, exact: true, includeHidden: true }).last().evaluate((b) => b.click());
    await tab.waitForTimeout(900);
  }
  await tab.waitForTimeout(wait);
  await tab.screenshot({ path: path.join(out, `${name}.jpg`), type: 'jpeg', quality: 88, clip });
  await tab.close();
}));
await browser.close();
