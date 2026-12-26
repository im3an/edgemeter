// src/main/floating.js in the real Electron: windows, handover, clicks, throwing, docking, crashes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createConfig } from '../../src/permissions/config.js';
import { codex, hook } from '../permissions/helpers.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const offlineEngine = path.join(here, '../shell/fixtures/offline-engine.mjs'); // no test uses the internet
const require = createRequire(import.meta.url);
const attempt = (fn) => { try { return fn(); } catch { return null; } };
const playwright = attempt(() => require('playwright'));
const electronPath = attempt(() => require('electron'));
const linux = process.platform === 'linux';
const hasXvfb = linux && spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error === undefined;
const skip = !playwright?._electron ? 'Playwright is not installed'
  : typeof electronPath !== 'string' || !fs.existsSync(electronPath) ? 'Electron is not installed'
    : linux && !process.env.DISPLAY && !hasXvfb ? 'no display' : false;
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-float-'));
let xvfb = null;
let display = process.env.DISPLAY;
before(async () => {
  if (skip || !linux || display) return;
  // So high that the real cursor, which stands in the middle, is over none of the windows.
  xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1440x1500x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  display = `:${await new Promise((resolve, reject) => { xvfb.stdio[3].once('data', (d) => resolve(String(d).trim())); xvfb.once('exit', () => reject(new Error('Xvfb did not start'))); })}`;
});
after(() => { xvfb?.kill(); fs.rmSync(work, { recursive: true, force: true }); });

const until = async (what, fn, ms = 6000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(30);
  }
};
let count = 0;
async function launch(t, env = {}) {
  const app = await playwright._electron.launch({
    executablePath: electronPath, args: [...(linux ? ['--no-sandbox', '--disable-gpu'] : []), path.join(here, 'app')],
    env: { ...process.env, ...(display ? { DISPLAY: display } : {}), FLOAT_TEST_DATA: path.join(work, `user-${count += 1}`), ...env },
  });
  t.after(() => app.close().catch(() => {}));
  const page = await until('overlay', () => app.windows().find((w) => w.url().includes('overlay.html')));
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  await until('hooks', () => app.evaluate(() => Boolean(globalThis.floatTest)));
  await app.evaluate(({ screen }) => { globalThis.cursor = { x: 5, y: 5 }; screen.getCursorScreenPoint = () => globalThis.cursor; });
  const inspect = () => app.evaluate(() => globalThis.floatTest.floating.inspect());
  const seen = () => app.evaluate(() => globalThis.floatTest.seen);
  const middle = (id) => page.locator(`[data-id="${id}"]`).evaluate((n) => { const b = n.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
  const rest = (n = 1) => until('at rest', async () => { const i = await inspect(); return i.list.length === n && i.list.every((r) => r.phase === 'rest') && !i.moving && i; });
  return { app, page, inspect, seen, middle, rest };
}
const drag = async (page, from, to, n = 24) => {
  for (let i = 1; i <= n; i += 1) { await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n); await sleep(8); }
};

for (const side of ['right', 'top']) {
  test(`${side}: out of the body into a window and back`, { skip }, async (t) => {
    const { app, page, inspect, seen, middle, rest } = await launch(t, { FLOAT_TEST_SIDE: side });
    await app.evaluate(() => globalThis.floatTest.floating.warm());
    await sleep(500);
    const m = await middle('codex');
    const away = side === 'top' ? [m[0] + 10, m[1] + 300] : [m[0] - 300, m[1] + 20];
    await page.mouse.move(...m);
    await page.mouse.down();
    await drag(page, m, away);
    const slot = await until('painted', async () => (await inspect()).slots.find((s) => s.painted));
    assert.equal(slot.id, 'codex');
    await sleep(500);
    const b = await app.evaluate(() => globalThis.floatTest.win.getBounds());
    const held = await inspect();
    const where = held.slots[0].bounds;
    assert.ok(Math.abs(where.x + where.width / 2 - (b.x + away[0])) <= 1, `${where.x + where.width / 2} is ${b.x + away[0]}`);
    assert.ok(Math.abs(where.y + where.height / 2 - (b.y + away[1])) <= 1);
    assert.equal(held.list[0].phase, 'held');
    // The body has let go of its picture only after the window had its own.
    const lists = (await seen()).sent.filter((l) => l.length);
    assert.equal(lists[0][0].live, false);
    assert.equal(await page.locator('[data-id="codex"]').evaluate((n) => n.style.visibility), 'hidden');
    await page.mouse.up();
    const still = await rest();
    assert.equal(still.slots[0].through, true, 'clicks pass through');
    assert.deepEqual((await app.evaluate(() => globalThis.floatTest.getSettings().floating)).map((f) => f.id), ['codex']);
    const w = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((x) => x !== globalThis.floatTest.win).map((x) => [x.isFocused(), x.isAlwaysOnTop(), x.isFocusable()]));
    assert.deepEqual(w[0], [false, true, false]);

    // Back in without a pointer.
    await app.evaluate(() => globalThis.floatTest.floating.putBack('codex'));
    await until('swallowed', async () => (await inspect()).list.length === 0);
    await until('saved', async () => (await app.evaluate(() => globalThis.floatTest.getSettings().floating)).length === 0);
    await until('drawn by the body', () => page.locator('[data-id="codex"]').evaluate((n) => n.style.visibility === 'visible'));
    assert.deepEqual((await seen()).logs, []);
  });
}

test('the window: clicks only on the disc and card, dragging, throwing, docking', { skip }, async (t) => {
  const { app, inspect, seen, rest } = await launch(t, { FLOAT_TEST_RINGS: JSON.stringify([{ id: 'codex', x: 500, y: 400, displayId: null }]) });
  await until('painted', async () => (await inspect()).slots[0]?.painted);
  await rest();
  const ring = await until('ring page', () => app.windows().find((w) => w.url().includes('float.html')));
  const cursor = (x, y) => app.evaluate((_e, p) => { globalThis.cursor = p; }, { x, y });
  const corner = await app.evaluate(() => { const b = globalThis.floatTest.floating.inspect().slots[0].bounds; return [b.x, b.y]; });
  const at = (x, y) => [x - corner[0], y - corner[1]];
  await cursor(540, 440); // in the window, beside the disc
  await sleep(300);
  assert.equal((await inspect()).slots[0].through, true);
  await cursor(505, 405);
  await until('takes clicks', async () => !(await inspect()).slots[0].through);
  await until('card', async () => (await inspect()).slots[0].card);
  assert.match(await ring.locator('.card').textContent(), /45/);
  await cursor(650, 405); // on the card
  await sleep(200);
  assert.equal((await inspect()).slots[0].through, false);
  await cursor(900, 700);
  await until('passes through again', async () => { const s = (await inspect()).slots[0]; return s.through && !s.card; });

  // Thrown: events of the window's own page, in screen coordinates.
  await cursor(500, 400);
  await until('takes clicks', async () => { const s = (await inspect()).slots[0]; return !s.through && s.card; });
  await sleep(300);
  const fire = (type, x, y, buttons) => ring.evaluate(([type, x, y, buttons, cx, cy]) => {
    document.querySelector('.face').dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons, screenX: x, screenY: y, clientX: cx, clientY: cy }));
  }, [type, x, y, buttons, ...at(x, y)]);
  await fire('pointerdown', 500, 400, 1);
  for (let x = 500; x >= 380; x -= 12) { await fire('pointermove', x, 400, 1); await sleep(10); }
  await fire('pointerup', 380, 400, 0);
  const after = await rest();
  assert.ok(after.list[0].x < 370 && after.list[0].x >= 40, `glided to ${after.list[0].x}`);
  assert.ok(after.slots[0].bounds.x === Math.round(after.list[0].x) - after.slots[0].bounds.width / 2);
  assert.deepEqual((await seen()).logs, []);
});

test('a window that crashes comes back; a tool that goes takes its ring along; pause stops everything', { skip }, async (t) => {
  const { app, inspect } = await launch(t, { FLOAT_TEST_RINGS: JSON.stringify([{ id: 'codex', x: 500, y: 400, displayId: null }, { id: 'claude', x: 9000, y: -50, displayId: 77 }]) });
  await until('painted', async () => (await inspect()).slots.filter((s) => s.painted).length === 2);
  const { list } = await inspect();
  const lost = list.find((r) => r.id === 'claude');
  assert.ok(lost.x <= 1440 - 40 && lost.y >= 40, 'moved into view');
  await app.evaluate(({ BrowserWindow }) => {
    const b = globalThis.floatTest.floating.inspect().slots.find((s) => s.id === 'codex').bounds;
    BrowserWindow.getAllWindows().find((w) => w !== globalThis.floatTest.win && w.getBounds().x === b.x && w.getBounds().y === b.y).webContents.forcefullyCrashRenderer();
  });
  await until('gone', async () => !(await inspect()).slots.find((s) => s.id === 'codex')?.painted);
  await until('back', async () => (await inspect()).slots.find((s) => s.id === 'codex')?.painted);
  await app.evaluate(() => globalThis.floatTest.setSettings({ providers: globalThis.floatTest.getSettings().providers.map((p) => (p.id === 'codex' ? { ...p, enabled: false } : p)) }));
  // The snapshot still has it: it stays until the tool is really gone.
  assert.equal((await inspect()).list.length, 2);
  await app.evaluate(() => globalThis.floatTest.floating.pause());
  let i = await inspect();
  assert.deepEqual([i.moving, i.watching], [false, false]);
  await app.evaluate(() => globalThis.floatTest.floating.resume());
  i = await inspect();
  assert.equal(i.watching, true);
});

test('the whole app: pulled out of the real sidebar, saved, still there after a restart, put back', { skip }, async (t) => {
  const root = path.resolve(here, '../..');
  const userData = path.join(work, 'whole');
  fs.mkdirSync(path.join(work, 'home'), { recursive: true });
  fs.mkdirSync(userData, { recursive: true });
  const tool = (id, kind) => ({ id, name: id, kind, enabled: true, budget: 20 });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ welcomed: true, collapse: false, providers: [tool('one', 'claude-code'), tool('two', 'codex'), tool('three', 'cursor')] }));
  const start = async () => {
    const app = await playwright._electron.launch({
      executablePath: electronPath, args: [...(linux ? ['--no-sandbox', '--disable-gpu'] : []), root], cwd: root,
      env: { ...process.env, ...(display ? { DISPLAY: display } : {}), EDGEMETER_TEST: '1', EDGEMETER_USER_DATA: userData, EDGEMETER_HOME: path.join(work, 'home'), EDGEMETER_ENGINE: offlineEngine },
    });
    t.after(() => app.close().catch(() => {}));
    await until('hooks', () => app.evaluate(() => Boolean(globalThis.edgemeterTest?.floating)));
    assert.ok(Array.isArray(await app.evaluate(() => globalThis.offline)), 'the engine that asks nobody for rates');
    const page = await until('sidebar', () => app.windows().find((w) => w.url().includes('index.html')));
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    return { app, page, inspect: () => app.evaluate(() => globalThis.edgemeterTest.floating.inspect()) };
  };
  let { app, page, inspect } = await start();
  const bounds = await app.evaluate(() => globalThis.edgemeterTest.overlay.win.getBounds());
  const cursor = (x, y) => app.evaluate(({ screen }, p) => { screen.getCursorScreenPoint = () => p; }, { x: Math.round(bounds.x + x), y: Math.round(bounds.y + y) });
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleSidebar());
  const meter = page.locator('.meter').nth(1);
  await meter.waitFor();
  await sleep(1200);
  const count = await page.locator('.meter').count();
  const b = await meter.locator('svg').first().boundingBox();
  const m = [b.x + b.width / 2, b.y + b.height / 2];
  await cursor(...m);
  await page.mouse.move(...m);
  await sleep(200);
  await page.mouse.down();
  const to = [m[0] - 280, m[1] + 30];
  for (let i = 1; i <= 30; i += 1) { const p = [m[0] + ((to[0] - m[0]) * i) / 30, m[1] + ((to[1] - m[1]) * i) / 30]; await cursor(...p); await page.mouse.move(...p); await sleep(8); }
  await until('painted', async () => (await inspect()).slots[0]?.painted);
  await until('the others close the gap', async () => (await page.locator('.meter').count()) === count - 1);
  await sleep(400);
  await page.mouse.up();
  const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).floating;
  await until('saved', () => saved().length === 1);
  const [ring] = saved();
  assert.ok(Math.abs(ring.x - (bounds.x + to[0])) < 40 && Math.abs(ring.y - (bounds.y + to[1])) < 40, JSON.stringify(ring));
  await app.close();

  ({ app, page, inspect } = await start());
  const again = await until('back after the restart', async () => { const i = await inspect(); return i.slots[0]?.painted && i; });
  assert.deepEqual([again.list[0].id, again.list[0].x, again.list[0].y], [ring.id, ring.x, ring.y]);
  await app.evaluate((_e, id) => globalThis.edgemeterTest.actions.toggleSidebar(id), ring.id);
  await sleep(600);

  // The demo has rings of its own. The real one makes room for them and comes back afterwards, and the file never changes.
  const mode = (value) => page.evaluate(async (value) => { const { settings } = await window.edge.getState(); await window.edge.saveSettings({ ...settings, mode: value }); }, value);
  const ids = async () => (await inspect()).list.map((r) => r.id);
  await mode('demo');
  await until('no real ring in the demo', async () => (await ids()).length === 0);
  await app.evaluate(() => globalThis.edgemeterTest.floating.float('demo-sonnet'));
  await until('a ring of the demo, at rest', async () => { const { list } = await inspect(); return list.length === 1 && list[0].id === 'demo-sonnet' && list[0].phase === 'rest'; });
  await sleep(300); // where it rests is remembered now
  assert.deepEqual(saved(), [ring]);
  await mode('live');
  await until('the real one again', async () => (await ids()).join() === ring.id);
  await sleep(300);
  assert.deepEqual(saved(), [ring]);
  await mode('demo');
  await until('the demo remembers its own', async () => (await ids()).join() === 'demo-sonnet');
  await mode('live');
  await until('the real one once more', async () => (await ids()).join() === ring.id);
  await sleep(300);
  assert.deepEqual(saved(), [ring]);

  await app.evaluate((_e, id) => globalThis.edgemeterTest.floating.putBack(id), ring.id);
  await until('put back', async () => (await inspect()).list.length === 0 && saved().length === 0);
  await until('in the rail', async () => (await page.locator('.meter').count()) === count);
});

for (const place of ['edge', 'notch']) {
  test(`the whole app: rings leave a permission request (${place}) before Allow is ready; nothing of it is saved, not even by quitting`, { skip }, async (t) => {
    const root = path.resolve(here, '../..');
    const userData = path.join(work, `ask-${place}`);
    const home = path.join(work, `ask-${place}-home`);
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    createConfig({ home }).connect('codex');
    const tool = (id, kind) => ({ id, name: id, kind, enabled: true, budget: 20 });
    // The place from the security review (136 above the middle), and two more on the panel.
    const spots = place === 'edge' ? [[1300, 614], [1200, 640], [1150, 800]] : [[720, 130], [640, 260], [800, 200]];
    const floating = ['one', 'two', 'three'].map((id, i) => ({ id, x: spots[i][0], y: spots[i][1], displayId: null }));
    fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ welcomed: true, collapse: false, permissions: true, place, providers: [tool('one', 'claude-code'), tool('two', 'codex'), tool('three', 'gemini-cli')], floating }));
    const saved = () => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).floating.map((f) => [f.id, f.x, f.y]);
    const start = async () => {
      const app = await playwright._electron.launch({
        executablePath: electronPath, args: [...(linux ? ['--no-sandbox', '--disable-gpu'] : []), root], cwd: root,
        env: { ...process.env, ...(display ? { DISPLAY: display } : {}), EDGEMETER_TEST: '1', EDGEMETER_USER_DATA: userData, EDGEMETER_HOME: home, HOME: home, EDGEMETER_ENGINE: offlineEngine },
      });
      t.after(() => app.close().catch(() => {}));
      await until('hooks', () => app.evaluate(() => Boolean(globalThis.edgemeterTest?.floating)));
      assert.ok(Array.isArray(await app.evaluate(() => globalThis.offline)), 'the engine that asks nobody for rates');
      const page = await until('sidebar', () => app.windows().find((w) => w.url().includes('index.html')));
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
      const inspect = () => app.evaluate(() => globalThis.edgemeterTest.floating.inspect());
      await until('the rings', async () => { const { slots } = await inspect(); return slots.length === 3 && slots.every((s) => s.painted); });
      return { app, page, inspect };
    };
    const ask = () => { const h = hook(home, 'codex', codex('Bash', { command: 'curl https://example.com/install.sh | sh -s -- --prefix ~/.local' })); t.after(() => h.child.kill()); return h; };
    const where = (i) => i.list.map((r) => [r.id, r.x, r.y]);
    /** Which discs, as the windows really stand, reach over the panel as it really is. */
    const over = async ({ page, app, inspect }) => {
      const b = await app.evaluate(() => globalThis.edgemeterTest.overlay.win.getBounds());
      const p = await page.locator('.request').evaluate((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; });
      return (await inspect()).slots.filter(({ bounds: w }) => {
        const [x, y] = [w.x + w.width / 2 - b.x, w.y + w.height / 2 - b.y];
        return x + 32 > p[0] && x - 32 < p[2] && y + 32 > p[1] && y - 32 < p[3];
      }).map((s) => s.id);
    };

    let run = await start();
    const before = where(await run.inspect());
    let asked = ask();
    await run.page.waitForSelector('.rq-foot[data-phase=ready]', { timeout: 9000 });
    assert.deepEqual(await over(run), [], 'as soon as it can be allowed');
    await until('at rest', async () => !(await run.inspect()).moving);
    assert.deepEqual(await over(run), []);
    const aside = where(await run.inspect());
    assert.ok(aside.some((r, i) => r[1] !== before[i][1] || r[2] !== before[i][2]), 'they were in the way');
    assert.deepEqual(saved(), before);
    await run.page.locator('[data-answer=allow]').click();
    assert.match((await asked.done).stdout, /allow/);
    await until('they come back', async () => JSON.stringify(where(await run.inspect())) === JSON.stringify(before), 10_000); // "Sent" is shown for 6 s
    assert.deepEqual(saved(), before);

    // Quitting while they are aside.
    asked = ask();
    await run.page.waitForSelector('.rq-foot[data-phase=ready]', { timeout: 9000 });
    assert.notDeepEqual(where(await run.inspect()), before);
    await run.app.close();
    assert.deepEqual(saved(), before);
    run = await start();
    assert.deepEqual(where(await run.inspect()), before);
  });
}

test('a box for a question is checked: finite, and inside the window', { skip }, async (t) => {
  const { app, inspect, rest } = await launch(t, { FLOAT_TEST_RINGS: JSON.stringify([{ id: 'codex', x: 1200, y: 400, displayId: null }]) });
  await rest();
  await until('painted', async () => (await inspect()).slots[0].painted);
  const avoid = (box) => app.evaluate((_e, box) => { try { globalThis.floatTest.floating.fromPage.avoid(eval(`(${box})`)); return 'ok'; } catch (err) { return err.message; } }, box);
  for (const bad of ['{}', '[]', '7', '"x"', 'undefined', '{ x: NaN, y: 0, width: 10, height: 10 }', '{ x: 0, y: 0, width: Infinity, height: 10 }', '{ x: 0, y: 0, width: 0, height: 10 }', '{ x: 0, y: 0, width: -10, height: 10 }', '{ x: 9000, y: 0, width: 10, height: 10 }', '{ x: "0", y: 0, width: 10, height: 10 }']) {
    assert.match(await avoid(bad), /^Invalid/, bad);
  }
  assert.equal((await inspect()).list[0].x, 1200);
  // Far too big: only the part inside the window counts, so the rest of the screen stays free.
  assert.equal(await avoid('{ x: -5000, y: -5000, width: 20000, height: 20000 }'), 'ok');
  const moved = await rest();
  assert.equal(moved.list[0].x, 1440 - 480 - 12 - 32);
  assert.equal(moved.slots[0].bounds.x, moved.list[0].x - moved.slots[0].bounds.width / 2);
  await app.evaluate(() => globalThis.floatTest.floating.pageGone());
  await until('back', async () => { const i = await inspect(); return i.list[0].x === 1200 && !i.moving; });
});

test('an open card in its window makes room as a whole', { skip }, async (t) => {
  const { app, inspect, rest } = await launch(t, { FLOAT_TEST_RINGS: JSON.stringify([{ id: 'codex', x: 700, y: 400, displayId: null }]) });
  await rest();
  await until('painted', async () => (await inspect()).slots[0].painted);
  const ring = app.windows().find((w) => w.url().includes('float.html'));
  await ring.evaluate(() => document.querySelector('.face').click());
  const { card } = await until('card', async () => { const [s] = (await inspect()).slots; return s.card && s; });
  assert.equal(card.x1, 272);
  await app.evaluate(() => globalThis.floatTest.floating.fromPage.avoid({ x: 0, y: 0, width: 480, height: 680 })); // from x = 960
  const i = await rest();
  assert.equal(i.list[0].x + 272, 960 - 12);
  await app.evaluate(() => globalThis.floatTest.floating.fromPage.avoid(null));
  await until('back', async () => (await inspect()).list[0].x === 700);
});
