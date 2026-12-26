// Quick actions: opening the tool behind a ring, the native menus of the sidebar, and the clicks on the menu bar item.
//
// What gets opened comes from a settings file, so nothing in it is trusted: an app must be an existing bundle in one of
// the Applications folders, a terminal must be one of the ids below, a link must be plain https. Apps are started with
// /usr/bin/open and an argument array; there is no shell anywhere.
//
// Bundle ids and app names: Homebrew casks, read on 2026-12-26 (claude, chatgpt, chatgpt-classic, codex-app,
// google-gemini, iterm2, ghostty, warp, wezterm, kitty, alacritty, visual-studio-code, grok-build-app, zed).
// Not in any cask, because it is part of macOS: Terminal.

import { execFile as nodeExecFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { MONEYLESS_KINDS } from '../shared/defaults.js';

const OPEN = '/usr/bin/open';
const FINDER = '/System/Library/CoreServices/Finder.app';
const PLUTIL = '/usr/bin/plutil';
const PS = '/bin/ps';
const LOOK_MS = 60_000; // how long a look at the Applications folders is good for

/** The tools' own Mac apps. Several can have the same id: the app was renamed and old copies are still around. */
const APPS = {
  claude: { label: 'Claude', bundle: 'com.anthropic.claudefordesktop', files: ['Claude.app'] },
  codex: { label: 'Codex', bundle: 'com.openai.codex', files: ['Codex.app'] }, // until July 2026
  chatgpt: { label: 'ChatGPT', bundle: 'com.openai.codex', files: ['ChatGPT.app'] }, // Codex became part of it
  // The older app cannot run Codex, so it is offered but never chosen automatically.
  'chatgpt-classic': { label: 'ChatGPT Classic', bundle: 'com.openai.chat', files: ['ChatGPT Classic.app', 'ChatGPT.app'] },
  gemini: { label: 'Gemini', bundle: 'com.google.GeminiMacOS', files: ['Gemini.app'] }, // MacPaw's Gemini has another id
  vscode: { label: 'Visual Studio Code', bundle: 'com.microsoft.VSCode', files: ['Visual Studio Code.app'] },
  cursor: { label: 'Cursor', bundle: 'com.todesktop.230313mzl4w4u92', files: ['Cursor.app'] },
  'grok-build': { label: 'Grok Build', bundle: 'com.todesktop.230313mzl4w4u92', files: ['Grok Build.app'] }, // Cursor's new name
  zed: { label: 'Zed', bundle: 'dev.zed.Zed', files: ['Zed.app'] },
};

/** In the order of preference when none, or more than one, is running: whoever installed one does not use Apple's. */
const TERMINALS = {
  ghostty: { label: 'Ghostty', bundle: 'com.mitchellh.ghostty', files: ['Ghostty.app'] },
  iterm: { label: 'iTerm', bundle: 'com.googlecode.iterm2', files: ['iTerm.app'] },
  warp: { label: 'Warp', bundle: 'dev.warp.Warp-Stable', files: ['Warp.app'] },
  wezterm: { label: 'WezTerm', bundle: 'com.github.wez.wezterm', files: ['WezTerm.app'] },
  kitty: { label: 'kitty', bundle: 'net.kovidgoyal.kitty', files: ['kitty.app'] },
  alacritty: { label: 'Alacritty', bundle: 'org.alacritty', files: ['Alacritty.app'] },
  terminal: { label: 'Terminal', bundle: 'com.apple.Terminal', files: ['Terminal.app'], system: true },
};
export const TERMINAL_IDS = Object.keys(TERMINALS);

/**
 * apps: tried in this order. web: the tool in the browser. usage: the page that shows the plan or the bill.
 * Sources of the links, and what could not be checked from here:
 *   claude.ai/code, claude.ai/settings/usage: Claude Code's documentation. platform.claude.com/usage: answers.
 *   chatgpt.com/codex: Codex' README. chatgpt.com/settings/usage: CHATGPT_USAGE_URL in Codex' source.
 *   Gemini CLI has no page with a personal count (that is /stats in the CLI); its own documentation links the limits.
 *   Not checked: gemini.google.com/app, platform.openai.com/usage, openrouter.ai/activity.
 */
const TOOLS = {
  'claude-code': { apps: ['claude'], terminal: true, web: 'https://claude.ai/code', usage: 'https://claude.ai/settings/usage' },
  codex: { apps: ['chatgpt', 'codex'], terminal: true, web: 'https://chatgpt.com/codex', usage: 'https://chatgpt.com/settings/usage' },
  'gemini-cli': {
    apps: ['gemini'], terminal: true, web: 'https://gemini.google.com/app',
    usage: 'https://developers.google.com/gemini-code-assist/resources/quotas', usageLabel: 'Limits page',
  },
  'anthropic-api': { apps: [], web: 'https://platform.claude.com', usage: 'https://platform.claude.com/usage' },
  'openai-api': { apps: [], web: 'https://platform.openai.com', usage: 'https://platform.openai.com/usage' },
  openrouter: { apps: [], web: 'https://openrouter.ai', usage: 'https://openrouter.ai/activity' },
  higgsfield: { apps: [], web: 'https://higgsfield.ai' },
  feed: { apps: [] },
};

/** Those that open a folder, in the order of preference when none, or more than one, is running. */
const EDITORS = ['vscode', 'cursor', 'grok-build', 'zed'];

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['month', 'This month']];

/** A menu shows a single & as nothing. */
const plain = (text) => String(text).replace(/&/g, '&&');
const inside = (folder, file) => file.startsWith(`${folder}/`);

/** https without a user name or password in it, or null. */
export function safeUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/** Why an app path is refused, or null if it is fine. Says nothing about whether the app exists. */
export function appPathProblem(value, home) {
  // eslint-disable-next-line no-control-regex
  if (typeof value !== 'string' || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value)) return 'That is not an app.';
  if (!path.posix.isAbsolute(value) || path.posix.normalize(value) !== value || !value.endsWith('.app')) return 'That is not an app.';
  const folder = ['/Applications', '/System/Applications', `${home}/Applications`].find((f) => inside(f, value));
  if (!folder) return 'The app has to be in the Applications folder.';
  if (value.slice(folder.length + 1).split('/').slice(0, -1).some((part) => part.endsWith('.app'))) return 'That is not an app.';
  return null;
}

/**
 * home, getSettings, shell, Menu, execFile, exists, log: as in Electron and Node. send(command): to the sidebar.
 * getWindow(): the overlay's BrowserWindow, for the menus. hold(): called right before a menu opens; returns a function
 * for when it has closed (createMenuHold below). actions: { setPeriod(id), refresh(), settings(), quit(), hide(id),
 * copyRecap(id), float(id), putBack(id) }: the things only main can do; what is missing is left out of the menu.
 */
export function createQuickActions({
  home, getSettings, shell, Menu, execFile = nodeExecFile, exists = existsSync, log = () => {}, send = () => {},
  getWindow = () => null, hold = () => () => {}, actions = {},
  realpath = realpathSync, platform = process.platform, now = Date.now,
}) {
  const mac = platform === 'darwin';
  const seen = new Map(); // app path -> { at, bundle }

  const run = (file, args, timeout = 5000) => new Promise((resolve, reject) => {
    execFile(file, args, { timeout, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' }, (error, stdout) => {
      if (error) reject(error);
      else resolve(String(stdout ?? ''));
    });
  });

  // --- What is installed -------------------------------------------------------------------------------------------

  async function bundleOf(file) {
    const known = seen.get(file);
    if (known && now() - known.at < LOOK_MS) return known.bundle;
    let bundle = null;
    try {
      bundle = (await run(PLUTIL, ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', `${file}/Contents/Info.plist`])).trim() || null;
    } catch (err) {
      log(`app ${path.posix.basename(file)}: ${err.message}`);
    }
    seen.set(file, { at: now(), bundle });
    return bundle;
  }

  /** Path of an installed app of the lists above, or null. A name alone is not enough: other makers use the same ones. */
  async function locate(app) {
    if (!mac) return null;
    const folders = app.system ? ['/System/Applications/Utilities', '/Applications/Utilities'] : ['/Applications', `${home}/Applications`];
    for (const folder of folders) {
      for (const name of app.files) {
        const file = `${folder}/${name}`;
        if (exists(file) && (await bundleOf(file))?.toLowerCase() === app.bundle.toLowerCase()) return file;
      }
    }
    return null;
  }

  const locateAll = async (list) => (await Promise.all(Object.entries(list).map(async ([id, app]) => ({ id, label: app.label, file: await locate(app) }))))
    .filter((entry) => entry.file);

  async function runningPrograms() {
    try {
      return (await run(PS, ['-axww', '-o', 'comm='])).split('\n').map((line) => line.trim());
    } catch (err) {
      log(`running programs: ${err.message}`);
      return [];
    }
  }

  /** The terminal in use: the one that is running, else the first one installed. */
  async function pickTerminal() {
    const installed = await locateAll(TERMINALS);
    if (installed.length < 2) return installed[0] ?? null;
    const programs = await runningPrograms();
    return installed.find((t) => programs.some((p) => inside(`${t.file}/Contents/MacOS`, p))) ?? installed[0];
  }

  // --- Choosing ----------------------------------------------------------------------------------------------------

  const fail = (message) => ({ problem: message });

  /** An app the user chose. A symbolic link must not lead out of the Applications folders either. */
  function chosenApp(target) {
    const problem = appPathProblem(target, home);
    if (problem) return fail(problem);
    const name = path.posix.basename(target, '.app');
    if (!exists(target)) return fail(`${name} is not installed any more. Choose another app in the settings.`);
    try {
      const real = realpath(target);
      // Safari is a link into the sealed part of the system.
      if (real !== target && !inside('/System', real) && appPathProblem(real, home)) return fail('The app has to be in the Applications folder.');
    } catch {
      return fail(`${name} cannot be opened.`);
    }
    return { type: 'app', label: name, file: target };
  }

  /** What a click opens: { type, label, file | url } or { problem }. */
  async function resolve(provider) {
    const tool = TOOLS[provider.kind] ?? TOOLS.feed;
    const chosen = provider.open;
    if (chosen !== null && chosen !== undefined) {
      if (chosen.type === 'url') {
        const url = safeUrl(chosen.target);
        return url ? { type: 'url', label: new URL(url).hostname, url } : fail('Only https links can be opened.');
      }
      if (chosen.type !== 'app' && chosen.type !== 'terminal') return fail('Choose in the settings what should open.');
      if (!mac) return fail('Apps can only be opened on a Mac.');
      if (chosen.type === 'app') return chosenApp(chosen.target);
      const known = typeof chosen.target === 'string' && Object.hasOwn(TERMINALS, chosen.target) ? TERMINALS[chosen.target] : null;
      if (!known) return fail('That terminal is not known.');
      const file = await locate(known);
      return file ? { type: 'terminal', label: known.label, file } : fail(`${known.label} is not installed any more. Choose another one in the settings.`);
    }
    for (const id of tool.apps) {
      const file = await locate(APPS[id]);
      if (file) return { type: 'app', label: APPS[id].label, file };
    }
    const terminal = tool.terminal ? await pickTerminal() : null;
    if (terminal) return { type: 'terminal', label: terminal.label, file: terminal.file };
    if (tool.web) return { type: 'url', label: `${provider.name} on the web`, url: tool.web };
    return fail('Choose in the settings what should open.');
  }

  /** Where a quick prompt starts: the terminal chosen for that tool, else the one in use. { id, label, file } or { problem } */
  async function terminalFor(kind) {
    if (!mac) return fail('Terminals can only be opened on a Mac.');
    const chosen = getSettings().providers.find((p) => p.kind === kind && p.open?.type === 'terminal');
    if (chosen) {
      const found = await resolve(chosen);
      return found.problem ? found : { id: chosen.open.target, label: found.label, file: found.file };
    }
    return await pickTerminal() ?? fail('No terminal was found.');
  }

  // --- Opening -----------------------------------------------------------------------------------------------------

  async function launch(what) {
    if (what.problem) return { ok: false, message: what.problem };
    try {
      if (what.type === 'url') await shell.openExternal(what.url);
      else await run(OPEN, ['-a', what.file], 15_000);
      return { ok: true, message: `Opened ${what.label}.` };
    } catch (err) {
      log(`open ${what.label}: ${err.message}`);
      return { ok: false, message: `${what.label[0].toUpperCase()}${what.label.slice(1)} could not be opened.` };
    }
  }

  const providerOf = (id) => (typeof id === 'string' ? getSettings().providers.find((p) => p.id === id) ?? null : null);

  async function openTool(providerId) {
    const provider = providerOf(providerId);
    if (!provider) return { ok: false, message: 'This tool is not in the sidebar any more.' };
    return launch(await resolve(provider));
  }

  async function openTerminal() {
    const terminal = await pickTerminal();
    return launch(terminal ? { type: 'terminal', ...terminal } : fail('No terminal was found.'));
  }

  // --- Folders of projects (src/projects) --------------------------------------------------------------------------

  /**
   * Something behind a dot can make a folder a package: opening it would start it. Those are only shown.
   * folder: its real path, as it was when it was read. A link that stands there now could lead to an app.
   */
  async function openFolder({ folder, name }) {
    try {
      if (realpath(folder) !== folder) return { ok: false, message: `${name} is not where it was.` };
      if (/\.[^.\s]+$/.test(path.posix.basename(folder))) shell.showItemInFolder(folder);
      else if (mac) await run(OPEN, ['-a', FINDER, folder], 15_000); // the Finder shows a folder, whatever the system would do with it
      else if (await shell.openPath(folder)) return { ok: false, message: `${name} could not be opened.` };
      return { ok: true, message: `Opened ${name}.` };
    } catch {
      return { ok: false, message: `${name} could not be opened.` }; // the message of the error has the path in it
    }
  }

  /** In the editor in use: the one that is running, else the first one installed. */
  async function openEditor({ folder, name }) {
    if (!mac) return { ok: false, message: 'Apps can only be opened on a Mac.' };
    const moved = { ok: false, message: `${name} is not where it was.` };
    const editors = await locateAll(Object.fromEntries(EDITORS.map((id) => [id, APPS[id]])));
    if (!editors.length) return { ok: false, message: 'No editor was found: Visual Studio Code, Cursor or Zed.' };
    const programs = editors.length > 1 ? await runningPrograms() : [];
    const editor = editors.find((e) => programs.some((p) => inside(`${e.file}/Contents/MacOS`, p))) ?? editors[0];
    try {
      if (realpath(folder) !== folder) return moved;
    } catch {
      return moved;
    }
    try {
      await run(OPEN, ['-a', editor.file, folder], 15_000);
      return { ok: true, message: `Opened ${name} in ${editor.label}.` };
    } catch (err) {
      log(`open ${editor.label}: ${err.code ?? err.name}`);
      return { ok: false, message: `${editor.label} could not be opened.` };
    }
  }

  /** Brings a running app to the front: { file, name } as the list of processes says. Resolves to whether that worked. */
  async function bringUp({ file, name }) {
    if (!mac || appPathProblem(file, home)) return false;
    return (await launch({ type: 'app', label: name, file })).ok;
  }

  function openUsage(providerId) {
    const url = TOOLS[providerOf(providerId)?.kind]?.usage;
    return launch(url ? { type: 'url', label: 'the usage page', url } : fail('There is no usage page for this.'));
  }

  /** For the picker in the settings: [{ type, target, label }]. */
  async function listOpeners() {
    const [apps, terminals] = await Promise.all([locateAll(APPS), locateAll(TERMINALS)]);
    return [
      ...apps.map(({ file, label }) => ({ type: 'app', target: file, label })),
      ...terminals.map(({ id, label }) => ({ type: 'terminal', target: id, label })),
    ];
  }

  // --- Menus -------------------------------------------------------------------------------------------------------

  const click = (fn) => () => {
    Promise.resolve().then(fn).catch((err) => log('menu:', err.message));
  };
  /** A failed opening has no place to say so in a menu; the sidebar shows it. */
  const opening = (fn) => click(async () => {
    const result = await fn();
    if (!result.ok) send(`notice:${result.message}`);
  });

  async function ringTemplate(provider, pinned) {
    const tool = TOOLS[provider.kind] ?? TOOLS.feed;
    const [main, terminal] = await Promise.all([resolve(provider), mac ? pickTerminal() : null]);
    return [
      { id: 'open', label: plain(`Open ${main.problem ? provider.name : main.label}`), enabled: !main.problem, click: opening(() => openTool(provider.id)) },
      // "Open Ghostty" twice would be silly.
      ...(terminal && main.file !== terminal.file ? [{ id: 'terminal', label: `Open ${terminal.label}`, click: opening(openTerminal) }] : []),
      ...(tool.usage ? [{ id: 'usage', label: tool.usageLabel ?? 'Usage page', click: opening(() => openUsage(provider.id)) }] : []),
      { type: 'separator' },
      // Without money and tokens there is no history to look at.
      ...(MONEYLESS_KINDS.includes(provider.kind) ? [] : [
        { id: 'insights', label: 'Insights', click: click(() => send(`insights:${provider.id}`)) },
        ...(actions.copyRecap ? [{ id: 'recap', label: 'Copy recap', click: click(() => actions.copyRecap(provider.id)) }] : []),
        { type: 'separator' },
      ]),
      { id: 'pin', label: pinned ? 'Unpin' : 'Pin', click: click(() => send(`pin:${provider.id}`)) },
      ...(actions.float && actions.putBack ? [getSettings().floating?.some((f) => f.id === provider.id)
        ? { id: 'put-back', label: 'Put back', click: click(() => actions.putBack(provider.id)) }
        : { id: 'float', label: 'Float this ring', click: click(() => actions.float(provider.id)) }] : []),
      ...(actions.hide ? [{ id: 'hide', label: 'Hide from sidebar', click: click(() => actions.hide(provider.id)) }] : []),
    ];
  }

  function railTemplate() {
    const { period } = getSettings();
    return [
      { id: 'period', label: 'Period', submenu: PERIODS.map(([id, label]) => ({
        id: `period-${id}`, label, type: 'radio', checked: period === id, click: click(() => actions.setPeriod?.(id)),
      })) },
      { id: 'refresh', label: 'Refresh now', click: click(() => actions.refresh?.()) },
      { type: 'separator' },
      { id: 'settings', label: 'Settings…', click: click(() => actions.settings?.()) },
      { type: 'separator' },
      { id: 'quit', label: 'Quit EdgeMeter', click: click(() => actions.quit?.()) },
    ];
  }

  let current = null; // { menu, done }
  let asked = 0;

  /** Always answers with the command 'menu:closed', whatever happened, so that the sidebar can stay open until then. */
  async function showMenu({ providerId = null, pinned = false } = {}) {
    const turn = (asked += 1);
    let template;
    try {
      const provider = providerId === null ? null : providerOf(providerId);
      if (providerId !== null && !provider) throw new Error('unknown provider');
      template = provider ? await ringTemplate(provider, pinned === true) : railTemplate();
    } catch (err) {
      log('menu:', err.message);
      if (turn === asked && !current) send('menu:closed');
      return;
    }
    const window = getWindow();
    if (turn !== asked) return; // a newer click is on its way
    if (!window || window.isDestroyed?.() || window.isVisible?.() === false) {
      send('menu:closed');
      return;
    }
    closeMenu();
    const release = hold();
    const mine = { menu: null, done: null };
    mine.done = () => {
      if (current !== mine) return;
      current = null;
      release();
      send('menu:closed');
    };
    current = mine;
    try {
      mine.menu = Menu.buildFromTemplate(template);
      // Without `window` Electron takes the focused one; the overlay never is.
      mine.menu.popup({ window, callback: mine.done });
    } catch (err) {
      log('menu:', err.message);
      mine.done();
    }
  }

  /** Before the sidebar is hidden or the app quits. */
  function closeMenu() {
    const open = current;
    if (!open) return;
    try {
      open.menu?.closePopup(getWindow() ?? undefined);
    } catch (err) {
      log('menu:', err.message);
    }
    open.done(); // the callback may come later or, for a window that is gone, not at all
  }

  return {
    openTool, openTerminal, terminalFor, openFolder, openEditor, bringUp, openUsage, listOpeners, showMenu, closeMenu,
    /** Looks at the Applications folders ahead of the first click. */
    async warm() { await listOpeners(); },
  };
}

/**
 * What a native menu does to the overlay, and how it is undone. The overlay is a panel that never becomes key, which a
 * menu does not need. But:
 *  - The menu takes the release of the right button, so the pointer guard believes in a held button, and would keep
 *    catching clicks for up to ten seconds after the pointer has left.
 *  - While the menu is open the pointer moves over it, not over the page, which still believes it is on the silhouette.
 *  - The overlay is above the level of menus and would cover the menu wherever the two overlap.
 * So for as long as the menu is open: no button held, clicks pass through the window (the menu has its own), and the
 * window stands below menus. Afterwards the guard looks at the pointer afresh, and the page is told where it is now.
 *
 * level: what the overlay had. resume(): starts the guard again; leave it off while nobody is at the screen.
 */
export function createMenuHold({ win, guard, getCursor, level = 'screen-saver', resume = () => guard.start() }) {
  return () => {
    let held = true;
    guard.dragging(false); // also forgets a pressed button
    guard.stop();
    if (!win.isDestroyed()) win.setAlwaysOnTop(true, 'status');
    return () => {
      if (!held) return;
      held = false;
      if (win.isDestroyed()) return;
      win.setAlwaysOnTop(true, level);
      resume(); // tells the page where the pointer is, if it is over the window
      const b = win.getBounds();
      const p = getCursor();
      const over = p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
      if (!over) win.webContents.sendInputEvent({ type: 'mouseLeave', x: p.x - b.x, y: p.y - b.y, globalX: p.x, globalY: p.y });
    };
  };
}

/**
 * Menu bar item: left click toggles the sidebar, right or ctrl-click shows the menu. A menu set with setContextMenu
 * would open on every click and keep 'click' from arriving, so on macOS it is only popped up when it is wanted.
 * Elsewhere the menu is attached the usual way (Linux has nothing else). Returns setMenu(menu).
 */
export function wireTray({ tray, onToggle, platform = process.platform }) {
  if (platform !== 'darwin') return (menu) => tray.setContextMenu(menu);
  let menu = null;
  const popUp = () => { if (menu) tray.popUpContextMenu(menu); };
  tray.setIgnoreDoubleClickEvents(true); // else the second of two quick clicks is lost
  tray.on('click', (event) => (event?.ctrlKey ? popUp() : onToggle()));
  tray.on('right-click', popUp);
  return (next) => { menu = next; };
}
