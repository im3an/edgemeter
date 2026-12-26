// Synthetic input that looks like the real thing. Every generator returns [{ at, type, ... }] with times from 0.
//
// A trackpad swipe on macOS as Chromium delivers it: whole pixels, three times that in wheelDelta, the fingers' part first
// (speeding up, then slowing down a little before they lift), then momentum that fades over one to two seconds.
// The speeds are in px/ms, so that 60 and 120 Hz describe the same movement.

export function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const event = (at, x, y, momentum) => ({
  type: 'wheel', at, deltaX: x || 0, deltaY: y || 0, wheelDeltaX: -3 * x || 0, wheelDeltaY: -3 * y || 0, deltaMode: 0, ctrlKey: false, momentum,
});

/**
 * x, y: scroll direction (any length). speed: the fastest moment. fingersMs: how long they touch. tail: with momentum.
 * jitter: 0..1 unevenness. pairs: a 120 Hz stream that comes two and two. liftGap: ms between lifting and momentum.
 * chunk(at) -> true: the page was busy; the event is merged into the next one.
 */
export function swipe({
  x = 0, y = 0, speed = 2, fingersMs = 110, hz = 60, tail = true, tau = 325, jitter = 0.15, seed = 1, pairs = false, liftGap = 0, chunk = null,
}) {
  const rnd = random(seed);
  const frame = 1000 / hz;
  const size = Math.hypot(x, y) || 1;
  const out = [];
  let restX = 0;
  let restY = 0;
  let index = 0;
  const push = (at, v, momentum) => {
    const px = v * frame * (1 + (rnd() - 0.5) * 2 * (momentum ? jitter * 0.15 : jitter));
    restX += (x / size) * px;
    restY += (y / size) * px;
    if (chunk?.(at)) return;
    const dx = Math.round(restX);
    const dy = Math.round(restY);
    restX -= dx;
    restY -= dy;
    if (dx || dy) out.push(event(at + (pairs && index % 2 ? -frame * 0.55 : 0), dx, dy, momentum));
    index += 1;
  };
  let at = 0;
  for (; at < fingersMs; at += frame) {
    const p = (at + frame / 2) / fingersMs;
    // Up to full speed after 60 % of the way, down to 85 % when lifting.
    push(at, speed * (p < 0.6 ? Math.sin((p / 0.6) * Math.PI / 2) : 1 - (p - 0.6) * 0.37), false);
  }
  if (tail) {
    out.push(event(at, 0, 0, false)); // the phase "ended" has no movement
    const lift = at + liftGap;
    for (at = lift; ; at += frame) {
      const v = speed * 0.92 * Math.exp(-(at - lift) / tau);
      if (v < 0.012) break;
      push(at, v, true);
    }
    out.push(event(at, 0, 0, true));
  }
  return out;
}

export const pinch = ({ scale, ms = 260, hz = 60 }) => {
  const n = Math.max(2, Math.round((ms / 1000) * hz));
  const step = (-100 * Math.log(scale)) / n;
  return [
    ...Array.from({ length: n }, (_, i) => ({ ...event((i * 1000) / hz, 0, 0, false), ctrlKey: true, deltaY: step, wheelDeltaY: -Math.sign(step) * 120 })),
    { ...event((n * 1000) / hz, 0, 0, false), ctrlKey: true },
  ];
};

/** A wheel with notches on macOS: 4.000244140625 px for a slow one, more when it is spun. Chromium 156. */
export const macNotches = (count, { every = 160, lines = 1, sign = 1 } = {}) => Array.from({ length: count }, (_, i) => ({
  ...event(i * every, 0, 0, false), deltaY: sign * lines * 4.000244140625, wheelDeltaY: -sign * 120,
}));

/** One finger on glass. */
export function touchSwipe({ from = [300, 300], by, ms = 160, hz = 60, id = 1, primary = true, hold = 0, cancel = false }) {
  const n = Math.max(2, Math.round((ms / 1000) * hz));
  const p = (at, type, k) => ({ at, type, pointerType: 'touch', pointerId: id, isPrimary: primary, clientX: from[0] + by[0] * k, clientY: from[1] + by[1] * k });
  return [
    p(0, 'pointerdown', 0),
    ...Array.from({ length: n }, (_, i) => p(((i + 1) * ms) / n, 'pointermove', (i + 1) / n)),
    p(ms + hold + 4, cancel ? 'pointercancel' : 'pointerup', 1),
  ];
}

export const later = (events, ms) => events.map((e) => ({ ...e, at: e.at + ms }));
/** The second one stops what is left of the first, as a finger on the trackpad does. */
export const interrupt = (first, second, at) => [...first.filter((e) => e.at < at), ...later(second, at)];
export const merge = (...lists) => lists.flat().sort((a, b) => a.at - b.at);
/** An older browser: no word about momentum. */
export const mute = (events) => events.map(({ momentum, ...e }) => e);
