import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as soon } from 'node:timers/promises';
import { createPointerGuard } from '../../src/main/pointer-guard.js';
import { appPathProblem, createMenuHold, createQuickActions, safeUrl, wireTray } from '../../src/main/quick-actions.js';

const HOME = '/Users/me';
const TERMINAL = '/System/Applications/Utilities/Terminal.app';
const BUNDLES = {
  '/Applications/Claude.app': 'com.anthropic.claudefordesktop',
  '/Applications/ChatGPT.app': 'com.openai.codex',
  '/Applications/Codex.app': 'com.openai.codex',
  '/Applications/Gemini.app': 'com.google.GeminiMacOS',
  '/Applications/Ghostty.app': 'com.mitchellh.ghostty',
  '/Applications/iTerm.app': 'com.googlecode.iterm2',
  '/Applications/Zed.app': 'dev.zed.Zed',
  [`${HOME}/Applications/Cursor.app`]: 'com.todesktop.230313mzl4w4u92',
  [TERMINAL]: 'com.apple.Terminal',
};

/** installed: paths, or { path: bundle id }. running: executables. */
function setup({ installed = [TERMINAL], running = [], providers, failing = [], platform = 'darwin', ...options } = {}) {
  const apps = Array.isArray(installed) ? Object.fromEntries(installed.map((p) => [p, BUNDLES[p] ?? 'org.example.other'])) : installed;
  const h = { calls: [], urls: [], sent: [], logs: [], menus: [], held: 0, released: 0, done: [], apps };
  h.settings = {
    period: 'today',
    providers: providers ?? ['claude-code', 'codex', 'gemini-cli', 'anthropic-api', 'openrouter', 'feed'].map((kind) => ({ id: kind, kind, name: `The ${kind}`, open: null })),
  };
  h.window = { isDestroyed: () => false, isVisible: () => true };
  const Menu = {
    buildFromTemplate(template) {
      const menu = { template, closed: 0, popup(o) { menu.options = o; h.menus.push(menu); }, closePopup() { menu.closed += 1; } };
      return menu;
    },
  };
  h.actions = createQuickActions({
    home: HOME, getSettings: () => h.settings, platform, Menu,
    shell: {
      openExternal: async (url) => { h.urls.push(url); },
      openPath: async (p) => { h.urls.push(`path ${p}`); return failing.includes(p) ? `Error with ${p}` : ''; },
      showItemInFolder: (p) => { h.urls.push(`show ${p}`); },
    },
    exists: (p) => p in apps,
    realpath: (p) => p,
    execFile(file, args, opts, cb) {
      assert.ok(Array.isArray(args) && !opts.shell);
      h.calls.push([file, ...args]);
      if (failing.includes(file)) return cb(new Error('exit 1'), '');
      if (file === '/usr/bin/plutil') return cb(null, `${apps[args.at(-1).replace('/Contents/Info.plist', '')]}\n`);
      if (file === '/bin/ps') return cb(null, ['/sbin/launchd', ...running].join('\n'));
      return cb(null, '');
    },
    log: (...parts) => h.logs.push(parts.join(' ')),
    send: (c) => h.sent.push(c),
    getWindow: () => h.window,
    hold: () => { h.held += 1; return () => { h.released += 1; }; },
    actions: Object.fromEntries(['setPeriod', 'refresh', 'settings', 'quit', 'hide', 'copyRecap'].map((n) => [n, (...a) => h.done.push([n, ...a])])),
    ...options,
  });
  h.opened = () => h.calls.filter(([f]) => f === '/usr/bin/open');
  h.open = async (id, open) => {
    if (open !== undefined) h.settings.providers.find((p) => p.id === id).open = open;
    return h.actions.openTool(id);
  };
  h.item = (id) => h.menus.at(-1).template.find((i) => i.id === id);
  return h;
}

test("automatic: the tool's own app, else the terminal, else the web", async () => {
  let h = setup({ installed: Object.keys(BUNDLES) });
  assert.deepEqual(await h.open('claude-code'), { ok: true, message: 'Opened Claude.' });
  await h.open('codex');
  await h.open('gemini-cli');
  assert.deepEqual(h.opened(), [
    ['/usr/bin/open', '-a', '/Applications/Claude.app'],
    ['/usr/bin/open', '-a', '/Applications/ChatGPT.app'],
    ['/usr/bin/open', '-a', '/Applications/Gemini.app'],
  ]);
  h = setup();
  await h.open('claude-code');
  assert.deepEqual(h.opened(), [['/usr/bin/open', '-a', TERMINAL]]);
  h = setup({ installed: [] });
  await h.open('claude-code');
  assert.deepEqual([h.opened(), h.urls], [[], ['https://claude.ai/code']]);
  // A bill has no app and no terminal.
  h = setup({ installed: Object.keys(BUNDLES) });
  await h.open('anthropic-api');
  assert.deepEqual([h.opened(), h.urls], [[], ['https://platform.claude.com']]);
  assert.equal((await h.open('feed')).ok, false);
  assert.equal((await h.open('nobody')).ok, false);
});

test('an app of the same name from somebody else is not taken for the tool', async () => {
  const h = setup({ installed: { '/Applications/Gemini.app': 'com.macpaw.site.Gemini2', '/Applications/ChatGPT.app': 'com.openai.chat', [TERMINAL]: 'com.apple.Terminal' } });
  await h.open('gemini-cli');
  await h.open('codex');
  assert.deepEqual(h.opened().map((c) => c[2]), [TERMINAL, TERMINAL]);
  // The older ChatGPT is there to be chosen, though.
  assert.deepEqual((await h.actions.listOpeners()).map((o) => o.label), ['ChatGPT Classic', 'Terminal']);
});

test('the terminal that is running wins, then one that was installed, then Terminal', async () => {
  const installed = ['/Applications/Ghostty.app', '/Applications/iTerm.app', TERMINAL];
  const pick = async (running, failing) => {
    const h = setup({ installed, running, failing });
    await h.open('claude-code');
    return h.opened()[0][2];
  };
  assert.equal(await pick([]), installed[0]);
  assert.equal(await pick(['/Applications/iTerm.app/Contents/MacOS/iTerm2']), installed[1]);
  assert.equal(await pick([`${TERMINAL}/Contents/MacOS/Terminal`]), TERMINAL);
  assert.equal(await pick(['/tmp/iTerm.app/Contents/MacOS/iTerm2', '/Applications/iTerm.app.old/Contents/MacOS/x']), installed[0]);
  assert.equal(await pick([], ['/bin/ps']), installed[0]);
});

test('what the settings say is opened, or refused in plain words; never something else instead', async () => {
  const h = setup({ installed: ['/Applications/Zed.app', '/Applications/iTerm.app', TERMINAL] });
  assert.equal((await h.open('codex', { type: 'app', target: '/Applications/Zed.app' })).ok, true);
  assert.equal((await h.open('codex', { type: 'terminal', target: 'iterm' })).ok, true);
  assert.equal((await h.open('codex', { type: 'url', target: 'https://example.com/a?b=1' })).ok, true);
  assert.deepEqual(h.opened().map((c) => c[2]), ['/Applications/Zed.app', '/Applications/iTerm.app']);
  assert.deepEqual(h.urls, ['https://example.com/a?b=1']);
  const before = h.calls.length;
  for (const open of [
    { type: 'app', target: '/Applications/Gone.app' },
    { type: 'app', target: '/tmp/Evil.app' },
    { type: 'app', target: '/Applications/../tmp/Evil.app' },
    { type: 'app', target: '-n' },
    { type: 'app', target: '/Applications/Zed.app/Contents/MacOS/zed' },
    { type: 'app', target: ['/Applications/Zed.app'] },
    { type: 'terminal', target: 'warp' },
    { type: 'terminal', target: 'constructor' },
    { type: 'terminal', target: '/Applications/iTerm.app' },
    { type: 'url', target: 'http://example.com' },
    { type: 'url', target: 'file:///etc/passwd' },
    { type: 'url', target: 'https://me:secret@example.com' },
    { type: 'shell', target: 'rm -rf /' },
    { type: 'app' }, {}, 'x', 7,
  ]) {
    const result = await h.open('codex', open);
    assert.equal(result.ok, false, JSON.stringify(open));
    assert.match(result.message, /^[A-Z].*\.$/);
  }
  assert.equal(h.opened().length, 2);
  assert.equal(h.urls.length, 1);
  assert.ok(h.calls.length - before <= 1);
});

test('folders of projects: shown, in the editor that runs, and an app that is there already to the front', async () => {
  const folder = `${HOME}/dev/shop`;
  const FINDER = '/System/Library/CoreServices/Finder.app';
  let h = setup({ realpath: (p) => (p === '/swapped' ? '/x/Evil' : p), installed: { ...BUNDLES, '/Applications/Visual Studio Code.app': 'com.microsoft.VSCode' }, running: ['/Applications/Zed.app/Contents/MacOS/zed'], failing: [] });
  assert.deepEqual(await h.actions.openFolder({ folder, name: 'Shop' }), { ok: true, message: 'Opened Shop.' });
  await h.actions.openFolder({ folder: '/x/Evil.app', name: 'x' });
  await h.actions.openFolder({ folder: '/x/.config', name: 'x' });
  assert.deepEqual(h.urls, ['show /x/Evil.app', 'show /x/.config'], 'the system never decides what to do with a folder');
  assert.deepEqual(h.opened().splice(0), [['/usr/bin/open', '-a', FINDER, folder]]);
  h.calls.length = 0;
  for (const open of [h.actions.openFolder, h.actions.openEditor]) assert.deepEqual(await open({ folder: '/swapped', name: 'x' }), { ok: false, message: 'x is not where it was.' });
  assert.deepEqual(h.opened(), [], 'a link has been put in its place');
  assert.deepEqual(await h.actions.openEditor({ folder, name: 'Shop' }), { ok: true, message: 'Opened Shop in Zed.' });
  assert.deepEqual(h.opened(), [['/usr/bin/open', '-a', '/Applications/Zed.app', folder]]);
  assert.equal(await h.actions.bringUp({ file: '/Applications/Ghostty.app', name: 'Ghostty' }), true);
  assert.equal(await h.actions.bringUp({ file: '/tmp/x', name: 'x' }), false);
  assert.equal(h.opened().length, 2);
  h = setup();
  assert.match((await h.actions.openEditor({ folder, name: 'Shop' })).message, /^No editor was found/);
  h = setup({ platform: 'linux', failing: ['/gone'] });
  assert.deepEqual([await h.actions.openFolder({ folder, name: 'Shop' }), await h.actions.openFolder({ folder: '/gone', name: 'x' })], [{ ok: true, message: 'Opened Shop.' }, { ok: false, message: 'x could not be opened.' }]);
  h = setup({ installed: ['/Applications/Zed.app'], failing: ['/usr/bin/open'] });
  assert.equal((await h.actions.openFolder({ folder, name: 'x' })).ok, false);
  assert.deepEqual(await h.actions.openEditor({ folder, name: 'Shop' }), { ok: false, message: 'Zed could not be opened.' });
  assert.ok(!h.logs.join().includes(folder));
});

test('app paths and links', () => {
  for (const ok of ['/Applications/Zed.app', '/Applications/Setapp/X Y.app', '/System/Applications/Utilities/Terminal.app', `${HOME}/Applications/A.app`]) assert.equal(appPathProblem(ok, HOME), null, ok);
  for (const bad of ['', null, 'Zed.app', '/Applications/Zed', '/Applications//Zed.app', '/Applications/A.app/Contents/B.app', '/ApplicationsX/A.app', '/Users/other/Applications/A.app', '/Applications/A\n.app', '/Applications/a\0.app']) assert.ok(appPathProblem(bad, HOME), String(bad));
  assert.equal(safeUrl('https://claude.ai/code'), 'https://claude.ai/code');
  for (const bad of ['javascript:alert(1)', 'http://a.b', 'https://', 'https://u@a.b', `https://a.b/${'x'.repeat(3000)}`, null, {}]) assert.equal(safeUrl(bad), null);
});

test('a link in the Applications folder must not lead out of it', async () => {
  const h = setup({ installed: ['/Applications/Zed.app'], realpath: () => '/private/tmp/Evil.app' });
  assert.equal((await h.open('codex', { type: 'app', target: '/Applications/Zed.app' })).ok, false);
  assert.deepEqual(h.opened(), []);
  // Safari is such a link, into the sealed system.
  const safari = setup({ installed: ['/Applications/Safari.app'], realpath: () => '/System/Cryptexes/App/System/Applications/Safari.app' });
  assert.equal((await safari.open('codex', { type: 'app', target: '/Applications/Safari.app' })).ok, true);
});

test('a start that fails says so', async () => {
  const h = setup({ failing: ['/usr/bin/open'] });
  assert.deepEqual(await h.open('codex'), { ok: false, message: 'Terminal could not be opened.' });
  await h.actions.showMenu({ providerId: 'codex' });
  h.item('open').click();
  await soon();
  await soon();
  assert.ok(h.sent.includes('notice:Terminal could not be opened.'));
});

test('the picker lists apps by path and terminals by id; not on a Mac: nothing', async () => {
  const h = setup({ installed: Object.keys(BUNDLES) });
  const list = await h.actions.listOpeners();
  assert.deepEqual(list.find((o) => o.label === 'Cursor'), { type: 'app', target: `${HOME}/Applications/Cursor.app`, label: 'Cursor' });
  assert.deepEqual(list.filter((o) => o.type === 'terminal').map((o) => o.target), ['ghostty', 'iterm', 'terminal']);
  // Everything on the list can be opened again when it comes back from the settings.
  for (const { type, target } of list) assert.equal((await h.open('codex', { type, target })).ok, true, target);
  const looks = h.calls.length;
  await h.actions.listOpeners();
  assert.equal(h.calls.length, looks, 'looked up once');
  const linux = setup({ installed: Object.keys(BUNDLES), platform: 'linux' });
  assert.deepEqual(await linux.actions.listOpeners(), []);
  await linux.open('codex');
  assert.deepEqual([linux.calls, linux.urls], [[], ['https://chatgpt.com/codex']]);
});

test('menu of a ring: float it, or put it back; only where that is possible', async () => {
  const h = setup({ installed: [TERMINAL], actions: { float: (id) => h.done.push(['float', id]), putBack: (id) => h.done.push(['putBack', id]) } });
  await h.actions.showMenu({ providerId: 'codex' });
  assert.equal(h.item('put-back'), undefined);
  assert.equal(h.item('float').label, 'Float this ring');
  h.item('float').click();
  h.settings.floating = [{ id: 'codex', x: 1, y: 1, displayId: null }];
  await h.actions.showMenu({ providerId: 'codex' });
  assert.equal(h.item('float'), undefined);
  assert.equal(h.item('put-back').label, 'Put back');
  h.item('put-back').click();
  await soon();
  assert.deepEqual(h.done, [['float', 'codex'], ['putBack', 'codex']]);
});

test('menu of a ring', async () => {
  const h = setup({ installed: ['/Applications/Claude.app', '/Applications/iTerm.app', TERMINAL] });
  await h.actions.showMenu({ providerId: 'claude-code' });
  const labels = () => h.menus.at(-1).template.map((i) => i.label ?? '-');
  assert.deepEqual(labels(), ['Open Claude', 'Open iTerm', 'Usage page', '-', 'Insights', 'Copy recap', '-', 'Pin', 'Hide from sidebar']);
  assert.equal(h.menus[0].options.window, h.window);
  assert.deepEqual([h.held, h.released], [1, 0]);
  for (const id of ['usage', 'insights', 'pin', 'hide', 'recap']) h.item(id).click();
  await soon();
  assert.deepEqual(h.urls, ['https://claude.ai/settings/usage']);
  assert.deepEqual(h.sent, ['insights:claude-code', 'pin:claude-code']);
  assert.deepEqual(h.done, [['hide', 'claude-code'], ['copyRecap', 'claude-code']]);
  h.menus[0].options.callback();
  h.menus[0].options.callback();
  assert.deepEqual([h.held, h.released, h.sent.at(-1)], [1, 1, 'menu:closed']);
  // The terminal is not offered twice, and a pinned card can be let go.
  await h.actions.showMenu({ providerId: 'codex', pinned: true });
  assert.deepEqual(labels(), ['Open iTerm', 'Usage page', '-', 'Insights', 'Copy recap', '-', 'Unpin', 'Hide from sidebar']);
});

test('a name with & in it, and an opener that is gone', async () => {
  const h = setup({ providers: [{ id: 'a', kind: 'feed', name: 'R&D', open: { type: 'app', target: '/Applications/Gone.app' } }] });
  await h.actions.showMenu({ providerId: 'a' });
  assert.deepEqual([h.item('open').label, h.item('open').enabled, h.item('usage')], ['Open R&&D', false, undefined]);
});

test('menu of the empty rail', async () => {
  const h = setup();
  h.settings.period = '30d';
  await h.actions.showMenu();
  assert.deepEqual(h.item('period').submenu.filter((i) => i.checked).map((i) => i.id), ['period-30d']);
  h.item('period').submenu[1].click();
  for (const id of ['refresh', 'settings', 'quit']) h.item(id).click();
  await soon();
  assert.deepEqual(h.done, [['setPeriod', '7d'], ['refresh'], ['settings'], ['quit']]);
});

test('whatever goes wrong, the window is let go and the sidebar hears that there is no menu', async () => {
  let h = setup();
  await h.actions.showMenu({ providerId: 'nobody' });
  assert.deepEqual([h.menus.length, h.held, h.sent], [0, 0, ['menu:closed']]);
  h = setup({ Menu: { buildFromTemplate: () => ({ popup() { throw new Error('no'); } }) } });
  await h.actions.showMenu();
  assert.deepEqual([h.held, h.released, h.sent], [1, 1, ['menu:closed']]);
  h = setup();
  h.window.isVisible = () => false;
  await h.actions.showMenu();
  assert.deepEqual([h.menus.length, h.held, h.sent], [0, 0, ['menu:closed']]);
  // A second menu replaces the first; hiding the sidebar closes the last one, even if its callback never comes.
  h = setup();
  await h.actions.showMenu();
  await h.actions.showMenu({ providerId: 'codex' });
  assert.deepEqual([h.menus.length, h.menus[0].closed, h.held, h.released], [2, 1, 2, 1]);
  h.menus[0].options.callback(); // late
  assert.equal(h.released, 1);
  h.actions.closeMenu();
  h.actions.closeMenu();
  assert.deepEqual([h.menus[1].closed, h.released], [1, 2]);
  // Two quick clicks: only the last one opens something.
  h = setup();
  await Promise.all([h.actions.showMenu({ providerId: 'codex' }), h.actions.showMenu({ providerId: 'claude-code' })]);
  assert.deepEqual([h.menus.length, h.held], [1, 1]);
});

/* ---- with the real pointer guard ---- */

const IN = { x: 1450, y: 300 };
const MENU = { x: 1200, y: 340 }; // over the window, but over the menu, not the silhouette
const OUT = { x: 200, y: 300 };

function overlay() {
  const h = { t: 0, cursor: IN, passThrough: null, moves: [], leaves: 0, level: 'screen-saver', timers: new Map(), id: 0 };
  h.guard = createPointerGuard({
    getCursor: () => h.cursor,
    getBounds: () => ({ x: 1000, y: 0, width: 480, height: 760 }),
    setPassThrough: (v) => { h.passThrough = v; },
    sendMove: (p) => { h.moves.push(p); h.guard.want(p === IN); }, // the page: clicks only on the silhouette
    sendLeave: () => { h.leaves += 1; h.guard.want(false); },
    ping: () => h.guard.pong(h.guard.state().wanted),
    now: () => h.t,
    setTimer: (fn, ms) => { h.id += 1; h.timers.set(h.id, { fn, at: h.t + ms }); return h.id; },
    clearTimer: (id) => h.timers.delete(id),
  });
  h.run = (ms) => {
    const end = h.t + ms;
    for (;;) {
      const next = [...h.timers].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      h.timers.delete(next[0]);
      h.t = next[1].at;
      next[1].fn();
    }
    h.t = end;
  };
  h.win = {
    isDestroyed: () => false,
    getBounds: () => ({ x: 1000, y: 0, width: 480, height: 760 }),
    setAlwaysOnTop: (_on, level) => { h.level = level; },
    webContents: { sendInputEvent: (e) => { assert.equal(e.type, 'mouseLeave'); h.leaves += 1; h.guard.want(false); } },
  };
  h.hold = createMenuHold({ win: h.win, guard: h.guard, getCursor: () => h.cursor });
  h.guard.reset();
  h.guard.start();
  h.run(300);
  assert.equal(h.passThrough, false);
  h.guard.native('mouseDown'); // the right button; the menu takes its release
  return h;
}

test('without the hold a menu leaves the window catching clicks', () => {
  const h = overlay();
  h.cursor = OUT;
  h.run(5000);
  assert.equal(h.passThrough, false);
});

test('with it, clicks pass while the menu is open and are right again wherever the pointer ends', () => {
  for (const [end, catches] of [[OUT, false], [MENU, false], [IN, true]]) {
    const h = overlay();
    const moves = h.moves.length;
    const release = h.hold();
    assert.deepEqual([h.passThrough, h.level], [true, 'status']);
    h.cursor = MENU;
    h.run(20_000);
    assert.deepEqual([h.passThrough, h.moves.length], [true, moves], 'the page does not follow the pointer over the menu');
    h.cursor = end;
    release();
    release();
    h.run(300);
    assert.deepEqual([h.passThrough, h.level], [!catches, 'screen-saver']);
    assert.equal(h.leaves, end === OUT ? 1 : 0);
    // Hovering works as before.
    h.cursor = IN;
    h.run(500);
    assert.equal(h.passThrough, false);
    h.cursor = OUT;
    h.run(500);
    assert.equal(h.passThrough, true);
  }
});

test('a guard that must not run (screen locked) stays off', () => {
  const h = overlay();
  const release = createMenuHold({ win: h.win, guard: h.guard, getCursor: () => h.cursor, resume: () => {} })();
  release();
  h.run(500);
  assert.deepEqual([h.passThrough, h.guard.state().running], [true, false]);
});

/* ---- menu bar item ---- */

test('menu bar item: left toggles, right and ctrl show the menu', () => {
  const on = {};
  const seen = [];
  const tray = {
    on: (name, fn) => { on[name] = fn; },
    setIgnoreDoubleClickEvents: (v) => seen.push(['single', v]),
    popUpContextMenu: (m) => seen.push(['pop', m]),
    setContextMenu: (m) => seen.push(['attach', m]),
  };
  const setMenu = wireTray({ tray, onToggle: () => seen.push(['toggle']), platform: 'darwin' });
  on['right-click']({});
  setMenu('menu');
  on.click({ ctrlKey: false });
  on.click({ ctrlKey: true });
  on['right-click']({});
  on.click(); // VoiceOver
  assert.deepEqual(seen, [['single', true], ['toggle'], ['pop', 'menu'], ['pop', 'menu'], ['toggle']]);
  seen.length = 0;
  wireTray({ tray, onToggle() {}, platform: 'linux' })('menu');
  assert.deepEqual(seen, [['attach', 'menu']]);
});
