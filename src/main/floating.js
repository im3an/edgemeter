// The rings that float over everything: one small transparent window per ring (docs/architecture.md).
//
// Where a ring is, how it glides and when it docks is decided by createFloats in tear.js, the same code as in the preview.
// Here it moves windows. Three rules:
//   No flash    a window that shows nothing is on the screen before it is needed. The overlay goes on drawing the ring until
//               the window says that it has painted it.
//   No jump     every window has one size for life, with the disc in the middle. Positions are whole points, rounded from
//               the exact place each time, so nothing adds up. The fraction at the handover moves inside the window.
//   No theft    clicks pass through unless the cursor is on the disc or its open card, as seen from here, whatever the page
//               says. No window ever takes the focus. At rest nothing runs but a cursor check, 2 to 5 times a second.

import { letGo as letGoOf } from './media-files.js';
import { ORIGIN } from './protocol.js';
import { BLOB_R } from '../renderer/motion/tear-shape.js';
import { FLOAT_WINDOW, bodyRect, createFloats, reorder } from '../renderer/motion/tear.js';

export const FLOAT_URL = `${ORIGIN}/renderer/float.html`;

const STEP_MS = 8;
const FAR_MS = 200;
const STILL_MS = 500;
const NEAR_MS = 40;
const NEAR = 160; // px around a ring in which the cursor is watched closely
const COOL_MS = 60_000; // an unused spare window goes after this
const LEAVE_MS = 50; // the overlay has the ring again: until its picture is surely on the screen
const RETRY = [200, 1000, 5000];
const HALF_W = FLOAT_WINDOW.width / 2;
const HALF_H = FLOAT_WINDOW.height / 2;

const fail = (what) => { throw new TypeError(`Invalid ${what}`); };
const number = (v, most = 1e6) => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= most ? v : fail('coordinate'));
const optional = (v, most) => (v === undefined ? 0 : number(v, most));
const ringId = (v) => (typeof v === 'string' && v.length > 0 && v.length <= 200 ? v : fail('ring'));
const resultId = (v) => (typeof v === 'string' && /^[\w-][\w.-]{0,127}$/.test(v) ? v : fail('result'));
const object = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : fail('message'));

/**
 * createFloating({
 *   electron      { BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences }
 *   preload       path of float-preload.cjs                  development   devtools allowed
 *   overlay       () => the object of createOverlay
 *   getSettings   () => settings                             getSnapshot   () => snapshot with sessions, as the page gets it
 *   save(change)  { floating } or { floating, providers }: into the settings and onto the disk
 *   send(list)    to the overlay page, channel 'edge:floating'
 *   onOpen(id)    a ring whose tool waits for an answer was clicked
 *   onSeen(sessionId), log
 *   media         { drag(id, webContents, hold), open(id, how) } of media-files.js, for results shown at a ring
 * })
 *   fromPage.start(id, s) .move(s) .end(s) .dock(id, index)  what the overlay page calls; they check their arguments
 *   float(id) · putBack(id)                                  from menus
 *   fromPage.avoid(box | null)   where the page shows a permission request, in its own pixels: no ring may cover it
 *   sync()        settings, snapshot or theme have changed: windows for the rings in settings.floating, new contents
 *   settle()      displays have changed                      warm()  somebody is at the sidebar: have a window ready
 *   pageGone()    the overlay page went away or is new       pause(), resume()   asleep or locked
 *   stop()        quitting
 */
export function createFloating({ electron, preload, development = false, overlay, getSettings, getSnapshot, save, send, onOpen = () => {}, onSeen = () => {}, media = null, log = () => {}, now = () => performance.now() }) {
  const { BrowserWindow, screen, ipcMain, Menu, globalShortcut, systemPreferences } = electron;
  const slots = new Map(); // ring id -> slot
  let spare = null;
  let coolTimer = null;
  let holding = null; // the ring that the pointer in the overlay holds
  let timer = null; // of the movement
  let last = 0;
  let watcher = null; // of the cursor
  let cursor = null;
  let cursorMoved = 0;
  let paused = false;
  let quitting = false;
  let told = '';
  let escape = false;
  let turn = 0;
  let displays = null;
  let saving = null;
  let question = null; // { x, y, width, height } in the overlay page
  let avoided = 'null';
  const crashes = new Map(); // ring id -> times

  const calm = () => {
    try { return systemPreferences.getAnimationSettings().prefersReducedMotion === true; } catch { return false; }
  };
  let quiet = calm();

  /** The open body on the screen, or null while the sidebar is hidden. */
  function dock() {
    const o = overlay();
    if (!o?.isVisible()) return null;
    const settings = getSettings();
    const side = sideOf(settings);
    const count = shown().length + 1;
    return bodyRect({ side, bounds: o.win.getBounds(), anchorY: o.anchorY(), count, lines: settings.ringLabel === 'money' ? 2 : 1, notch: o.notch() });
  }
  /** Rings leave the place where a question is shown, wherever the overlay stands now, and come back afterwards. */
  function makeRoom() {
    const o = overlay();
    let rect = null;
    if (question && o?.isVisible()) {
      const b = o.win.getBounds();
      rect = { x: b.x + question.x, y: b.y + question.y, width: question.width, height: question.height };
    }
    const sig = JSON.stringify(rect);
    if (sig === avoided) return;
    avoided = sig;
    quiet = calm();
    floats.avoid(rect);
    for (const slot of slots.values()) if (slot.asked && floats.has(slot.id)) tell(slot, { type: 'room', room: floats.space(slot.id) });
  }
  const sideOf = (settings) => (settings.place === 'notch' ? 'top' : settings.edge === 'left' ? 'left' : 'right');
  const shown = () => (getSnapshot()?.items ?? []).map((i) => i.id).filter((id) => !floats.has(id));

  const floats = createFloats({
    displays: () => (displays ??= screen.getAllDisplays()),
    dock,
    boxOf: (id) => slots.get(id)?.card ?? null,
    calm: () => quiet,
    onChange: () => apply(),
    onRest: () => keep(),
    onLost: (id) => remove(id),
  });

  /* ---- windows ---- */

  function createSlot() {
    const area = screen.getPrimaryDisplay().workArea;
    const win = new BrowserWindow({
      ...FLOAT_WINDOW,
      x: Math.round(area.x + area.width / 2 - HALF_W), y: Math.round(area.y + area.height / 2 - HALF_H),
      show: false,
      transparent: true,
      backgroundColor: '#00000000',
      frame: false,
      // enableLargerThanScreen: a ring near an edge hangs over it with the empty part of its window.
      ...(process.platform === 'darwin' ? { type: 'panel', acceptFirstMouse: true, hiddenInMissionControl: true, enableLargerThanScreen: true } : {}),
      roundedCorners: false, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, focusable: false, title: 'EdgeMeter ring',
      webPreferences: {
        preload, contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, spellcheck: false, backgroundThrottling: false, devTools: development,
      },
    });
    const slot = { win, id: null, ready: false, turn: 0, asked: false, painted: false, x: null, y: null, through: null, hover: false, quiet: 0, card: null, held: false, menu: false, motion: '', item: '', phase: null, opacity: 1 };
    win.setAlwaysOnTop(true, 'screen-saver', 1); // above the black of the sidebar
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    through(slot, true);
    const contents = win.webContents;
    const broken = (why) => {
      if (quitting || slot.dead) return;
      log(`floating ring: ${why}`);
      replace(slot);
    };
    contents.on('render-process-gone', (_event, details) => broken(details.reason));
    contents.on('did-fail-load', (_event, code, text, _url, main) => { if (main && code !== -3) broken(text); });
    contents.on('preload-error', (_event, _path, error) => log(`floating ring: ${error.message}`));
    win.on('unresponsive', () => broken('unresponsive'));
    win.on('close', (event) => { if (!quitting && !slot.dead) event.preventDefault(); });
    win.once('ready-to-show', () => { if (!slot.dead && !win.isDestroyed()) win.showInactive(); });
    contents.loadURL(FLOAT_URL).catch(() => {}); // did-fail-load says it
    return slot;
  }
  function destroy(slot) {
    slot.dead = true;
    if (spare === slot) spare = null;
    if (!slot.win.isDestroyed()) slot.win.destroy();
  }
  const tell = (slot, message) => {
    if (!slot.dead && !slot.win.isDestroyed() && !slot.win.webContents.isDestroyed()) slot.win.webContents.send('float:down', message);
  };
  function through(slot, on) {
    if (on === slot.through || slot.win.isDestroyed()) return;
    slot.through = on;
    if (on) slot.win.setIgnoreMouseEvents(true, { forward: true });
    else slot.win.setIgnoreMouseEvents(false);
  }

  function take(id) {
    let slot = slots.get(id);
    if (slot) return slot;
    slot = spare ?? createSlot();
    spare = null;
    Object.assign(slot, { id, asked: false, painted: false, motion: '', item: '', x: null, y: null });
    slots.set(id, slot);
    return slot;
  }
  /** The window has nothing to show any more. It is kept as the spare one, or goes. */
  function release(slot) {
    slots.delete(slot.id);
    Object.assign(slot, { id: null, painted: false, asked: false, hover: false, card: null, held: false, menu: false });
    through(slot, true);
    tell(slot, { type: 'hide' });
    if (spare || quitting) destroy(slot);
    else { spare = slot; cool(); }
  }
  function replace(slot) {
    const { id } = slot;
    destroy(slot);
    if (id === null || slots.get(id) !== slot) return;
    slots.delete(id);
    if (floats.get(id)?.phase === 'held') floats.end(id);
    const t = Date.now();
    const times = [...(crashes.get(id) ?? []).filter((x) => t - x < 60_000), t];
    crashes.set(id, times);
    if (times.length > RETRY.length) { remove(id); return; } // better in the sidebar than nowhere
    setTimeout(() => { if (!quitting && floats.has(id)) { take(id); apply(); } }, RETRY[times.length - 1]).unref?.();
  }
  function cool() {
    clearTimeout(coolTimer);
    coolTimer = setTimeout(() => { if (spare && holding === null) destroy(spare); }, COOL_MS);
    coolTimer.unref?.();
  }

  /** Everything that shows where the rings are: windows, their contents, the overlay. */
  function apply() {
    if (quitting) return;
    for (const r of floats.list()) {
      const slot = slots.get(r.id);
      if (!slot || slot.win.isDestroyed()) continue;
      const [x, y] = [Math.round(r.x) - HALF_W, Math.round(r.y) - HALF_H];
      if (x !== slot.x || y !== slot.y) {
        [slot.x, slot.y] = [x, y];
        slot.win.setBounds({ x, y, ...FLOAT_WINDOW });
      }
      if (!slot.ready || r.phase === 'dock') continue;
      if (!slot.asked) {
        if (r.bound) continue; // still on the neck
        slot.asked = true;
        slot.turn = turn += 1;
        dress(slot);
        tell(slot, { type: 'show', turn: slot.turn, fx: r.x - Math.round(r.x), fy: r.y - Math.round(r.y), room: floats.space(r.id), held: r.phase === 'held', vx: r.vx, vy: r.vy, tip: r.tip, opacity: r.opacity });
        slot.opacity = r.opacity;
        slot.phase = r.phase;
        continue;
      }
      if (r.opacity !== slot.opacity) {
        slot.opacity = r.opacity;
        if (r.opacity < 0.5) through(slot, true);
        tell(slot, { type: 'fade', opacity: r.opacity });
      }
      if (r.phase === 'rest' && slot.phase !== 'rest') tell(slot, { type: 'rest', room: floats.space(r.id) });
      else if (r.phase !== 'rest') {
        const m = { type: 'motion', vx: Math.round(r.vx), vy: Math.round(r.vy), held: r.phase === 'held', tip: r.tip };
        const sig = JSON.stringify(m);
        if (sig !== slot.motion) { slot.motion = sig; tell(slot, m); }
      }
      slot.phase = r.phase;
    }
    report();
    run();
  }

  /** The overlay needs each step only while it has something to do with a ring. */
  function report(force = false) {
    const o = overlay();
    if (!o || o.win.isDestroyed()) return;
    const b = o.win.getBounds();
    const side = sideOf(getSettings());
    const list = floats.list().map((r) => {
      const x = r.x - b.x;
      const y = r.y - b.y;
      const slot = slots.get(r.id);
      return {
        id: r.id, x, y, u: side === 'right' ? b.width - x : x, v: y, vx: r.vx, vy: r.vy, near: r.near, phase: r.phase, attached: r.attached,
        live: Boolean(slot?.painted) && !r.bound,
      };
    });
    const close = list.some((r) => r.near > 0 || r.phase === 'dock' || !r.live);
    const sig = JSON.stringify(close ? list : list.map((r) => [r.id, r.phase, r.live, r.phase === 'rest' && [r.x, r.y]]));
    if (!force && sig === told) return;
    told = sig;
    send(list);
  }

  function contentOf(id) {
    const snapshot = getSnapshot();
    const settings = getSettings();
    const p = settings.providers.find((x) => x.id === id);
    const item = snapshot?.items?.find((i) => i.id === id)
      ?? { id, name: p?.name ?? id, title: p?.name ?? id, icon: p?.icon ?? 'generic', color: p?.color, status: 'loading', pct: null, spent: 0 };
    return { type: 'item', item, currency: snapshot?.currency ?? settings.currency, theme: settings.theme, now: Date.now() };
  }
  function dress(slot) {
    const m = contentOf(slot.id);
    const sig = JSON.stringify([m.item, m.currency, m.theme]);
    if (sig === slot.item) return;
    slot.item = sig;
    tell(slot, m);
  }

  /* ---- movement: a timer only while something moves ---- */

  function run() {
    if (timer || quitting || paused) return;
    if (!floats.busy()) return;
    last = now();
    timer = setTimeout(loop, STEP_MS);
  }
  function loop() {
    timer = null;
    if (quitting || paused) return;
    const t = now();
    const dt = Math.min(0.064, Math.max(0.001, (t - last) / 1000));
    last = t;
    // Inside step() everything reports through apply(), which must not start a second timer.
    timer = 0.5;
    let moving = false;
    try { moving = floats.step(dt); } finally { timer = null; }
    if (moving) timer = setTimeout(loop, STEP_MS);
  }

  /* ---- the cursor: who gets the clicks ---- */

  const hit = (slot, p) => {
    const r = floats.get(slot.id);
    if (!r || !slot.painted || r.phase === 'dock' || slot.opacity < 0.5) return false;
    const [dx, dy] = [p.x - Math.round(r.p.x), p.y - Math.round(r.p.y)];
    if (Math.hypot(dx, dy) <= BLOB_R) return true;
    const c = slot.card;
    return Boolean(c && dx >= c.x0 && dx < c.x1 && dy >= c.y0 && dy < c.y1);
  };
  const input = (slot, type, p) => slot.win.webContents.sendInputEvent({ type, x: Math.round(p.x - slot.x), y: Math.round(p.y - slot.y), globalX: p.x, globalY: p.y });
  function look() {
    makeRoom(); // the overlay may have been hidden, shown or moved
    const p = screen.getCursorScreenPoint();
    const moved = !cursor || p.x !== cursor.x || p.y !== cursor.y;
    if (moved) cursorMoved = now();
    cursor = p;
    let near = false;
    for (const slot of slots.values()) {
      const r = floats.get(slot.id);
      if (!r) continue;
      if (Math.hypot(p.x - r.p.x, p.y - r.p.y) < NEAR + (slot.card ? FLOAT_WINDOW.width / 2 : 0)) near = true;
      const inside = hit(slot, p);
      const busy = slot.held || slot.menu || slot.id === holding;
      if (inside) {
        through(slot, false);
        // The system does not always pass moves on to a window that ignores the mouse. Only when the page has said nothing
        // for a whole round: a move from here carries no button and would end a press that has just begun.
        slot.quiet = slot.hover || busy ? 0 : slot.quiet + 1;
        if (slot.quiet >= 2) {
          slot.quiet = 0;
          input(slot, 'mouseMove', p);
        }
      } else if (!busy) {
        slot.quiet = 0;
        through(slot, true);
        if (slot.hover || slot.card) { slot.hover = false; input(slot, 'mouseLeave', p); tell(slot, { type: 'left' }); }
      }
    }
    return near ? NEAR_MS : now() - cursorMoved > 3000 ? STILL_MS : FAR_MS;
  }
  function watch(ms = FAR_MS) {
    clearTimeout(watcher);
    watcher = null;
    if (quitting || paused || !slots.size) return;
    watcher = setTimeout(() => {
      let next = FAR_MS;
      try { next = look(); } catch (err) { log('floating ring:', err); }
      watch(next);
    }, ms);
  }

  /* ---- out and in ---- */

  function remove(id, later = 0) {
    if (holding === id) letGo();
    floats.remove(id);
    crashes.delete(id);
    const slot = slots.get(id);
    if (slot) {
      through(slot, true);
      if (later) setTimeout(() => { if (slots.get(id) === slot && !floats.has(id) && !slot.dead) release(slot); }, later);
      else release(slot);
    }
    report(true);
    keep();
    watch();
  }
  function letGo() {
    holding = null;
    overlay()?.guard?.dragging(false);
    if (escape) { globalShortcut.unregister('Escape'); escape = false; }
  }
  /** Escape puts back what is in the hand. The key belongs to us only that long. */
  function grabEscape(id) {
    if (escape) return;
    try { escape = globalShortcut.register('Escape', () => putBack(id)); } catch { escape = false; }
  }

  /** Into the settings, once per event loop and only when something is different. */
  function keep(providers) {
    if (quitting) return;
    if (providers) { clearTimeout(saving); saving = null; write(providers); return; }
    saving ??= setTimeout(() => { saving = null; write(); }, 0);
  }
  function write(providers) {
    const floating = floats.saved();
    if (!providers && JSON.stringify(floating) === JSON.stringify(getSettings().floating ?? [])) return;
    save(providers ? { floating, providers } : { floating });
  }

  function putBack(id) {
    if (!floats.has(id)) return;
    if (holding === id) letGo();
    if (!dock() || question) { remove(id); return; } // nobody there to swallow it
    floats.recall(id);
  }
  function float(id) {
    ringId(id);
    if (floats.has(id)) return;
    quiet = calm();
    const o = overlay();
    const body = dock();
    const items = shown();
    const i = Math.max(0, items.indexOf(id));
    const along = (i + 0.5) / Math.max(1, items.length);
    const area = screen.getPrimaryDisplay().workArea;
    const at = !body ? { x: area.x + area.width / 2, y: area.y + area.height / 2 }
      : body.side === 'top' ? { x: body.x + 40 + (body.width - 80) * along, y: body.y + body.height } : { x: body.side === 'left' ? body.x + 72 : body.x, y: body.y + 40 + (body.height - 80) * along };
    take(id);
    floats.launch(id, at);
    if (!o?.isVisible()) floats.settle();
    watch();
  }

  const fromPage = {
    start(id, s) {
      ringId(id);
      object(s);
      const data = { screenX: number(s.screenX), screenY: number(s.screenY) };
      for (const k of ['dx', 'dy', 'gripX', 'gripY']) data[k] = optional(s[k], 1000);
      for (const k of ['vx', 'vy']) data[k] = optional(s[k], 20_000);
      if (!(getSnapshot()?.items ?? []).some((i) => i.id === id)) fail('ring');
      if (holding !== null) fromPage.end({ screenX: null });
      quiet = calm();
      displays = null;
      holding = id;
      take(id);
      overlay()?.guard?.dragging(true); // the overlay keeps the pointer until it is let go
      grabEscape(id);
      floats.start(id, data);
      watch();
    },
    move(s) {
      object(s);
      if (holding === null) return;
      overlay()?.guard?.dragging(true);
      floats.move(holding, { x: number(s.screenX), y: number(s.screenY) });
    },
    end(s) {
      object(s);
      if (holding === null) return;
      const id = holding;
      letGo();
      const cancelled = s.screenX === null || s.screenX === undefined;
      if (!cancelled) floats.move(id, { x: number(s.screenX), y: number(s.screenY) });
      floats.end(id, cancelled ? {} : { vx: optional(s.vx, 20_000), vy: optional(s.vy, 20_000) });
    },
    avoid(box) {
      let next = null;
      if (box !== null) {
        object(box);
        const [x, y, width, height] = [number(box.x), number(box.y), number(box.width), number(box.height)];
        const b = overlay().win.getBounds();
        // Only what is inside the window can be on the screen.
        const [x0, y0, x1, y1] = [Math.max(0, x), Math.max(0, y), Math.min(b.width, x + width), Math.min(b.height, y + height)];
        if (width <= 0 || height <= 0 || x1 <= x0 || y1 <= y0) fail('box');
        next = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
      }
      question = next;
      makeRoom();
    },
    /** The overlay draws the ring again. */
    dock(id, index) {
      ringId(id);
      if (!floats.has(id)) return;
      if (!Number.isInteger(index) || index < 0 || index > 100) fail('position');
      const providers = getSettings().providers;
      const next = reorder(providers, id, index, shown());
      remove(id, LEAVE_MS);
      if (next !== providers) keep(next);
    },
  };

  /* ---- from the windows ---- */

  function heard(event, message) {
    const slot = [spare, ...slots.values()].find((s) => s && !s.dead && s.win.webContents === event.sender);
    const frame = event.senderFrame;
    if (!slot || !frame || frame.parent !== null || !String(frame.url).startsWith(`${ORIGIN}/`)) return;
    try { obey(slot, object(message)); } catch (err) { log('floating ring:', err); }
  }
  function obey(slot, m) {
    const { id } = slot;
    if (m.type === 'ready') { slot.ready = true; apply(); return; }
    if (id === null) return;
    const r = floats.get(id);
    if (m.type === 'painted') {
      if (m.turn !== slot.turn || !r) return;
      slot.painted = true;
      report(true);
    } else if (m.type === 'hover') {
      slot.hover = m.on === true;
      const inside = hit(slot, screen.getCursorScreenPoint());
      if (inside) through(slot, false); else if (!slot.held && !slot.menu) through(slot, true);
      watch(NEAR_MS);
    } else if (m.type === 'card') {
      const b = m.box;
      slot.card = b === null ? null : {
        x0: Math.max(-HALF_W, number(b.x0)), x1: Math.min(HALF_W, number(b.x1)), y0: Math.max(-HALF_H, number(b.y0)), y1: Math.min(HALF_H, number(b.y1)),
      };
      floats.recheck();
    } else if (m.type === 'grab') {
      if (holding !== null) return;
      quiet = calm();
      displays = null;
      if (floats.grab(id, { x: number(m.x), y: number(m.y) })) { slot.held = true; grabEscape(id); }
    } else if (m.type === 'move') {
      if (slot.held) floats.move(id, { x: number(m.x), y: number(m.y) });
    } else if (m.type === 'drop') {
      if (!slot.held) return;
      slot.held = false;
      if (holding === null) letGo();
      floats.end(id, { vx: number(m.vx, 20_000), vy: number(m.vy, 20_000) });
    } else if (m.type === 'back') putBack(id);
    else if (m.type === 'open') onOpen(id);
    else if (m.type === 'seen') onSeen(m.session);
    else if (m.type === 'menu') menu(slot);
    else if (m.type === 'drag') {
      slot.held = false;
      media?.drag(resultId(m.media), slot.win.webContents, () => {
        through(slot, true); // else the window would take what is dropped near the ring
        return () => {
          letGoOf(slot.win, screen.getCursorScreenPoint());
          watch(NEAR_MS);
        };
      });
    } else if (m.type === 'media') {
      if (!Number.isSafeInteger(m.n)) fail('number');
      const answer = ({ ok, message }) => tell(slot, { type: 'media', n: m.n, ok, message });
      try {
        if (!['file', 'folder', 'copy', 'web'].includes(m.how)) fail('way to open');
        if (!media) fail('result');
        media.open(resultId(m.media), m.how).then(answer);
      } catch (err) {
        answer({ ok: false, message: 'That did not work.' }); // the page waits for it
        throw err;
      }
    }
  }
  function menu(slot) {
    const { id } = slot;
    if (slot.menu) return;
    slot.menu = true;
    const all = floats.list().length > 1;
    Menu.buildFromTemplate([
      { label: 'Put back', click: () => putBack(id) },
      ...(all ? [{ label: 'Put all back', click: () => floats.list().forEach((r) => putBack(r.id)) }] : []),
    ]).popup({ window: slot.win, callback: () => { slot.menu = false; watch(NEAR_MS); } });
  }
  ipcMain.on('float:up', heard);

  return {
    fromPage,
    float,
    putBack,
    sync() {
      const settings = getSettings();
      const items = getSnapshot()?.items ?? [];
      const known = (id) => settings.providers.some((p) => p.id === id && p.enabled !== false) || items.some((i) => i.id === id);
      for (const r of floats.list()) if (!known(r.id)) remove(r.id);
      makeRoom();
      for (const f of settings.floating ?? []) {
        if (floats.has(f.id) || !known(f.id)) continue;
        take(f.id);
        floats.put(f.id, f);
      }
      for (const slot of slots.values()) if (slot.asked) dress(slot);
      report(true); // the overlay may stand somewhere else now
      if (!watcher) watch(); // a running one goes on: frequent news must not keep putting off the look at the pointer
    },
    settle() {
      displays = null;
      makeRoom();
      floats.settle();
      report(true);
    },
    warm() {
      if (quitting || paused) return;
      spare ??= createSlot();
      cool();
    },
    pageGone() {
      question = null;
      makeRoom();
      if (holding !== null) fromPage.end({ screenX: null });
      told = '';
    },
    pause() {
      if (holding !== null) fromPage.end({ screenX: null });
      for (const slot of slots.values()) {
        if (slot.held) { slot.held = false; floats.end(slot.id); }
        through(slot, true);
      }
      letGo();
      paused = true;
      clearTimeout(timer);
      clearTimeout(watcher);
      timer = watcher = null;
    },
    resume() {
      if (!paused) return;
      paused = false;
      displays = null;
      floats.settle();
      run();
      watch(0);
    },
    list: () => floats.list(),
    inspect: () => ({
      list: floats.list(), moving: timer !== null, watching: watcher !== null, spare: Boolean(spare), dock: dock(),
      slots: [...slots.values()].map((s) => ({ id: s.id, ready: s.ready, painted: s.painted, through: s.through, held: s.held, card: s.card, bounds: s.win.isDestroyed() ? null : s.win.getBounds() })),
    }),
    stop() {
      if (saving) { clearTimeout(saving); saving = null; write(); }
      quitting = true;
      letGo();
      for (const t of [timer, watcher, coolTimer]) clearTimeout(t);
      ipcMain.removeListener('float:up', heard);
      for (const slot of [spare, ...slots.values()]) if (slot) destroy(slot);
      slots.clear();
    },
  };
}
