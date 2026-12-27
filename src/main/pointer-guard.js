// Decides, in the main process, whether the overlay may take clicks, and feeds it pointer moves the OS did not deliver.
//
// The renderer asks for clicks with setInteractive(true). That wish alone is not trusted: a window that swallows clicks
// while showing nothing is the worst thing this app could do. So
//     takes clicks = the renderer wants them AND the cursor is over the window AND the renderer is alive.
// The wish is kept, so that a cursor that comes back finds the window in the state the renderer believes it is in.
//
// Pointer moves normally arrive natively (setIgnoreMouseEvents with forward: true). Where they do not (Linux, and macOS
// while some other apps are in front) the guard sees the cursor move without a native event and sends one itself.

import { contains } from './geometry.js';

export const FAR_MS = 100; // cursor elsewhere: one cheap position read
export const STILL_MS = 200; // … and it has not moved for a while. Whoever then goes straight to the edge must not feel it
export const NEAR_MS = 33; // cursor over the window and moving
export const BUSY_MS = 120; // the renderer holds the clicks
const PING_MS = 1000;
const DEAD_MS = 3000;
const HOLD_MS = 10_000; // a press or drag whose end never came
const OUTSIDE_TICKS = 2;

export function createPointerGuard({
  getCursor, getBounds, setPassThrough, sendMove, sendLeave, ping,
  now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let running = false;
  let timer = null;
  let wanted = false;
  let effective = null; // null = never applied
  let outside = 0;
  let inside = false;
  let last = null;
  let lastMoved = 0;
  let lastNative = -Infinity;
  let heldSince = null;
  let draggedAt = null;
  let lastPing = 0;
  let lastPong = 0;
  let alive = true;

  function apply(next, force = false) {
    if (!force && next === effective) return;
    effective = next;
    setPassThrough(!next);
  }

  const busy = () => {
    const t = now();
    if (heldSince !== null && t - heldSince > HOLD_MS) heldSince = null;
    if (draggedAt !== null && t - draggedAt > HOLD_MS) draggedAt = null;
    return heldSince !== null || draggedAt !== null;
  };

  function checkAlive() {
    const t = now();
    if (!wanted) return;
    if (alive && t - lastPong > DEAD_MS && lastPing > lastPong) alive = false;
    if (t - lastPing >= PING_MS) {
      lastPing = t;
      ping();
    }
  }

  function tick() {
    const point = getCursor();
    const bounds = getBounds();
    if (!point || !bounds) return FAR_MS;
    const moved = !last || point.x !== last.x || point.y !== last.y;
    const isIn = contains(bounds, point);
    const holding = busy();
    last = point;
    if (moved) lastMoved = now();

    if (isIn) {
      // The first sample inside always goes out unless a native event already told the page.
      if ((moved || !inside) && !holding && now() - lastNative > NEAR_MS * 2) sendMove(point, bounds);
    } else if (inside && !holding) {
      sendLeave(point, bounds);
    }
    if (isIn || !holding) inside = isIn;

    outside = isIn || holding ? 0 : outside + 1;
    checkAlive();
    if (!alive) apply(false);
    else if (!wanted) apply(false);
    else if (outside >= OUTSIDE_TICKS) apply(false);
    else if (outside === 0) apply(true);

    if (isIn && moved) return NEAR_MS;
    if (wanted) return BUSY_MS;
    if (isIn) return NEAR_MS * 2;
    return now() - lastMoved > 3000 ? STILL_MS : FAR_MS;
  }

  function schedule(ms) {
    clearTimer(timer);
    timer = running ? setTimer(loop, ms) : null;
  }
  function loop() {
    let next = FAR_MS;
    try {
      next = tick();
    } finally {
      schedule(next);
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      schedule(0);
    },
    /** Hidden, asleep or locked: pass-through, no timer. The renderer's wish is kept. */
    stop() {
      running = false;
      clearTimer(timer);
      timer = null;
      inside = false;
      apply(false);
    },
    want(value) {
      if (value && !wanted) {
        lastPong = lastPing = now();
        outside = 0;
      }
      wanted = value;
      if (!value) {
        heldSince = null;
        alive = true;
      }
      apply(value && running && alive);
      if (value && running) schedule(BUSY_MS);
    },
    /** The page is gone or new: forget everything it asked for. Applied even if nothing seems to have changed. */
    reset() {
      wanted = false;
      alive = true;
      heldSince = draggedAt = null;
      inside = false;
      outside = 0;
      apply(false, true);
    },
    pong(value) {
      lastPong = now();
      wanted = value;
      if (!value) apply(false);
      if (!alive) {
        alive = true;
        if (wanted && running) schedule(0);
      }
    },
    hung() {
      if (!wanted) return;
      alive = false;
      apply(false);
    },
    native(type) {
      lastNative = now();
      if (type === 'mouseDown') heldSince = now();
      else if (type === 'mouseUp') heldSince = null;
    },
    dragging(active) {
      draggedAt = active ? now() : null;
      if (!active) heldSince = null;
    },
    state: () => ({ wanted, interactive: effective === true, inside, alive, running }),
  };
}
