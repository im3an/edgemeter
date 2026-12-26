// Trackpad, wheel and touch -> one intent per physical gesture. Pure: no DOM, the clock can be replaced.
//
// What the events say, and what they do not (Chromium 156 on macOS; read in its source):
//  - One stream of `wheel` events carries the fingers and, after they lift, up to two seconds of momentum.
//    WheelEvent.momentum tells the two apart (in Electron 45; not in older browsers or Safari). It is trusted once it has
//    been true, because where a system does not report momentum it is simply always false. Until then the shape of the
//    stream is read: momentum only ever fades, so speed that has faded and then clearly rises is a new touch.
//  - Nobody says when the fingers touch or lift. A pause of IDLE_MS is the end of a gesture.
//  - Direction. deltaX/deltaY say where the content goes. With natural scrolling (the default) it follows the fingers, so
//    fingers = -delta; with the classic setting fingers = +delta. No event says which one is on. On macOS main can read
//    the system setting (naturalFromDefault below); a tool that turns the direction of one device around by itself cannot
//    be noticed. Only sideways swipes need this: steps follow the scrolling direction, like every list does.
//  - A pinch arrives as wheel events with ctrlKey and deltaY = -100 * ln(scale), and ends with one that has no delta. Holding
//    ctrl and scrolling looks the same and does the same.
//  - A wheel with notches sends 120 per notch in wheelDelta, but on macOS as little as 4 px in deltaY; a trackpad sends
//    three times the pixels.

const DEFAULTS = {
  idleMs: 140, // no events for this long: the fingers are gone
  lockPx: 8, // so far a gesture has no direction and shows nothing
  deadPx: 32, // still no clear direction here: it is none of ours
  lockRatio: 1.6, // the main direction beats the other one by this much
  swipePx: 80, // finger travel for a swipe ...
  stepPx: 44, // ... and for a step
  flickPx: 26, // a quick one is recognised earlier
  stepFlickPx: 16,
  flickSpeed: 0.8, // px/ms
  creepSpeed: 0.045, // resting fingers drift; that does not add up to a gesture
  turnFactor: 1.5, // turning around without lifting takes more distance than a new swipe
  pinchOut: 1.25, // scale
  pinchIn: 0.8,
  notchMs: 90, // a wheel that is spun steps at most this often
  touchSlop: 10, // fingers on glass; TAP_SLOP of the sidebar
  touchSwipePx: 72,
  touchStepPx: 44,
  touchFlickSpeed: 0.35,
};
const BIN_MS = 12; // events of a 120 Hz trackpad come in uneven pairs: speed is measured over at least this long
const FRAME_MS = 17; // time between two events, until it is known better

/** UserDefaults "com.apple.swipescrolldirection" read as a *string*: '1', '0', or '' where it was never changed (= natural). */
export const naturalFromDefault = (text) => !/^(0|no|false)$/i.test(String(text ?? '').trim());

/**
 * What the gestures mean. where: 'dot' | 'rail' | 'card' | 'panel' | null.
 * -> 'open' | 'close' | 'next-period' | 'step' | 'insights' | 'back' | null
 */
export function gestureAction({ kind, to, where }) {
  if (kind === 'swipe') {
    if (to === 'away') return where === 'dot' ? 'open' : where === 'card' ? 'next-period' : null;
    return where === 'rail' || where === 'card' ? 'close' : null;
  }
  if (kind === 'step') return where === 'rail' || where === 'card' ? 'step' : null;
  if (kind === 'pinch') {
    if (to === 'out') return where === 'rail' || where === 'card' ? 'insights' : null;
    return where === 'rail' || where === 'card' || where === 'panel' ? 'back' : null;
  }
  return null;
}

/** A wheel with notches, as opposed to a trackpad, a Magic Mouse or anything else that scrolls smoothly. */
export function isNotched(event) {
  if (event.deltaMode) return true; // lines or pages: Firefox, and only for wheels
  const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
  const px = Math.abs(vertical ? event.deltaY : event.deltaX);
  const ticks = Math.abs((vertical ? event.wheelDeltaY : event.wheelDeltaX) ?? 0);
  if (!px || !ticks || ticks % 120 !== 0) return false;
  return !Number.isInteger(px) || (px >= 50 && Math.abs(ticks - 3 * px) > 3);
}

/**
 * onSwipe({ kind: 'swipe', to: 'edge' | 'away', where, source })   to: seen from the screen edge the sidebar is on
 * onStep({ kind: 'step', by: 1 | -1, where, source })              1 = the next ring down
 * onPinch({ kind: 'pinch', to: 'out' | 'in', where, source })
 * onProgress({ kind, to | by, where, source, progress: 0..1, state: 'track' | 'done' | 'cancel' })
 *     follows the fingers before the intent. 'done' comes right before the intent; after 'cancel' go back to rest.
 * source: 'trackpad' | 'mouse' | 'touch'
 *
 * where(event): what the gesture is on, asked once, when it begins, and good for all of it, tail included: closing the
 *     card does not make the rest of the swipe a gesture on the dot. null = not ours. 'panel' = something that scrolls by
 *     itself: only pinches are taken from it.
 * accepts({ kind, to, by, where }): false = this gesture means nothing there; it is then not shown and not reported.
 * edge(): 'right' | 'left'. natural(): the system's scrolling direction.
 * momentumKnown: this is macOS and WheelEvent has `momentum`: nothing has to be guessed, from the first swipe on.
 */
export function createGestures({
  onSwipe = () => {}, onPinch = () => {}, onStep = () => {}, onProgress = () => {},
  where = () => 'rail', accepts = gestureAction, edge = () => 'right', natural = () => true, enabled = () => true,
  now = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id),
  momentumKnown = false, options = {},
} = {}) {
  const o = { ...DEFAULTS, ...options };

  let g = null; // the running gesture: scroll or pinch
  let phases = momentumKnown;
  let timer = null;
  let notch = { at: -Infinity, by: 0, where: null, last: -Infinity };

  /* ---- reporting ---- */

  function identity(kind, sign) {
    if (kind === 'step') return { by: sign };
    if (kind === 'pinch') return { to: sign > 0 ? 'out' : 'in' };
    return { to: sign > 0 ? 'away' : 'edge' };
  }
  function show(t, progress, state = 'track') {
    if (state === 'track' && progress === t.shown?.progress && t.shown.sign === t.sign) return;
    if (t.shown && t.shown.sign !== t.sign) hide(t); // turned around: first let go of the other direction
    t.shown = { progress, sign: t.sign };
    onProgress({ kind: t.kind, ...identity(t.kind, t.sign), where: t.where, source: t.source, progress, state });
  }
  function hide(t) {
    if (!t.shown) return;
    const { sign } = t.shown;
    t.shown = null;
    onProgress({ kind: t.kind, ...identity(t.kind, sign), where: t.where, source: t.source, progress: 0, state: 'cancel' });
  }
  function fire(t) {
    show(t, 1, 'done');
    t.shown = null;
    t.fired = true;
    const intent = { kind: t.kind, ...identity(t.kind, t.sign), where: t.where, source: t.source };
    if (t.kind === 'swipe') onSwipe(intent);
    else if (t.kind === 'step') onStep(intent);
    else onPinch(intent);
  }
  const wanted = (t) => Boolean(accepts({ kind: t.kind, ...identity(t.kind, t.sign), where: t.where }));

  /** Distance so far -> progress, and the intent once it is far or fast enough. `lifted`: decide now. */
  function judge(t, far, speed, { full, flick, flickSpeed, lifted = false }) {
    t.sign = far < 0 ? -1 : 1;
    const dist = Math.abs(far);
    if (!wanted(t)) {
      hide(t);
      return;
    }
    if (dist >= full || (dist >= flick && speed >= flickSpeed) || (lifted && dist >= full / 2)) fire(t);
    else if (lifted) hide(t);
    else show(t, dist / full);
  }

  /* ---- trackpad ---- */

  const fresh = (at, t) => ({
    kind: null, source: 'trackpad', where: at, last: t, x: 0, y: 0, dead: false, fired: false, shown: null, sign: 1,
    factor: 1, tail: false,
    frame: FRAME_MS, bin: { x: 0, y: 0, ms: 0, moving: 0, gap: false }, peak: 0, valley: Infinity, rises: 0, since: { x: 0, y: 0 }, dir: null, speed: 0, turned: null,
  });

  /** Where a gesture that is not a pinch begins. */
  function scrollPlace(event) {
    const at = where(event) ?? null;
    return at === 'panel' ? null : at;
  }

  /** Everything after the intent, or after it was clear that there is none, until something new begins. */
  const over = (t) => t.fired || t.dead;

  function lockAxis(t) {
    const ax = Math.abs(t.x);
    const ay = Math.abs(t.y);
    const far = Math.hypot(t.x, t.y);
    if (far < o.lockPx) return;
    if (ax >= ay * o.lockRatio) t.kind = 'swipe';
    else if (ay >= ax * o.lockRatio) t.kind = 'step';
    else if (far >= o.deadPx) t.dead = true;
  }

  function advance(t, speed, lifted = false) {
    if (!t.kind && !t.dead) lockAxis(t);
    if (t.dead || !t.kind) {
      if (lifted) t.dead = true;
      return;
    }
    if (t.kind === 'swipe') {
      const fingers = natural() ? -t.x : t.x; // to the right
      const away = edge() === 'left' ? fingers : -fingers;
      judge(t, away, speed, { full: o.swipePx * t.factor, flick: o.flickPx * t.factor, flickSpeed: o.flickSpeed, lifted });
    } else {
      judge(t, t.y, speed, { full: o.stepPx * t.factor, flick: o.stepFlickPx * t.factor, flickSpeed: o.flickSpeed, lifted });
    }
    if (lifted && !t.fired) t.dead = true;
  }

  /** Is there a new touch inside what should be a fading tail? Returns its movement so far, or null. */
  function newTouch(t, b, low, high) {
    const speed = Math.hypot(b.x, b.y);
    if (t.dir && speed > 0) {
      // Momentum never turns around. Fingers that stayed down can: that one has to be meant.
      const along = (b.x * t.dir.x + b.y * t.dir.y) / speed;
      if (along < -0.5) {
        t.turned ??= { x: 0, y: 0, factor: b.gap || t.speed > t.peak * 0.35 ? 1 : o.turnFactor };
        t.turned.x += b.x;
        t.turned.y += b.y;
        if (Math.hypot(t.turned.x, t.turned.y) >= o.lockPx) return t.turned;
        return null;
      }
      t.turned = null;
    }
    if (phases) {
      t.peak = Math.max(t.peak, high);
      return null; // the browser will tell
    }
    if (high <= t.valley) {
      t.valley = high;
      t.rises = 0;
      t.since = { x: 0, y: 0 };
      return null;
    }
    t.since.x += b.x;
    t.since.y += b.y;
    const faded = t.valley <= t.peak * 0.4;
    // A frame that was held up brings the movement of several at once, so `low` counts the whole pause.
    t.rises = low >= t.valley * 2 && low >= t.valley + 0.2 ? t.rises + 1 : 0;
    if (faded && t.rises >= 2) return { ...t.since, factor: 1 };
    if (high > t.peak) {
      t.peak = high;
      if (!faded) t.valley = Infinity; // the same fingers, still speeding up
    }
    return null;
  }

  function scroll(event, t, x, y) {
    const momentum = event.momentum === true;
    if (momentum) phases = true;

    if (g?.kind === 'pinch') {
      if (t - g.last < o.idleMs) return g.where !== null; // two fingers never move quite evenly while they pinch
      end();
    }
    const gap = g ? t - g.last : 0;
    if (g && momentum && gap >= o.idleMs && (gap > 600 || !over(g))) end(); // long gone; this tail is somebody else's
    if (g && !momentum && ((phases && g.tail) || (gap >= o.idleMs && !heldUp(g, gap, x, y)))) end();
    if (!g) {
      if (momentum) return false; // the tail of something that began elsewhere
      g = fresh(scrollPlace(event), t);
      g.bin.ms = g.bin.moving = BIN_MS;
    }
    const dt = g.last === t ? 0 : t - g.last;
    g.last = t;
    if (g.where === null) return false;
    rest();

    if (momentum) {
      // The fingers have lifted: what they did up to here counts.
      if (!g.tail) {
        g.tail = true;
        if (!over(g)) advance(g, g.speed, true);
      }
      return true;
    }

    const b = g.bin;
    b.x += x;
    b.y += y;
    b.ms += dt;
    if (dt > 0 && dt <= 20) g.frame += (dt - g.frame) * 0.2;
    const moving = Math.min(dt, g.frame * 1.25); // a pause before the movement does not belong to it
    b.moving += moving;
    b.gap ||= dt >= 30;
    if (!over(g)) {
      const creeping = Math.hypot(x, y) / Math.min(dt || BIN_MS, 100) < o.creepSpeed;
      if (!creeping) {
        g.x += x;
        g.y += y;
      }
    }
    if (b.ms < BIN_MS) {
      if (!over(g)) advance(g, g.speed);
      return true;
    }
    const size = Math.hypot(b.x, b.y);
    const low = size / b.ms; // if it took all this time
    const high = size / b.moving; // if the pause was before the movement
    g.bin = { x: 0, y: 0, ms: 0, moving: 0, gap: false };

    if (!over(g)) {
      g.speed = low;
      g.peak = Math.max(g.peak, high);
      if (size) g.dir = direction(g);
      advance(g, low);
      return true;
    }
    const next = newTouch(g, b, low, high);
    g.speed = low;
    if (!next) return true;
    end();
    g = fresh(scrollPlace(event), t);
    if (g.where === null) return false;
    Object.assign(g, { x: next.x, y: next.y, factor: next.factor, speed: low, peak: high });
    g.dir = direction(g);
    advance(g, low);
    return true;
  }

  const direction = (t) => {
    const size = Math.hypot(t.x, t.y) || 1;
    return { x: t.x / size, y: t.y / size };
  };

  /** After a hiccup of the page one event brings the tail of the whole pause. A new touch starts slowly. */
  function heldUp(t, gap, x, y) {
    if (!over(t) || !t.dir || gap > 600 || t.speed < 0.15) return false;
    return x * t.dir.x + y * t.dir.y >= t.speed * gap * 0.35;
  }

  function rest() {
    clearTimer(timer);
    timer = setTimer(() => {
      timer = null;
      // Only what is on show goes away. Whether the gesture has ended is decided by the times of the events: this
      // timer may run before events that have been waiting.
      if (g && !over(g)) hide(g);
    }, o.idleMs);
  }

  function end() {
    if (g && !over(g)) hide(g);
    clearTimer(timer);
    timer = null;
    g = null;
  }

  /* ---- pinch ---- */

  function pinch(event, t, y) {
    if (g && (g.kind !== 'pinch' || t - g.last >= o.idleMs * 1.5)) end();
    if (y === 0) {
      // The last event of a pinch.
      const ours = g !== null && g.where !== null;
      end();
      return ours;
    }
    if (!g) g = { kind: 'pinch', source: isNotched(event) ? 'mouse' : 'trackpad', where: where(event) ?? null, last: t, sum: 0, dead: false, fired: false, shown: null, sign: 1 };
    g.last = t;
    if (g.where === null) return false;
    rest();
    if (over(g)) return true;
    g.sum -= y; // 100 * ln(scale)
    squeeze(g);
    return true;
  }
  function squeeze(t) {
    const full = 100 * (t.sum > 0 ? Math.log(o.pinchOut) : -Math.log(o.pinchIn));
    judge(t, t.sum, 0, { full, flick: Infinity, flickSpeed: Infinity });
  }

  /* ---- wheel with notches ---- */

  function wheelNotch(event, t, x, y) {
    if (g && (g.kind === 'pinch' || t - g.last >= o.idleMs)) end();
    const by = Math.sign(y);
    if (t - notch.last >= 400) notch.where = scrollPlace(event); // one spin belongs to where it began
    notch.last = t;
    if (notch.where === null) return false;
    if (Math.abs(x) > Math.abs(y) || !by) return true; // tilted, or shift held: a wheel does not swipe
    if (t - notch.at < o.notchMs && by === notch.by) return true;
    const intent = { kind: 'step', by, where: notch.where, source: 'mouse' };
    if (!accepts(intent)) return true;
    notch.at = t;
    notch.by = by;
    onStep(intent);
    return true;
  }

  /* ---- fingers on glass ---- */

  const fingers = new Map(); // pointerId -> { x, y }
  let touch = null;

  const spread = () => {
    const [a, b] = [...fingers.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  function touchDown(event) {
    if (event.pointerType !== 'touch' || !enabled()) return false;
    const t = timeOf(event);
    if (event.isPrimary) { fingers.clear(); dropTouch(); } // an end that never came
    if (fingers.size >= 2) { fingers.set(event.pointerId, { x: event.clientX, y: event.clientY }); dropTouch(); return false; }
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (fingers.size === 1) {
      const at = where(event) ?? null;
      if (at === null) return false;
      touch = { kind: null, source: 'touch', where: at, x0: event.clientX, y0: event.clientY, dead: false, fired: false, shown: null, sign: 1, speed: 0, trail: [{ t, x: event.clientX, y: event.clientY }] };
      return false;
    }
    if (!touch || touch.fired) return false;
    hide(touch);
    Object.assign(touch, { kind: 'pinch', dead: false, start: Math.max(1, spread()) });
    return true;
  }
  function touchMove(event) {
    if (!fingers.has(event.pointerId)) return false;
    fingers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (!touch || !enabled()) return false;
    if (over(touch)) return true;
    if (touch.kind === 'pinch') {
      if (fingers.size !== 2) return true;
      touch.sum = 100 * Math.log(Math.max(1, spread()) / touch.start);
      squeeze(touch);
      return true;
    }
    const t = timeOf(event);
    touch.trail = [...touch.trail.filter((p) => t - p.t <= 80), { t, x: event.clientX, y: event.clientY }];
    const x = event.clientX - touch.x0;
    const y = event.clientY - touch.y0;
    if (!touch.kind) {
      if (touch.where === 'panel') return false; // scrolls by itself; a second finger can still make it a pinch
      if (Math.hypot(x, y) < o.touchSlop) return false; // may still be a tap
      if (Math.abs(x) >= Math.abs(y) * o.lockRatio) touch.kind = 'swipe';
      // Up and down on the rail moves the sidebar along the edge; that is older and stays.
      else if (Math.abs(y) >= Math.abs(x) * o.lockRatio && touch.where !== 'rail') touch.kind = 'step';
      else { touch.dead = true; return false; }
    }
    judgeTouch(false);
    return true;
  }
  function judgeTouch(lifted) {
    const last = touch.trail.at(-1);
    const first = touch.trail[0];
    const span = Math.max(8, last.t - first.t);
    const x = last.x - touch.x0;
    const y = last.y - touch.y0;
    const swipe = touch.kind === 'swipe';
    const far = swipe ? (edge() === 'left' ? x : -x) : -y; // pushing the list up shows what is further down
    const v = (swipe ? last.x - first.x : last.y - first.y) / span;
    const same = Math.sign(v) === Math.sign(swipe ? x : y);
    // On glass the end is known, so a flick waits for it: until then the finger holds the shape.
    judge(touch, far, same ? Math.abs(v) : 0, {
      full: swipe ? o.touchSwipePx : o.touchStepPx,
      flick: lifted ? o.touchSlop * 2 : Infinity,
      flickSpeed: o.touchFlickSpeed,
      lifted,
    });
  }
  function touchUp(event) {
    if (!fingers.delete(event.pointerId) || !touch) return false;
    const mine = touch.kind !== null || touch.fired;
    if (touch.kind === 'pinch' || !touch.kind || over(touch)) dropTouch();
    else {
      const t = timeOf(event);
      touch.trail = touch.trail.filter((p) => t - p.t <= 80); // a finger that stood still before lifting has no speed
      if (!touch.trail.length) touch.trail.push({ t, x: event.clientX, y: event.clientY });
      judgeTouch(true);
      dropTouch();
    }
    return mine;
  }
  function dropTouch() {
    if (touch && !over(touch)) hide(touch);
    touch = null;
  }

  /* ---- in ---- */

  let clock = -Infinity;
  /** When it happened, not when it was delivered; the two differ exactly when the page was busy. */
  function timeOf(event) {
    const t = Number.isFinite(event.timeStamp) && event.timeStamp > 0 ? event.timeStamp : now();
    // Never backwards, except when the clock itself started over.
    clock = t < clock - 5000 ? t : Math.max(clock, t);
    return clock;
  }

  return {
    /**
     * Give it every wheel event over the page, with a listener that is not passive. true = it is part of a gesture on the
     * sidebar: call preventDefault(). false = let it scroll.
     */
    wheel(event) {
      if (!enabled()) { end(); return false; }
      const t = timeOf(event);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const x = (event.deltaX || 0) * unit;
      const y = (event.deltaY || 0) * unit;
      if (event.ctrlKey) return pinch(event, t, y);
      if (!x && !y) return g !== null && g.where !== null; // a phase without movement: says nothing about which one
      const running = g && g.kind !== 'pinch' && t - g.last < o.idleMs;
      if (!running && isNotched(event)) return wheelNotch(event, t, x, y);
      return scroll(event, t, x, y);
    },
    /** pointerdown, pointermove, pointerup, pointercancel; ignores everything but fingers. true = part of a gesture. */
    pointer(event) {
      if (event.type === 'pointerdown') return touchDown(event);
      if (event.type === 'pointermove') return touchMove(event);
      if (event.type === 'pointerup') return touchUp(event);
      if (fingers.delete(event.pointerId)) dropTouch();
      return false;
    },
    /** Something else took over (dragging the sidebar, a panel opened by a click). The rest of the gesture is ignored. */
    cancel() {
      if (g && !over(g)) { hide(g); g.dead = true; }
      if (touch && !over(touch)) { hide(touch); touch.dead = true; }
    },
    /** A gesture has moved enough to be one: hovering and clicking should wait. */
    busy: () => Boolean((g?.kind && !over(g)) || (touch?.kind && !over(touch))),
    destroy() {
      end();
      dropTouch();
      fingers.clear();
    },
  };
}
