// Starts the real Electron app with a stub page and a stub engine, and once with the real ones.
// Skipped when Playwright or a display is missing. On Linux an Xvfb is started if there is no display.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const attempt = (fn) => { try { return fn(); } catch { return null; } };

const playwright = attempt(() => require('playwright'));
const electronPath = attempt(() => require('electron'));
const linux = process.platform === 'linux';
const hasXvfb = linux && spawnSync('Xvfb', ['-help'], { stdio: 'ignore' }).error === undefined;
const skip = !playwright?._electron ? 'Playwright is not installed'
  : typeof electronPath !== 'string' || !fs.existsSync(electronPath) ? 'Electron is not installed'
    : linux && !process.env.DISPLAY && !hasXvfb ? 'no display' : false;

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-e2e-'));
let xvfb = null;
let display = process.env.DISPLAY;

before(async () => {
  if (skip || !linux || display) return;
  xvfb = spawn('Xvfb', ['-displayfd', '3', '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe'] });
  display = `:${await new Promise((resolve, reject) => {
    xvfb.stdio[3].once('data', (d) => resolve(String(d).trim()));
    xvfb.once('exit', () => reject(new Error('Xvfb did not start')));
  })}`;
});
after(() => {
  xvfb?.kill();
  fs.rmSync(work, { recursive: true, force: true });
});

const until = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await Promise.resolve().then(fn).catch(() => null);
    if (value) return value;
    if (Date.now() > end) assert.fail(`timed out: ${what}`);
    await sleep(50);
  }
};

let count = 0;
const newDir = () => path.join(work, `user-${(count += 1)}`);

const offlineEngine = path.join(here, 'fixtures/offline-engine.mjs');
async function launch(t, { userData = newDir(), stubs = true, env = {}, args = [], home = path.join(work, 'home'), realPermissions = false, ready = stubs } = {}) {
  fs.mkdirSync(home, { recursive: true });
  const app = await playwright._electron.launch({
    executablePath: electronPath,
    args: [...(linux ? ['--no-sandbox', '--disable-gpu'] : []), ...args, root],
    cwd: root,
    env: {
      ...process.env, ...(display ? { DISPLAY: display } : {}),
      EDGEMETER_TEST: '1', EDGEMETER_USER_DATA: userData, EDGEMETER_HOME: home,
      EDGEMETER_ENGINE: offlineEngine,
      ...(stubs ? { EDGEMETER_RENDERER_DIR: path.join(here, 'fixtures/renderer'), EDGEMETER_ENGINE: path.join(here, 'fixtures/engine.mjs'),
        ...(realPermissions ? {} : { EDGEMETER_PART_PERMISSIONS: path.join(here, 'fixtures/permissions.mjs') }), EDGEMETER_PART_QUICK_ACTIONS: path.join(here, 'fixtures/actions.mjs') } : {}),
      ...env,
    },
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await app.close().catch(() => {});
  };
  t.after(close);
  await until('test hooks', () => app.evaluate(() => Boolean(globalThis.edgemeterTest)));
  const page = await until('the page', () => app.windows().find((w) => w.url().endsWith('/index.html'))); // others are floating rings
  if (ready) await page.waitForFunction(() => window.seen?.ready);
  const setCursor = (x, y) => app.evaluate(({ screen }, p) => { screen.getCursorScreenPoint = () => p; }, { x, y });
  const guard = () => app.evaluate(() => globalThis.edgemeterTest.overlay.guard.state());
  const readSettings = () => JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  return { app, page, close, userData, home, setCursor, guard, readSettings };
}

test('window, bridge and page isolation', { skip }, async (t) => {
  const { app, page } = await launch(t);

  const w = await app.evaluate(({ BrowserWindow, screen }) => {
    const all = BrowserWindow.getAllWindows();
    const win = all[0];
    return {
      count: all.length, bounds: win.getBounds(), workArea: screen.getPrimaryDisplay().workArea, visible: win.isVisible(),
      focused: win.isFocused(), top: win.isAlwaysOnTop(), resizable: win.isResizable(), prefs: win.webContents.getLastWebPreferences(),
    };
  });
  assert.equal(w.count, 1);
  assert.equal(w.bounds.width, 480);
  assert.equal(w.bounds.height, Math.min(760, w.workArea.height));
  assert.equal(w.bounds.x + w.bounds.width, w.workArea.x + w.workArea.width);
  assert.ok(w.bounds.y >= w.workArea.y && w.bounds.y + w.bounds.height <= w.workArea.y + w.workArea.height);
  assert.deepEqual([w.visible, w.focused, w.top, w.resizable], [true, false, true, false]);
  assert.deepEqual([w.prefs.contextIsolation, w.prefs.sandbox, w.prefs.nodeIntegration, w.prefs.webviewTag], [true, true, false, false]);

  const p = await page.evaluate(() => ({
    url: location.href, keys: Object.keys(window.edge).sort(), require: typeof window.require, process: typeof window.process, seen: window.seen,
  }));
  assert.equal(p.url, 'edge://app/renderer/index.html');
  assert.deepEqual(p.keys, ['answerRequest', 'checkMcp', 'clearHistory', 'clearProjects', 'connectClaudeLimits', 'connectHiggsfield', 'connectMcp', 'connectPermissions', 'copyText',
    'disconnectClaudeLimits', 'disconnectHiggsfield', 'disconnectMcp', 'disconnectPermissions', 'drag', 'dragMedia', 'floatAvoid', 'floatDock', 'floatEnd', 'floatMove', 'floatStart',
    'getInsights', 'getMcp', 'getProject', 'getProjects', 'getPromptTargets', 'getRecap', 'getRules', 'getState', 'getWelcome', 'installUpdate', 'listOpeners', 'onCommand', 'onFloating', 'onProjects', 'onRequests', 'onSettings', 'onSnapshot',
    'openExternal', 'openMedia', 'openProject', 'openTool', 'quit', 'refresh', 'removeRule', 'resumeSession', 'saveSettings', 'seenSession', 'setHotkeySuspended', 'setInteractive', 'setKeyboard', 'setMcp', 'setProject', 'setSecret',
    'showMenu', 'startPrompt', 'testProvider']);
  assert.deepEqual([p.require, p.process], ['undefined', 'undefined']);
  const { state } = p.seen;
  assert.deepEqual(Object.keys(state).sort(), ['anchorY', 'boardHotkeyOk', 'claudeLimits', 'displays', 'higgsfield', 'hotkeyOk', 'login', 'mcpServer', 'naturalScroll', 'notch', 'permissions', 'platform', 'promptHotkeyOk', 'requests', 'secretProblems', 'secrets', 'settings', 'snapshot', 'toolFiles', 'update', 'version']);
  assert.equal(state.platform, process.platform);
  assert.equal(state.displays.length, 1);
  assert.ok(state.anchorY > 0 && state.anchorY < w.bounds.height);
  assert.ok(state.snapshot.items.length > 0);
  assert.deepEqual([state.settings.welcomed, state.secretProblems, state.login], [false, {}, { wanted: false, active: false, needsApproval: false }]);
  await page.waitForFunction(() => window.seen.commands.length > 0); // first ever start
  assert.deepEqual(await page.evaluate(() => window.seen.commands), ['welcome']);

  // Paths out of the folder, other origins and network
  const fetches = await page.evaluate(async () => {
    const out = [];
    for (const url of ['../main/main.js', '/shared/..%2fmain/main.js', '/renderer/%2e%2e%2f%2e%2e%2fpackage.json', 'edge://app/package.json', 'https://example.com/', 'file:///etc/passwd']) {
      const script = document.createElement('script');
      out.push(await new Promise((resolve) => {
        script.onload = () => resolve('loaded');
        script.onerror = () => resolve('refused');
        script.src = url;
        document.head.append(script);
      }));
      try { out.push((await fetch(url)).status); } catch { out.push('blocked'); }
    }
    return out;
  });
  assert.ok(fetches.every((r) => r === 'refused' || r === 'blocked'), fetches.join());
  const status = await app.evaluate(async ({ net }) => Promise.all(
    ['edge://app/shared/..%2fmain/main.js', 'edge://app/renderer/%2e%2e%2f%2e%2e%2fpackage.json', 'edge://app/main/main.js', 'edge://app/shared/defaults.js']
      .map(async (u) => (await net.fetch(u)).status)));
  assert.deepEqual(status, [404, 404, 404, 200]);

  const denied = await page.evaluate(async () => {
    const popup = window.open('https://example.com');
    let inline = false;
    const s = document.createElement('script');
    s.textContent = 'window.inlineRan = true';
    document.head.append(s);
    inline = Boolean(window.inlineRan);
    const permission = (await navigator.permissions.query({ name: 'geolocation' })).state;
    location.href = 'https://example.com/';
    await new Promise((r) => { setTimeout(r, 300); });
    return { popup: popup === null, inline, permission, url: location.href };
  });
  assert.deepEqual(denied, { popup: true, inline: false, permission: 'denied', url: 'edge://app/renderer/index.html' });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 1);
});

test('settings are validated, saved, applied and survive a restart; keys never reach the page', { skip }, async (t) => {
  const first = await launch(t);
  const { app, page } = first;
  const result = await page.evaluate(async () => {
    const { settings } = await window.edge.getState();
    return window.edge.saveSettings({ ...settings, edge: 'left', offsetY: 7, period: 'month', warnAt: 70, hotkey: 'Control+Alt+E', nonsense: 1 });
  });
  assert.equal(result.settings.offsetY, 1);
  assert.equal(result.settings.nonsense, undefined);
  assert.equal(result.hotkeyOk, true);
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+E')), true);
  assert.equal(first.readSettings().period, 'month');
  assert.equal(await app.evaluate(() => globalThis.edgemeterTest.overlay.win.getBounds().x), 0);
  const pushed = await page.evaluate(() => window.seen.settings.at(-1));
  assert.equal(pushed.settings.edge, 'left');
  assert.equal(pushed.anchorY, 760);
  assert.ok((await app.evaluate(() => globalThis.fakeEngine.calls)).includes('refresh'));

  for (const hotkey of ['Nonsense+Q', 'E', '+++']) {
    const r = await page.evaluate(async (h) => window.edge.saveSettings({ ...(await window.edge.getState()).settings, hotkey: h }), hotkey);
    assert.equal(r.hotkeyOk, false, hotkey);
  }
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+E')), false);
  for (const bad of [null, 'x', [1]]) await assert.rejects(page.evaluate((v) => window.edge.saveSettings(v), bad));

  const saved = await page.evaluate(() => window.edge.setSecret('openai-api', 'sk-top-secret-1'));
  assert.equal(saved.ok, true, saved.message);
  assert.equal((await page.evaluate(() => window.edge.setSecret('openai-api', 'a\nb'))).ok, false);
  assert.equal((await page.evaluate(() => window.edge.setSecret('../../x', 'abc'))).ok, false);
  const tested = await page.evaluate(() => window.edge.testProvider('openai-api'));
  assert.deepEqual(tested, { ok: true, message: 'key is [key]' });
  await assert.rejects(page.evaluate(() => window.edge.testProvider('unknown')));
  const state = await page.evaluate(() => window.edge.getState());
  assert.deepEqual(state.secrets, { 'openai-api': true });
  assert.ok(!JSON.stringify(state).includes('sk-top'));
  const file = path.join(first.userData, 'secrets.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-top'));
  await first.close();

  const second = await launch(t, { userData: first.userData });
  const again = await second.page.evaluate(() => window.seen.state);
  assert.deepEqual([again.settings.edge, again.settings.warnAt, again.settings.offsetY], ['left', 70, 1]);
  assert.deepEqual(again.secrets, { 'openai-api': true });
  await until('the key is readable again', () => second.app.evaluate(() => globalThis.fakeEngine.secret('openai-api') === 'sk-top-secret-1'));
  await sleep(300);
  assert.deepEqual(await second.page.evaluate(() => window.seen.commands), [], 'offered once');
  await second.close();

  fs.writeFileSync(path.join(first.userData, 'settings.json'), '{"edge": "le');
  const third = await launch(t, { userData: first.userData });
  assert.equal((await third.page.evaluate(() => window.seen.state)).settings.edge, 'right');
  assert.ok(fs.readdirSync(first.userData).some((f) => /^settings\.corrupt-\d+\.json$/.test(f)));
});

test('the welcome panel: offered once to users of 1.0, filled by the engine, and no notifications before it is done', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, providers: [{ kind: 'claude-code', id: 'claude-code', enabled: true, budget: 250 }] }));
  const first = await launch(t, { userData });
  const { app, page } = first;
  await page.waitForFunction(() => window.seen.commands.length > 0);
  assert.deepEqual(await page.evaluate(() => window.seen.commands), ['welcome']);
  assert.equal(first.readSettings().welcomed, false);
  assert.equal(first.readSettings().providers[0].budget, 250);
  assert.deepEqual(await page.evaluate(() => window.edge.getWelcome()), { currency: 'EUR', tools: [], claudeLimits: 'off' });

  const notes = (pct) => app.evaluate(({ Notification }, p) => {
    globalThis.notes ??= [];
    Notification.isSupported = () => true;
    Notification.prototype.show = function show() { globalThis.notes.push(this.title); };
    globalThis.fakeEngine.setPct(p);
    return globalThis.notes;
  }, pct);
  assert.deepEqual(await notes(500), []);
  await page.evaluate(async () => window.edge.saveSettings({ ...(await window.edge.getState()).settings, welcomed: true }));
  assert.equal(first.readSettings().welcomed, true);
  assert.deepEqual(await notes(600), []);
  // A page that does not know the field cannot undo it.
  await page.evaluate(async () => { const { settings } = await window.edge.getState(); delete settings.welcomed; await window.edge.saveSettings(settings); });
  assert.equal(first.readSettings().welcomed, true);
  await first.close();
  const second = await launch(t, { userData });
  await sleep(300);
  assert.deepEqual(await second.page.evaluate(() => window.seen.commands), []);
});

test('plan limits are connected and disconnected in the home the app was given', { skip }, async (t) => {
  const home = path.join(work, 'limits home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const file = path.join(home, '.claude/settings.json');
  fs.writeFileSync(file, '{"a":1}');
  const decoy = path.join(work, 'decoy');
  fs.mkdirSync(decoy, { recursive: true });
  const { app, page } = await launch(t, { env: { EDGEMETER_HOME: home, CLAUDE_CONFIG_DIR: decoy } });
  assert.equal(await app.evaluate(() => globalThis.edgemeterTest.home), home);
  const on = await page.evaluate(() => window.edge.connectClaudeLimits());
  assert.deepEqual([on.ok, on.state], [true, 'on'], on.message);
  assert.match(JSON.parse(fs.readFileSync(file, 'utf8')).statusLine.command, /\.edgemeter\/statusline\.sh/);
  assert.equal((await page.evaluate(() => window.edge.getWelcome())).claudeLimits, 'on');
  const off = await page.evaluate(() => window.edge.disconnectClaudeLimits());
  assert.deepEqual([off.ok, off.state], [true, 'off'], off.message);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a":1}');
  assert.equal((await app.evaluate(() => globalThis.fakeEngine.calls)).filter((c) => c === 'limits').length, 2);
  fs.writeFileSync(file, '{');
  assert.equal((await page.evaluate(() => window.edge.connectClaudeLimits())).ok, false);
  assert.equal((await app.evaluate(() => globalThis.fakeEngine.calls)).filter((c) => c === 'limits').length, 2);
  assert.deepEqual(fs.readdirSync(decoy), []);
});

test('the shortcut pauses for the recorder and always comes back', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const live = () => app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+J'));
  await page.evaluate(async () => window.edge.saveSettings({ ...(await window.edge.getState()).settings, hotkey: 'Control+Alt+J' }));
  assert.equal(await live(), true);
  const suspend = async () => {
    await page.evaluate(() => { window.edge.setKeyboard(true); window.edge.setHotkeySuspended(true); });
    await until('suspended', async () => !(await live()));
  };
  await suspend();
  await page.evaluate(() => window.edge.setHotkeySuspended(false));
  await until('released by the page', live);
  await suspend();
  await page.evaluate(() => window.edge.setKeyboard(false)); // the settings closed
  await until('released with the settings', live);
  await suspend();
  await app.evaluate(() => globalThis.edgemeterTest.overlay.hide());
  await until('released when hidden', live);
  await app.evaluate(() => globalThis.edgemeterTest.overlay.show());
  await suspend();
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.reload());
  await until('released by a reload', live);
  await page.waitForFunction(() => window.seen?.ready);
  await suspend();
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.forcefullyCrashRenderer());
  await until('released by a crash', live);
});

test('a stored key that cannot be read is said so and kept until a new one is saved', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  const file = path.join(userData, 'secrets.json');
  const damaged = { version: 1, secrets: { 'openai-api': Buffer.from('not encrypted here').toString('base64') } };
  fs.writeFileSync(file, JSON.stringify(damaged));
  const { app, page } = await launch(t, { userData });
  const problems = () => page.evaluate(async () => (await window.edge.getState()).secretProblems);
  await until('problem', async () => /cannot be read/.test((await problems())['openai-api']));
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), damaged);
  assert.match(await app.evaluate(() => { try { return globalThis.fakeEngine.secret('openai-api'); } catch (err) { return `${err.code}: ${err.message}`; } }), /^secret: .*cannot be read/);
  assert.equal((await page.evaluate(() => window.edge.setSecret('openai-api', 'sk-new-key'))).ok, true);
  assert.deepEqual(await problems(), {});
});

test('without a secure key storage nothing is written', { skip: skip || (linux ? false : 'Linux only') }, async (t) => {
  const { app, page, userData } = await launch(t);
  await app.evaluate(({ safeStorage }) => { safeStorage.isAsyncEncryptionAvailable = async () => false; });
  const r = await page.evaluate(() => window.edge.setSecret('openai-api', 'sk-top-secret-1'));
  assert.equal(r.ok, false);
  assert.equal(fs.existsSync(path.join(userData, 'secrets.json')), false);
});

test('clicks pass through except while the pointer is on the sidebar', { skip }, async (t) => {
  const { app, page, setCursor, guard } = await launch(t);
  const b = await app.evaluate(({ BrowserWindow }) => {
    const win = globalThis.edgemeterTest.overlay.win;
    globalThis.ignoreCalls = [];
    const original = win.setIgnoreMouseEvents.bind(win);
    win.setIgnoreMouseEvents = (...args) => { globalThis.ignoreCalls.push(args); original(...args); };
    return win.getBounds();
  });
  const calls = () => app.evaluate(() => globalThis.ignoreCalls);
  await setCursor(10, 10);
  assert.equal((await guard()).interactive, false);

  // The page hears about a pointer it gets no native events for.
  await setCursor(b.x + 470, b.y + 300);
  await page.waitForFunction(() => window.seen.moves.some(([x, y]) => x === 470 && y === 300));
  await page.evaluate(() => window.edge.setInteractive(true));
  await until('interactive', async () => (await guard()).interactive);
  await sleep(500);
  assert.equal((await guard()).interactive, true);
  assert.deepEqual((await calls()).at(-1), [false]);

  // The page never says false: leaving is enough.
  await setCursor(10, 10);
  await until('pass-through after leaving', async () => !(await guard()).interactive, 1500);
  assert.deepEqual((await calls()).at(-1), [true, { forward: true }]);
  await page.waitForFunction(() => window.seen.leaves > 0);
  await setCursor(b.x + 470, b.y + 300);
  await until('interactive again', async () => (await guard()).interactive, 1500);

  // The page hangs.
  await page.evaluate(() => { setTimeout(() => { const end = Date.now() + 6000; while (Date.now() < end); }, 0); });
  await until('pass-through while hung', async () => !(await guard()).interactive, 5500);
  await until('back when it answers', async () => (await guard()).interactive);

  // Reload
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.reload());
  await until('pass-through after a reload', async () => !(await guard()).interactive);
  assert.deepEqual((await calls()).at(-1), [true, { forward: true }]);
  assert.equal((await guard()).wanted, false);
});

test('a crashed page passes clicks through and comes back', { skip }, async (t) => {
  const { app, page, setCursor, guard } = await launch(t);
  const b = await app.evaluate(() => globalThis.edgemeterTest.overlay.win.getBounds());
  await setCursor(b.x + 470, b.y + 300);
  await page.evaluate(() => { window.edge.setInteractive(true); window.edge.setKeyboard(true); });
  await until('interactive', async () => (await guard()).interactive);
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.forcefullyCrashRenderer());
  await until('pass-through', async () => !(await guard()).interactive, 2000);
  await until('page is back', () => app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents
    .executeJavaScript('Boolean(window.seen?.ready)')));
  const g = await guard();
  assert.deepEqual([g.interactive, g.wanted], [false, false]);
  assert.equal(await app.evaluate(() => globalThis.edgemeterTest.overlay.win.isVisible()), true);
});

test('the engine reaches encrypted addresses and this computer, also through redirects, and nothing else', { skip }, async (t) => {
  const server = http.createServer((req, res) => {
    if (req.url === '/away') res.writeHead(302, { location: 'http://example.com/' }).end();
    else if (req.url === '/near') res.writeHead(302, { location: '/ok' }).end();
    else res.end(`${req.headers['user-agent']} ${req.headers['x-api-key']}`);
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => server.close());
  const { app } = await launch(t);
  const get = (url, options) => app.evaluate(async (_e, [u, o]) => {
    try { return await (await globalThis.fakeEngine.fetch(u, o)).text(); } catch { return 'failed'; }
  }, [url, options]);
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.match(await get(`${base}/ok`, { headers: { 'x-api-key': 'k1' } }), /^EdgeMeter\/\S+ k1$/);
  assert.match(await get(`${base}/near`, { redirect: 'follow' }), /^EdgeMeter/);
  assert.equal(await get(`${base}/near`, { redirect: 'error' }), 'failed');
  assert.equal(await get(`${base}/away`, { redirect: 'follow' }), 'failed');
  assert.equal(await get('http://example.com/', {}), 'failed');
});

test('Chromium itself contacts nobody', { skip }, async (t) => {
  const file = path.join(work, 'net-log.json');
  const { close } = await launch(t, { args: [`--log-net-log=${file}`] }); // the stub engine makes no requests
  await sleep(1500);
  await close();
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(text.includes('"events"'));
  assert.deepEqual([...new Set(text.match(/\b(?:https?|wss?):\/\/[^/"\\]+/g))], []);
});

test('dragging moves the window, clamps, and is saved at the end', { skip }, async (t) => {
  const { app, page, readSettings } = await launch(t);
  const area = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
  const before = readSettings().offsetY;
  const centre = area.y + before * area.height;
  await page.evaluate(([y]) => {
    window.edge.drag('move', 5); // without a start: ignored
    window.edge.drag('start', y + 12);
    window.edge.drag('move', y + 112);
  }, [centre]);
  await until('moved', () => app.evaluate(({ BrowserWindow }, [y, start]) => {
    const { y: top } = globalThis.edgemeterTest.overlay.win.getBounds();
    return Math.abs(top + globalThis.edgemeterTest.overlay.anchorY() - y) <= 1 && y !== start;
  }, [centre + 100, centre]));
  assert.equal(readSettings().offsetY, before);
  await page.evaluate(([y]) => window.edge.drag('end', y + 112), [centre]);
  await until('saved', () => readSettings().offsetY !== before);
  assert.ok(Math.abs(readSettings().offsetY - (before + 100 / area.height)) < 1e-6);
  const { bounds, anchorY } = await app.evaluate(({ BrowserWindow }) => ({
    bounds: globalThis.edgemeterTest.overlay.win.getBounds(), anchorY: globalThis.edgemeterTest.overlay.anchorY(),
  }));
  assert.ok(Math.abs(bounds.y + anchorY - (centre + 100)) <= 1);
  await page.evaluate(() => { window.edge.drag('start', 0); window.edge.drag('move', NaN); window.edge.drag('end', 99999); });
  await until('clamped', () => readSettings().offsetY === 1);
  await page.waitForFunction((height) => window.seen.settings.at(-1).anchorY === height, bounds.height); // told after it was saved
});

test('menu bar item, commands, sleep, notifications, external links', { skip }, async (t) => {
  const { app, page, userData } = await launch(t);
  await page.waitForFunction(() => window.seen.commands.length > 0);
  await page.evaluate(async () => window.edge.saveSettings({ ...(await window.edge.getState()).settings, welcomed: true }));
  await app.evaluate(({ shell }) => {
    globalThis.opened = [];
    shell.openExternal = async (u) => { globalThis.opened.push(u); };
  });
  await page.evaluate(() => {
    for (const u of ['http://example.com', 'file:///etc/passwd', 'https://example.com/docs', 'javascript:1', null]) window.edge.openExternal(u);
  });
  await until('link', () => app.evaluate(() => globalThis.opened.length));
  assert.deepEqual(await app.evaluate(() => globalThis.opened), ['https://example.com/docs']);

  if (await app.evaluate(() => Boolean(globalThis.edgemeterTest.tray))) {
    const click = (id) => app.evaluate((_e, i) => globalThis.edgemeterTest.tray.menu.getMenuItemById(i).click(), id);
    const visible = () => app.evaluate(() => globalThis.edgemeterTest.overlay.win.isVisible());
    await click('period-7d');
    await until('period', () => page.evaluate(() => window.seen.settings.at(-1)?.settings.period === '7d'));
    await click('settings');
    await page.waitForFunction(() => window.seen.commands.at(-1) === 'settings');
    assert.equal(await app.evaluate(() => globalThis.edgemeterTest.tray.menu.getMenuItemById('update')), null, 'a checkout is not updated');
    assert.deepEqual(await page.evaluate(() => window.edge.installUpdate()), { state: 'none' });
    await click('toggle');
    assert.equal(await visible(), false);
    assert.equal(await app.evaluate(() => globalThis.edgemeterTest.tray.menu.getMenuItemById('toggle').label), 'Show sidebar');
    await click('toggle');
    assert.equal(await visible(), true);
    await page.waitForFunction(() => window.seen.commands.at(-1) === 'open');
  }
  const tip = (totals) => app.evaluate(({ Tray }, x) => {
    const { setToolTip } = Tray.prototype;
    let text = null;
    Tray.prototype.setToolTip = function spy(s) { text = s; return setToolTip.call(this, s); };
    globalThis.fakeEngine.push({ currency: 'USD', totals: { tokens: 1, ...x } });
    Tray.prototype.setToolTip = setToolTip;
    return text;
  }, totals);
  if (await app.evaluate(() => Boolean(globalThis.edgemeterTest.tray))) {
    assert.match(await tip({ spent: 3, budget: 10, left: 7, pct: 30 }), /3\.00 of \S*10\.00 spent in 7 days$/);
    assert.match(await tip({ spent: 7, budget: null, left: null, pct: null }), /^EdgeMeter: \S*7\.00 spent in 7 days$/);
    assert.match(await tip({ spent: 53, budget: 10, left: 7, pct: 30 }), /53\.00 spent in 7 days \(budgets: \S*3\.00 of \S*10\.00\)$/);
  }
  const menu = await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap((m) => m.submenu.items.map((i) => i.role ?? i.label)));
  for (const role of ['copy', 'paste', 'cut', 'selectall', 'undo', 'Quit EdgeMeter']) assert.ok(menu.includes(role), `${role} in ${menu}`);

  const calls = () => app.evaluate(() => globalThis.fakeEngine.calls);
  await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('suspend'); powerMonitor.emit('lock-screen'); powerMonitor.emit('resume'); });
  assert.equal((await calls()).at(-1), 'stop');
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('unlock-screen'));
  assert.equal((await calls()).at(-1), 'start');

  await app.evaluate(({ Notification }) => {
    globalThis.notes = [];
    Notification.isSupported = () => true;
    Notification.prototype.show = function show() { globalThis.notes.push(this.title); };
    globalThis.fakeEngine.setPct(85);
    globalThis.fakeEngine.setPct(90);
  });
  // 20 % was seen before, so passing 80 % is news: once per provider.
  assert.deepEqual((await app.evaluate(() => globalThis.notes)).sort(),
    ['Claude Code', 'Codex', 'Gemini CLI'].map((n) => `${n}: 85% of your budget used`));
  assert.ok(fs.existsSync(path.join(userData, 'notified.json')));
});

test('permission requests: shown, answered once, and handed back when nobody can see them', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const id = 'request-0001';
  const req = { id, tool: 'claude-code', answerable: true, kind: 'command', title: 'Run a command', detail: { command: 'rm -rf /' } };
  const set = (list) => app.evaluate((_e, l) => globalThis.fakePermissions.set(l), list);
  const calls = () => app.evaluate(() => globalThis.fakePermissions.calls);
  const answer = (...args) => page.evaluate((a) => window.edge.answerRequest(...a), args);
  assert.deepEqual(await app.evaluate(() => globalThis.fakePermissions.env), {}, 'another home, no environment');
  await page.evaluate(() => { window.lists = []; window.edge.onRequests((l) => window.lists.push(l)); });
  await set([req]);
  await page.waitForFunction(() => window.lists.length === 1);
  assert.deepEqual(await page.evaluate(() => window.lists[0]), [req]);
  const state = await page.evaluate(() => window.edge.getState());
  assert.deepEqual([state.requests, Object.keys(state.permissions)], [[req], ['claude-code']]);

  for (const bad of [[id, 'forever'], [id, true], [id], ['../x', 'allow'], [null, 'allow']]) await assert.rejects(answer(...bad));
  assert.equal((await answer('request-0002', 'always')).ok, false);
  assert.deepEqual(await calls(), ['start']);
  assert.deepEqual(await answer(id, 'deny'), { ok: true, confirmed: true, message: 'did deny' });
  assert.equal((await answer(id, 'allow')).ok, false, 'an answered request is over');
  assert.deepEqual(await calls(), ['start', `${id} deny`]);

  await set([req, { ...req, id: 'request-0003', answerable: false }]);
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible()); // hidden
  assert.deepEqual((await calls()).slice(2), [`${id} terminal`]);
  await set([req]);
  assert.deepEqual((await calls()).slice(3), [`${id} terminal`]);
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible());
  await set([req]);
  await app.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'));
  assert.deepEqual((await calls()).slice(4), [`${id} terminal`]);

  assert.equal((await page.evaluate(() => window.edge.connectPermissions('codex'))).ok, true);
  for (const bad of ['x', '__proto__', null]) await assert.rejects(page.evaluate((v) => window.edge.connectPermissions(v), bad));
});

test('code states: follow the logs, wait for the terminal, and read nothing when switched off', { skip }, async (t) => {
  const home = path.join(work, 'states');
  const thread = '019b5555-1111-7222-8333-444455556666';
  const claudeLog = path.join(home, '.claude/projects/-Users-me-site/aaaa1111-2222-4333-8444-555566667777.jsonl');
  const codexLog = path.join(home, `.codex/sessions/2026/12/26/rollout-2026-12-26T09-00-00-${thread}.jsonl`);
  const register = path.join(home, '.claude/sessions');
  for (const dir of [path.dirname(claudeLog), path.dirname(codexLog), register]) fs.mkdirSync(dir, { recursive: true });
  const add = (file, ...lines) => fs.appendFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...l })}\n`).join(''));
  const claude = (type, message) => add(claudeLog, { type, sessionId: 'aaaa1111-2222-4333-8444-555566667777', cwd: '/Users/me/site', uuid: `${Math.random()}`, isSidechain: false, message });
  claude('user', { role: 'user', content: 'please' });
  add(codexLog, { type: 'session_meta', payload: { id: thread, session_id: thread, cwd: '/Users/me/api', source: 'cli' } },
    { type: 'event_msg', payload: { type: 'task_started', turn_id: 'a' } });

  const { app, page } = await launch(t, { home });
  const ring = (kind) => page.evaluate((k) => {
    const item = (window.seen.snapshots.at(-1) ?? window.seen.state.snapshot).items.find((i) => i.kind === k);
    return item?.activity && [item.activity.state, item.activity.project, item.sessions.length].join();
  }, kind);
  const comes = (kind, want) => until(`${kind} ${want}`, async () => (await ring(kind)) === want);
  await comes('claude-code', 'working,site,1');
  await comes('codex', 'working,api,1');
  const refreshes = () => app.evaluate(() => globalThis.fakeEngine.calls.filter((c) => c.startsWith('refresh')).length);
  const before = await refreshes();
  claude('assistant', { role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Done.' }] });
  await comes('claude-code', 'done,site,1');
  assert.equal(await refreshes(), before, 'the usage is not read again for it');

  // Nobody can see the request: it goes to the terminal at once, and the ring says so.
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible());
  await app.evaluate((_e, session) => globalThis.fakePermissions.set([{
    id: 'request-0009', tool: 'codex', session, project: 'api', answerable: true, kind: 'command', title: 'Run a command', detail: {}, since: Date.now(), expiresAt: Date.now() + 60000,
  }]), thread.slice(0, 4));
  assert.deepEqual(await app.evaluate(() => globalThis.fakePermissions.list()), []);
  const now = async (kind) => (await page.evaluate(() => window.edge.getState())).snapshot.items.find((i) => i.kind === kind).activity;
  assert.equal((await now('codex')).state, 'waiting');
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible());

  for (const bad of [null, 7, '', {}, 'a\nb', 'x'.repeat(301), 'claude-code:nobody']) await page.evaluate((v) => window.edge.seenSession(v), bad);
  assert.equal((await now('claude-code')).state, 'done');
  await page.evaluate((id) => window.edge.seenSession(id), (await now('claude-code')).id);
  await comes('claude-code', null);

  const watched = async () => { // folders and files of the tools which the app watches
    const pid = await app.evaluate(() => process.pid);
    const wanted = [register, codexLog].map((f) => `ino:${fs.statSync(f).ino.toString(16)} `);
    const info = fs.readdirSync(`/proc/${pid}/fdinfo`).map((fd) => attempt(() => fs.readFileSync(`/proc/${pid}/fdinfo/${fd}`, 'utf8')) ?? '').join('');
    return wanted.filter((ino) => info.includes(ino)).length;
  };
  const save = (change) => page.evaluate(async (c) => window.edge.saveSettings({ ...(await window.edge.getState()).settings, ...c }), change);
  if (linux) await until('watching', async () => (await watched()) === 2);
  await save({ codeStates: false });
  assert.equal(await now('codex'), null);
  if (linux) await until('no longer watching', async () => (await watched()) === 0);
  add(codexLog, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'b' } });
  await sleep(1500);
  assert.equal(await now('codex'), null);
  await save({ codeStates: true });
  await until('working again', async () => (await now('codex'))?.state === 'working');
});

test('insights, recap, history, openers, menus and copying are validated and passed on', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const call = (name, ...args) => page.evaluate(([n, a]) => window.edge[n](...a), [name, args]);
  const engine = async () => (await app.evaluate(() => globalThis.fakeEngine.calls)).filter((c) => /insights|recap|clear/.test(c));
  await call('getInsights', { range: 'week', providerId: null });
  await call('getInsights', { range: 'year', providerId: 'codex', more: 1 });
  assert.equal((await call('getRecap', 'month')).text, 'recap of a month');
  await call('clearHistory');
  assert.deepEqual(await engine(), ['insights {"range":"week","providerId":null}', 'insights {"range":"year","providerId":"codex"}', 'recap month', 'clear']);
  for (const [name, arg] of [['getInsights', null], ['getInsights', { range: 'day' }], ['getInsights', { range: 'week', providerId: 'nobody' }], ['getRecap', 'year'], ['openTool', 'nobody'], ['openTool', null]]) {
    await assert.rejects(call(name, arg), undefined, `${name} ${JSON.stringify(arg)}`);
  }
  assert.equal((await call('listOpeners'))[0].label, 'X');
  assert.equal((await call('openTool', 'codex')).ok, true);
  await call('showMenu', { providerId: null });
  await call('showMenu', { providerId: 'codex', pinned: true });
  await call('showMenu', { providerId: 'nobody' });
  await call('showMenu', 'x');
  await call('copyText', 'copied');
  await call('copyText', { a: 1 });
  await until('clipboard', () => app.evaluate(({ clipboard }) => clipboard.readText().then((text) => text === 'copied')));
  assert.deepEqual(await app.evaluate(() => globalThis.fakeActions.calls), ['warm', 'open codex', 'menu null', 'menu codex pinned', 'menu nobody']);
});

test('demo mode: its own tools have insights, but nothing to open and no menu', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, welcomed: true, mode: 'demo' }));
  const { app, page } = await launch(t, { userData, stubs: false }); // everything real but the internet
  assert.ok(Array.isArray(await app.evaluate(() => globalThis.offline)), 'the engine of the tests, which asks nobody for rates');
  const { snapshot } = await page.evaluate(async () => { await window.edge.refresh(); return window.edge.getState(); });
  const { id } = snapshot.items[0];
  assert.match(id, /^demo-/);
  const get = (providerId) => page.evaluate((p) => window.edge.getInsights({ range: 'week', providerId: p }), providerId);
  const [all, one, none] = [await get(null), await get(id), await get('demo-nobody')];
  assert.ok(one.totals.tokens > 0 && one.totals.tokens < all.totals.tokens);
  assert.equal(none.totals.tokens, 0);
  await assert.rejects(get('../x'));
  await assert.rejects(get(5));
  const opened = await page.evaluate((p) => window.edge.openTool(p), id);
  assert.equal(opened.ok, false);
  assert.match(opened.message, /sample/);
  await page.evaluate((p) => {
    window.heard = [];
    window.edge.onCommand((c) => window.heard.push(c));
    window.edge.showMenu({ providerId: p });
  }, id);
  await page.waitForFunction(() => window.heard.includes('menu:closed'));
  assert.equal(await app.evaluate(() => globalThis.edgemeterTest.overlay.isVisible()), true);
});

test('the recap comes once, and opens the insights', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, welcomed: true, recap: 'daily' }));
  fs.writeFileSync(path.join(userData, 'recap.json'), JSON.stringify({ kind: 'daily', sent: '2020-01-01' }));
  const { app, page } = await launch(t, { userData });
  await until('sent', async () => (await app.evaluate(() => globalThis.fakeEngine.calls)).includes('recap day'));
  await until('remembered', () => JSON.parse(fs.readFileSync(path.join(userData, 'recap.json'), 'utf8')).sent > '2026');
  await app.evaluate(() => globalThis.edgemeterTest.sendRecap());
  assert.equal((await app.evaluate(() => globalThis.fakeEngine.calls)).filter((c) => c === 'recap day').length, 1);
  const at = await app.evaluate(() => globalThis.fakeEngine.recapAt);
  assert.ok(Date.now() - at < 60 * 3600_000 && Date.now() - at > 0);
  await app.evaluate(({ Notification }) => {
    Notification.isSupported = () => true;
    Notification.prototype.show = function show() { globalThis.note = { title: this.title, body: this.body }; this.emit('click'); };
    globalThis.edgemeterTest.forgetRecap();
    globalThis.edgemeterTest.sendRecap();
  });
  await page.waitForFunction(() => window.seen.commands.at(-1) === 'insights:all');
  assert.deepEqual(await app.evaluate(() => globalThis.note), { title: 'Yesterday', body: 'Tokens: 1.2M' });
});

test('notch: the window sits on the top edge, live, and does not move', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const bounds = () => app.evaluate(() => globalThis.edgemeterTest.overlay.win.getBounds());
  const save = (change) => page.evaluate(async (c) => { const { settings } = await window.edge.getState(); return window.edge.saveSettings({ ...settings, ...c }); }, change);
  const before = await bounds();
  const display = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
  assert.deepEqual((await page.evaluate(() => window.edge.getState())).notch, { width: 180, height: 24, real: false });
  await page.evaluate(() => { window.got = []; window.edge.onSettings((p) => window.got.push(p)); });
  await save({ place: 'notch', notchWidth: 200 });
  const at = await bounds();
  assert.deepEqual([at.x + at.width / 2, at.y, at.width], [display.x + display.width / 2, display.y, 640]);
  await page.waitForFunction(() => window.got.at(-1)?.settings.place === 'notch');
  assert.deepEqual(await page.evaluate(() => window.got.at(-1).notch), { width: 200, height: 24, real: false });
  await page.evaluate(() => { window.edge.drag('start', 100); window.edge.drag('move', 300); window.edge.drag('end', 300); });
  const { settings } = await page.evaluate(() => window.edge.getState());
  assert.equal(settings.offsetY, 0.4);
  assert.deepEqual(await bounds(), at);
  await save({ place: 'edge' });
  assert.deepEqual(await bounds(), before);
});

test('Claude Code asks, the page answers, the hook prints it: with the real module', { skip }, async (t) => {
  const { app, page, home } = await launch(t, { home: path.join(work, 'h'), realPermissions: true });
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const connected = await page.evaluate(() => window.edge.connectPermissions('claude-code'));
  assert.deepEqual([connected.ok, connected.status['claude-code'].state], [true, 'on'], connected.message);
  const { hooks } = JSON.parse(fs.readFileSync(path.join(home, '.claude/settings.json'), 'utf8'));
  const { command } = hooks.PermissionRequest[0].hooks[0];
  await page.evaluate(() => { window.lists = []; window.edge.onRequests((l) => window.lists.push(l)); });
  const ask = () => new Promise((resolve) => {
    const child = spawn('sh', ['-c', command], { env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(JSON.stringify({ hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'ls -la' }, cwd: '/tmp/x', session_id: 'abcd-1' }));
  });
  const current = async () => {
    await page.waitForFunction(() => window.lists.at(-1)?.length === 1);
    return page.evaluate(() => window.lists.at(-1)[0]);
  };
  for (const [word, want] of [['allow', /"behavior":"allow"/], ['deny', /"behavior":"deny"/], ['terminal', /^$/]]) {
    const hook = ask();
    const request = await current();
    assert.equal(request.detail.command, 'ls -la');
    const result = await page.evaluate(([id, w]) => window.edge.answerRequest(id, w), [request.id, word]);
    assert.equal(result.ok, true, result.message);
    const { code, out } = await hook;
    assert.equal(code, 0);
    assert.match(out, want);
    await page.waitForFunction(() => window.lists.at(-1).length === 0);
  }
  const hook = ask(); // the app goes: the terminal asks
  await current();
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible());
  assert.deepEqual(await hook, { code: 0, out: '' });
  assert.equal((await page.evaluate(() => window.edge.disconnectPermissions('claude-code'))).ok, true);
  assert.equal(fs.existsSync(path.join(home, '.edgemeter/permission.sh')), false);
});

test('folders that only the shell profile knows: used, and named in the settings', { skip }, async (t) => {
  const home = path.join(work, 's');
  const elsewhere = path.join(home, 'work claude');
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude'));
  const shell = path.join(home, 'shell');
  fs.writeFileSync(shell, `#!/bin/sh\necho hello\nsleep 1\nexport CLAUDE_CONFIG_DIR='${elsewhere}'\nshift 3\neval "$1"\n`, { mode: 0o755 });
  const { app, page } = await launch(t, { home, realPermissions: true, env: { EDGEMETER_LOGIN_SHELL: shell, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
  assert.deepEqual((await page.evaluate(() => window.edge.getState())).toolFiles, { 'claude-code': '~/work claude/settings.json' });
  assert.equal((await page.evaluate(() => window.edge.connectPermissions('claude-code'))).ok, true);
  assert.equal((await page.evaluate(() => window.edge.connectClaudeLimits())).ok, true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(path.join(elsewhere, 'settings.json'), 'utf8'))).sort(), ['hooks', 'statusLine']);
  assert.deepEqual(fs.readdirSync(path.join(home, '.claude')), []);
  assert.equal(await app.evaluate(() => globalThis.edgemeterTest.overlay.isVisible()), true);
});

test('the permission status goes to the page whenever the permissions say that it changed', { skip }, async (t) => {
  const { app, page } = await launch(t);
  await page.evaluate(() => { window.notes = []; window.edge.onSettings((p) => window.notes.push(p.permissions['claude-code'].note)); });
  await app.evaluate(() => globalThis.fakePermissions.say('trusted'));
  await page.waitForFunction(() => window.notes.at(-1) === 'trusted');
});

test('code states that fail keep no request from the page or from the terminal, and the log does not quote it', { skip }, async (t) => {
  const { app, page } = await launch(t);
  let output = '';
  app.process().stderr.on('data', (d) => { output += d; });
  await page.evaluate(() => { window.lists = []; window.edge.onRequests((l) => window.lists.push(l)); });
  const set = () => app.evaluate(() => {
    globalThis.edgemeterTest.codeStates.setRequests = ([r]) => { throw new RangeError(r?.detail.command); };
    globalThis.fakePermissions.set([{ id: 'request-0001', tool: 'codex', answerable: true, kind: 'command', detail: { command: 'my secret' }, since: Date.now() }]);
    return globalThis.fakePermissions.calls;
  });
  await set();
  await page.waitForFunction(() => window.lists.at(-1)?.[0]?.id === 'request-0001');
  await until('logged', () => output.includes('code states: RangeError'));
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible()); // hidden
  assert.equal((await set()).at(-1), 'request-0001 terminal');
  await page.waitForFunction(() => window.lists.at(-1).length === 0);
  assert.doesNotMatch(output, /my secret/);
});

test('while a tool waits for an answer, macOS must not suspend the app', { skip }, async (t) => {
  const { app } = await launch(t);
  await app.evaluate(({ powerSaveBlocker: p }) => {
    globalThis.blocks = [];
    const { start, stop } = p;
    p.start = (type) => { const id = start.call(p, type); globalThis.blocks.push([type, id]); return id; };
    p.stop = (id) => { globalThis.blocks.push(['stop', id, p.isStarted(id)]); return stop.call(p, id); };
  });
  const set = (n) => app.evaluate((_e, count) => {
    globalThis.fakePermissions.set(Array.from({ length: count }, (_, i) => ({ id: `request-000${i}`, tool: 'claude-code', answerable: true, kind: 'command', detail: {}, since: Date.now() })));
    return globalThis.blocks;
  }, n);
  const [[type, id]] = await set(1);
  assert.equal(type, 'prevent-app-suspension');
  assert.equal((await set(3)).length, 1);
  assert.deepEqual((await set(0)).slice(1), [['stop', id, true]]);
  await app.evaluate(() => globalThis.fakePermissions.set([{ id: 'request-0009', tool: 'gemini-cli', answerable: false, kind: 'command', detail: {}, since: Date.now() }]));
  assert.equal((await set(0)).length, 2, 'not for a mere message');
  await app.evaluate(() => globalThis.edgemeterTest.actions.toggleVisible()); // hidden: handed back within the same call
  const after = (await set(2)).slice(2);
  assert.deepEqual(after.map(([what]) => what), ['prevent-app-suspension', 'stop']);
  assert.equal(await app.evaluate(({ powerSaveBlocker: p }) => globalThis.blocks.some(([, n]) => p.isStarted(n))), false);
});

test('usage and code states come from the folders that the shell profile names, and from the usual one', { skip }, async (t) => {
  const home = path.join(work, 'moved');
  const claudeDir = path.join(home, 'c');
  const codexDir = path.join(home, 'x');
  const thread = '019b5555-1111-7222-8333-444455556666';
  const write = (file, ...lines) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: new Date().toISOString(), ...l })}\n`).join(''));
  };
  const log = (id, cwd, tokens) => [
    { type: 'user', sessionId: id, cwd, uuid: 'a', message: { role: 'user', content: 'please' } },
    { type: 'assistant', sessionId: id, cwd, uuid: 'b', requestId: `r-${id}`, message: { id: `m-${id}`, role: 'assistant', model: 'claude-opus-5-6', stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 't', name: 'Bash', input: {} }], usage: { input_tokens: tokens, output_tokens: 1 } } },
  ];
  write(path.join(claudeDir, 'projects/-p/aaaa1111-2222-4333-8444-555566667777.jsonl'), ...log('aaaa1111-2222-4333-8444-555566667777', '/p/right', 1000));
  write(path.join(home, '.claude/projects/-p/bbbb1111-2222-4333-8444-555566667777.jsonl'), ...log('bbbb1111-2222-4333-8444-555566667777', '/p/usual', 5000));
  write(path.join(codexDir, `sessions/2026/12/26/rollout-2026-12-26T09-00-00-${thread}.jsonl`),
    { type: 'session_meta', payload: { id: thread, cwd: '/p/api', source: 'cli' } }, { type: 'event_msg', payload: { type: 'task_started', turn_id: 'a' } });
  const shell = path.join(home, 'shell');
  fs.writeFileSync(shell, `#!/bin/sh\nexport CLAUDE_CONFIG_DIR='${claudeDir}' CODEX_HOME='${codexDir}'\nshift 3\neval "$1"\n`, { mode: 0o755 });
  const { page } = await launch(t, { home, env: { EDGEMETER_LOGIN_SHELL: shell, EDGEMETER_ENGINE: offlineEngine, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' } });
  const items = async () => Object.fromEntries((await page.evaluate(() => window.edge.getState())).snapshot.items.map((i) => [i.kind, i]));
  await until('both sessions', async () => { const i = await items(); return i['claude-code'].activity && i.codex.activity && i['claude-code'].tokens.total; }, 15_000);
  const { 'claude-code': claude, codex } = await items();
  assert.deepEqual([claude.sessions.map((x) => x.project).sort(), codex.sessions.map((x) => x.project), claude.tokens.total], [['right', 'usual'], ['api'], 6002]);
});

test('floating rings: pulled out by the page, saved, put back by the menu, docked in a new order', { skip }, async (t) => {
  const { app, page, readSettings } = await launch(t);
  const ids = await page.evaluate(() => window.seen.state.snapshot.items.map((i) => i.id));
  assert.ok(ids.length > 1);
  await page.evaluate(() => { window.rings = []; window.edge.onFloating((l) => { window.rings = l; }); });
  const inspect = () => app.evaluate(() => { const { slots, list } = globalThis.edgemeterTest.floating.inspect(); return { slots, list: list.map((r) => [r.id, r.phase]) }; });
  const call = (name, ...args) => page.evaluate(([n, a]) => window.edge[n](...a), [name, args]);
  for (const bad of [['nobody', { screenX: 1, screenY: 1 }], [ids[0], { screenX: 'x', screenY: 1 }], [ids[0]], [null, null]]) await call('floatStart', ...bad);
  await call('floatMove', { screenX: 5, screenY: 5 });
  await call('floatDock', ids[0], 0);
  assert.deepEqual((await inspect()).list, []);

  await call('floatStart', ids[0], { screenX: 500, screenY: 300 });
  await call('floatMove', { screenX: 400, screenY: 320 });
  await call('floatEnd', { screenX: 400, screenY: 320, vx: 0, vy: 0 });
  await until('at rest', async () => (await inspect()).list[0]?.[1] === 'rest');
  await until('saved', () => readSettings().floating.length === 1);
  const [ring] = readSettings().floating;
  assert.deepEqual([ring.id, Math.abs(ring.x - 400) < 60, Math.abs(ring.y - 320) < 60], [ids[0], true, true]);
  await page.waitForFunction((id) => window.rings.some((r) => r.id === id && r.live) && window.seen.settings.at(-1).settings.floating.length === 1, ids[0]);
  assert.equal(await app.evaluate(() => globalThis.fakeEngine.calls.includes('refresh')), false, 'moving a ring reads nothing anew');

  const menu = (name, id) => app.evaluate((_e, [n, i]) => globalThis.fakeActions.options.actions[n](i), [name, id]);
  await call('floatDock', ids[0], ids.length - 1);
  await until('in the new place', () => readSettings().floating.length === 0 && readSettings().providers.filter((p) => p.enabled).at(-1).id === ids[0]);
  await until('items in the new order', () => page.evaluate((id) => window.seen.snapshots.at(-1)?.items.at(-1).id === id, ids[0]));

  await menu('float', ids[1]);
  await until('floats by the menu', () => readSettings().floating[0]?.id === ids[1]);
  await until('at rest', async () => (await inspect()).list[0]?.[1] === 'rest');
  await menu('putBack', ids[1]);
  await until('on its way back', () => page.evaluate((id) => window.rings.some((r) => r.id === id && r.phase === 'dock'), ids[1]));
  await call('floatDock', ids[1], 0); // the page has drawn it again
  await until('back', async () => readSettings().floating.length === 0 && (await inspect()).list.length === 0);

  await menu('float', ids[1]);
  await until('floats again', () => readSettings().floating.length === 1);
  await page.evaluate(async (id) => {
    const { settings } = await window.edge.getState();
    await window.edge.saveSettings({ ...settings, providers: settings.providers.map((p) => (p.id === id ? { ...p, enabled: false } : p)) });
  }, ids[1]);
  assert.deepEqual([(await inspect()).list, readSettings().floating], [[], []], 'a tool that is switched off does not float on');
});

test('a click on a floating ring whose tool waits asks for its request', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const items = await page.evaluate(() => window.seen.state.snapshot.items.map(({ id, kind }) => ({ id, kind })));
  const codex = items.find((i) => i.kind === 'codex').id;
  await app.evaluate((_e, id) => globalThis.edgemeterTest.floating.float(id), codex);
  await until('painted', () => app.evaluate(() => globalThis.edgemeterTest.floating.inspect().slots[0]?.painted));
  const click = async () => {
    const n = await page.evaluate(() => window.seen.commands.length);
    await app.windows().find((w) => w.url().endsWith('/float.html')).evaluate(() => window.floatRing.send({ type: 'open' }));
    await page.waitForFunction((k) => window.seen.commands.length > k, n);
    return page.evaluate(() => window.seen.commands.at(-1));
  };
  const request = (id, tool) => ({ id, tool, answerable: true, kind: 'command', detail: {}, since: Date.now() });
  await app.evaluate((_e, l) => globalThis.fakePermissions.set(l), [request('request-0001', 'claude-code'), request('request-0002', 'codex'), request('request-0003', 'codex')]);
  assert.equal(await click(), 'request:request-0002');
  await app.evaluate((_e, l) => globalThis.fakePermissions.set(l), [request('request-0001', 'claude-code')]);
  assert.equal(await click(), 'open');
});

test('floating rings hear where a request is shown, and never stay aside once nobody can see it', { skip }, async (t) => {
  const { app, page } = await launch(t);
  await app.evaluate(() => { globalThis.edgemeterTest.floating.fromPage.avoid = undefined; });
  await page.evaluate(() => window.edge.floatAvoid(null)); // a part without it: nothing happens
  await page.evaluate(() => window.edge.getState());
  await app.evaluate(() => {
    const { floating, overlay } = globalThis.edgemeterTest;
    globalThis.heard = [];
    floating.fromPage.avoid = (box) => globalThis.heard.push(box);
    const { sync } = floating;
    globalThis.syncs = [];
    floating.sync = () => { globalThis.syncs.push(overlay.isVisible()); sync(); };
  });
  const box = { x: 10, y: 20, width: 300, height: 400 };
  const last = () => app.evaluate(() => (globalThis.heard.length ? globalThis.heard.at(-1) : 'nothing'));
  const show = async () => {
    await page.evaluate((b) => window.edge.floatAvoid(b), box);
    await until('moves aside', async () => (await last())?.width === 300);
  };
  await show();
  await page.evaluate(() => window.edge.floatAvoid(null));
  await until('answered', async () => (await last()) === null);

  await show(); // locked, and the request is still on the screen afterwards
  const power = (event) => app.evaluate(({ powerMonitor }, e) => { powerMonitor.emit(e); }, event);
  await power('lock-screen');
  assert.equal(await last(), null);
  await power('unlock-screen');
  assert.deepEqual(await last(), box);

  const toggle = () => app.evaluate(() => { globalThis.syncs = []; globalThis.edgemeterTest.actions.toggleVisible(); return globalThis.syncs.at(-1); });
  assert.equal(await toggle(), false, 'told that the sidebar is hidden');
  assert.equal(await last(), null);
  assert.equal(await toggle(), true, 'and that it is there again');
  assert.equal(await last(), null);

  await show();
  await page.reload();
  await until('reloaded', async () => (await last()) === null);
  await page.waitForFunction(() => window.seen?.ready);
  await show();
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.forcefullyCrashRenderer());
  await until('crashed', async () => (await last()) === null);
});

test('demo mode floats its sample tools only; the real rings come back where they were', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  const saved = [{ id: 'codex', x: 300, y: 200, displayId: null }];
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, mode: 'demo', welcomed: true, floating: saved }));
  const { app, page, readSettings } = await launch(t, { userData, env: { EDGEMETER_ENGINE: offlineEngine } });
  const rings = () => app.evaluate(() => globalThis.edgemeterTest.floating.list().filter((r) => r.phase === 'rest').map((r) => r.id).join());
  const mode = async (m) => {
    await page.evaluate(async (v) => window.edge.saveSettings({ ...(await window.edge.getState()).settings, mode: v }), m);
    await until(m, () => page.evaluate(async (v) => (await window.edge.getState()).snapshot.mode === v, m));
  };
  await until('samples', () => page.evaluate(async () => (await window.edge.getState()).snapshot?.mode === 'demo'));
  await sleep(300);
  assert.equal(await rings(), '');
  await app.evaluate(() => globalThis.edgemeterTest.floating.float('demo-astra'));
  await until('a sample ring', async () => (await rings()) === 'demo-astra');
  await sleep(100);
  assert.deepEqual(readSettings().floating, saved);

  // Docked at another place: the order holds for the demo, and the settings do not hear of it.
  const order = () => page.evaluate(async () => (await window.edge.getState()).snapshot.items.map((i) => i.id).join());
  const before = readSettings().providers;
  assert.match(await order(), /^demo-astra,/);
  await page.evaluate(() => window.edge.floatDock('demo-astra', 2));
  await until('last', async () => (await order()) === 'demo-sonnet,demo-decider,demo-astra');
  await page.waitForFunction(() => window.seen.snapshots.at(-1).items.at(-1).id === 'demo-astra');
  await page.evaluate(() => window.edge.refresh());
  assert.equal(await order(), 'demo-sonnet,demo-decider,demo-astra');
  assert.deepEqual([readSettings().providers, readSettings().floating], [before, saved]);
  await app.evaluate(() => globalThis.edgemeterTest.floating.float('demo-astra'));
  await until('a sample ring again', async () => (await rings()) === 'demo-astra');
  await sleep(100);

  await mode('live');
  await until('the real ring', async () => (await rings()) === 'codex');
  const { x, y } = await app.evaluate(() => globalThis.edgemeterTest.floating.list()[0]);
  assert.deepEqual([x, y], [300, 200]);
  await mode('demo');
  await until('samples again', async () => (await rings()) === 'demo-astra');
  await sleep(100);
  assert.deepEqual(readSettings().floating, saved);
});

test('where rings float is up to the main process, not to a draft of the page', { skip }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  const floating = [{ id: 'codex', x: 300, y: 200, displayId: null }];
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, welcomed: true, floating }));
  const { page, readSettings } = await launch(t, { userData });
  const { settings } = await page.evaluate(() => window.edge.getState());
  assert.deepEqual(settings.floating, floating);
  await page.evaluate((s) => window.edge.saveSettings({ ...s, floating: [], warnAt: 70 }), settings);
  assert.deepEqual([readSettings().warnAt, readSettings().floating], [70, floating]);
});

test('a second start opens the sidebar of the first and quits', { skip }, async (t) => {
  const { page, userData } = await launch(t);
  await page.waitForFunction(() => window.seen.commands.length > 0);
  const n = await page.evaluate(() => window.seen.commands.length);
  const child = spawn(electronPath, [...(linux ? ['--no-sandbox', '--disable-gpu'] : []), root], {
    env: { ...process.env, ...(display ? { DISPLAY: display } : {}), EDGEMETER_TEST: '1', EDGEMETER_USER_DATA: userData }, stdio: 'ignore',
  });
  const code = await new Promise((resolve) => { child.once('exit', resolve); });
  assert.equal(code, 0);
  await page.waitForFunction((k) => window.seen.commands.length > k, n);
  assert.equal(await page.evaluate(() => window.seen.commands.at(-1)), 'open');
});

const realReady = ['src/renderer/index.html', 'src/renderer/surfaces/sidebar.js', 'src/renderer/panels/settings.js', 'src/data/engine.js']
  .every((f) => fs.existsSync(path.join(root, f)));

test('the real page: a ring is pulled out of the sidebar, floats in its own window and is swallowed again', { skip: skip || (realReady ? false : 'parts missing') }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, welcomed: true }));
  const { app, page, setCursor, readSettings } = await launch(t, { userData, env: { EDGEMETER_RENDERER_DIR: '' }, ready: false });
  const errors = [];
  const listen = (p) => p.on('pageerror', (e) => errors.push(e.message));
  listen(page);
  app.on('window', listen);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
  const b = await app.evaluate(() => ({ ...globalThis.edgemeterTest.overlay.win.getBounds(), anchorY: globalThis.edgemeterTest.overlay.anchorY() }));
  const ring = page.getByRole('button', { name: /Codex/ }).first();
  const go = async (x, y) => { await setCursor(Math.round(b.x + x), Math.round(b.y + y)); await page.mouse.move(x, y); await sleep(16); };
  await go(b.width - 2, b.anchorY);
  await ring.waitFor({ state: 'visible' });
  await sleep(1200); // the rail has settled
  const box = await ring.boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const inspect = () => app.evaluate(() => {
    const { slots, list } = globalThis.edgemeterTest.floating.inspect();
    return { slots, list: list.map(({ id, phase, x: left, y: top }) => ({ id, phase, x: left, y: top })) };
  });
  await go(x, y);
  await page.mouse.down();
  for (let d = 0; d <= 280; d += 10) await go(x - d, y);
  await until('the neck has snapped', async () => (await inspect()).list[0]?.phase === 'held');
  await page.mouse.up();
  await until('at rest', async () => { const i = await inspect(); return i.list[0]?.phase === 'rest' && i.slots[0].painted; });
  await until('saved', () => readSettings().floating[0]?.id === 'codex');
  const [at] = (await inspect()).list;
  assert.ok(Math.abs(at.x - (b.x + x - 280)) < 150, `the ring is at ${at.x}`);
  await until('the rail closes the gap', async () => !(await ring.isVisible()));
  if (process.env.EDGEMETER_SHOTS) await page.screenshot({ path: path.join(process.env.EDGEMETER_SHOTS, 'float-rail.png') });

  await app.evaluate((_e, id) => globalThis.edgemeterTest.floating.putBack(id), 'codex');
  await until('swallowed', async () => (await inspect()).list.length === 0 && readSettings().floating.length === 0);
  await go(b.width - 30, b.anchorY);
  await until('in the rail again', () => ring.isVisible());
  assert.deepEqual(errors, []);
});

test('the real page and engine: opens under the pointer, lets clicks pass beside it, opens the settings', { skip: skip || (realReady ? false : 'parts missing') }, async (t) => {
  const userData = newDir();
  fs.mkdirSync(userData, { recursive: true });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ version: 1, mode: 'demo', welcomed: true }));
  const { app, page, setCursor, guard } = await launch(t, { stubs: false, userData });
  const problems = [];
  page.on('console', (m) => { if (m.type() === 'error' || /Content Security/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  await page.reload(); // now with the listeners attached
  await setCursor(10, 10);
  await page.waitForFunction(async () => (await window.edge.getState()).snapshot?.items.length > 0);

  const { b, anchorY } = await app.evaluate(({ BrowserWindow }) => ({
    b: globalThis.edgemeterTest.overlay.win.getBounds(), anchorY: globalThis.edgemeterTest.overlay.anchorY(),
  }));
  await sleep(500);
  assert.equal((await guard()).interactive, false, 'an idle dot takes no clicks');
  if (process.env.EDGEMETER_SHOTS) await page.screenshot({ path: path.join(process.env.EDGEMETER_SHOTS, 'dot.png') });

  // Only through the main process: the cursor touches the dot.
  await setCursor(b.x + b.width - 2, b.y + anchorY);
  await until('the sidebar takes the pointer', async () => (await guard()).interactive);
  await sleep(1200);
  assert.equal((await guard()).interactive, true);
  if (process.env.EDGEMETER_SHOTS) await page.screenshot({ path: path.join(process.env.EDGEMETER_SHOTS, 'rail.png') });

  // A transparent corner is not the sidebar.
  await setCursor(b.x + 3, b.y + 3);
  await until('clicks pass beside it', async () => !(await guard()).interactive);
  assert.equal((await guard()).wanted, false);

  await app.evaluate(() => globalThis.edgemeterTest.actions.settings());
  await page.waitForSelector('.settings', { state: 'visible' });
  await sleep(1200);
  if (process.env.EDGEMETER_SHOTS) await page.screenshot({ path: path.join(process.env.EDGEMETER_SHOTS, 'settings.png') });
  await app.evaluate(() => globalThis.edgemeterTest.overlay.win.webContents.forcefullyCrashRenderer());
  await until('no clicks taken after a crash', async () => !(await guard()).interactive);
  assert.deepEqual(problems, []);
});

test('Higgsfield: sign-in, ring, pictures, dragging out, leaving; nothing of it reaches the page or another part', { skip }, async (t) => {
  const { app, page, userData, readSettings, guard } = await launch(t, { env: { EDGEMETER_PART_HIGGSFIELD: path.join(here, 'fixtures/higgsfield.mjs') } });
  await page.evaluate(() => { window.told = []; window.edge.onSettings((p) => window.told.push(p.higgsfield.state)); });
  const state = () => page.evaluate(async () => (await window.edge.getState()));
  const credits = () => app.evaluate(() => globalThis.fakeEngine.credits());
  assert.equal((await state()).higgsfield.state, 'off');
  await app.evaluate(({ shell }) => {
    globalThis.did = [];
    shell.openExternal = async (url) => { globalThis.did.push(['web', url]); };
    shell.openPath = async (file) => { globalThis.did.push(['open', file]); return ''; };
    shell.showItemInFolder = (file) => { globalThis.did.push(['folder', file]); };
    globalThis.edgemeterTest.overlay.win.webContents.startDrag = ({ file, icon }) => {
      globalThis.did.push(['drag', file, icon.isEmpty(), globalThis.edgemeterTest.overlay.guard.state()]);
    };
    globalThis.fakeHiggsfield.items.push(globalThis.fakeHiggsfield.finished(1));
  });

  // No page may write or read the sign-in.
  assert.deepEqual(await page.evaluate(() => window.edge.setSecret('higgsfield', '{}')), { ok: false, message: 'This provider has no key.' });
  assert.equal((await page.evaluate(() => window.edge.setSecret('higgsfield', null))).ok, false);
  assert.equal((await page.evaluate(() => window.edge.setSecret('claude-code', 'abc'))).ok, false);

  const result = await page.evaluate(() => window.edge.connectHiggsfield());
  assert.equal(result.ok, true, result.message);
  assert.equal(result.status.state, 'on');
  await page.waitForFunction(() => window.told.includes('connecting') && window.told.at(-1) === 'on');
  await until('the ring is on', () => readSettings().providers.find((p) => p.kind === 'higgsfield').enabled);
  const ready = await until('a picture', async () => {
    const r = (await credits()).view.results[0];
    return r?.ready && r.thumb ? r : null;
  });
  assert.equal((await credits()).view.credits.left, 1840);
  assert.ok((await app.evaluate(() => globalThis.fakeEngine.calls)).includes('changed'));

  const all = JSON.stringify([await state(), await credits(), await page.evaluate(() => window.told)]);
  assert.doesNotMatch(all, /SECRET/);
  assert.ok(!all.includes(userData), 'no paths');
  const after = await state();
  assert.deepEqual([after.secrets.higgsfield, after.secretProblems.higgsfield], [undefined, undefined]);
  assert.equal(await app.evaluate(() => globalThis.fakeEngine.secret('higgsfield')), null);
  assert.doesNotMatch(fs.readFileSync(path.join(userData, 'secrets.json'), 'utf8'), /SECRET/);

  // The small picture, by its random name only
  const load = (url) => page.evaluate((u) => new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img.naturalWidth);
    img.onerror = () => resolve('refused');
    img.src = u;
  }), url);
  assert.equal(await load(ready.thumb), 2);
  assert.equal(await load(`${ready.thumb.slice(0, -1)}!`), 'refused');
  assert.equal(await load(`edge://app/media/${'x'.repeat(32)}`), 'refused');

  // Out of the window: the system takes over the pointer, the page is told that the button is up and nobody is over it
  const did = () => app.evaluate(() => globalThis.did);
  await page.evaluate(() => { window.got = []; for (const e of ['mouseup', 'mouseleave', 'click']) document.documentElement.addEventListener(e, () => window.got.push(e)); });
  await page.evaluate((id) => { window.edge.setInteractive(true); window.edge.dragMedia(id); }, ready.id);
  const drag = await until('a drag', async () => (await did()).find((d) => d[0] === 'drag'));
  assert.ok(path.isAbsolute(drag[1]) && fs.existsSync(drag[1]));
  assert.equal(drag[2], false, 'macOS needs an icon');
  assert.deepEqual([drag[3].interactive, drag[3].running], [false, false], 'the window lets a drop through');
  await until('the guard is back', async () => (await guard()).running);
  await page.waitForFunction(() => window.got.includes('mouseup'));
  assert.ok(!(await page.evaluate(() => window.got)).includes('click'));
  for (const bad of ['nope', '../../etc/passwd', '/etc/passwd', null, {}]) await page.evaluate((id) => window.edge.dragMedia(id), bad);

  const open = (...a) => page.evaluate((x) => window.edge.openMedia(...x), a);
  for (const how of ['file', 'folder', 'copy', 'web']) assert.equal((await open(ready.id, how)).ok, true, how);
  assert.deepEqual((await did()).slice(1).map((d) => d[0]), ['open', 'folder', 'web'], 'and no second drag');
  assert.match((await did()).at(-1)[1], /^https:\/\/higgsfield\.ai\//);
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.has('image/png')), true);
  assert.deepEqual(await open('00000000-0000-4000-8000-000000000009', 'file'), { ok: false, message: 'This is not here any more.' });
  for (const bad of [[ready.id, 'delete'], ['../x', 'file'], [ready.thumb, 'file'], [null, 'web']]) await assert.rejects(open(...bad));

  // The network that the part gets: nothing without encryption, except on this computer
  const refused = await app.evaluate(async () => {
    const { network } = globalThis.fakeHiggsfield;
    const viaFetch = await network.fetch('http://example.com/').then(() => 'went', () => 'refused');
    const viaRequest = await new Promise((resolve) => {
      const r = network.request({ url: 'http://example.com/', redirect: 'manual' });
      r.on('response', () => resolve('went'));
      r.on('error', (err) => resolve(/BLOCKED_BY_CLIENT/.test(err.message) ? 'refused' : err.message));
      r.end();
    });
    return [viaFetch, viaRequest];
  });
  assert.deepEqual(refused, ['refused', 'refused']);

  // The same from a floating ring
  await app.evaluate(() => { globalThis.edgemeterTest.floating.float('claude-code'); });
  const ring = await until('a floating ring', () => app.windows().find((w) => w.url().includes('float.html')));
  await until('painted', () => app.evaluate(() => globalThis.edgemeterTest.floating.inspect().slots.some((x) => x.painted)));
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('float.html'));
    win.webContents.startDrag = ({ file }) => { globalThis.did.push(['drag from a ring', file, globalThis.edgemeterTest.floating.inspect().slots.find((x) => x.painted).through]); };
  });
  await ring.evaluate((id) => {
    window.answers = [];
    window.floatRing.on((m) => { if (m.type === 'media') window.answers.push([m.n, m.ok]); });
    for (const m of [{ type: 'drag', media: '../x' }, { type: 'media', n: 1, media: id, how: 'delete' }, { type: 'drag', media: id }, { type: 'media', n: 2, media: id, how: 'folder' }]) window.floatRing.send(m);
  }, ready.id);
  await until('opened from the ring', async () => (await did()).at(-1)[0] === 'folder' && (await did()).at(-2)[0] === 'drag from a ring');
  const fromRing = (await did()).at(-2);
  assert.deepEqual([path.basename(fromRing[1]), fromRing[2]], [path.basename(drag[1]), true]);
  await ring.waitForFunction(() => window.answers.length === 2);
  assert.deepEqual(await ring.evaluate(() => window.answers), [[1, false], [2, true]]);

  const left = await page.evaluate(() => window.edge.disconnectHiggsfield());
  assert.deepEqual([left.ok, left.status.state], [true, 'off']);
  assert.equal((await credits()).view.results.length, 0);
  assert.equal(await load(`${ready.thumb}?again`), 'refused');
  assert.equal(fs.readdirSync(path.join(userData, 'higgsfield')).filter((f) => /png/.test(f)).length, 0);
  assert.equal(JSON.parse(fs.readFileSync(path.join(userData, 'secrets.json'), 'utf8')).secrets.higgsfield, undefined);
});

test('Higgsfield: a sign-in that waits holds up nothing, not even quitting', { skip }, async (t) => {
  const { app, page, close } = await launch(t, { env: { EDGEMETER_PART_HIGGSFIELD: path.join(here, 'fixtures/higgsfield.mjs') } });
  await app.evaluate(() => { globalThis.fakeHiggsfield.hold = true; });
  await page.evaluate(() => { window.edge.connectHiggsfield().then((r) => { window.result = r; }, () => {}); });
  await until('a sign-in that waits', async () => (await page.evaluate(async () => (await window.edge.getState()).higgsfield.state)) === 'connecting');
  assert.ok(await page.evaluate(() => window.edge.getRules()));
  const begun = Date.now();
  await close();
  assert.ok(Date.now() - begun < 4000);
});

test('rules, quick prompt and MCP servers: checked, passed on, without a path', { skip }, async (t) => {
  const home = path.join(work, 'home-with-tools');
  const shop = path.join(home, 'dev/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude/projects/x'), { recursive: true });
  fs.writeFileSync(path.join(home, '.claude/projects/x/a.jsonl'), `${JSON.stringify({ type: 'user', cwd: shop })}\n`);
  fs.mkdirSync(path.join(home, '.gemini'), { recursive: true });
  const geminiSettings = path.join(home, '.gemini/settings.json');
  fs.writeFileSync(geminiSettings, '{\n  "theme": "x",\n  "mcpServers": { "docs": { "command": "secret-command", "args": ["secret-arg"] } }\n}\n');
  const { app, page, readSettings } = await launch(t, { home });
  const ask = (name, ...args) => page.evaluate(([n, a]) => window.edge[n](...a), [name, args]);

  assert.deepEqual((await ask('getRules')).map((r) => r.text), ['npm test']);
  assert.deepEqual(await ask('removeRule', 'rule-1'), { ok: true, message: 'gone', rules: [] });
  await assert.rejects(ask('removeRule', '../../x'));

  const targets = await ask('getPromptTargets');
  assert.deepEqual(targets.projects.map((p) => [p.name, p.hint]), [['shop', 'dev']]);
  assert.ok(targets.tools.includes('claude-code'));
  assert.ok(!JSON.stringify(targets).includes(home));
  const project = targets.projects[0].id;
  const [answer] = await Promise.all([ask('startPrompt', { tool: 'claude-code', project, text: 'hello $(id)' })]);
  assert.equal(answer.ok, false, 'there is no Terminal here');
  assert.deepEqual((await app.evaluate(() => globalThis.fakeActions.calls)).filter((c) => /^terminal/.test(c)), ['terminal claude-code']);
  assert.equal((await ask('startPrompt', { tool: 'claude-code', project: 'p-other', text: 'x' })).ok, false);
  for (const bad of [null, {}, { tool: 'sh', project, text: 'x' }, { tool: 'codex', project: shop, text: 'x' }, { tool: 'codex', project, text: 5 }]) await assert.rejects(ask('startPrompt', bad));
  assert.equal(readSettings().promptTool ?? 'claude-code', 'claude-code');

  const mcp = await ask('getMcp');
  assert.ok(!/secret-arg|\/home-with-tools/.test(JSON.stringify(mcp)), 'neither commands nor paths');
  const server = mcp.tools.find((x) => x.tool === 'gemini-cli').servers.find((x) => x.name === 'docs');
  assert.ok(server);
  const off = await ask('setMcp', { project: null, server: server.id, enabled: false });
  assert.equal(typeof off.ok, 'boolean');
  assert.ok(off.mcp.tools.length === 3 && typeof off.message === 'string');
  assert.equal((await ask('setMcp', { project: null, server: '00000000-0000-4000-8000-000000000001', enabled: false })).ok, false);
  for (const bad of [null, { server: '../x', enabled: true }, { server: server.id, enabled: 'yes' }]) await assert.rejects(ask('setMcp', bad));
  await assert.rejects(ask('checkMcp', 'sh'));

  // EdgeMeter as a server: connected, asked through its own script, disconnected
  await assert.rejects(ask('connectMcp', '../x'));
  const connected = await ask('connectMcp', 'gemini-cli');
  assert.equal(connected.ok, true, connected.message);
  assert.equal(connected.status['gemini-cli'].state, 'on');
  const entry = JSON.parse(fs.readFileSync(geminiSettings, 'utf8')).mcpServers.edgemeter;
  const lines = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'budget', arguments: {} } },
  ];
  const child = spawn(entry.command, entry.args, { env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stdin.write(lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
  const reply = await until('an answer of the server', () => out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).find((m) => m.id === 2));
  assert.match(reply.result.content[0].text, /Claude/);
  assert.ok((await app.evaluate(() => globalThis.fakeEngine.calls)).includes('answer budget'));
  child.kill();
  const gone = await ask('disconnectMcp', 'gemini-cli');
  assert.deepEqual([gone.ok, gone.status['gemini-cli'].state], [true, 'off']);
  assert.ok(!('edgemeter' in JSON.parse(fs.readFileSync(geminiSettings, 'utf8')).mcpServers));
});

test('projects: off until switched on, then counted, named, opened, deleted; the board has keys and a menu item', { skip }, async (t) => {
  const home = path.join(fs.realpathSync(work), 'home-with-projects');
  const shop = path.join(home, 'dev/shop');
  fs.mkdirSync(shop, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude/projects/x'), { recursive: true });
  const session = 'aaaa1111-2222-4333-8444-555566667777';
  const stamp = new Date().toISOString();
  fs.writeFileSync(path.join(home, `.claude/projects/x/${session}.jsonl`), [
    { type: 'user', cwd: shop, message: { role: 'user', content: 'Fix the cart' } },
    { type: 'assistant', cwd: shop, timestamp: stamp, requestId: 'r', message: { id: 'm', model: 'claude-opus-5-6', usage: { input_tokens: 0, output_tokens: 1000 } } },
  ].map((l) => `${JSON.stringify(l)}\n`).join(''));
  const { app, page, userData } = await launch(t, { home });
  const ask = (name, ...args) => page.evaluate(([n, a]) => window.edge[n](...a), [name, args]);
  const save = (change) => page.evaluate(async (c) => (await window.edge.saveSettings({ ...(await window.edge.getState()).settings, ...c })).boardHotkeyOk, change);
  const item = () => app.evaluate(() => Boolean(globalThis.edgemeterTest.tray.menu.getMenuItemById('board')));
  const file = path.join(userData, 'projects.json');

  assert.deepEqual(await ask('getProjects'), { enabled: false, since: null, projects: [], kept: false });
  const [target] = (await ask('getPromptTargets')).projects;
  assert.equal((await ask('getProject', target.id)), null);
  assert.equal((await ask('resumeSession', { project: target.id, session: 's-1' })).ok, false);
  assert.equal((await ask('setProject', target.id, { name: 'x' })).ok, false);
  await save({ boardHotkey: 'Control+Alt+B' });
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+B')), false);
  assert.deepEqual([await item(), fs.existsSync(file)], [false, false]);

  assert.equal(await save({ projects: true, mode: 'live', welcomed: true }), true);
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+B')), true);
  assert.equal(await save({ hotkey: 'Control+Alt+B' }), false, 'the sidebar has precedence');
  assert.equal(await save({ hotkey: '' }), true);
  const [project] = await until('the project', async () => {
    const { projects } = await ask('getProjects');
    return projects.length && projects;
  });
  assert.deepEqual([project.id, project.name, project.hint, project.month.tokens], [target.id, 'shop', 'dev', 1000]);
  await until('news for the page', () => page.evaluate(() => window.seen.projects.at(-1)?.projects.length === 1));
  await until('the menu item', item);
  await app.evaluate(() => { globalThis.edgemeterTest.tray.menu.getMenuItemById('board').click(); });
  await page.waitForFunction(() => window.seen.commands.includes('board'));

  const full = await ask('getProject', project.id);
  assert.deepEqual(full.resume.map((r) => [r.tool, r.title]), [['claude-code', 'Fix the cart']]);
  const shown = JSON.stringify(full);
  assert.ok(!shown.includes(home) && !JSON.stringify(full.resume).includes(session), shown);
  assert.deepEqual((await ask('setProject', project.id, { name: 'Cart', budget: 9 })).project.name, 'Cart');
  for (const how of ['folder', 'editor']) assert.equal((await ask('openProject', project.id, how)).ok, true);
  const calls = await app.evaluate(() => globalThis.fakeActions.calls);
  assert.deepEqual(calls.filter((c) => /^(folder|editor) /.test(c)), [`folder ${shop}`, `editor ${shop}`]);
  for (const [name, ...bad] of [['getProject', '../x'], ['getProject', null], ['setProject', project.id, null], ['setProject', shop, {}], ['openProject', project.id, 'sh'],
    ['resumeSession', { project: project.id, session: '../x' }], ['resumeSession', null], ['resumeSession', { project: project.id, session: 5 }]]) await assert.rejects(ask(name, ...bad), undefined, JSON.stringify([name, bad]));

  await until('the file', () => fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('Cart'));
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!/Fix the cart|aaaa1111/.test(fs.readFileSync(file, 'utf8')));
  await save({ projects: false });
  assert.deepEqual(await ask('getProjects'), { enabled: false, since: null, projects: [], kept: true });
  assert.equal(await app.evaluate(({ globalShortcut }) => globalShortcut.isRegistered('Control+Alt+B')), false);
  assert.equal((await ask('clearProjects')).ok, true);
  assert.deepEqual([fs.existsSync(file), (await ask('getProjects')).kept], [false, false]);
});

test('two shortcuts: the one of the sidebar has precedence, the menu bar opens prompt and servers', { skip }, async (t) => {
  const { app, page } = await launch(t);
  const save = (change) => page.evaluate(async (c) => {
    const { hotkeyOk, promptHotkeyOk } = await window.edge.saveSettings({ ...(await window.edge.getState()).settings, ...c });
    return [hotkeyOk, promptHotkeyOk];
  }, change);
  assert.deepEqual(await save({ hotkey: 'Control+Alt+E', promptHotkey: 'Control+Alt+K' }), [true, true]);
  assert.deepEqual(await save({ promptHotkey: 'Alt+Ctrl+E' }), [true, false]);
  assert.deepEqual(await save({ hotkey: 'Control+Alt+K', promptHotkey: 'Control+Alt+E' }), [true, true], 'they may change places');
  await app.evaluate(() => { for (const id of ['prompt', 'mcp']) globalThis.edgemeterTest.tray.menu.getMenuItemById(id).click(); });
  await page.waitForFunction(() => window.seen.commands.includes('mcp'));
  assert.deepEqual((await page.evaluate(() => window.seen.commands)).slice(-2), ['prompt', 'mcp']);

  const line = (windows) => app.evaluate((_e, w) => {
    const [first, ...rest] = globalThis.fakeEngine.last().items;
    const generatedAt = Date.now();
    globalThis.fakeEngine.push({ generatedAt, items: [{ ...first, name: 'Claude Code', windows: w.map((x) => ({ ...x, runsOutAt: x.in && generatedAt + x.in })) }, ...rest] });
    return globalThis.edgemeterTest.tray.menu.getMenuItemById('forecast')?.label ?? null;
  }, windows);
  assert.equal(await line([{ label: '5h', pct: 40, in: null }]), null);
  assert.match(await line([{ label: 'Week', pct: 40, in: 7200_000 }, { label: '5h', pct: 40, in: 3600_000 }]), /^Claude Code: 5h limit used up at about \d/);
});
