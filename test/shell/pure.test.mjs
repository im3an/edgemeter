import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { defaultSettings } from '../../src/shared/defaults.js';
import { contains, offsetForCentre, centreForOffset, pickDisplay, placeWindow } from '../../src/main/geometry.js';
import { canonical, createHotkey, createHotkeys, isUsableAccelerator } from '../../src/main/hotkey.js';
import { createLogin } from '../../src/main/login.js';
import { dueNotifications } from '../../src/main/notify.js';
import { createHandler, resolveRequest } from '../../src/main/protocol.js';
import { createSecrets, isProviderId } from '../../src/main/secrets.js';
import { readJson, writeJson } from '../../src/main/store.js';
import {
  ICON_SIZE, readable, ringBitmap, ringColor,
} from '../../src/main/tray-icon.js';
import { contrast } from '../../src/shared/themes.js';
import { notchOf, placeNotch } from '../../src/main/geometry.js';
import { createZoneWatch } from '../../src/main/time-zone.js';
import { check, isTrustedSender } from '../../src/main/validate.js';

const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// --- geometry

test('window is flush with the chosen edge and centred on the rail', () => {
  const workArea = { x: 0, y: 25, width: 1512, height: 957 };
  const right = placeWindow({ workArea, edge: 'right', offsetY: 0.5 });
  assert.deepEqual(right.bounds, { x: 1032, y: 124, width: 480, height: 760 });
  assert.equal(right.anchorY + right.bounds.y, Math.round(25 + 957 / 2));
  assert.equal(placeWindow({ workArea, edge: 'left', offsetY: 0.5 }).bounds.x, 0);
});

test('window stays in the work area and the anchor moves instead', () => {
  const workArea = { x: -1920, y: -300, width: 1920, height: 1080 };
  for (const offsetY of [0, 0.02, 0.3, 0.77, 1, NaN, -4, 9]) {
    const { bounds, anchorY } = placeWindow({ workArea, edge: 'right', offsetY });
    assert.equal(bounds.x + bounds.width, 0);
    assert.ok(bounds.y >= -300 && bounds.y + bounds.height <= 780);
    assert.ok(anchorY >= 0 && anchorY <= bounds.height);
  }
  assert.equal(placeWindow({ workArea, edge: 'right', offsetY: 0 }).anchorY, 0);
  assert.equal(placeWindow({ workArea, edge: 'right', offsetY: 1 }).anchorY, 760);
});

test('small displays shrink the window', () => {
  const { bounds } = placeWindow({ workArea: { x: 0, y: 30, width: 400, height: 500 }, edge: 'right', offsetY: 0.9 });
  assert.deepEqual(bounds, { x: 0, y: 30, width: 400, height: 500 });
});

test('a missing display falls back to the primary', () => {
  const displays = [{ id: 1 }, { id: 2 }, { id: 3 }];
  assert.equal(pickDisplay(displays, 2, null).id, 2);
  assert.equal(pickDisplay(displays, 2, 3).id, 3);
  assert.equal(pickDisplay(displays, 2, '3').id, 3);
  assert.equal(pickDisplay(displays, 2, 99).id, 2);
  assert.equal(pickDisplay([], 2, 99), null);
});

test('offset and centre are inverse and clamped', () => {
  const wa = { x: 0, y: 40, width: 100, height: 800 };
  assert.equal(offsetForCentre(wa, centreForOffset(wa, 0.37)).toFixed(6), '0.370000');
  assert.equal(offsetForCentre(wa, -500), 0);
  assert.equal(offsetForCentre(wa, 5000), 1);
  assert.equal(contains({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 5 }), false);
});

// --- hotkey

test('accelerators need a modifier and one key', () => {
  for (const ok of ['Alt+Command+E', 'Control+Space', 'F13', 'Shift+F5', 'CmdOrCtrl+Shift+1']) assert.ok(isUsableAccelerator(ok), ok);
  for (const bad of ['E', 'Shift+E', 'Alt+', 'Alt', '+', 'Alt+Command', 'Alt+E+F', 'E+Alt', null, 5, 'x'.repeat(99)]) assert.ok(!isUsableAccelerator(bad), String(bad));
});

test('hotkey survives failing and throwing registration', () => {
  const live = new Set();
  const globalShortcut = {
    register(a) {
      if (a.includes('Bogus')) throw new TypeError('conversion failure');
      if (a.includes('T')) return false;
      live.add(a);
      return true;
    },
    unregister: (a) => live.delete(a),
  };
  const h = createHotkey({ globalShortcut, onPress() {} });
  assert.equal(h.set('Alt+A'), true);
  assert.equal(h.set('Alt+B'), true);
  assert.deepEqual([...live], ['Alt+B']);
  assert.equal(h.set('Alt+T'), false);
  assert.equal(live.size, 0);
  assert.equal(h.set('Alt+Bogus'), false);
  assert.equal(h.ok(), false);
  assert.equal(h.set(''), true);
  assert.equal(h.set('Alt+T'), false);
  assert.equal(h.set('Alt+A'), true);
});

test('the shortcut is free while the recorder listens, and comes back', () => {
  const live = new Set();
  let taken = null;
  const h = createHotkey({ globalShortcut: { register: (a) => a !== taken && Boolean(live.add(a)), unregister: (a) => live.delete(a) }, onPress() {} });
  h.suspend(false);
  h.set('Alt+A');
  h.suspend(true);
  h.suspend(true);
  assert.deepEqual([[...live], h.ok(), h.suspended()], [[], true, true]);
  assert.equal(h.set('Alt+A'), true); // saving something else meanwhile
  assert.deepEqual([...live], []);
  h.suspend(false);
  assert.deepEqual([[...live], h.suspended()], [['Alt+A'], false]);
  h.suspend(true);
  assert.equal(h.set('Alt+B'), true); // a new one works at once
  assert.deepEqual([[...live], h.suspended()], [['Alt+B'], false]);
  h.suspend(true);
  taken = 'Alt+B'; // another app took it in the meantime
  h.suspend(false);
  assert.equal(h.ok(), false);
  h.set('');
  h.suspend(true);
  h.suspend(false);
  assert.deepEqual([[...live], h.ok()], [[], true]);
});

// --- login

test('login item is written only when packaged and changed', () => {
  let os_ = false;
  const writes = [];
  const app = {
    isPackaged: true,
    getLoginItemSettings: () => ({ openAtLogin: os_ }),
    setLoginItemSettings: ({ openAtLogin }) => { writes.push(openAtLogin); os_ = openAtLogin; },
  };
  const login = createLogin({ app, platform: 'darwin' });
  login.apply(false);
  login.apply(true);
  login.apply(true);
  assert.deepEqual(writes, [true]);
  os_ = false; // switched off in System Settings
  assert.equal(login.reflect({ launchAtLogin: true }).launchAtLogin, false);
  const dev = createLogin({ app: { ...app, isPackaged: false }, platform: 'darwin' });
  dev.apply(true);
  assert.equal(dev.reflect({ launchAtLogin: true }).launchAtLogin, true);
  assert.deepEqual(writes, [true]);
  assert.deepEqual(dev.state({ launchAtLogin: true }), { wanted: true, active: false, needsApproval: false });
});

test('a login item that waits for approval is said to do so', () => {
  let now = { openAtLogin: false, status: 'not-registered' };
  const writes = [];
  const login = createLogin({
    app: { isPackaged: true, getLoginItemSettings: () => now, setLoginItemSettings: (v) => writes.push(v.openAtLogin) }, platform: 'darwin',
  });
  assert.deepEqual(login.state(), { wanted: false, active: false, needsApproval: false });
  for (const openAtLogin of [false, true]) {
    now = { openAtLogin, status: 'requires-approval' };
    assert.deepEqual(login.state(), { wanted: true, active: false, needsApproval: true });
    assert.equal(login.reflect({ launchAtLogin: false }).launchAtLogin, true);
  }
  login.apply(false); // can be switched off again
  assert.deepEqual(writes, [false]);
  now = { openAtLogin: true, status: 'enabled' };
  assert.deepEqual(login.state(), { wanted: true, active: true, needsApproval: false });
  now = { openAtLogin: true }; // without a status
  assert.equal(login.state().active, true);
  now = { openAtLogin: false, status: 'not-found' };
  assert.equal(login.state().wanted, false);
});

// --- store

test('settings file: atomic write, missing, corrupt with backup', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'sub', 'settings.json');
  assert.equal(readJson(file).missing, true);
  writeJson(file, { a: 1 });
  assert.deepEqual(readJson(file).value, { a: 1 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['settings.json']);
  for (const text of ['{"a":', '[]', 'null', '']) {
    fs.writeFileSync(file, text);
    const r = readJson(file, { now: () => 7 });
    assert.equal(r.value, null);
    assert.equal(fs.readFileSync(r.backup, 'utf8'), text);
    assert.equal(fs.existsSync(file), false);
  }
});

// --- secrets

const fakeCrypto = (available = true) => ({
  available: async () => available,
  encrypt: async (s) => Buffer.from([...s].reverse().join('')),
  decrypt: async (b) => [...b.toString()].reverse().join(''),
});

test('secrets are stored encrypted, 0600, and come back after a restart', async (t) => {
  const file = path.join(tmp(t), 'secrets.json');
  const a = createSecrets({ file, crypto: fakeCrypto() });
  assert.deepEqual(await a.set('openai-api', 'sk-12345'), { ok: true, message: 'Key saved.' });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-12345'));
  const b = createSecrets({ file, crypto: fakeCrypto() });
  assert.equal(b.get('openai-api'), null);
  assert.deepEqual(b.flags(), { 'openai-api': true });
  assert.equal(await b.load(), 1);
  assert.equal(b.get('openai-api'), 'sk-12345');
  assert.equal(b.redact('failed with sk-12345!'), 'failed with [key]!');
  await b.set('openai-api', null);
  assert.deepEqual(b.flags(), {});
  assert.equal(b.get('openai-api'), null);
});

test('secrets are refused without encryption, and bad ids are refused', async (t) => {
  const file = path.join(tmp(t), 'secrets.json');
  const s = createSecrets({ file, crypto: fakeCrypto(false) });
  assert.equal((await s.set('openai-api', 'sk-12345')).ok, false);
  assert.equal(fs.existsSync(file), false);
  assert.equal((await s.set('__proto__', 'x')).ok, false);
  assert.ok(!isProviderId('../x') && !isProviderId('') && isProviderId('feed-2'));
});

test('a stored key that cannot be decrypted is reported, kept, and forgotten once a new one is saved', async (t) => {
  const file = path.join(tmp(t), 'secrets.json');
  const a = createSecrets({ file, crypto: fakeCrypto() });
  await a.set('openai-api', 'sk-12345');
  await a.set('openrouter', 'sk-67890');
  const stored = fs.readFileSync(file, 'utf8');
  const crypto = fakeCrypto();
  const { decrypt } = crypto;
  crypto.decrypt = async (b) => { if (b.toString().endsWith('ks') && b.toString().startsWith('5')) throw new Error('no'); return decrypt(b); };
  const b = createSecrets({ file, crypto });
  assert.deepEqual(b.problems(), {});
  assert.equal(await b.load(), 1);
  assert.deepEqual(Object.keys(b.problems()), ['openai-api']);
  assert.match(b.problems()['openai-api'], /cannot be read\. Enter it again/);
  assert.deepEqual(b.flags(), { 'openai-api': true, openrouter: true });
  assert.equal(fs.readFileSync(file, 'utf8'), stored);
  await b.set('openrouter', 'sk-0'); // another key: the unreadable one stays on disk
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).secrets['openai-api'], JSON.parse(stored).secrets['openai-api']);
  await b.set('openai-api', 'sk-new');
  assert.deepEqual([b.problems(), b.get('openai-api')], [{}, 'sk-new']);

  const c = createSecrets({ file, crypto: fakeCrypto(false) });
  await c.load();
  assert.deepEqual(Object.keys(c.problems()).sort(), ['openai-api', 'openrouter']);
  await c.set('openai-api', null);
  assert.deepEqual([Object.keys(c.problems()), c.flags()], [['openrouter'], { openrouter: true }]);
});

// --- time zone

test('a new time zone is noticed once', () => {
  let zone = 'Europe/Berlin';
  let resets = 0;
  const follow = createZoneWatch({ zone: () => zone, reset: () => { resets += 1; } });
  assert.deepEqual([follow(), resets], [false, 0]);
  zone = 'America/New_York';
  assert.deepEqual([follow(), follow(), resets], [true, false, 1]);
});

// --- notifications

const settings = { ...defaultSettings({ locale: 'de-DE' }), warnAt: 80, welcomed: true };
const snap = (pct, { at = new Date(2026, 5, 10, 12).getTime(), period = 'today', mode = 'live', id = 'claude-code' } = {}) => ({
  generatedAt: at, mode, period, currency: 'EUR',
  items: [{ id, name: 'Claude Code', pct, spent: 1, budget: 3, estimated: true }],
});
const run = (steps, base = settings, state = null) => steps.map((s) => {
  const r = dueNotifications({ snapshot: s, settings: base, state });
  state = JSON.parse(JSON.stringify(r.state));
  return r.messages.map((m) => m.level).join();
});

test('each threshold notifies once per period', () => {
  const next = new Date(2026, 5, 11, 9).getTime();
  assert.deepEqual(run([snap(10), snap(81), snap(85), snap(101), snap(120), snap(5, { at: next }), snap(90, { at: next })]),
    ['', 'warn', '', 'over', '', '', 'warn']);
  assert.deepEqual(run([snap(10), snap(150), snap(151)]), ['', 'over', '']);
  assert.deepEqual(run([snap(10), snap(82), snap(70), snap(83)]), ['', 'warn', '', '']);
});

test('nothing on the first ever start, in demo mode, without a percentage, or right after a change of settings', () => {
  assert.deepEqual(run([snap(95), snap(96), snap(100)]), ['', '', 'over']);
  assert.deepEqual(run([snap(10, { mode: 'demo' }), snap(95, { mode: 'demo' })]), ['', '']);
  assert.deepEqual(run([snap(null), snap(10), snap(null), snap(81)]), ['', '', '', 'warn']);
  assert.deepEqual(run([snap(10), snap(95, { period: 'month' })]), ['', '']);
});

test('switched off means remembered, not postponed', () => {
  const off = { ...settings, notifications: false };
  const seeded = dueNotifications({ snapshot: snap(10), settings, state: null }).state;
  const passed = dueNotifications({ snapshot: snap(90), settings: off, state: seeded });
  assert.equal(passed.messages.length, 0);
  assert.deepEqual(run([snap(91)], settings, passed.state), ['']);
});

test('before the welcome panel nothing is announced, and nothing is made up for afterwards', () => {
  const before = dueNotifications({ snapshot: snap(10), settings: { ...settings, welcomed: false }, state: null }).state;
  const r = dueNotifications({ snapshot: snap(800), settings: { ...settings, welcomed: false }, state: before });
  assert.equal(r.messages.length, 0);
  assert.deepEqual(run([snap(810)], settings, r.state), ['']);
});

test('rolling windows re-arm only after a clear drop', () => {
  const p = { period: '7d' };
  assert.deepEqual(run([snap(10, p), snap(81, p), snap(79, p), snap(81, p), snap(60, p), snap(81, p)]), ['', 'warn', '', '', '', 'warn']);
});

test('notification text names the money and the period', () => {
  const { state } = dueNotifications({ snapshot: snap(10), settings, state: null });
  const [m] = dueNotifications({ snapshot: snap(81.9), settings, state }).messages;
  assert.equal(m.title, 'Claude Code: 81% of your budget used');
  assert.match(m.body, /^About .*1.*3.*spent today\.$/);

  const plan = { ...settings, providers: settings.providers.map((p) => ({ ...p, ringSource: 'plan' })) };
  const withWindows = (pct) => {
    const s = snap(pct);
    s.items[0].windows = [{ label: '5h', pct, resetsAt: s.generatedAt + 3600_000 }, { label: 'Week', pct: 12, resetsAt: null }];
    return s;
  };
  const seeded = dueNotifications({ snapshot: withWindows(10), settings: plan, state: null }).state;
  const [n] = dueNotifications({ snapshot: withWindows(100), settings: plan, state: seeded }).messages;
  assert.equal(n.title, 'Claude Code: plan limit reached');
  assert.match(n.body, /^100% of the 5h limit is used\. It resets .+\.$/);

  // The reported windows are over: the ring falls back to the budget, which is no news about the plan.
  assert.deepEqual(run([withWindows(10), snap(600), snap(601)], plan), ['', '', '']);
  const [b] = dueNotifications({ snapshot: snap(101), settings: plan, state: dueNotifications({ snapshot: snap(10), settings: plan, state: null }).state }).messages;
  assert.equal(b.title, 'Claude Code: budget reached');
});

// --- protocol

test('only files under renderer and shared are served', async (t) => {
  const dir = tmp(t);
  for (const d of ['renderer', 'shared', 'renderer-evil']) fs.mkdirSync(path.join(dir, d));
  fs.writeFileSync(path.join(dir, 'renderer', 'index.html'), '<p>hi');
  fs.writeFileSync(path.join(dir, 'secret.js'), 'x');
  fs.writeFileSync(path.join(dir, 'renderer-evil', 'a.js'), 'x');
  fs.symlinkSync(path.join(dir, 'secret.js'), path.join(dir, 'renderer', 'link.js'));
  const roots = { renderer: path.join(dir, 'renderer'), shared: path.join(dir, 'shared') };
  const handler = createHandler(roots);
  const status = async (url, method = 'GET') => (await handler({ url, method })).status;

  const ok = await handler({ url: 'edge://app/renderer/index.html?x=1', method: 'GET' });
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '<p>hi');
  assert.match(ok.headers.get('content-security-policy'), /default-src 'none'/);
  assert.equal(await status('edge://app/renderer/index.html', 'POST'), 405);
  for (const url of [
    'edge://app/renderer/link.js', 'edge://app/renderer/..%2fsecret.js', 'edge://app/renderer/%2e%2e/secret.js',
    'edge://app/renderer/..%5csecret.js', 'edge://app/renderer/%252e%252e%252fsecret.js', 'edge://app/secret.js',
    'edge://app/renderer-evil/a.js', 'edge://app/main/main.js', 'edge://app//etc/passwd', 'edge://app/renderer//index.html',
    'edge://app/renderer/%00index.html', 'edge://app/renderer/%zz', 'edge://app/renderer/', 'edge://app/constructor/a.js',
    'edge://other/renderer/index.html', 'https://app/renderer/index.html', 'edge://app/renderer/missing.js', 'not a url',
  ]) assert.equal(await status(url), 404, url);
  assert.equal(resolveRequest('edge://app/renderer/.env', roots), null);
  assert.equal(resolveRequest('edge://app/renderer/readme.md', roots), null);
});

// --- validation

test('arguments from the page are checked', () => {
  assert.equal(check.httpsUrl('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  for (const bad of ['http://example.com', 'file:///etc/passwd', 'javascript:alert(1)', 'https://u:p@example.com', '', null, {}]) {
    assert.throws(() => check.httpsUrl(bad), TypeError, String(bad));
  }
  assert.equal(check.oneOf('a', ['a', 'b'], 'x'), 'a');
  assert.throws(() => check.oneOf(['a'], ['a'], 'x'), /Invalid x/);
  assert.equal(check.requestId('a1b2c3d4-e5'), 'a1b2c3d4-e5');
  for (const bad of ['', 'short', '../../../x', 'a'.repeat(129), 5, null, ['a1b2c3d4']]) assert.throws(() => check.requestId(bad));
  assert.throws(() => check.text('x'.repeat(200_001)));
  assert.throws(() => check.plainObject(null, 'x'));
  assert.throws(() => check.bool('true'));
  assert.throws(() => check.coordinate(Infinity));
  assert.throws(() => check.dragPhase('stop'));
  assert.throws(() => check.settings([]));
  assert.throws(() => check.settings({ a: 'x'.repeat(600_000) }));
  assert.throws(() => check.secret('a\nb'));
  assert.equal(check.secret('  sk-1 '), 'sk-1');
  assert.equal(check.secret(null), null);
});

test('only the top frame of our page is trusted', () => {
  const wc = {};
  const frame = { parent: null, url: 'edge://app/renderer/index.html' };
  assert.equal(isTrustedSender({ sender: wc, senderFrame: frame }, wc), true);
  assert.equal(isTrustedSender({ sender: {}, senderFrame: frame }, wc), false);
  assert.equal(isTrustedSender({ sender: wc, senderFrame: null }, wc), false);
  assert.equal(isTrustedSender({ sender: wc, senderFrame: { ...frame, parent: {} } }, wc), false);
  assert.equal(isTrustedSender({ sender: wc, senderFrame: { ...frame, url: 'edge://application/x' } }, wc), false);
  assert.equal(isTrustedSender({ sender: wc, senderFrame: frame }, null), false);
});

// --- notch

const screenOf = (width, height, bar = 37, more = {}) => ({
  internal: true, bounds: { x: 0, y: 0, width, height }, workArea: { x: 0, y: bar, width, height: height - bar }, ...more,
});

test('notch: found by the shape of the panel, in every scaling', () => {
  for (const [w, h, width, height] of [[1512, 982, 185, 32], [1728, 1117, 185, 32], [1470, 956, 180, 31], [2056, 1329, 220, 38], [1800, 1169, 220, 38], [1710, 1107, 183, 32]]) {
    assert.deepEqual(notchOf(screenOf(w, h)), { width, height, real: true }, `${w}x${h}`);
  }
  for (const [w, h] of [[1512, 945], [1440, 900], [1280, 800], [1920, 1080], [2304, 1440], [1024, 768]]) assert.equal(notchOf(screenOf(w, h)).real, false, `${w}x${h}`);
  assert.equal(notchOf(screenOf(1512, 982, 37, { internal: false })).real, false, 'a monitor of that shape');
  assert.deepEqual(notchOf(screenOf(1920, 1080, 30)), { width: 180, height: 30, real: false });
  assert.deepEqual(notchOf(screenOf(1920, 1080, 0)), { width: 180, height: 24, real: false }, 'menu bar hides itself');
  assert.deepEqual(notchOf(screenOf(1512, 982), 210), { width: 210, height: 32, real: true });
});

test('notch window: top centre of the whole display, never larger than it', () => {
  assert.deepEqual(placeNotch(screenOf(1512, 982)), { x: 436, y: 0, width: 640, height: 680 });
  assert.deepEqual(placeNotch({ bounds: { x: -1920, y: 200, width: 1920, height: 1080 } }), { x: -1280, y: 200, width: 640, height: 680 });
  assert.deepEqual(placeNotch({ bounds: { x: 0, y: 0, width: 600, height: 500 } }), { x: 0, y: 0, width: 600, height: 500 });
});

// --- menu bar ring

test('ring colour: the tool closest to its limit, in the theme, readable on both menu bars', () => {
  const items = [{ pct: 20, color: '#a78bfa' }, { pct: 80, color: '#e8636f' }, { pct: null, color: '#4ff0b7' }];
  assert.equal(ringColor(items, { name: 'original' }, true), '#e8636f');
  assert.equal(ringColor(items, { name: 'neon' }, true), '#ff4f8b');
  assert.equal(ringColor(items, { name: 'mono' }, true), null);
  assert.equal(ringColor([{ pct: null, color: '#4ff0b7' }], { name: 'original' }, true), null);
  assert.equal(ringColor(undefined, undefined, false), null);
  for (const color of ['#4ff0b7', '#fdf3a7', '#000000', '#101040', '#ffffff']) {
    assert.ok(contrast(readable(color, false), '#ffffff') >= 3, color);
    assert.ok(contrast(readable(color, true), '#262626') >= 3, color);
  }
});

test('coloured ring: byte order, multiplied by alpha', () => {
  const pixel = (options, x = 30, y = 17) => { const { buffer } = ringBitmap(25, 2, options); return [...buffer.subarray((y * 36 + x) * 4, (y * 36 + x) * 4 + 4)]; };
  assert.deepEqual(pixel({ color: '#ff8000', rgba: true }), [255, 128, 0, 255]);
  assert.deepEqual(pixel({ color: '#ff8000' }), [0, 128, 255, 255]);
  const { buffer } = ringBitmap(60, 2, { color: '#ffffff' });
  for (let i = 0; i < buffer.length; i += 4) assert.ok(buffer[i] <= buffer[i + 3] + 1);
});

test('ring bitmap: black, alpha only, grows with the percentage', () => {
  const ink = (pct, scale) => {
    const { width, height, buffer } = ringBitmap(pct, scale);
    assert.equal(width, ICON_SIZE * scale);
    assert.equal(buffer.length, width * height * 4);
    let sum = 0;
    for (let i = 0; i < buffer.length; i += 4) {
      assert.equal(buffer[i] | buffer[i + 1] | buffer[i + 2], 0);
      sum += buffer[i + 3];
    }
    return sum;
  };
  for (const scale of [1, 2]) {
    const steps = [null, 10, 50, 90, 100].map((p) => ink(p, scale));
    for (let i = 1; i < steps.length; i += 1) assert.ok(steps[i] > steps[i - 1]);
    assert.equal(ink(250, scale), steps.at(-1));
    assert.equal(ink(NaN, scale), steps[0]);
  }
  const at = (pct, x, y) => ringBitmap(pct, 2).buffer[(y * 36 + x) * 4 + 3];
  assert.ok(at(25, 30, 17) > 200, 'a quarter fills the right side');
  assert.ok(at(25, 5, 17) < 100, 'and not the left');
});

// --- 1.7

test('two shortcuts never fight over the same keys', () => {
  assert.equal(canonical('Option+Cmd+K', 'darwin'), canonical('CommandOrControl+Alt+k', 'darwin'));
  assert.notEqual(canonical('CommandOrControl+K', 'linux'), canonical('Command+K', 'linux'));
  const live = new Map();
  const globalShortcut = { register: (a, fn) => !live.has(a) && Boolean(live.set(a, fn)), unregister: (a) => live.delete(a) };
  const pressed = [];
  const h = createHotkeys({ globalShortcut, platform: 'darwin', handlers: { main: () => pressed.push('main'), prompt: () => pressed.push('prompt') } });
  const ok = () => [h.ok('main'), h.ok('prompt')];
  h.set({ main: 'Alt+Command+E', prompt: 'Alt+Command+K' });
  assert.deepEqual([ok(), live.size], [[true, true], 2]);
  h.set({ main: 'Alt+Command+K', prompt: 'Alt+Command+E' });
  for (const fn of live.values()) fn();
  assert.deepEqual([ok(), pressed.sort()], [[true, true], ['main', 'prompt']]);
  h.set({ main: 'Alt+Command+K', prompt: 'Cmd+Option+K' });
  assert.deepEqual([ok(), [...live.keys()]], [[true, false], ['Alt+Command+K']]);
  h.suspend(true);
  assert.equal(live.size, 0);
  h.suspend(false);
  assert.deepEqual([[...live.keys()], ok()], [['Alt+Command+K'], [true, false]]);
  h.set({ main: '', prompt: 'Cmd+Option+K' });
  assert.deepEqual([[...live.keys()], ok()], [['Cmd+Option+K'], [true, true]], 'free again');
  h.set({ main: '', prompt: '' });
  assert.deepEqual([live.size, ok()], [0, [true, true]]);
  h.dispose();
});

test('pictures are served by their random name, as pictures only', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'a.png'), 'png');
  const types = { ['a'.repeat(24)]: 'image/png', ['b'.repeat(24)]: 'image/svg+xml', ['c'.repeat(24)]: 'text/html' };
  const asked = [];
  const handler = createHandler({ renderer: dir, shared: dir }, { media: (token) => { asked.push(token); return types[token] ? { file: path.join(dir, 'a.png'), type: types[token] } : null; } });
  const get = (rest, options) => handler(new Request(`edge://app/media/${rest}`, options));
  const good = await get('a'.repeat(24));
  assert.deepEqual([good.status, good.headers.get('content-type'), good.headers.get('x-content-type-options'), await good.text()], [200, 'image/png', 'nosniff', 'png']);
  const page = await handler(new Request('edge://app/renderer/a.png'));
  assert.equal(good.headers.get('content-security-policy'), page.headers.get('content-security-policy'));
  for (const bad of ['b'.repeat(24), 'c'.repeat(24), 'd'.repeat(24)]) assert.equal((await get(bad)).status, 404);
  const before = asked.length;
  for (const bad of ['short', '..%2Fa.png', `${'a'.repeat(24)}?x`, `${'a'.repeat(24)}/x`, '']) assert.equal((await get(bad)).status, 404);
  assert.equal(asked.length, before);
  assert.notEqual((await get('a'.repeat(24), { method: 'POST' })).status, 200);
});

test('a sign-in is stored like a key, and none of its parts gets into a message', async (t) => {
  const s = createSecrets({ file: path.join(tmp(t), 'secrets.json'), crypto: { available: async () => true, encrypt: async (v) => Buffer.from(v).reverse(), decrypt: async (b) => ({ result: Buffer.from(b).reverse().toString() }) }, log() {} });
  assert.equal((await s.set('higgsfield', JSON.stringify({ access: 'access-token-123', nested: { refresh: 'refresh-token-456' }, type: 'Bearer' }))).ok, true);
  assert.equal(s.redact('Bearer access-token-123 and refresh-token-456'), 'Bearer [key] and [key]');
});

test('a limit that runs out within the hour is announced once for each window', () => {
  const HOUR = 3600_000;
  const at = new Date(2026, 5, 10, 12).getTime();
  const on = { ...settings, notifications: true, welcomed: true };
  const id = on.providers[0].id;
  const shot = (now, runsOutAt, resetsAt, more = {}) => ({
    ...snap(10), generatedAt: now, items: [{ ...snap(10).items[0], id, kind: 'claude-code', name: 'Claude Code', windows: [{ label: '5h', pct: 70.6, resetsAt, runsOutAt, pace: 'fast', ...more }] }],
  });
  let state = null;
  const run1 = (s, wish = on) => {
    const r = dueNotifications({ snapshot: s, settings: wish, state });
    state = JSON.parse(JSON.stringify(r.state));
    return r.messages.filter((m) => m.level === 'forecast');
  };
  const reset = at + 3 * HOUR;
  assert.equal(run1(shot(at, null, reset)).length, 0);
  assert.equal(run1(shot(at, at + 2 * HOUR, reset)).length, 0, 'not yet');
  const [m] = run1(shot(at + HOUR, at + 1.6 * HOUR, reset));
  assert.match(m.title, /^Claude Code: 5h limit used up at about /);
  assert.match(m.body, /^At this pace\. 70% is used/);
  assert.equal(run1(shot(at + HOUR, null, reset)).length, 0);
  assert.equal(run1(shot(at + 1.2 * HOUR, at + 1.7 * HOUR, reset + 40_000)).length, 0, 'once');
  assert.equal(run1(shot(at + 4 * HOUR, at + 4.5 * HOUR, reset + 5 * HOUR)).length, 1, 'the next window');
  state = null;
  assert.equal(run1(shot(at, at + HOUR / 2, reset), { ...on, notifications: false }).length, 0);
  assert.equal(run1(shot(at, at + HOUR / 2, reset), { ...on, welcomed: false }).length, 0);
  assert.equal(run1({ ...shot(at, at + HOUR / 2, reset), mode: 'demo' }).length, 0);
});
