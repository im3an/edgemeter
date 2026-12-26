// One host for the sidebar at the edge and the island at the notch.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { loadPlaywright, openPage, serve } from './browser.mjs';

const playwright = await loadPlaywright();
const skip = playwright ? false : 'playwright is not installed';
let browser;
let server;
before(async () => {
  if (skip) return;
  browser = await playwright.chromium.launch();
  server = await serve();
});
after(async () => { await browser?.close(); server?.close(); });

test('choosing the notch in the settings swaps them live, and back again, leaving nothing behind', { skip }, async (t) => {
  const page = await openPage(browser, server.url, { width: 640 });
  t.after(() => page.context().close());
  await page.evaluate(() => { window.mock.sidebar.goto('rail'); });
  await page.waitForTimeout(900);
  await page.evaluate(() => window.mock.set({ settings: { place: 'notch' } }));
  await page.waitForFunction(() => document.querySelector('#stage').classList.contains('notch-stage'));
  assert.equal(await page.locator('#stage .grip').count(), 0);
  assert.equal(await page.evaluate(() => document.querySelector('#stage').classList.contains('edge-stage')), false);
  await page.waitForTimeout(600);
  await page.evaluate(() => window.mock.set({ settings: { place: 'edge', edge: 'left' } }));
  await page.waitForFunction(() => document.querySelector('#stage').classList.contains('edge-stage'));
  const stage = await page.evaluate(() => { const s = document.querySelector('#stage'); return [s.className, s.dataset.edge, window.mock.inspect().mode]; });
  assert.deepEqual(stage, ['edge-stage', 'left', 'rail'], 'it shows where it is now');
  await page.waitForTimeout(400);
  assert.deepEqual(page.errors, []);
});

test('an island that cannot start leaves the sidebar at the edge', { skip }, async (t) => {
  const context = await browser.newContext({ viewport: { width: 640, height: 760 } });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route('**/notch.js', (route) => route.fulfill({ contentType: 'text/javascript', body: 'export function createNotch() { throw new Error("broken"); }' }));
  await page.goto(`${server.url}?mock=1&place=notch`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  assert.equal(await page.evaluate(() => document.querySelector('#stage').className), 'edge-stage');
  assert.equal(await page.evaluate(() => window.mock.inspect().mode), 'dot');
});
