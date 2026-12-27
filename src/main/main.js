// EdgeMeter main process: one overlay window, one menu bar item, one data engine.

import {
  app, BrowserWindow, clipboard, ClipboardItem, dialog, globalShortcut, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, powerSaveBlocker,
  protocol, safeStorage, screen, shell, systemPreferences,
} from 'electron';
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROMPT_TOOLS, SECRET_KINDS, normalizeSettings } from '../shared/defaults.js';
import { createConfig } from '../permissions/config.js';
import { createAwake } from './awake.js';
import { createClaudeLimits } from './claude-limits.js';
import { createClaudeSettings } from './claude-settings.js';
import { createCodeStates } from './code-states.js';
import { createLauncher } from './launch.js';
import { createDragHold, createMediaFiles } from './media-files.js';
import { createNetwork } from './net.js';
import { createHotkeys } from './hotkey.js';
import { loadPart } from './parts.js';
import { createLogin } from './login.js';
import { NAMES as ENV_NAMES, loginShell, readShellEnv } from './shell-env.js';
import { createTray, installApplicationMenu } from './menus.js';
import { createAttention } from './attention.js';
import { dueNotifications } from './notify.js';
import { createUpdates, placeOf } from './updates.js';
import { createOverlay, lockDown } from './overlay.js';
import { createHandler, SCHEME } from './protocol.js';
import { createIds, createProjects } from './projects.js';
import { createRunTool } from './run-tool.js';
import { createSecrets } from './secrets.js';
import { createMenuHold } from './quick-actions.js';
import { dueRecap } from './recap.js';
import { readJson, writeJson } from './store.js';
import { createZoneWatch } from './time-zone.js';
import { check, isTrustedSender } from './validate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const development = !app.isPackaged;
const testing = development && process.env.EDGEMETER_TEST === '1';
const PERMISSION_TOOLS = ['claude-code', 'codex', 'gemini-cli'];
const HIGGSFIELD = 'higgsfield'; // id of its sign-in among the secrets: no key of a provider, and no page may write it
const PARTING_MS = 2000;
/** Which way swipes go. An unset key means natural; read as a boolean it would come back as false. */
const naturalScroll = () => process.platform !== 'darwin'
  || !/^(0|no|false)$/i.test(String(systemPreferences.getUserDefault('com.apple.swipescrolldirection', 'string') ?? '').trim());
const absoluteEnv = (name) => (process.env[name] ? path.resolve(process.env[name]) : null);

let secrets = null;
const log = (...parts) => {
  const text = parts.map((p) => (p instanceof Error ? p.message : typeof p === 'string' ? p : JSON.stringify(p))).join(' ');
  console.error(`[edgemeter] ${secrets ? secrets.redact(text) : text}`);
};
// Started from a terminal that was closed since: writing to it must not bring the app down.
process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.on('uncaughtException', (err) => log('unexpected error:', err.stack ?? String(err)));
process.on('unhandledRejection', (err) => log('unexpected rejection:', err?.stack ?? String(err)));

const userDataOverride = absoluteEnv('EDGEMETER_USER_DATA');
if (userDataOverride) app.setPath('userData', userDataOverride);

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

if (app.requestSingleInstanceLock()) {
  app.whenReady().then(run).catch((err) => {
    log('cannot start:', err.stack ?? String(err));
    if (!testing) dialog.showErrorBox('EdgeMeter cannot start', err.message);
    app.exit(1);
  });
} else {
  app.exit(0); // the running instance gets 'second-instance' and opens its sidebar
}

const keychain = {
  async available() {
    if (process.platform === 'linux' && !testing && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())) return false;
    return safeStorage.isAsyncEncryptionAvailable();
  },
  encrypt: (text) => safeStorage.encryptStringAsync(text),
  async decrypt(buffer) {
    return (await safeStorage.decryptStringAsync(buffer)).result;
  },
};

async function loadEngine() {
  const override = testing ? absoluteEnv('EDGEMETER_ENGINE') : null;
  const { createEngine } = await import(override ? pathToFileURL(override).href : '../data/engine.js');
  return createEngine;
}

async function run() {
  app.dock?.hide(); // LSUIElement does this in the packaged app; here for `npm start`
  lockDown(app);

  const userData = app.getPath('userData');
  const files = {
    settings: path.join(userData, 'settings.json'),
    secrets: path.join(userData, 'secrets.json'),
    notified: path.join(userData, 'notified.json'),
    recap: path.join(userData, 'recap.json'),
  };
  const locale = [app.getLocale().split('-')[0] || 'en', app.getLocaleCountryCode()].filter(Boolean).join('-');

  // --- State -----------------------------------------------------------------------------------------------------

  const stored = readJson(files.settings);
  if (stored.error) log(`settings could not be read (${stored.error.message}); ${stored.backup ? `kept as ${stored.backup}, ` : ''}using defaults`);
  const login = createLogin({ app, platform: process.platform, log });
  let settings = login.reflect(normalizeSettings(stored.value ?? {}, { locale }));
  let snapshot = null;
  let pageReady = false;
  let pendingCommand = null;
  let notified = readJson(files.notified).value;
  let recapState = readJson(files.recap).value;

  secrets = createSecrets({ file: files.secrets, crypto: keychain, log });

  // A stored key that cannot be read is said so where the key is missed.
  const keyOf = (id) => {
    if (id === HIGGSFIELD) return null;
    const problem = secrets.problems()[id];
    if (problem) throw Object.assign(new Error(problem), { code: 'secret' });
    return secrets.get(id);
  };
  const home = absoluteEnv('EDGEMETER_HOME') ?? os.homedir();
  // In another home than the real one, the folders of this process's environment do not apply either.
  const real = home === os.homedir();
  const env = real ? { ...process.env } : {};
  const shellToAsk = testing ? absoluteEnv('EDGEMETER_LOGIN_SHELL') : real ? loginShell() : null;
  // Complete once `connected` has resolved. Nothing below may look for the files of the tools before that.
  const envRead = shellToAsk
    ? readShellEnv({ shell: shellToAsk, home, env: process.env, log }).then(({ PATH, ...found }) => {
      for (const name of ENV_NAMES) env[name] ||= found[name] ?? '';
      if (PATH) env.PATH = PATH; // that of an app started by Finder knows none of the tools
    })
    : Promise.resolve();
  let connected = null;
  let claudeLimits = null;
  let codeStates = null;
  let toolFiles = {}; // settings files that are not where they usually are: { [tool]: '~/work/settings.json' }

  const network = createNetwork(app.getVersion());
  let higgsfield = null;
  let projects = null;
  let updates = null;

  const followZone = createZoneWatch();
  const engine = (await loadEngine())({
    home,
    env,
    cacheDir: path.join(userData, 'cache'),
    historyDir: path.join(userData, 'history'),
    locale,
    getSettings: () => settings,
    getSecret: keyOf,
    getCredits: () => higgsfield && { status: higgsfield.status(), view: higgsfield.view() },
    fetch: network.fetch,
    onLogs: () => projects?.logsChanged(),
    now() {
      followZone();
      return Date.now();
    },
    log,
  });

  // --- Window ----------------------------------------------------------------------------------------------------

  const renderer = (testing && absoluteEnv('EDGEMETER_RENDERER_DIR')) || path.join(here, '../renderer');
  protocol.handle(SCHEME, createHandler({ renderer, shared: path.join(here, '../shared') }, { media: (token) => higgsfield?.media(token) ?? null }));

  let natural = naturalScroll();
  let permissions = null;
  let floating = null;
  const NO_HIGGSFIELD = { state: 'off', message: '', host: null };
  let mcpServer = null;
  let mcpSeen = { at: -Infinity, status: {} };
  /** Looks into the files of three tools, and settings are sent with every step of a drag. */
  function mcpStatus({ fresh = false } = {}) {
    if (mcpServer && (fresh || Math.abs(Date.now() - mcpSeen.at) > 3000)) mcpSeen = { at: Date.now(), status: mcpServer.status() };
    return mcpSeen.status;
  }
  let asking = null; // where the page shows a request, in its own pixels: floating rings move aside
  function avoid(box) {
    asking = box;
    applyAvoid();
  }
  /** Asleep or locked nobody reads the request; it may still be there afterwards. */
  const applyAvoid = () => floating?.fromPage.avoid?.(away.size ? null : asking);
  const pushSettings = () => {
    overlay.send('edge:settings', {
      settings, anchorY: overlay.anchorY(), notch: overlay.notch(), naturalScroll: natural, permissions: permissions?.status() ?? {}, toolFiles,
      higgsfield: higgsfield?.status() ?? NO_HIGGSFIELD, mcpServer: mcpStatus(),
      boardHotkeyOk: hotkeys.ok('board'), // switching projects on or off changes it
      update: updates?.state() ?? { state: 'none' },
    });
    floating?.sync();
  };
  /** Nobody says when the system setting changes: looked at whenever the sidebar is opened from here. */
  function checkScrolling() {
    if (naturalScroll() === natural) return;
    natural = !natural;
    pushSettings();
  }
  const overlay = createOverlay({
    preload: path.join(here, 'preload.cjs'),
    development,
    getSettings: () => settings,
    onMoved: pushSettings,
    onDragEnd(offsetY) {
      settings = { ...settings, offsetY };
      try {
        persistSettings();
      } catch { /* logged; the position still applies until the app quits */ }
      pushSettings();
    },
    onGone() {
      pageReady = false;
      floating?.pageGone();
      avoid(null);
    },
    onKeyboardOff: () => hotkeys.suspend(false), // settings closed, sidebar hidden, page gone: nobody records a shortcut now
    log,
  });

  function command(name) {
    if (pageReady) overlay.send('edge:command', name);
    else if (/^(menu|notice):/.test(name)) return; // about something that is over by the time there is a page
    else if (pendingCommand !== 'welcome' || name !== 'open') pendingCommand = name; // the welcome panel is open enough
  }
  function openSidebar(name = 'open') {
    checkScrolling();
    if (!overlay.isVisible()) {
      overlay.show();
      floating?.sync(); // rings keep clear of what is visible
      tray?.update();
    }
    command(name);
  }

  // --- Settings --------------------------------------------------------------------------------------------------

  function persistSettings() {
    try {
      writeJson(files.settings, settings);
    } catch (err) {
      log('settings could not be saved:', err);
      throw new Error('The settings could not be written to disk.');
    }
  }

  /** Makes `next` the settings and applies everything that depends on them. Throws, after applying, if saving failed. */
  function applySettings(next) {
    const previous = settings;
    settings = normalizeSettings(next, { locale });
    if (settings.launchAtLogin !== previous.launchAtLogin) login.apply(settings.launchAtLogin);
    settings = login.reflect(settings);
    setHotkeys();
    overlay.reposition();
    if (ready) {
      codeStates.configure(settings);
      projects.configure(settings);
    }
    higgsfield.configure(settings);
    updates?.configure(settings.updates);
    pushSettings();
    tray?.update();
    refresh(false).catch((err) => log('refresh:', err));
    persistSettings();
  }

  /** A change made by a menu: a failure to save is logged, there is no page to tell. */
  function changeSettings(change) {
    try {
      applySettings({ ...settings, ...change });
    } catch (err) {
      log(err);
    }
  }

  const hotkeys = createHotkeys({
    globalShortcut,
    handlers: { main: () => actions.toggleSidebar(), prompt: () => actions.prompt(), board: () => actions.board() },
    log,
  });
  /** Without projects there is no board, and its keys belong to whoever else wants them. */
  function setHotkeys() {
    hotkeys.set({ main: settings.hotkey, prompt: settings.promptHotkey, board: settings.projects ? settings.boardHotkey : '' });
  }

  // --- Data ------------------------------------------------------------------------------------------------------

  let ready = false; // set once `connected` has resolved
  let demoOrder = []; // of the sample tools after one was docked at another place; until the app quits
  /** The snapshot as the pages get it. */
  function withStates(s) {
    const full = codeStates?.decorate(s) ?? s;
    if (full?.mode !== 'demo' || !demoOrder.length) return full;
    return { ...full, items: full.items.toSorted((a, b) => demoOrder.indexOf(a.id) - demoOrder.indexOf(b.id)) };
  }
  function sendSnapshot() {
    if (!snapshot) return;
    overlay.send('edge:snapshot', withStates(snapshot));
    floating?.sync();
  }

  function receive(next) {
    if (!next || next === snapshot) return;
    snapshot = next;
    sendSnapshot();
    tray?.update();
    const due = dueNotifications({ snapshot, settings, state: notified });
    if (JSON.stringify(due.state) !== JSON.stringify(notified)) {
      notified = due.state;
      try {
        writeJson(files.notified, notified);
      } catch (err) {
        log('notification state could not be saved:', err);
      }
    }
    for (const message of due.messages) notify(message);
  }

  async function refresh(force) {
    await connected;
    const next = await engine.refresh({ force });
    receive(next);
    return next;
  }

  // --- Higgsfield (docs/architecture.md) ----------------------------------------------------------------------------

  const higgsfieldPart = await loadPart('higgsfield', testing);
  let told = '';
  higgsfield = higgsfieldPart.createHiggsfield({
    secrets, cacheDir: path.join(userData, 'higgsfield'), nativeImage, now: Date.now, log, version: app.getVersion(),
    fetch: higgsfieldPart.createRedirectFetch(network),
    openExternal: (url) => shell.openExternal(check.httpsUrl(url)),
    isAway: () => away.size > 0,
    onChange() {
      engine.changed();
      const status = JSON.stringify(higgsfield.status());
      if (status === told) return;
      told = status;
      pushSettings();
    },
  });
  higgsfield.configure(settings);
  const mediaFiles = createMediaFiles({
    getPart: () => higgsfield, webUrl: () => higgsfieldPart.WEB_URL, electron: { shell, clipboard, ClipboardItem, nativeImage }, log,
  });

  // --- Permission requests of the coding tools (docs/architecture.md) ---------------------------------------------
  // Nothing here decides anything, and nothing here logs or stores what a request contains.

  const permissionsPart = await loadPart('permissions', testing);
  const awake = createAwake({ powerSaveBlocker, log });
  const mcpOverviewPart = await loadPart('mcp-overview', testing);
  const mcpServerPart = await loadPart('mcp-server', testing);
  let mcpOverview = null;
  let launcher = null;
  const projectsPart = await loadPart('projects', testing);
  connected = envRead.then(() => {
    claudeLimits = createClaudeLimits({ home, env, log });
    codeStates = createCodeStates({
      home, env,
      onChange() {
        sendSnapshot();
        projects?.sessionsChanged();
        attention.changed();
      },
    });
    const attention = createAttention({ list: () => codeStates.list(), getSettings: () => settings, notify: (message) => notify(message) });
    const { files: at } = createConfig({ home, env });
    const usual = createConfig({ home, env: {} }).files;
    const { nice } = createClaudeSettings({ home, env });
    toolFiles = Object.fromEntries(Object.keys(at).filter((tool) => at[tool] !== usual[tool]).map((tool) => [tool, nice(at[tool])]));
    permissions = permissionsPart.createPermissions({
      home, env, log, now: Date.now,
      onChange(list, ended) {
        awake.requests(list);
        try {
          codeStates.setRequests(list, ended);
        } catch (err) { // must not keep a request from the page or from the terminal; only the name, it might quote one
          log(`code states: ${err?.name ?? 'error'} while taking the requests`);
        }
        projects?.sessionsChanged();
        releaseUnseen(); // calls this function again, with a shorter list
        overlay.send('edge:requests', permissions.list());
      },
      onStatus: pushSettings,
    });
    const run = createRunTool({ home, env });
    mcpOverview = mcpOverviewPart.createMcpOverview({ home, env, run, log, now: Date.now });
    mcpServer = mcpServerPart.createMcpServer({
      home, env, run, log, now: Date.now, dir: path.join(home, '.edgemeter'), version: app.getVersion(),
      getAnswer: (question, args) => engine.answer(question, args),
    });
    // A folder has one id, whoever lists it: the quick prompt is opened for a project of the board.
    const idOf = createIds();
    const recent = createProjects({ home, env, log, idOf });
    launcher = createLauncher({
      home, env, log, terminal: (kind) => quick.terminalFor(kind),
      projects: { list: async () => await projects.targets() ?? recent.list(), get: (id) => projects.place(id) ?? recent.get(id) },
    });
    projects = projectsPart.createProjects18({
      home, env, dataDir: userData, getSettings: () => settings, prices: engine.rates?.prices, fx: engine.rates?.fx, sessions: codeStates, launcher,
      recent, idOf, log, now: Date.now, notify,
      open: { openFolder: (x) => quick.openFolder(x), openEditor: (x) => quick.openEditor(x), bringUp: (x) => quick.bringUp(x) }, // made later
      onChange: (list) => overlay.send('edge:projects', list),
    });
  });
  connected.catch(() => {}); // reported at the end of run()
  /** With nobody to see it, a request goes back to the terminal at once instead of holding up the tool. */
  function releaseUnseen() {
    if (!permissions || (overlay.isVisible() && !away.size)) return;
    for (const r of permissions.list()) if (r.answerable) permissions.answer(r.id, 'terminal');
  }

  const quick = (await loadPart('quick-actions', testing)).createQuickActions({
    home, shell, Menu, log, getSettings: () => settings, send: command, getWindow: () => overlay.win,
    hold: createMenuHold({
      win: overlay.win, guard: overlay.guard, getCursor: () => screen.getCursorScreenPoint(),
      resume: () => { if (!away.size && overlay.isVisible()) overlay.guard.start(); },
    }),
    actions: {
      setPeriod: (period) => actions.setPeriod(period),
      refresh: () => actions.refresh(),
      settings: () => actions.settings(),
      quit: () => app.quit(),
      hide: (id) => changeSettings({ providers: settings.providers.map((p) => (p.id === id ? { ...p, enabled: false } : p)) }),
      copyRecap: async (id) => {
        const recap = await engine.recap('day', { providerId: id });
        if (recap?.text) await clipboard.writeText(recap.text);
      },
      float: (id) => floating?.float(id),
      putBack: (id) => floating?.putBack(id),
    },
  });

  // --- Floating rings (docs/architecture.md) ------------------------------------------------------------------------

  // Demo mode floats its sample tools, remembered only while the app runs. The rings of the real tools come back after it.
  let demoFloating = [];
  const demo = () => settings.mode === 'demo';
  floating = (await loadPart('floating', testing)).createFloating({
    electron: { BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences },
    preload: path.join(here, 'float-preload.cjs'),
    development,
    overlay: () => overlay,
    getSettings: () => (demo() ? { ...settings, floating: demoFloating, providers: snapshot?.mode === 'demo' ? withStates(snapshot).items : [] } : settings),
    getSnapshot: () => withStates(snapshot),
    /** Only where rings are, and their order: nothing that has to be read or registered anew. */
    save(change) {
      if (demo()) {
        // With the last live snapshot still on show the samples are missing for a moment. That is not for good.
        if (snapshot?.mode !== 'demo') return;
        demoFloating = change.floating;
        if (change.providers) {
          demoOrder = change.providers.map((p) => p.id);
          sendSnapshot();
        }
        return;
      }
      settings = normalizeSettings({ ...settings, ...change }, { locale });
      try {
        persistSettings();
      } catch { /* logged; the ring stays where it is until the app quits */ }
      pushSettings();
      if (change.providers) refresh(false).catch((err) => log('refresh:', err)); // the items come in the new order
    },
    send: (list) => overlay.send('edge:floating', list),
    /** A click on a ring whose tool waits: its request, the oldest if there are several. None: it asks in the terminal. */
    onOpen(id) {
      const kind = snapshot?.items.find((i) => i.id === id)?.kind;
      const waiting = permissions?.list().find((r) => r.tool === kind);
      openSidebar(waiting ? `request:${waiting.id}` : 'open');
    },
    onSeen: (id) => codeStates?.seen(check.sessionId(id)),
    media: mediaFiles,
    log,
  });

  // --- Notifications -----------------------------------------------------------------------------------------------

  let recapping = false;
  async function sendRecap() {
    if (recapping || !ready || away.size || !settings.welcomed || settings.mode !== 'live') return;
    recapping = true;
    try {
      const { due, state } = dueRecap({ recap: settings.recap, now: Date.now(), state: recapState });
      if (due) {
        const recap = await engine.recap(due.kind, { at: due.at });
        if (recap?.lines?.length) {
          notify({
            title: recap.title,
            body: recap.lines.slice(0, 4).map((l) => `${l.label}: ${l.value}`).join('\n'),
            opens: 'insights:all',
          });
        }
      }
      if (JSON.stringify(state) !== JSON.stringify(recapState)) {
        recapState = state;
        writeJson(files.recap, state ?? {});
      }
    } catch (err) {
      log('recap:', err);
    } finally {
      recapping = false;
    }
  }
  setInterval(sendRecap, 5 * 60_000).unref();

  const shown = new Set(); // keeps notifications from being collected before they are clicked
  function notify({ title, body, opens = 'open' }) {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title, body, silent: true });
    shown.add(note);
    if (shown.size > 10) shown.delete(shown.values().next().value);
    note.on('click', () => openSidebar(opens));
    note.on('close', () => shown.delete(note));
    note.on('failed', (_event, error) => log('notification:', String(error)));
    note.show();
  }

  // --- Updates ---------------------------------------------------------------------------------------------------

  // Only in the packaged app: a checkout is updated with git.
  updates = app.isPackaged && process.platform === 'darwin' ? createUpdates({
    version: app.getVersion(), arch: process.arch, dir: path.join(userData, 'update'), app: placeOf(process.execPath), fetch: network.fetch, log,
    run: (command, args) => new Promise((resolve) => { execFile(command, args, { timeout: 120_000 }, (error, stdout) => resolve({ code: error ? 1 : 0, stdout: String(stdout) })); }),
    onChange: () => { pushSettings(); tray?.update(); },
    onFound: ({ version }) => { if (settings.notifications) notify({ title: `EdgeMeter ${version} is ready`, body: 'Click to see the update in the settings.', opens: 'settings' }); },
  }) : null;
  function installUpdate() {
    const { state, self, page } = updates?.state() ?? { state: 'none' };
    if (state !== 'none' && !self) shell.openExternal(page);
    else updates?.install().catch((err) => log('update:', err));
    return updates?.state() ?? { state: 'none' };
  }

  // Polling and the pointer watch stop while nobody can look at the screen.
  const away = new Set();
  let polling = false;
  function updatePolling() {
    const wanted = ready && away.size === 0;
    if (wanted === polling) return;
    polling = wanted;
    if (wanted) {
      engine.start(receive);
      projects.start();
      if (overlay.isVisible()) overlay.guard.start();
    } else {
      engine.stop();
      projects?.stop();
      overlay.guard.stop();
    }
  }
  const leave = (reason) => () => { away.add(reason); updatePolling(); releaseUnseen(); applyAvoid(); floating?.pause(); };
  const back = (...reasons) => () => {
    for (const r of reasons) away.delete(r);
    updatePolling();
    if (!away.size) floating?.resume();
    applyAvoid();
    settle();
    sendRecap();
    if (!away.size && ready) higgsfield.refresh().catch((err) => log('higgsfield:', err.name));
  };
  powerMonitor.on('suspend', leave('sleep'));
  powerMonitor.on('resume', back('sleep'));
  powerMonitor.on('lock-screen', leave('lock'));
  powerMonitor.on('unlock-screen', back('lock', 'sleep'));
  powerMonitor.on('user-did-resign-active', leave('session'));
  powerMonitor.on('user-did-become-active', back('session'));

  // Displays report a change in several steps, and once more some time after waking up.
  let settleTimers = [];
  function settle() {
    settleTimers.forEach(clearTimeout);
    settleTimers = [50, 500, 2000].map((ms) => setTimeout(() => {
      overlay.reposition();
      floating?.settle();
    }, ms));
  }
  screen.on('display-added', settle);
  screen.on('display-removed', settle);
  screen.on('display-metrics-changed', settle);

  // --- Menus -----------------------------------------------------------------------------------------------------

  const actions = {
    toggleSidebar() {
      if (!overlay.isVisible()) openSidebar('open');
      else {
        checkScrolling();
        command('toggle');
      }
    },
    toggleVisible() {
      if (overlay.isVisible()) {
        quick.closeMenu();
        command('collapse');
        overlay.hide();
        releaseUnseen();
        avoid(null);
        floating?.sync();
        tray?.update();
      } else {
        openSidebar('open');
      }
    },
    setPeriod: (period) => changeSettings({ period }),
    setLaunchAtLogin: (launchAtLogin) => changeSettings({ launchAtLogin }),
    refresh: () => refresh(true).catch((err) => log('refresh:', err)),
    settings: () => openSidebar('settings'),
    prompt: () => openSidebar('prompt'),
    mcp: () => openSidebar('mcp'),
    board: () => openSidebar('board'),
    update: () => installUpdate(),
    whatsNew: () => { const { page } = updates?.state() ?? {}; if (page) shell.openExternal(page); },
    quit: () => app.quit(),
  };
  installApplicationMenu({ actions, development });
  nativeTheme.on('updated', () => tray?.update()); // the ring's colour depends on how bright the menu bar is
  let tray = null;
  try {
    tray = createTray({
      actions,
      getState: () => {
        settings = login.reflect(settings);
        return {
          visible: overlay.isVisible(), period: settings.period, launchAtLogin: settings.launchAtLogin,
          loginSupported: login.supported, snapshot, theme: settings.theme, promptHotkey: settings.promptHotkey,
          projects: settings.projects, boardHotkey: settings.boardHotkey, update: updates?.state(),
        };
      },
    });
  } catch (err) {
    log('no menu bar item:', err);
  }

  // --- Requests from the page --------------------------------------------------------------------------------------

  const trusted = (event) => isTrustedSender(event, overlay.isTrustedContents());
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, ...args) => {
    if (!trusted(event)) throw new Error('Refused');
    return fn(...args);
  });
  /** For what needs the files of the tools. */
  const handleConnected = (channel, fn) => handle(channel, async (...args) => {
    await connected;
    return fn(...args);
  });
  const listen = (channel, fn) => ipcMain.on(channel, (event, ...args) => {
    if (!trusted(event)) return;
    try {
      fn(...args);
    } catch (err) {
      log(`${channel}:`, err);
    }
  });
  /** Demo mode shows tools of its own, which are not in the settings. */
  const knownProvider = (id) => {
    if (settings.mode === 'demo') return check.providerId(id);
    if (!settings.providers.some((p) => p.id === check.providerId(id))) throw new TypeError('Invalid provider id');
    return id;
  };

  /** Keys of providers. The sign-in to Higgsfield is not one; its state is told by getState().higgsfield. */
  const ownKeys = ({ [HIGGSFIELD]: _signIn, ...rest }) => rest;

  handle('edge:get-state', () => {
    pageReady = true;
    floating?.pageGone(); // this page is new
    avoid(null);
    setTimeout(() => floating?.sync(), 100); // tells it where the rings are, after it has used this answer
    if (pendingCommand) {
      const name = pendingCommand;
      pendingCommand = null;
      setTimeout(() => command(name), 100); // after the page has used this answer
    }
    settings = login.reflect(settings);
    const displays = screen.getAllDisplays();
    const primary = screen.getPrimaryDisplay().id;
    return {
      settings,
      anchorY: overlay.anchorY(),
      notch: overlay.notch(),
      naturalScroll: (natural = naturalScroll()),
      snapshot: withStates(snapshot),
      secrets: ownKeys(secrets.flags()),
      secretProblems: ownKeys(secrets.problems()),
      requests: permissions?.list() ?? [],
      permissions: permissions?.status() ?? {},
      toolFiles,
      higgsfield: higgsfield.status(),
      mcpServer: mcpStatus({ fresh: true }),
      claudeLimits: claudeLimits?.state() ?? null,
      login: login.state(settings),
      platform: process.platform,
      version: app.getVersion(),
      update: updates?.state() ?? { state: 'none' },
      hotkeyOk: hotkeys.ok('main'),
      promptHotkeyOk: hotkeys.ok('prompt'),
      boardHotkeyOk: hotkeys.ok('board'),
      displays: displays.map((d, i) => ({
        id: d.id,
        label: `${d.label || `Display ${i + 1}`}${d.id === primary && displays.length > 1 ? ' (main)' : ''}`,
      })),
    };
  });
  handle('edge:save-settings', (value) => {
    // Where rings float is known here; a draft of the page may be older.
    applySettings({ welcomed: settings.welcomed, ...check.settings(value), floating: settings.floating });
    return { settings, hotkeyOk: hotkeys.ok('main'), promptHotkeyOk: hotkeys.ok('prompt'), boardHotkeyOk: hotkeys.ok('board'), login: login.state(settings) };
  });
  handle('edge:install-update', () => installUpdate());
  handle('edge:refresh', async () => withStates(await refresh(true)));
  handle('edge:set-secret', async (id, value) => {
    // A key can always be removed, but only kept for a provider that has one.
    const kind = settings.providers.find((p) => p.id === id)?.kind;
    if (id === HIGGSFIELD || (value !== null && !SECRET_KINDS.includes(kind))) return { ok: false, message: 'This provider has no key.' };
    let result;
    try {
      result = await secrets.set(check.providerId(id), check.secret(value));
    } catch (err) {
      log('key:', err);
      const why = err instanceof TypeError ? 'it contains characters that a key cannot have.' : 'the secure key storage refused it.';
      return { ok: false, message: `The key was not saved: ${why}` };
    }
    if (result.ok) refresh(true).catch((err) => log('refresh:', err));
    return result;
  });
  handleConnected('edge:test-provider', async (id) => {
    const { ok, message } = await engine.test(knownProvider(id));
    return { ok: Boolean(ok), message: secrets.redact(message ?? '') };
  });
  handleConnected('edge:get-welcome', async () => ({ ...await engine.welcome(), claudeLimits: claudeLimits.state() }));
  const changeLimits = (change) => async () => {
    const result = change();
    if (result.ok) await engine.limitsChanged().catch((err) => log('plan limits:', err));
    return result;
  };
  handleConnected('edge:connect-claude-limits', changeLimits(() => claudeLimits.connect()));
  handleConnected('edge:disconnect-claude-limits', changeLimits(() => claudeLimits.disconnect()));
  const request = (id) => (permissions?.list() ?? []).some((r) => r.id === id);
  handle('edge:answer-request', async (id, word) => {
    check.requestId(id);
    check.oneOf(word, ['allow', 'deny', 'terminal', 'always'], 'answer');
    if (!overlay.isVisible() || !request(id)) return { ok: false, message: 'This request is no longer open.' };
    return permissions.answer(id, word);
  });
  handleConnected('edge:connect-permissions', (tool) => permissions.connect(check.oneOf(tool, PERMISSION_TOOLS, 'tool')));
  handleConnected('edge:disconnect-permissions', (tool) => permissions.disconnect(check.oneOf(tool, PERMISSION_TOOLS, 'tool')));
  handleConnected('edge:get-rules', () => permissions.getRules());
  handleConnected('edge:remove-rule', async (id) => {
    const { ok, message, rules } = await permissions.removeRule(check.itemId(id, 'rule'));
    return { ok, message, rules: rules ?? permissions.getRules() };
  });

  handleConnected('edge:connect-higgsfield', async () => {
    const result = await higgsfield.connect(); // up to five minutes; how it goes is in onSettings
    // Whoever signs in wants to see it.
    if (result.ok && !settings.providers.some((p) => p.kind === HIGGSFIELD && p.enabled)) {
      let first = true;
      changeSettings({ providers: settings.providers.map((p) => {
        if (p.kind !== HIGGSFIELD || !first) return p;
        first = false;
        return { ...p, enabled: true };
      }) });
    }
    return result;
  });
  handleConnected('edge:disconnect-higgsfield', () => higgsfield.disconnect());
  const dragHold = createDragHold({
    win: overlay.win, guard: overlay.guard, getCursor: () => screen.getCursorScreenPoint(),
    resume: () => { if (!away.size && overlay.isVisible()) overlay.guard.start(); },
  });
  listen('edge:drag-media', (id) => mediaFiles.drag(check.itemId(id, 'result'), overlay.win.webContents, dragHold));
  handle('edge:open-media', (id, how) => mediaFiles.open(check.itemId(id, 'result'), check.oneOf(how, ['file', 'folder', 'copy', 'web'], 'way to open')));

  handleConnected('edge:get-mcp', () => mcpOverview.read());
  handleConnected('edge:check-mcp', (tool) => mcpOverview.check(check.oneOf(tool, PERMISSION_TOOLS, 'tool')));
  handleConnected('edge:set-mcp', (change) => {
    const { project = null, server, enabled } = check.plainObject(change, 'change');
    return mcpOverview.set({ project: project === null ? null : check.itemId(project, 'project'), server: check.itemId(server, 'server'), enabled: check.bool(enabled) });
  });
  const changeMcp = (how) => async (tool) => {
    const result = await mcpServer[how](check.oneOf(tool, PERMISSION_TOOLS, 'tool'));
    const status = mcpStatus({ fresh: true });
    pushSettings();
    return { ok: result.ok, message: result.message, status };
  };
  handleConnected('edge:connect-mcp', changeMcp('connect'));
  handleConnected('edge:disconnect-mcp', changeMcp('disconnect'));

  handleConnected('edge:get-prompt-targets', () => launcher.targets());
  handleConnected('edge:start-prompt', async (wanted) => {
    const { tool, project, text } = check.plainObject(wanted, 'prompt');
    const result = await launcher.start({ tool: check.oneOf(tool, PROMPT_TOOLS, 'tool'), project: check.itemId(project, 'project'), text: check.text(text) });
    if (result.ok && settings.promptTool !== tool) {
      settings = normalizeSettings({ ...settings, promptTool: tool }, { locale });
      try {
        persistSettings();
      } catch { /* logged; remembered until the app quits */ }
      pushSettings();
    }
    return result;
  });

  // --- Projects (docs/architecture.md). With the setting off, all of these say so and read nothing. -------------------

  const projectId = (id) => check.itemId(id, 'project');
  handleConnected('edge:get-projects', () => projects.list());
  handleConnected('edge:get-project', (id) => projects.get(projectId(id)));
  handleConnected('edge:resume-session', (what) => {
    const { project, session } = check.plainObject(what, 'session');
    return projects.resume(projectId(project), check.itemId(session, 'session'));
  });
  handleConnected('edge:set-project', (id, change) => projects.set(projectId(id), check.plainObject(change, 'change')));
  handleConnected('edge:open-project', (id, how) => projects.open(projectId(id), check.oneOf(how, ['folder', 'editor', 'terminal'], 'way to open')));
  handleConnected('edge:clear-projects', () => projects.clear());

  listen('edge:seen-session', (id) => codeStates?.seen(check.sessionId(id)));

  handleConnected('edge:get-insights', (query) => {
    const { range, providerId = null } = check.plainObject(query, 'query');
    check.oneOf(range, ['week', 'month', 'year'], 'range');
    return engine.insights({ range, providerId: providerId === null ? null : knownProvider(providerId) });
  });
  handleConnected('edge:get-recap', (span) => engine.recap(check.oneOf(span, ['day', 'week', 'month'], 'span')));
  handleConnected('edge:clear-history', () => engine.clearHistory());
  listen('edge:copy-text', (text) => {
    clipboard.writeText(check.text(text)).catch((err) => log('copy:', err));
  });
  handle('edge:open-tool', (id) => {
    if (!settings.providers.some((p) => p.id === knownProvider(id))) return { ok: false, message: 'This is a sample tool, there is nothing to open.' };
    return quick.openTool(id);
  });
  handle('edge:list-openers', () => quick.listOpeners());
  listen('edge:show-menu', (target) => {
    const { providerId = null, pinned = false } = check.plainObject(target, 'menu');
    // An unknown tool gets no menu, but the page still hears that it is closed.
    quick.showMenu({ providerId: providerId === null ? null : check.providerId(providerId), pinned: check.bool(pinned) });
  });

  listen('edge:hotkey-suspended', (value) => hotkeys.suspend(check.bool(value)));
  listen('edge:interactive', (value) => {
    if (check.bool(value) && away.size) back('sleep', 'lock', 'session')(); // somebody is there: a wake-up event was missed
    overlay.guard.want(value);
    if (value) floating?.warm(); // a ring may be about to be pulled out
  });
  listen('edge:pong', (value) => overlay.guard.pong(check.bool(value)));
  listen('edge:keyboard', (value) => overlay.setKeyboard(check.bool(value)));
  listen('edge:float-start', (id, start) => floating?.fromPage.start(id, start)); // these check their arguments themselves
  listen('edge:float-move', (point) => floating?.fromPage.move(point));
  listen('edge:float-end', (end) => floating?.fromPage.end(end));
  listen('edge:float-dock', (id, index) => floating?.fromPage.dock(id, index));
  listen('edge:float-avoid', (box) => avoid(box));
  listen('edge:drag', (phase, y) => overlay.drag(check.dragPhase(phase), check.coordinate(y)));
  listen('edge:open-external', (url) => {
    shell.openExternal(check.httpsUrl(url)).catch((err) => log('open link:', err));
  });
  listen('edge:quit', () => app.quit());

  // --- Life cycle ------------------------------------------------------------------------------------------------

  const startedAt = Date.now();
  app.on('second-instance', () => openSidebar('open'));
  // macOS: EdgeMeter opened again in Finder. The event also fires for the first launch.
  app.on('activate', () => {
    if (Date.now() - startedAt > 3000) openSidebar('open');
  });
  app.on('window-all-closed', () => {}); // stay in the menu bar
  let parting = null;
  let parted = false;
  powerMonitor.on('shutdown', () => { parted = true; }); // logging out must not be held up
  app.on('before-quit', (event) => {
    if (parting) {
      if (!parted) event.preventDefault();
      return;
    }
    // A renewed sign-in that is on its way must not get lost: the old one would no longer count.
    if (higgsfield.status().state === 'off') parted = true;
    if (!parted) event.preventDefault();
    parting = Promise.race([higgsfield.stop(), new Promise((resolve) => { setTimeout(resolve, PARTING_MS); })])
      .catch((err) => log('higgsfield:', err.name))
      .then(() => {
        if (parted) return;
        parted = true;
        app.quit();
      });
    launcher?.stop();
    projects?.stop(); // saves what was counted
    mcpOverview?.stop();
    mcpServer?.stop();
    quick.closeMenu();
    floating?.stop(); // saves where the rings are
    floating = null;
    codeStates?.stop();
    permissions?.stop(); // whoever waits for an answer asks in the terminal
    awake.stop();
    overlay.prepareQuit();
    engine.stop();
  });
  app.on('will-quit', () => {
    settleTimers.forEach(clearTimeout);
    hotkeys.dispose();
  });

  setHotkeys();
  // Once: on the first start, and for whoever comes from 1.0. Saving `welcomed: false` remembers that it was offered;
  // after "Not now" the sidebar itself keeps a hint.
  const introduce = stored.missing || Boolean(stored.backup) || (!stored.error && typeof stored.value.welcomed !== 'boolean');
  if (introduce) {
    command('welcome');
    try {
      persistSettings();
    } catch { /* logged */ }
  }
  overlay.load();
  overlay.show();
  tray?.update();
  quick.warm().catch((err) => log('apps:', err));
  secrets.load().catch((err) => log('stored keys:', err)).then((count) => {
    higgsfield.start();
    return (count || Object.keys(secrets.problems()).length) && refresh(true);
  }).catch((err) => log('refresh:', err));
  await connected;
  ready = true;
  codeStates.configure(settings);
  projects.configure(settings);
  if (Object.keys(toolFiles).length) pushSettings();
  updatePolling();
  updates?.configure(settings.updates);
  Promise.resolve(permissions.start()).catch((err) => log('permission requests:', err));
  mcpServer.start().then(() => { mcpStatus({ fresh: true }); pushSettings(); }).catch((err) => log('mcp server:', err.name));
  sendRecap();

  if (testing) globalThis.edgemeterTest = { overlay, hotkeys, higgsfield, launcher, mcpServer, tray, away, actions, files, sendRecap, forgetRecap: () => { recapState = { kind: settings.recap, sent: '' }; }, claudeLimits, home, floating, codeStates, projects };
}
