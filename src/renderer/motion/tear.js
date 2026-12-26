// How a ring comes off the body and goes back: rubber band, breaking and touching points, springs, throwing. No DOM.
//
//   Follow        a point that follows another one exactly, except for a remainder that springs away
//   createTear    for the body (sidebar.js, notch.js): pointer in, liquid outline and the place of the ring out
//   createFloats  the rings that are off: in the main process they move windows (floating.js), in the preview elements
//
// Both sides use the same numbers, so what the overlay draws and where the window is agree without talking about it.
//
// "gap" is always the space between the black disc and the wall. It is what decides: 0 = the disc has just left the body.

import { clamp, layout, lerp, smooth } from './shape.js';
import { BLOB_R, PINCH, chainOf, circle, join, keep, meeting, nearest, tip } from './tear-shape.js';
import { layout as trayLayout, readNotch } from './notch-shape.js';
import { Spring } from './spring.js';

export const FEEL = {
  start: 8, // px: up to here a press is a click
  give: 0.92, // how much of the first pixel the ring follows
  band: 340, // the further out, the less it follows: this many px are never reached
  slide: 0.55, // along the wall the liquid holds even more
  out: PINCH - 3, // the ring has been stretched to this gap: the neck is hardly there any more and breaks
  flick: 10, // the same for a quick pull …
  slow: 800, quick: 2400, // … from here on it begins to count, and here it counts fully (px/s)
  touch: 38, // docking: at this gap the tips meet. Much less than `out`, so it does not flicker between the two
  near: 90, // from here the body reaches out
  magnet: 9, // px the ring leans towards the body before they touch
  margin: 8, // between a resting ring and the edge of the work area
  clear: 12, // around a question: no ring comes closer
  card: 240, // how far an open card reaches out beside the disc
};

/** Distance the ring follows when the pointer has gone `d`. Starts nearly 1:1 and grows ever slower. */
export const rubber = (d) => (d * FEEL.give * FEEL.band) / (FEEL.band + d * FEEL.give);

/** The gap at which the neck gives, for a pointer that moves away at `speed` px/s. */
export const breakGap = (speed) => lerp(FEEL.out, FEEL.flick, smooth(FEEL.slow, FEEL.quick, speed));
/** 0..1: how close a ring is. 1 = the tips touch. */
export const nearness = (gap) => clamp((FEEL.near - gap) / (FEEL.near - FEEL.touch), 0, 1);

/** Where a held ring is. d = [out, along] from its place in the body to where the pointer wants it. */
export function held([out, along], slide = FEEL.slide) {
  if (out <= 0) return [-9 * (1 - Math.exp(out / 40)), along * slide * 0.4];
  const a = along * slide;
  const len = Math.hypot(out, a * 0.6); // a slanting pull must not feel stiffer than a straight one
  const k = rubber(len) / len;
  // Straight along the wall there is nothing to stretch; it gives way to the full slide as it comes out.
  return [out * k, a * k];
}

/** Speed of a pointer from its last samples. Whoever pauses before letting go does not throw. */
export class Speed {
  constructor() { this.samples = []; }
  add(x, y, t) {
    const last = this.samples.at(-1);
    if (last && t <= last.t) { last.x = x; last.y = y; return; }
    this.samples.push({ x, y, t });
    while (this.samples.length > 2 && t - this.samples[0].t > 90) this.samples.shift();
  }
  at(t = this.samples.at(-1)?.t) {
    const s = this.samples;
    const [a, b] = [s[0], s.at(-1)];
    if (s.length < 2 || t - b.t > 70 || b.t - a.t < 4) return [0, 0];
    const dt = Math.max(8, b.t - a.t) / 1000;
    const v = [(b.x - a.x) / dt, (b.y - a.y) / dt];
    const len = Math.hypot(...v);
    return len > 6000 ? v.map((c) => (c * 6000) / len) : v;
  }
}

/** Follows a target exactly. When the target jumps, the point stays where it is and springs after it. */
export class Follow {
  constructor(x, y) {
    this.tx = this.x = x;
    this.ty = this.y = y;
    this.vx = this.vy = 0;
    this.rx = new Spring(0, { rest: 0.05 });
    this.ry = new Spring(0, { rest: 0.05 });
  }
  /** The target goes on moving: 1:1. */
  move(x, y) {
    this.tx = x;
    this.ty = y;
    this.x = x + this.rx.x;
    this.y = y + this.ry.x;
  }
  /** A different target: no jump, neither of place nor of speed. (ux, uy) = speed of the new target. */
  turn(x, y, response, damping, ux = 0, uy = 0) {
    this.rx.tune(response, damping);
    this.ry.tune(response, damping);
    Object.assign(this.rx, { x: this.x - x, v: this.vx - ux, target: 0 });
    Object.assign(this.ry, { x: this.y - y, v: this.vy - uy, target: 0 });
    this.tx = x;
    this.ty = y;
  }
  jump(x, y) {
    this.rx.jump(0);
    this.ry.jump(0);
    this.vx = this.vy = 0;
    this.move(x, y);
    this.px = x;
    this.py = y;
  }
  get done() { return this.rx.done && this.ry.done; }
  step(dt) {
    this.rx.step(dt);
    this.ry.step(dt);
    this.move(this.tx, this.ty);
    if (dt > 0 && this.px !== undefined) {
      const k = 1 - Math.exp(-dt / 0.012);
      this.vx = lerp(this.vx, (this.x - this.px) / dt, k);
      this.vy = lerp(this.vy, (this.y - this.py) / dt, k);
    }
    this.px = this.x;
    this.py = this.y;
    // Whoever shows the speed (tilt, squash) needs to hear that it has gone.
    const slow = Math.hypot(this.vx, this.vy) < 2;
    if (slow && this.done) this.vx = this.vy = 0;
    return !this.done || !slow;
  }
}

/* ------------------------------------------------------------------ the body's side */

const SIDES = {
  // out: away from the screen edge, in the coordinates of the silhouette. fx: the first of them against screen x.
  right: { out: [1, 0], fx: -1 }, left: { out: [1, 0], fx: 1 }, top: { out: [0, 1], fx: 1 },
};
/** Somebody or something is moving this ring: only then does the body reach out. */
const courting = (e) => e.phase === 'held' || e.phase === 'fly';
const plain = (d, r = BLOB_R) => { // in three pieces: an arc of more than half a circle has two readings in a path
  const [c] = circle(d.x, d.y, r);
  return [0, 1, 2].map((i) => ({ ...c, a0: (c.a1 - c.a0) * (i / 3) + c.a0, a1: (c.a1 - c.a0) * ((i + 1) / 3) + c.a0 }));
};

/**
 * createTear({ edge, side, calm, homeOf, onEvent })
 *   edge      the bridge: floatStart, floatMove, floatEnd, floatDock, onFloating. Without them `enabled` is false
 *   side      'right' | 'left' (coordinates of shape.js) or 'top' (of notch-shape.js); setSide() changes it
 *   calm()    true: reduced motion
 *   homeOf(id, guest)  [a, b], where the ring belongs in the body right now, or null. guest = true: the place that is
 *             kept free for a ring that comes back
 *   indexOf(id, [a, b])  the position in the row at which it would land
 *   onEvent(name, info)
 *     'pull'     a ring starts to come out                 'break'  the neck broke            'touch'  the tips have met
 *     'snap'     it is off now                             'swallow'  it went back in         'settled'  it is at rest again
 *     'wake'     run the frame loop                        'draw'   draw a frame right now, with step(0)
 *     'list'     other rings are floating now, see floating()
 *     info = { id, at: [a, b], speed }. The place for haptic feedback, a push for the wall and the ripple of the ring
 *
 *   press(id, at) · move(at, event) · end(at, event) · cancel()     `at` in the coordinates of the silhouette
 *       move() says what the pointer does: 'wait' (nothing yet) | 'along' (yours: move the body) | 'pull'
 *       end() says what it was: 'click' | 'back' | 'float'
 *   step(dt)       true while something moves
 *   dress(body)    silhouette().body in, { body, extra } out: body for toPath(), extra = more closed outlines for pathOf()
 *   ring(id)       { x, y, out: 0..1, vx, vy } when the body has to draw this ring somewhere else than at home; null.
 *                  A ring that is drawn smaller in the body (layout().scale) grows with it: lerp(scale, 1, out)
 *   guest()        { id, at: [a, b], near: 0..1, held } the floating ring that is about to come in; make room for it
 *   floating(id)   true when the ring is off and not to be drawn in the body
 */
export function createTear({ edge, side = 'right', calm = () => false, homeOf, indexOf = () => 0, onEvent = () => {} }) {
  let { out, fx } = SIDES[side];
  let bare = null; // the body without any liquid: distances that decide something are measured from this
  let press = null; // { id, at, home, speed, state }
  let list = [];
  const gone = new Set(); // snapped off here, not yet in the list
  let told = '';
  const drops = new Map();
  const enabled = Boolean(edge?.floatStart && edge.onFloating);
  const stop = enabled ? edge.onFloating(heard) : null;

  const along = () => [-out[1], out[0]];
  const split = (p) => [p[0] * out[0] + p[1] * out[1], p[0] * along()[0] + p[1] * along()[1]];
  const unite = ([o, a]) => [o * out[0] + a * along()[0], o * out[1] + a * along()[1]];
  const gapAt = (x, y) => (bare ? nearest(bare, x, y).d - BLOB_R : -99);
  const say = (name, d, more) => onEvent(name, { id: d.id, at: [d.p.x, d.p.y], speed: Math.hypot(d.p.vx, d.p.vy), ...more });

  /** The straight part of the wall, in `along` coordinates, and how far out it is. */
  function wall() {
    let best = null;
    for (const s of bare ?? []) {
      if (s.arc || s.nx * out[0] + s.ny * out[1] < 0.99 || (best && s.len < best.len)) continue;
      const [[o, a], [, b]] = [split([s.x0, s.y0]), split([s.x1, s.y1])];
      best = { len: s.len, o, lo: a, hi: b };
    }
    return best;
  }
  /** A held ring stays in front of the wall. */
  function front(p, home) {
    const w = wall();
    const [o, a] = split(p);
    if (!w) return p;
    const h = split(home)[1];
    return unite([o, keep(a, o - w.o, Math.min(w.lo, h + 8), Math.max(w.hi, h - 8))]);
  }

  function drop(id, x, y) {
    let d = drops.get(id);
    if (!d) {
      d = {
        id, p: new Follow(x, y), phase: 'pull', own: true, link: 'joined', loose: false, engaged: true, home: [x, y],
        fill: new Spring(1, { rest: 0.002 }), k: new Spring(0, { rest: 0.002 }), lean: new Spring(0, { rest: 0.004 }),
        pinch: null, tail: null,
      };
      d.p.jump(x, y);
      drops.set(id, d);
    }
    return d;
  }

  const floating = (id) => (gone.has(id) || list.some((e) => e.id === id)) && drops.get(id)?.phase !== 'swallow';
  /** Which rings are off has changed. */
  function announce() {
    const ids = [...new Set([...list.map((e) => e.id), ...gone])].filter(floating);
    if (ids.join('\n') === told) return;
    told = ids.join('\n');
    onEvent('list', { ids });
  }

  /** What the main process says about the floating rings. now = true: it moved the ring in this very frame (preview). */
  function heard(next, now = false) {
    let taken = now;
    list = Array.isArray(next) ? next : [];
    for (const e of list) {
      gone.delete(e.id);
      const at = [e.u, e.v];
      let d = drops.get(e.id);
      if (e.phase === 'dock') {
        if (d?.phase === 'swallow') continue;
        if (calm()) { land(e.id, at); continue; }
        d ??= Object.assign(drop(e.id, ...at), { link: 'reach', own: false });
        swallow(d, at, e);
        taken = true;
        continue;
      }
      if (!d && courting(e) && (e.near > 0 || e.attached)) {
        d = Object.assign(drop(e.id, ...at), { link: 'reach', own: false, phase: 'free' });
      }
      if (d?.phase !== 'free') continue;
      // The window has painted the ring: from here on it is the one that is seen.
      if (e.live) {
        if (d.own) taken = true;
        d.own = false;
        if (d.loose && d.link === 'joined') d.cut = true; // its half of the neck is on that ring now
      }
      if (!d.own || press?.id !== e.id) d.p.jump(...at);
      d.engaged = courting(e) && e.near > 0;
      d.attached = Boolean(e.attached);
    }
    for (const d of drops.values()) {
      if (d.phase !== 'free' || press?.id === d.id || list.some((e) => e.id === d.id)) continue;
      d.own = d.engaged = d.attached = false; // put back by other means
    }
    announce();
    onEvent('wake', {});
    // Who draws the ring has just changed: in the same frame, or it is missing or doubled for one.
    if (taken) onEvent('draw', {});
  }

  /** Into the body: the liquid pulls it to its place. */
  function swallow(d, at, e) {
    if (!d.own) d.p.jump(...at);
    d.own = true;
    d.phase = 'swallow';
    d.sunk = false;
    d.loose = false;
    d.engaged = true;
    d.attached = true;
    if (Number.isFinite(e?.vx)) { d.p.vx = e.vx * fx; d.p.vy = e.vy; }
    d.index = indexOf(d.id, at);
    d.home = homeOf(d.id, true) ?? unite([split(at)[0] - 60, split(at)[1]]);
    const far = Math.hypot(at[0] - d.home[0], at[1] - d.home[1]);
    d.p.turn(...d.home, clamp(0.3 + far / 1400, 0.3, 0.46), 0.72);
    dock(d.id, d.index);
  }
  /** Not from inside a message: in the preview the answer to it comes at once. */
  const dock = (id, index) => queueMicrotask(() => { edge.floatDock(id, index); announce(); });
  function land(id, at) {
    drops.delete(id);
    dock(id, indexOf(id, at));
    onEvent('settled', { id, at, speed: 0 });
  }

  /* ---- pointer ---- */

  const api = {
    enabled,
    setSide(next) {
      if (next === side) return;
      side = next;
      ({ out, fx } = SIDES[side]);
      bare = null;
      drops.clear();
      press = null;
    },
    press(id, at) {
      const home = homeOf(id, false);
      if (!enabled || !home || drops.get(id)?.phase === 'swallow') return false;
      press = { id, from: at, now: at, home, state: 'wait', speed: new Speed() };
      return true;
    },
    move(at, event) {
      if (!press) return 'none';
      press.now = at;
      press.speed.add(...at, event.timeStamp ?? performance.now());
      const go = [at[0] - press.from[0], at[1] - press.from[1]];
      const [o, a] = split(go);
      if (press.state === 'wait') {
        if (Math.hypot(o, a) < FEEL.start) return 'wait';
        if (o < Math.abs(a) * 0.9) {
          if (Math.abs(a) < FEEL.start * 0.7) return 'wait';
          press = null;
          return 'along';
        }
        press.state = 'pull';
        const d = drop(press.id, ...press.home);
        Object.assign(d, { phase: 'pull', own: true, link: 'joined', loose: false, engaged: true, home: press.home });
        d.p.turn(d.p.x, d.p.y, 0.16, 0.9);
        d.fill.jump(1);
        say('pull', d);
      }
      if (press.state === 'free') edge.floatMove({ screenX: event.screenX, screenY: event.screenY }); // whatever is drawn here
      const d = drops.get(press.id);
      if (!d) return press.state === 'free' ? 'pull' : 'none';
      press.home = homeOf(press.id, false) ?? press.home;
      if (press.state === 'pull') {
        const free = [press.home[0] + go[0], press.home[1] + go[1]];
        const speed = split(press.speed.at())[0];
        const p = unite(held([o, a]));
        const to = calm() ? free : front([press.home[0] + p[0], press.home[1] + p[1]], press.home);
        if (gapAt(...to) > (calm() ? FEEL.touch : breakGap(speed))) {
          press.state = 'free';
          snap(d, free, event);
        } else {
          if (calm()) d.p.jump(...to); else d.p.move(...to);
        }
      } else {
        const free = [at[0] + press.grip[0], at[1] + press.grip[1]];
        if (d.own) d.p.move(...free);
      }
      return 'pull';
    },
    end(at, event) {
      if (!press) return 'none';
      const p = press;
      if (p.state === 'free' && at) {
        p.speed.add(...at, event.timeStamp ?? performance.now());
        const v = p.speed.at(event.timeStamp ?? performance.now());
        press = null;
        edge.floatEnd({ screenX: event.screenX, screenY: event.screenY, vx: v[0] * fx, vy: v[1] });
        return 'float';
      }
      press = null;
      if (p.state === 'wait') return 'click';
      back(drops.get(p.id));
      return 'back';
    },
    cancel() {
      if (press?.state === 'free') edge.floatEnd({ screenX: null, screenY: null, vx: 0, vy: 0 });
      else if (press?.state === 'pull') back(drops.get(press.id));
      press = null;
    },
  };

  function snap(d, free, event) {
    d.phase = 'free';
    d.loose = true;
    d.cut = false;
    d.attached = false;
    const v = press.speed.at();
    // From here on the ring sits under the pointer the way it did when it was grabbed.
    press.grip = [press.home[0] - press.from[0], press.home[1] - press.from[1]];
    if (calm()) { d.link = 'none'; d.p.jump(...free); } else d.p.turn(...free, 0.3, 0.62, ...v);
    const [x, y] = [d.p.x - press.now[0], d.p.y - press.now[1]];
    gone.add(d.id);
    edge.floatStart(d.id, {
      screenX: event.screenX, screenY: event.screenY,
      dx: x * fx, dy: y, gripX: press.grip[0] * fx, gripY: press.grip[1], vx: d.p.vx * fx, vy: d.p.vy,
    });
    say('snap', d);
    announce();
  }
  /** Let go too early: the liquid pulls it back in. */
  function back(d) {
    if (!d) return;
    if (calm()) { drops.delete(d.id); onEvent('settled', { id: d.id, at: d.home, speed: 0 }); return; }
    d.phase = 'return';
    d.sunk = false;
    d.p.turn(...(homeOf(d.id, false) ?? d.home), 0.36, 0.66);
  }

  /* ---- frame ---- */

  api.step = (dt) => {
    let moving = false;
    for (const d of drops.values()) {
      if (d.phase === 'return' || d.phase === 'swallow') {
        const home = homeOf(d.id, d.phase === 'swallow') ?? d.home;
        d.p.move(...home);
        d.home = home;
      }
      if (d.p.step(dt)) moving = true;
      const side2 = split([d.p.x - d.home[0], d.p.y - d.home[1]])[1];
      const run = split([d.p.vx, d.p.vy])[1];
      d.lean.to(calm() ? 0 : d.phase === 'pull' ? clamp(-side2 / 42, -1, 1) : clamp(-run / 900, -1, 1), 0.22, 1);
      for (const s of [d.fill, d.k, d.lean]) if (s.step(dt)) moving = true;
      if (d.link !== 'none' && d.phase !== 'pull') moving ||= !(d.link === 'reach' && d.k.done);
      if ((d.phase === 'return' || d.phase === 'swallow') && d.p.done) {
        if (!d.sunk) { d.sunk = true; say('swallow', d); }
        drops.delete(d.id);
        say('settled', d);
        moving = true;
      }
    }
    return moving;
  };

  api.dress = (body) => {
    const extra = [];
    bare = chainOf(body);
    let chain = bare; // with what has been added so far
    for (const d of drops.values()) {
      const disc = { x: d.p.x, y: d.p.y, r: d.own ? BLOB_R : BLOB_R - 1 };
      const c = chain;
      const base = nearest(c, disc.x, disc.y);
      if (!base) continue;
      const gap = base.d - BLOB_R;
      if (calm()) { if (d.own && gap > -2 * BLOB_R) extra.push(plain(disc, disc.r)); continue; }
      if (d.phase === 'swallow' || d.phase === 'return') {
        // Under the surface: the body feels it.
        if (!d.sunk && gap < -BLOB_R - 8) { d.sunk = true; say('swallow', d); }
      }
      if (d.loose && gap > FEEL.touch * 1.5) d.loose = false;

      if (d.link === 'joined') {
        d.fill.to(d.loose ? 0 : 1, d.loose ? 0.09 : 0.3, d.loose ? 1 : 0.8);
        const j = d.loose && (d.cut || d.fill.x < 0.04) ? null : join(c, disc, { fill: d.fill.x, lean: d.lean.x });
        if (j) {
          if (j.arcs) { body = j.arcs; chain = chainOf(body); }
          d.seen = { chain: c, disc, lean: d.lean.x };
          continue;
        }
        // The break: both halves of the neck as it was last, pinched.
        const last = d.seen && join(d.seen.chain, d.seen.disc, { fill: 0, lean: d.seen.lean })?.pinch;
        d.link = 'tips';
        d.pinch = last ?? null;
        d.tail = last && { ...last, x: last.x - d.seen.disc.x, y: last.y - d.seen.disc.y };
        d.k.jump(1);
        d.k.v = -9; // it was under tension
        d.k.to(0, 0.27, 1);
        say('break', d, { at: last ? [last.x, last.y] : [disc.x, disc.y] });
      }
      let pinch = d.pinch;
      let tail = d.tail && { ...d.tail, x: d.tail.x + disc.x, y: d.tail.y + disc.y };
      if (d.link === 'tips' && d.k.x < 0.01) { d.link = 'reach'; d.k.jump(0); }
      if (d.link === 'reach') {
        const facing = base.d > 0 ? smooth(0.2, 0.75, base.nx * out[0] + base.ny * out[1]) : 1;
        const want = d.engaged && !d.loose ? nearness(gap) ** 1.25 * facing : 0;
        d.k.to(want, 0.13, 1);
        if (d.engaged && !d.loose && facing > 0.5 && gap <= (d.attached ? PINCH - 3 : FEEL.touch + 0.5) && (d.k.x > 0.8 || gap < FEEL.touch * 0.6)) {
          d.link = 'joined';
          d.fill.jump(gap < 4 ? 0.8 : 0.02);
          d.fill.to(1, 0.3, 0.8);
          say('touch', d);
          const j = join(c, disc, { fill: d.fill.x, lean: d.lean.x });
          if (j?.arcs) { body = j.arcs; chain = chainOf(body); }
          d.seen = { chain: c, disc, lean: d.lean.x };
          continue;
        }
        if (d.k.x < 0.004 && d.k.target === 0 && !d.engaged && !d.own && press?.id !== d.id) { drops.delete(d.id); continue; }
        pinch = tail = gap > 1 ? meeting(c, disc) : null;
      }
      const reach = pinch && tip(c, pinch, d.k.x);
      if (reach) { body = reach; chain = chainOf(body); }
      // The tip on the ring's side: once its window is there it draws that itself (tipOf), or the two would drift apart.
      const own = d.own && tail && tip(chainOf(circle(disc.x, disc.y, disc.r, Math.atan2(tail.y - disc.y, tail.x - disc.x))), tail, d.k.x, true);
      if (own) extra.push(own);
      else if (d.own) extra.push(plain(disc, disc.r));
    }
    return { body, extra };
  };

  api.ring = (id) => {
    const d = drops.get(id);
    if (!d || !d.own) return null;
    return { x: d.p.x, y: d.p.y, vx: d.p.vx, vy: d.p.vy, out: smooth(0, 46, Math.hypot(d.p.x - d.home[0], d.p.y - d.home[1])), phase: d.phase };
  };
  api.guest = () => {
    for (const d of drops.values()) if (d.phase === 'swallow') return { id: d.id, at: [d.p.x, d.p.y], near: 1, held: true, index: d.index };
    let best = null;
    for (const e of list) {
      if (!courting(e) || !(e.near > 0) || drops.get(e.id)?.loose || (best && best.near >= e.near)) continue;
      best = { id: e.id, at: [e.u, e.v], near: e.near, held: Boolean(e.attached), index: null };
    }
    return best;
  };
  api.floating = floating;
  api.pulling = () => press !== null && press.state !== 'wait';
  api.busy = () => drops.size > 0;
  api.inspect = () => ({ press: press && { ...press }, drops: [...drops.values()].map((d) => ({ id: d.id, x: d.p.x, y: d.p.y, phase: d.phase, link: d.link, own: d.own, fill: d.fill.x, k: d.k.x })), list });
  api.destroy = () => { stop?.(); drops.clear(); press = null; };
  return api;
}

/* ------------------------------------------------------------------ the rings that are off */

/** A window with room for the disc in its middle and the card on any side of it: it never changes its size. */
export const FLOAT_WINDOW = { width: 560, height: 200 };

/** settings.providers with `id` moved to where it was dropped: before shown[index], the other rings of the body in their order. */
export function reorder(providers, id, index, shown) {
  const own = providers.find((p) => p.id === id);
  const rest = shown.filter((x) => x !== id && providers.some((p) => p.id === x));
  if (!own || !Number.isInteger(index) || !rest.length) return providers;
  const others = providers.filter((p) => p !== own);
  const i = clamp(index, 0, rest.length);
  const at = i < rest.length ? others.findIndex((p) => p.id === rest[i]) : others.findIndex((p) => p.id === rest.at(-1)) + 1;
  const next = [...others.slice(0, at), own, ...others.slice(at)];
  // Where it already was between these neighbours, nothing changes.
  const order = (list) => list.filter((p) => p.id === id || rest.includes(p.id)).map((p) => p.id).join('\n');
  return order(next) === order(providers) ? providers : next;
}

/** The outline of a disc round (0, 0) with a liquid tip, from list()[i].tip = { a, gap, k }: direction, room to the body, length. */
export function tipOf({ a, gap, k }) {
  const [dx, dy] = [Math.cos(a), Math.sin(a)];
  const far = BLOB_R + gap;
  const [x, y] = [dx * far, dy * far];
  // The body, seen from here: a straight wall.
  const wall = [{ cx: x - dy * 400, cy: y + dx * 400, r: 0, a0: 0, a1: 0 }, { cx: x + dy * 400, cy: y - dx * 400, r: 0, a0: 0, a1: 0 }];
  const pinch = gap > 1 ? meeting(chainOf(wall), { x: 0, y: 0, r: BLOB_R }) : null;
  return (pinch && tip(chainOf(circle(0, 0, BLOB_R, a)), pinch, k, true)) || circleArcs;
}

const FRICTION = 2.6; // 1/s
const DRAG = 420; // px/s2: lets a glide end instead of creeping
const SOFT = 30; // a ring that would stop this close to the edge goes all the way

const circleArcs = plain({ x: 0, y: 0 });

/** The nearest point of the body for a ring at (x, y): { gap, nx, ny } with the direction away from the body. */
export function gapTo(dock, x, y) {
  const px = clamp(x, dock.x, dock.x + dock.width);
  const py = clamp(y, dock.y, dock.y + dock.height);
  const d = Math.hypot(x - px, y - py);
  if (d > 1e-6) return { gap: d - BLOB_R, nx: (x - px) / d, ny: (y - py) / d };
  const [ox, oy] = DOCKS[dock.side];
  const depth = ox ? (ox < 0 ? x - dock.x : dock.x + dock.width - x) : dock.y + dock.height - y;
  return { gap: -depth - BLOB_R, nx: ox, ny: oy };
}
const DOCKS = { right: [-1, 0], left: [1, 0], top: [0, 1] };

/** The display a point is on, or the nearest one. */
export function displayAt(displays, x, y) {
  let best = null;
  let least = Infinity;
  for (const d of displays) {
    const b = d.bounds;
    const far = Math.hypot(x - clamp(x, b.x, b.x + b.width), y - clamp(y, b.y, b.y + b.height));
    if (far < least) { least = far; best = d; }
  }
  return best;
}
/** Where the middle of a resting ring may be on a display. */
export function room(display) {
  const a = display.workArea;
  const m = BLOB_R + FEEL.margin;
  const span = (from, size) => (size > 2 * m ? [from + m, from + size - m] : [from + size / 2, from + size / 2]);
  const [x0, x1] = span(a.x, a.width);
  const [y0, y1] = span(a.y, a.height);
  return { x0, x1, y0, y1 };
}

/**
 * The body as a rectangle on the screen, for whoever cannot see it: the rail, or the tray under the notch, as it is
 * when it is open. bounds = the overlay's window.
 */
export function bodyRect({ side, bounds, anchorY = null, count = 1, lines = 1, notch = null }) {
  if (side === 'top') {
    const p = trayLayout({ W: bounds.width, H: bounds.height, notch: readNotch(notch, bounds.width), count: Math.max(1, count) });
    return { side, x: bounds.x + p.cx - p.half, y: bounds.y, width: 2 * p.half, height: p.trayBottom };
  }
  const { top, bottom } = layout({ H: bounds.height, anchorY, count: Math.max(1, count), lines });
  return { side, x: side === 'left' ? bounds.x : bounds.x + bounds.width - 72, y: bounds.y + top, width: 72, height: bottom - top };
}

/**
 * createFloats({ displays, dock, calm, onChange, onDock, onRest })
 *   displays()   [{ id, bounds, workArea }]
 *   dock()       the body as a rectangle on the screen, { x, y, width, height, side }, or null while there is none
 *   onChange()   something about list() is different (also called while rings move)
 *   onRest(id)   a ring has come to rest somewhere new: the moment to save it
 *   onLost(id)   nobody took a ring that was let go at the body
 *
 *   put(id, { x, y, displayId })         there from the start, or from a menu. Moved into view if need be
 *   start(id, { screenX, screenY, dx, dy, gripX, gripY, vx, vy })   it has just come off, the pointer still holds it
 *       d = from the pointer to the ring, grip = where the ring is to end up under the pointer
 *   grab(id, point) · move(id, point) · end(id, { vx, vy })         point = { x, y } on the screen
 *   launch(id, { x, y }) · recall(id)     out and in without a pointer
 *   avoid(rect | null)   a question is on the screen there: no ring may cover it. Rings (with their open card, boxOf(id)) go to
 *                the nearest free place and come back afterwards; what is saved stays. With reduced motion they fade over,
 *                and where no place is free they fade away. In the meantime nothing docks. recheck() after a card has opened
 *   space(id)    room for a card beside the disc: { left, right, below, shut }
 *   settle()     displays have changed · remove(id) · step(dt) -> true while something moves · list()
 */
export function createFloats({ displays, dock: dockOf = () => null, boxOf = () => null, calm = () => false, onChange = () => {}, onRest = () => {}, onLost = () => {} }) {
  const rings = new Map();
  let panel = null; // { x0, y0, x1, y1 } with its margin: what has to stay visible
  const dock = () => (panel ? null : dockOf()); // a question is no place to dock at
  const make = (id, x, y) => {
    const r = { id, p: new Follow(x, y), phase: 'rest', near: 0, attached: false, grip: [0, 0], pointer: null, displayId: null, wanted: null, age: 0, bound: false, path: null, aside: false, gone: false, hop: false, o: new Spring(1, { response: 0.16, rest: 0.004 }), k: new Spring(0, { rest: 0.003 }), a: 0, gap: PINCH };
    r.p.jump(x, y);
    rings.set(id, r);
    return r;
  };
  const inside = (p, area) => [clamp(p[0], area.x0, area.x1), clamp(p[1], area.y0, area.y1)];

  /** Where the pointer wants a ring, given what the body has to say about it. */
  function aim(r) {
    const free = [r.pointer.x + r.grip[0], r.pointer.y + r.grip[1]];
    const body = dock();
    if (!body || calm()) { r.near = body ? nearness(gapTo(body, ...free).gap) : 0; r.attached = r.near === 1; return free; }
    const { gap, nx, ny } = gapTo(body, ...free);
    r.near = nearness(gap);
    const was = r.attached;
    if (!r.attached && gap <= FEEL.touch) r.attached = true;
    let to;
    if (r.attached) {
      r.near = 1;
      const [ox, oy] = DOCKS[body.side];
      const half = (ox ? body.width : body.height) / 2;
      // From the middle of the body outwards, like a ring that is just being pulled out of it.
      const o = (free[0] - body.x) * ox + (free[1] - body.y) * oy + (ox < 0 ? body.width : 0) - half;
      const [ho] = held([o, 0]);
      const e = o - ho;
      to = [free[0] - ox * e, free[1] - oy * e];
      const lo = ox ? body.y : body.x;
      const size = ox ? body.height : body.width;
      const i = ox ? 1 : 0;
      to[i] = keep(to[i], ho - half, lo + 24, lo + size - 24);
      if (gapTo(body, ...to).gap > FEEL.out) r.attached = false;
    }
    if (!r.attached) {
      r.near = nearness(gap);
      const k = FEEL.magnet * r.near ** 2;
      to = [free[0] - nx * k, free[1] - ny * k];
    }
    if (was !== r.attached) r.p.turn(...to, r.attached ? 0.34 : 0.3, r.attached ? 0.66 : 0.6);
    return to;
  }

  /** The liquid tip on the ring's side. Same rule as in createTear: it grows with nearness and draws back after the break. */
  function drip(r, dt) {
    const body = dock();
    if (!body || calm()) { r.bound = false; r.k.jump(0); return false; }
    const { gap, nx, ny } = gapTo(body, r.p.x, r.p.y);
    if (r.bound) {
      r.age += dt;
      if (gap < PINCH - 3 && r.age < 0.075) return true;
      r.bound = false;
      r.gap = clamp(gap, 6, PINCH);
      r.k.jump(1);
      r.k.v = -9;
      r.k.to(0, 0.27, 1);
    }
    if (gap > 0) r.a = Math.atan2(-ny, -nx);
    if (!r.fresh) {
      const [ox, oy] = DOCKS[body.side];
      const want = (r.phase === 'held' || r.phase === 'fly') && !r.attached && gap > 1 ? nearness(gap) ** 1.25 * smooth(0.2, 0.75, nx * ox + ny * oy) : 0;
      if (want > 0) r.gap = gap;
      r.k.to(want, 0.13, 1);
    }
    return r.k.step(dt);
  }

  function toDock(r) {
    r.phase = 'dock';
    r.age = 0;
    r.near = 1;
  }

  /** Another ring rests here already: a gentle push apart. */
  function crowd(r) {
    let [ax, ay] = [0, 0];
    for (const o of rings.values()) {
      if (o === r || o.phase !== 'rest') continue;
      const [dx, dy] = [r.p.x - o.p.x, r.p.y - o.p.y];
      const d = Math.hypot(dx, dy);
      const over = 2 * BLOB_R + 6 - d;
      if (over <= 0) continue;
      const [nx, ny] = d > 0.5 ? [dx / d, dy / d] : [0, 1];
      ax += nx * over * 60;
      ay += ny * over * 60;
    }
    return [ax, ay];
  }

  /** On its own to a place, or home. */
  function fly(r, dt) {
    const body = dock();
    const { gap } = body ? gapTo(body, r.p.x, r.p.y) : { gap: 999 };
    r.near = Math.max(0.001, nearness(gap));
    const busy = r.p.step(dt);
    if (r.then === 'dock') { if (gap < FEEL.touch + 14 || !busy) toDock(r); return true; }
    if (!busy) rest(r, displayAt(displays(), r.p.x, r.p.y));
    return busy;
  }

  /* ---- out of the way ---- */

  const DISC = { x0: -BLOB_R, y0: -BLOB_R, x1: BLOB_R, y1: BLOB_R };
  const extent = (r) => boxOf(r.id) ?? DISC;
  const covers = (r, x, y) => {
    const b = extent(r);
    return panel !== null && x + b.x0 < panel.x1 && x + b.x1 > panel.x0 && y + b.y0 < panel.y1 && y + b.y1 > panel.y0;
  };
  const goalOf = (r) => r.path ?? (r.phase === 'fly' && r.then === 'rest' ? { x: r.to[0], y: r.to[1] } : { x: r.p.x, y: r.p.y });

  /** The free place nearest to `from`. It lies at the height or side of `from`, or at an edge of something in the way. */
  function freeSpot(r, from) {
    const display = displayAt(displays(), from.x, from.y);
    if (!display) return null;
    const b = extent(r);
    const a = display.workArea;
    const area = room(display);
    // An open card stays on the screen, too, if that is possible.
    let [x0, x1, y0, y1] = [Math.max(area.x0, a.x - b.x0), Math.min(area.x1, a.x + a.width - b.x1), Math.max(area.y0, a.y - b.y0), Math.min(area.y1, a.y + a.height - b.y1)];
    if (x0 > x1) [x0, x1] = [area.x0, area.x1];
    if (y0 > y1) [y0, y1] = [area.y0, area.y1];
    const walls = [{ x0: panel.x0 - b.x1, x1: panel.x1 - b.x0, y0: panel.y0 - b.y1, y1: panel.y1 - b.y0 }];
    for (const o of rings.values()) {
      if (o === r || o.gone || o.phase === 'held' || o.phase === 'dock') continue;
      const at = goalOf(o);
      const e = extent(o);
      walls.push({ x0: at.x + e.x0 - 6 - b.x1, x1: at.x + e.x1 + 6 - b.x0, y0: at.y + e.y0 - 6 - b.y1, y1: at.y + e.y1 + 6 - b.y0 });
    }
    const [lx, hx, ly, hy] = [Math.ceil(x0), Math.floor(x1), Math.ceil(y0), Math.floor(y1)];
    const stops = (v, lo, hi, low, high) => [clamp(Math.round(v), lo, hi), ...walls.flatMap((w) => [Math.floor(w[low]), Math.ceil(w[high])])].filter((n) => n >= lo && n <= hi);
    let best = null;
    let least = Infinity;
    for (const x of stops(from.x, lx, hx, 'x0', 'x1')) {
      for (const y of stops(from.y, ly, hy, 'y0', 'y1')) {
        const far = Math.hypot(x - from.x, y - from.y);
        if (far < least && !walls.some((w) => x > w.x0 && x < w.x1 && y > w.y0 && y < w.y1)) { least = far; best = { x, y }; }
      }
    }
    return best;
  }

  /** On its own to a place. own = false: only for now, the place it belongs to stays the same. */
  function go(r, to, own, jump = false) {
    const hidden = r.gone;
    Object.assign(r, { path: { x: to.x, y: to.y, own }, phase: 'glide', near: 0, attached: false, gone: false, hop: false });
    if (jump || hidden) { r.p.jump(to.x, to.y); r.o.to(1); arrive(r); return; }
    if (calm()) { r.p.jump(r.p.x, r.p.y); r.hop = true; r.o.to(0); return; }
    r.o.to(1);
    r.p.turn(to.x, to.y, clamp(0.34 + Math.hypot(to.x - r.p.x, to.y - r.p.y) / 3000, 0.34, 0.5), 1);
  }
  function along(r, dt) {
    if (r.hop) {
      if (!r.o.done) return true; // step() fades it out
      r.hop = false;
      r.p.jump(r.path.x, r.path.y);
      r.o.to(1);
      arrive(r);
      return true;
    }
    if (r.p.step(dt)) return true;
    r.p.jump(r.path.x, r.path.y);
    arrive(r);
    return false;
  }
  function arrive(r) {
    const { own } = r.path;
    r.path = null;
    const display = displayAt(displays(), r.p.x, r.p.y);
    if (own) { rest(r, display); return; }
    Object.assign(r, { phase: 'rest', near: 0, displayId: display?.id ?? null });
  }

  /** If it covers the question, or is about to: away. Once it is somewhere free it stays there. */
  function clear(r, jump = false) {
    if (!panel || r.phase === 'held') return;
    if (r.phase === 'dock' || (r.phase === 'fly' && r.then === 'dock')) { // on its way in: then it is in
      rings.delete(r.id);
      onLost(r.id);
      return;
    }
    const at = goalOf(r);
    if (!covers(r, at.x, at.y)) {
      if (r.gone) { r.gone = false; r.o.to(1); }
      return;
    }
    const own = r.path ? r.path.own : r.phase !== 'rest';
    const spot = freeSpot(r, at);
    if (!own) r.aside = true;
    if (spot) { go(r, spot, own, jump); return; }
    // Nowhere to go: not to be seen and not to be clicked until the question is gone.
    r.p.jump(Math.round(r.p.x), Math.round(r.p.y));
    r.path = null;
    if (own) rest(r, displayAt(displays(), r.p.x, r.p.y)); else r.phase = 'rest';
    r.hop = false;
    r.aside = true;
    r.gone = true;
    if (jump) r.o.jump(0); else r.o.to(0);
  }
  function comeBack(r) {
    if (!r.aside || r.phase === 'held') return;
    r.aside = false;
    if (r.gone) { r.gone = false; r.o.to(1); }
    const to = homeOf(r);
    if (to && (r.path || r.p.x !== to.x || r.p.y !== to.y)) go(r, to, false);
  }

  function glide(r, dt) {
    if (r.path) return along(r, dt);
    const display = displayAt(displays(), r.p.x, r.p.y);
    if (!display) return false;
    const area = room(display);
    const body = dock();
    const near = body ? gapTo(body, r.p.x, r.p.y) : null;
    // Thrown at the body: it catches it.
    if (near && nearness(near.gap) > 0.3 && r.p.vx * near.nx + r.p.vy * near.ny < 60) { toDock(r); return true; }
    const [cx, cy] = crowd(r);
    let busy = false;
    const steps = Math.max(1, Math.ceil(dt / 0.004));
    for (let i = 0; i < steps; i += 1) {
      const h = dt / steps;
      busy = false;
      for (const [k, v, lo, hi, push] of [['x', 'vx', area.x0, area.x1, cx], ['y', 'vy', area.y0, area.y1, cy]]) {
        const speed = Math.abs(r.p[v]);
        const edge = r.p[k] < lo + SOFT && (r.p[k] < lo || (speed < 220 && r.p[k] - lo <= hi - r.p[k])) ? lo
          : r.p[k] > hi - SOFT && (r.p[k] > hi || speed < 220) ? hi : null;
        if (edge !== null && !push) {
          // Soft: a spring that is just damped enough not to bounce.
          const w = r.p[k] < lo || r.p[k] > hi ? 17 : 11;
          r.p[v] += (-w * w * (r.p[k] - edge) - 2 * w * r.p[v]) * h;
          if (Math.abs(r.p[k] - edge) < 0.2 && Math.abs(r.p[v]) < 6) { r.p[k] = edge; r.p[v] = 0; } else busy = true;
        } else {
          const slow = (FRICTION * speed + DRAG) * h;
          r.p[v] = speed <= slow ? 0 : r.p[v] - Math.sign(r.p[v]) * slow;
          r.p[v] += push * h;
          if (r.p[v] !== 0) busy = true;
        }
        r.p[k] += r.p[v] * h;
      }
    }
    if (covers(r, r.p.x, r.p.y)) { clear(r); return true; } // dropped or thrown onto the question: it slides off
    if (!busy) {
      const to = inside([Math.round(r.p.x), Math.round(r.p.y)], area).map(Math.round);
      r.p.jump(...to);
      rest(r, display);
      return false;
    }
    return true;
  }
  function rest(r, display) {
    r.phase = 'rest';
    r.near = 0;
    r.attached = false;
    r.displayId = display?.id ?? null;
    r.wanted = { x: r.p.x, y: r.p.y, displayId: r.displayId, from: display && { ...display.workArea } };
    onRest(r.id);
  }

  /** In view, on the display it was on or the nearest one. The wish is kept: when the display returns, so does the ring. */
  function homeOf(r) {
    if (!r.wanted) return null;
    const all = displays();
    const own = all.find((d) => String(d.id) === String(r.wanted.displayId));
    let { x, y } = r.wanted;
    const { from } = r.wanted;
    if (own && from) { x += own.workArea.x - from.x; y += own.workArea.y - from.y; }
    const display = own ?? displayAt(all, x, y);
    if (!display) return null;
    [x, y] = inside([x, y], room(display)).map(Math.round);
    return { x, y, displayId: display.id };
  }
  function place(r) {
    const to = homeOf(r);
    if (!to) return;
    r.displayId = to.displayId;
    Object.assign(r, { path: null, hop: false, aside: false });
    if (r.gone) { r.gone = false; r.o.to(1); }
    r.p.jump(to.x, to.y);
    clear(r, true);
  }

  return {
    has: (id) => rings.has(id),
    get: (id) => rings.get(id) ?? null,
    put(id, { x, y, displayId = null }) {
      const r = rings.get(id) ?? make(id, x, y);
      const own = displays().find((d) => String(d.id) === String(displayId));
      Object.assign(r, { phase: 'rest', near: 0, attached: false, wanted: { x, y, displayId, from: own && { ...own.workArea } } });
      place(r);
      onChange();
      return r;
    },
    start(id, s) {
      const r = rings.get(id) ?? make(id, 0, 0);
      r.p.jump(s.screenX + (s.dx ?? 0), s.screenY + (s.dy ?? 0));
      r.p.vx = s.vx ?? 0;
      r.p.vy = s.vy ?? 0;
      r.grip = [s.gripX ?? 0, s.gripY ?? 0];
      r.pointer = { x: s.screenX, y: s.screenY };
      r.phase = 'held';
      r.attached = false;
      r.bound = !calm(); // the neck still holds: until it is broken the body draws the ring
      r.age = 0;
      r.k.jump(0);
      r.fresh = true; // it has only just come off: it must get away before the body reaches out again
      r.near = 0;
      const free = [r.pointer.x + r.grip[0], r.pointer.y + r.grip[1]];
      if (calm()) r.p.jump(...free); else r.p.turn(...free, 0.3, 0.62);
      onChange();
      return r;
    },
    grab(id, point) {
      const r = rings.get(id);
      if (!r || r.phase === 'dock') return false;
      Object.assign(r, { phase: 'held', pointer: { ...point }, grip: [r.p.x - point.x, r.p.y - point.y], fresh: false, path: null, aside: false, hop: false, gone: false });
      r.o.to(1);
      r.p.jump(r.p.x, r.p.y);
      onChange();
      return true;
    },
    move(id, point) {
      const r = rings.get(id);
      if (r?.phase !== 'held' || !Number.isFinite(point?.x) || !Number.isFinite(point?.y)) return;
      r.pointer = { x: point.x, y: point.y };
      let to;
      if (r.fresh) {
        const body = dock();
        to = [point.x + r.grip[0], point.y + r.grip[1]];
        if (!body || gapTo(body, ...to).gap > FEEL.near) r.fresh = false;
        else if (gapTo(body, ...to).gap <= FEEL.touch) r.fresh = false; // turned round at once
      }
      if (!r.fresh) to = aim(r);
      r.p.move(...to);
      onChange();
    },
    end(id, v = {}) {
      const r = rings.get(id);
      if (r?.phase !== 'held') return;
      r.pointer = null;
      const speed = Math.hypot(v.vx || 0, v.vy || 0);
      const body = dock();
      const away = body && speed > 500 && (() => { const g = gapTo(body, r.p.x, r.p.y); return (v.vx || 0) * g.nx + (v.vy || 0) * g.ny > 400; })();
      if (r.attached || (r.near > 0.25 && !r.fresh && !away)) toDock(r);
      else {
        r.phase = 'glide';
        r.near = 0;
        const still = r.p.done;
        // Let go while it was still springing after the pointer: it keeps the speed it really has.
        const [vx, vy] = calm() ? [0, 0] : still || speed > 500 ? [v.vx || 0, v.vy || 0] : [r.p.vx, r.p.vy];
        const [x, y] = [r.p.x, r.p.y];
        r.p.jump(x, y);
        r.p.vx = vx;
        r.p.vy = vy;
      }
      onChange();
    },
    /** Without a pointer: out of the body to a free place in front of it, or back in. `along` = its place on the wall. */
    launch(id, { x, y }) {
      const body = dock();
      const from = body ? gapTo(body, x, y) : { nx: -1, ny: 0 };
      const r = make(id, x, y);
      const display = displayAt(displays(), x, y);
      if (!display) return;
      const to = inside([x + from.nx * 210, y + from.ny * 210], room(display)).map(Math.round);
      Object.assign(r, { phase: 'fly', then: 'rest', near: 1, to });
      if (calm()) { r.p.jump(...to); rest(r, display); } else r.p.turn(...to, 0.6, 0.8);
      clear(r);
      onChange();
    },
    recall(id) {
      const r = rings.get(id);
      if (!r || r.phase === 'dock') return;
      const body = dock();
      r.pointer = null;
      Object.assign(r, { path: null, aside: false, hop: false, gone: false });
      r.o.to(1);
      if (!body || calm()) toDock(r);
      else {
        const [ox, oy] = DOCKS[body.side];
        const to = ox ? [ox < 0 ? body.x : body.x + body.width, clamp(r.p.y, body.y + 40, body.y + body.height - 40)]
          : [clamp(r.p.x, body.x + 40, body.x + body.width - 40), body.y + body.height];
        Object.assign(r, { phase: 'fly', then: 'dock', near: 0.001, attached: false });
        r.p.turn(...to, clamp(0.4 + Math.hypot(r.p.x - to[0], r.p.y - to[1]) / 2500, 0.4, 0.8), 1);
      }
      onChange();
    },
    remove(id) {
      if (rings.delete(id)) onChange();
    },
    settle() {
      for (const r of [...rings.values()]) if ((r.phase === 'rest' || r.path?.own === false) && r.wanted) { r.phase = 'rest'; place(r); }
      onChange();
    },
    avoid(rect) {
      const m = FEEL.clear;
      const next = rect ? { x0: rect.x - m, y0: rect.y - m, x1: rect.x + rect.width + m, y1: rect.y + rect.height + m } : null;
      if (JSON.stringify(next) === JSON.stringify(panel)) return;
      panel = next;
      for (const r of [...rings.values()]) if (panel) clear(r); else comeBack(r);
      onChange();
    },
    recheck() {
      if (!panel) return;
      for (const r of [...rings.values()]) clear(r);
      onChange();
    },
    space(id) {
      const r = rings.get(id);
      const { x, y } = r ? goalOf(r) : { x: 0, y: 0 };
      const a = displayAt(displays(), x, y)?.workArea ?? { x: 0, y: 0, width: 1e4, height: 1e4 };
      const s = { left: x - BLOB_R - a.x, right: a.x + a.width - x - BLOB_R, below: a.y + a.height - y - BLOB_R, shut: false };
      const tall = FLOAT_WINDOW.height / 2; // as far as a card ever reaches up or down
      if (panel && y - tall < panel.y1 && y + tall > panel.y0) {
        if (x - BLOB_R >= panel.x1) s.left = Math.min(s.left, x - BLOB_R - panel.x1);
        else if (x + BLOB_R <= panel.x0) s.right = Math.min(s.right, panel.x0 - x - BLOB_R);
        else s.left = s.right = 0;
        s.shut = Math.max(s.left, s.right) < FEEL.card;
      }
      return s;
    },
    /** Something moves or fades: step() is needed. */
    busy: () => [...rings.values()].some((r) => r.phase !== 'rest' || !r.o.done),
    step(dt) {
      let moving = false;
      for (const r of [...rings.values()]) {
        if (r.phase === 'glide') { if (glide(r, dt)) moving = true; } else if (r.phase === 'fly') { if (fly(r, dt)) moving = true; } else if (r.phase === 'held') { if (r.p.step(dt)) moving = true; } else if (r.phase === 'dock') {
          // Whoever draws the body takes it from here. If nobody does, it must not hang in the air.
          r.age += dt;
          moving = true;
          if (r.age > 0.7) { rings.delete(r.id); onLost(r.id); }
        }
        if (r.o.step(dt)) moving = true;
        if ((r.phase !== 'rest' || r.k.x > 0 || r.bound) && r.phase !== 'dock' && drip(r, dt)) moving = true;
      }
      onChange();
      return moving;
    },
    list: () => [...rings.values()].map((r) => ({
      id: r.id, x: r.p.x, y: r.p.y, vx: r.p.vx, vy: r.p.vy, near: r.phase === 'rest' || r.phase === 'glide' ? 0 : r.near,
      phase: r.phase, attached: r.attached, displayId: r.displayId, opacity: Math.round(clamp(r.o.x, 0, 1) * 1000) / 1000,
      bound: r.bound, tip: r.k.x > 0.004 && r.phase !== 'dock' ? { a: r.a, gap: r.gap, k: r.k.x } : null,
    })),
    /** What belongs in the settings. A ring on a display that is away right now keeps the place it had there. */
    saved: () => [...rings.values()].filter((r) => r.wanted).map(({ id, wanted }) => ({ id, x: Math.round(wanted.x), y: Math.round(wanted.y), displayId: wanted.displayId })),
  };
}
