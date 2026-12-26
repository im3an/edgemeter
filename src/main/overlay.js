// The transparent window on the screen edge.

import { BrowserWindow, screen, session } from 'electron';
import path from 'node:path';
import {
  centreForOffset, notchOf, offsetForCentre, pickDisplay, placeNotch, placeWindow, sameRect,
} from './geometry.js';
import { createPointerGuard } from './pointer-guard.js';
import { PAGE_URL } from './protocol.js';

const RELOAD_DELAYS = [200, 1000, 5000, 30_000];
const VEIL_MS = 160;
const isMac = process.platform === 'darwin';

/** Nothing in this app may open windows, navigate, embed pages, download or ask for permissions. */
export function lockDown(app) {
  app.on('web-contents-created', (_event, contents) => {
    const deny = (event) => event.preventDefault();
    contents.on('will-navigate', deny);
    contents.on('will-frame-navigate', deny);
    contents.on('will-redirect', deny);
    contents.on('will-attach-webview', deny);
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });
  const ses = session.defaultSession;
  ses.setSpellCheckerLanguages([]); // off macOS a dictionary would be downloaded, even with the checker switched off
  ses.setSpellCheckerEnabled(false);
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  ses.on('will-download', (event) => event.preventDefault());
}

/**
 * getSettings: () => Settings. onMoved(): the rail centre in the window, or the notch, changed. onDragEnd(offsetY): persist.
 */
export function createOverlay({ preload, development, getSettings, onMoved, onDragEnd, onGone, onKeyboardOff, log }) {
  let bounds = null;
  let anchorY = 0;
  let workArea = null;
  let notch = null; // { width, height, real }
  let mode = null; // settings.place the window stands at
  let drag = null; // { grab, offsetY }
  let quitting = false;
  let sending = false;
  let keyboard = false;
  let crashes = [];
  let reloadTimer = null;
  let veilTimer = null;

  const place = () => {
    const settings = getSettings();
    const displays = screen.getAllDisplays();
    let display = pickDisplay(displays, screen.getPrimaryDisplay().id, settings.displayId);
    if (settings.place === 'notch' && settings.displayId === null) display = displays.find((d) => notchOf(d).real) ?? display;
    workArea = display.workArea;
    const about = { mode: settings.place, notch: notchOf(display, settings.notchWidth) };
    if (settings.place === 'notch') return { ...about, bounds: placeNotch(display), anchorY: 0 };
    return { ...about, ...placeWindow({ workArea, edge: settings.edge, offsetY: drag ? drag.offsetY : settings.offsetY }) };
  };

  ({ bounds, anchorY, notch, mode } = place());

  const win = new BrowserWindow({
    ...bounds,
    show: false,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    // enableLargerThanScreen: without it AppKit pushes the window below the menu bar.
    ...(isMac ? { type: 'panel', acceptFirstMouse: true, hiddenInMissionControl: true, enableLargerThanScreen: true } : {}),
    roundedCorners: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    title: 'EdgeMeter',
    webPreferences: {
      preload: path.resolve(preload),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      backgroundThrottling: true,
      devTools: development,
    },
  });
  const contents = win.webContents;

  win.setAlwaysOnTop(true, 'screen-saver');
  // The process already is an accessory app (LSUIElement, app.dock.hide()), so the window must not be hidden and
  // shown again for a process type change.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  const alive = () => !win.isDestroyed() && !contents.isDestroyed();

  const input = (event) => {
    if (!alive() || contents.isCrashed()) return;
    sending = true;
    try {
      contents.sendInputEvent(event);
    } finally {
      sending = false;
    }
  };
  const pointerEvent = (type, point, b) => ({
    type, x: point.x - b.x, y: point.y - b.y, globalX: point.x, globalY: point.y,
  });

  const guard = createPointerGuard({
    getCursor: () => screen.getCursorScreenPoint(),
    getBounds: () => bounds,
    setPassThrough(on) {
      if (win.isDestroyed()) return;
      if (on) win.setIgnoreMouseEvents(true, { forward: true });
      else win.setIgnoreMouseEvents(false);
    },
    sendMove: (point, b) => input(pointerEvent('mouseMove', point, b)),
    sendLeave: (point, b) => input(pointerEvent('mouseLeave', point, b)),
    ping: () => alive() && contents.send('edge:ping'),
  });
  guard.reset(); // clicks pass through from the very first moment

  contents.on('input-event', (_event, event) => {
    if (!sending && String(event.type).startsWith('mouse')) guard.native(event.type);
  });

  function reposition() {
    if (win.isDestroyed()) return;
    if (drag && getSettings().place === 'notch') {
      drag = null;
      guard.dragging(false);
    }
    const next = place();
    if (next.mode !== mode) {
      mode = next.mode;
      veil();
    }
    if (!sameRect(next.bounds, bounds) || !sameRect(win.getBounds(), next.bounds)) {
      bounds = next.bounds;
      win.setBounds(bounds);
    }
    if (next.anchorY !== anchorY || JSON.stringify(next.notch) !== JSON.stringify(notch)) {
      ({ anchorY, notch } = next);
      onMoved();
    }
  }

  /** Between edge and notch the window jumps at once and the page follows: nobody should see the moment in between. */
  function veil() {
    win.setOpacity(0);
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => {
      if (!win.isDestroyed()) win.setOpacity(1);
    }, VEIL_MS);
  }

  function setKeyboard(on) {
    if (!on) onKeyboardOff();
    if (win.isDestroyed() || on === keyboard) return;
    keyboard = on;
    if (on) {
      if (!win.isVisible()) return;
      win.setFocusable(true);
      win.focus(); // a panel becomes key without activating the app
      contents.focus();
      return;
    }
    win.setFocusable(false);
    // setFocusable(false) does not take the focus away on macOS. Ordering the panel out and in again does, and gives
    // the keyboard back to the app in front.
    if (isMac && win.isFocused()) {
      win.blur();
      if (win.isVisible()) win.showInactive();
    }
  }

  /** The page is gone or about to be replaced: nothing it asked for may outlive it. */
  function forget() {
    if (drag) {
      drag = null;
      reposition();
    }
    guard.reset();
    setKeyboard(false);
    onGone();
  }

  function reloadSoon() {
    if (quitting || win.isDestroyed()) return;
    const now = Date.now();
    crashes = crashes.filter((t) => now - t < 60_000);
    const delay = RELOAD_DELAYS[Math.min(crashes.length, RELOAD_DELAYS.length - 1)];
    crashes.push(now);
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(load, delay);
  }
  function load() {
    if (win.isDestroyed()) return;
    contents.loadURL(PAGE_URL).catch((err) => log(`page load: ${err.message}`)); // did-fail-load retries
  }

  contents.on('render-process-gone', (_event, details) => {
    log(`renderer gone: ${details.reason}`);
    forget();
    reloadSoon();
  });
  contents.on('did-fail-load', (_event, code, text, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return; // -3: replaced by another load
    log(`page did not load: ${text}`);
    forget();
    reloadSoon();
  });
  contents.on('did-start-navigation', (event) => {
    if (event.isMainFrame && !event.isSameDocument) forget();
  });
  contents.on('did-finish-load', () => guard.reset());
  contents.on('preload-error', (_event, _path, error) => log(`preload: ${error.message}`));
  win.on('unresponsive', () => guard.hung());
  win.on('close', (event) => {
    if (!quitting) event.preventDefault();
  });

  return {
    win,
    guard,
    load,
    reposition,
    setKeyboard,
    anchorY: () => anchorY,
    notch: () => notch,
    isTrustedContents: () => (win.isDestroyed() ? null : contents),
    isVisible: () => !win.isDestroyed() && win.isVisible(),
    send(channel, payload) {
      if (alive() && !contents.isCrashed()) contents.send(channel, payload);
    },
    show() {
      reposition();
      win.showInactive();
      guard.start();
    },
    hide() {
      setKeyboard(false);
      guard.stop();
      win.hide();
    },
    drag(phase, screenY) {
      if (phase === 'start') {
        if (getSettings().place === 'notch') return; // the notch stays where it is
        const { offsetY } = getSettings();
        drag = { grab: screenY - centreForOffset(workArea, offsetY), offsetY };
        guard.dragging(true);
        return;
      }
      if (!drag) return;
      drag.offsetY = offsetForCentre(workArea, screenY - drag.grab);
      if (phase === 'move') {
        guard.dragging(true);
        reposition();
        return;
      }
      const { offsetY } = drag;
      guard.dragging(false);
      onDragEnd(offsetY); // saves first, so that the position without a drag is the same one
      drag = null;
      reposition();
    },
    prepareQuit() {
      quitting = true;
      clearTimeout(reloadTimer);
      clearTimeout(veilTimer);
      guard.stop();
    },
  };
}
