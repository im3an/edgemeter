// The floating ring: a black disc with ring and icon, and a card that flows out of it.
//   In the app      float.html, one small window per ring. window.floatRing is its bridge, src/main/floating.js the other end.
//   In a page       createFloatLayer({ root, edge }): the same rings inside a drawn desktop, with the same physics.
import { applyTheme, themed } from '../../shared/themes.js';
import { providerIcon, svg } from '../parts/icons.js';
import { clamp, lerp, smooth } from '../motion/shape.js';
import { Gauge, createPop, createPulse, createStrip, credits, isMedia, madeText, making, nextText, planText, resultText } from '../parts/media.js';
import { boxArcs } from '../motion/media-shape.js';
import { describe, extraLine, money, paceLine, percent, tokens } from './sidebar.js';
import { Spring, Ticker } from '../motion/spring.js';
import { FEEL, FLOAT_WINDOW, Speed, bodyRect, createFloats, reorder, tipOf } from '../motion/tear.js';
import { BLOB_R as R, chainOf, circle, pathOf } from '../motion/tear-shape.js';

const LENGTH = 2 * Math.PI * 20;
const CARD = FEEL.card;
const ROW = 17;
const ROWS = 3;
const HOVER_MS = 140;
const LEAVE_MS = 260;
const GRAB = 4; // px: up to here a press is a click
const STRIP = 60; // what the pictures add to the card
const REACH = FLOAT_WINDOW.width / 2 - 4; // nothing gets farther from the middle: the window ends there
const SAID_MS = 3000;
const COLOR = /^#[0-9a-f]{6}$/i;

const marks = import('../parts/activity-mark.js').catch(() => null); // without it a ring simply shows no state

const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
const ATTRIBUTES = new Set(['d', 'cx', 'cy', 'stroke-dasharray']);
const written = new WeakMap();
function put(node, name, value) {
  let seen = written.get(node);
  if (!seen) written.set(node, seen = {});
  if (seen[name] === value) return;
  seen[name] = value;
  if (ATTRIBUTES.has(name)) node.setAttribute(name, value);
  else node.style[name] = value;
}
const hasNumbers = (item) => item.spent > 0 || item.tokens?.total > 0 || Boolean(item.credits);
const f = (v) => Math.round(v * 100) / 100;

const RIGHT = [1, 0];
const LEFT = [-1, 0];
const INK = { X: (x) => x + R, Y: (x, y) => y + R };

/** The black: a disc that runs out to one side, and down or up when there are sessions to list. */
function blackPath(ext, tall, side, up) {
  const [x0, x1] = side > 0 ? [0, 2 * R + ext] : [-ext, 2 * R];
  const [y0, y1] = up ? [-tall, 2 * R] : [0, 2 * R + tall];
  const r = lerp(R, 26, smooth(0, 30, tall));
  const a = `A${f(r)} ${f(r)} 0 0 1`;
  return `M${f(x0 + r)} ${f(y0)}L${f(x1 - r)} ${f(y0)}${a} ${f(x1)} ${f(y0 + r)}L${f(x1)} ${f(y1 - r)}${a} ${f(x1 - r)} ${f(y1)}L${f(x0 + r)} ${f(y1)}${a} ${f(x0)} ${f(y1 - r)}L${f(x0)} ${f(y0 + r)}${a} ${f(x0 + r)} ${f(y0)}Z`;
}

/**
 * One ring. on: { grab(event), move(event), drop(event), click(), back(), menu(event), nudge([dx, dy]), hover(bool),
 * card(box | null), seen(session), wake(), say(text) }. room() = { left, right, below, shut }: space beside the disc; shut = no card now.
 */
function createRing({ on, calm, room, edge = {}, tempo = () => 1 }) {
  const c = { cx: 22, cy: 22, r: 20 };
  const value = svg('circle', { ...c, class: 'value' });
  const gap = svg('circle', { r: 4.5, class: 'gap' });
  const lap = svg('circle', { ...c, class: 'lap' });
  const icon = el('span', 'icon');
  const badge = el('span', 'badge');
  badge.setAttribute('aria-hidden', 'true');
  const markSvg = svg('svg', { class: 'activity-layer', viewBox: '0 0 44 44', 'aria-hidden': 'true' });
  const inner = el('span', 'inner', svg('svg', { class: 'arcs', viewBox: '0 0 44 44', 'aria-hidden': 'true' },
    svg('circle', { ...c, class: 'track' }), svg('g', { transform: 'rotate(-90 22 22)' }, value, gap, lap)), icon, markSvg, badge);
  const face = el('button', 'face', inner);
  face.type = 'button';
  const path = svg('path', {});
  const blob = el('div', 'blob', svg('svg', { class: 'ink', viewBox: '0 0 64 64', 'aria-hidden': 'true' }, path));
  const pct = el('b');
  const name = el('span');
  const figures = el('p', 'figures');
  const extra = el('p', 'extra');
  const sessions = el('ul', 'sessions');
  const card = el('div', 'card', el('div', 'head', pct, name), figures, extra);
  card.setAttribute('aria-hidden', 'true'); // the button says all of it
  const popLayer = el('div', 'media-pop');
  const node = el('div', 'float', blob, card, face, popLayer);

  const s = {
    ext: new Spring(0), tall: new Spring(0), text: new Spring(0, { rest: 0.004 }),
    tilt: new Spring(0, { response: 0.28, damping: 0.55, rest: 0.02 }), stretch: new Spring(0, { response: 0.2, damping: 0.7, rest: 0.0006 }),
    x: new Spring(0, { response: 0.16, rest: 0.02 }), y: new Spring(0, { response: 0.16, rest: 0.02 }), // the rest of a pixel from the handover
    count: new Spring(1, { response: 0.6, rest: 0.0005 }),
    kick: new Spring(0, { response: 0.3, damping: 0.5, rest: 0.02 }), // what a picture that comes or goes does to the disc
  };
  let item = null;
  let angle = 0;
  let from = 0;
  let to = 0;
  let open = false;
  let pinned = false;
  let waiting = false; // to open
  let side = 1;
  let up = false;
  let rows = 0;
  let mark = null;
  let words = null;
  let shown = true;
  let drip = null; // { a, gap, k }: the tip that reaches for the body
  let dead = false;
  let gauge = null; // of a ring that makes pictures
  let strip = null;
  let few = false;
  let busyWith = false; // something is on its way through the air
  let boxed = '';
  let said = null; // { text, timer }: the answer to a click, for a moment
  const later = (fn, ms) => setTimeout(fn, ms / tempo());
  const cancel = (id) => { clearTimeout(id); return null; };
  const pop = createPop({
    layer: popLayer, edge, calm, wake: () => on.wake(), later, cancel, spread: 'away',
    say: tell, more(result) { show(true); pinned = open; strip?.choose(result); },
    onEvent: (event, speed) => { if (!calm()) s.kick.v += (event === 'out' ? -60 : Math.min(150, 50 + speed * 0.15)) * side; },
  });
  function tell(message) {
    if (said) cancel(said.timer);
    said = { text: message, timer: later(() => { said = null; if (dead) return; lines(); if (!over && !pinned) show(false); }, SAID_MS) };
    on.say?.(message);
    show(true);
    lines();
  }
  marks.then((m) => {
    if (dead || !m?.createActivityMark) return;
    words = m;
    // The ring is as big as in the rail, so the mark is, too: nothing may change size at the handover.
    mark = m.createActivityMark(markSvg, { size: 44, onSeen: (a) => { if (!gauge) on.seen?.(a); } });
    mark.show?.(shown);
    if (item) state();
  });

  function state() {
    if (!words) return;
    const activity = item.activity ?? null;
    const all = item.sessions ?? [];
    if (activity || !gauge) mark.set(activity, activity ? Math.max(1, all.filter((x) => x.state === activity.state).length) : 0);
    else mark.set(gauge.mark, gauge.mark ? Math.max(1, item.making?.length ?? 0) : 0);
    const now = Date.now();
    rows = Math.min(ROWS, all.length);
    sessions.replaceChildren(...all.slice(0, ROWS).map((x) => {
      const li = el('li', '', el('b', '', x.project || 'Session'), el('span', '', words.activityText(x)), el('i', '', words.activityAge(x.since, now)));
      li.dataset.state = x.state;
      return li;
    }));
    arrange();
    say();
  }
  function arrange() {
    if (rows) card[up ? 'prepend' : 'append'](sessions); else sessions.remove();
    if (strip) { if (few) card[up ? 'prepend' : 'append'](strip.node); else strip.node.remove(); }
  }
  function say() {
    const doing = words && item.activity ? `, ${words.activityText(item.activity)}` : '';
    face.setAttribute('aria-label', `${describe(item, item.currency)}${doing}. Floating.${on.nudge ? ' Arrow keys move it, Escape puts it back.' : ''}`);
    face.setAttribute('aria-expanded', String(open));
  }

  function update(next, currency, theme, now = Date.now()) {
    const first = !item;
    const news = isMedia(next) ? (gauge ??= new Gauge({ calm, onClosed: flash })).update(next, Date.now()) : null;
    if (!item || item.icon !== next.icon) icon.replaceChildren(providerIcon(next.icon));
    item = { ...next, currency };
    applyTheme(node, theme);
    node.style.setProperty('--color', themed(COLOR.test(item.color) ? item.color : '#c4c4cc', theme));
    node.dataset.status = item.status;
    const dim = ['setup', 'error', 'loading', 'add'].includes(item.status) && !hasNumbers(item);
    node.toggleAttribute('data-dim', dim);
    text(badge, ['warn', 'over', 'error'].includes(item.status) ? '!' : '');
    const p = Number.isFinite(item.pct) ? item.pct : 0;
    if (first || calm()) { from = to = p; s.count.jump(1); } else if (p !== to) { from = lerp(from, to, s.count.x); to = p; s.count.jump(0); s.count.to(1); }
    if (gauge && !strip) strip = createStrip({ edge, cells: 4, say: tell, chose: () => lines() });
    few = Boolean(strip && !dim && strip.update(item, now));
    if (news) {
      pop.update(item.results ?? []);
      if (news.finished.length && !open) pop.offer(news.finished);
      if (news.finished.length || news.failed) on.say?.(news.failed && !news.finished.length ? 'Making a picture has failed' : madeText(news.finished));
    }
    currencyNow = currency;
    lines(now);
    state();
    say();
    pulse.arm();
    on.wake();
  }

  let currencyNow = 'EUR';
  /** What the card says beside the ring. */
  function lines(now = Date.now()) {
    const dim = node.hasAttribute('data-dim');
    const currency = currencyNow;
    const chosen = strip?.chosen ?? null;
    figures.classList.toggle('over', !gauge && item.left < 0);
    extra.classList.remove('soon');
    if (gauge && !dim) {
      text(pct, credits(item));
      text(name, planText(item));
      text(figures, said?.text ?? (chosen ? resultText(chosen) : making(item) || (gauge.failed ? 'The last one failed' : 'Ready')));
      text(extra, chosen ? '' : nextText(item, now));
      if (chosen) figures.after(strip.acts); else strip.acts.remove();
      card.classList.toggle('few', !chosen && !extra.textContent);
      return;
    }
    strip?.acts.remove();
    const known = Number.isFinite(item.pct);
    text(pct, known ? percent(item.pct) : dim ? item.name : money(item.spent, currency));
    text(name, known || !dim ? item.title || item.name : '');
    const left = Number.isFinite(item.left) ? (item.left < 0 ? `${money(-item.left, currency)} over` : `${money(item.left, currency)} left`) : `${tokens(item.tokens?.total ?? 0)} tokens`;
    text(figures, dim ? item.message || (item.status === 'loading' ? 'Reading your usage…' : '') : known ? `${money(item.spent, currency)} spent · ${left}` : left);
    figures.classList.toggle('over', item.left < 0);
    const pace = dim ? null : paceLine(item, now);
    text(extra, dim ? '' : pace?.text ?? extraLine(item, currency, now));
    extra.classList.toggle('soon', Boolean(pace?.soon));
    card.classList.toggle('few', !extra.textContent);
  }

  function flash() {
    if (calm()) return;
    value.animate([{ stroke: getComputedStyle(value).stroke }, { stroke: '#fff', offset: 0.2 }, { stroke: getComputedStyle(value).stroke }], { duration: 750 / tempo(), easing: 'ease-out' });
  }
  const pulse = createPulse(() => (!dead && shown && gauge && item.making?.length ? gauge.pace(Date.now()) ?? (open ? 1000 : null) : null), () => {
    gauge.tick(Date.now());
    if (open) lines();
    on.wake();
  });
  const tallness = () => (rows ? rows * ROW + 10 : few ? STRIP : 0);
  /** Is there peace for a picture? The hand, a movement and the card go first. */
  const popMay = () => shown && !open && !press && !node.classList.contains('held') && s.ext.x < 2 && s.x.done && s.y.done && speedNow < 60 && !room().shut;
  function popAt() {
    if (!pop.busy() && !open && s.ext.x < 1) { const free = room(); side = free.right >= free.left ? 1 : -1; angle = 0; popRoom = side > 0 ? free.right : free.left; }
    const may = popMay();
    return {
      chain: () => chainOf(circle(s.kick.x, 0, R, side > 0 ? 0 : Math.PI)), wall: R + s.kick.x * side, along: 0, dir: side > 0 ? RIGHT : LEFT, lo: -96, hi: 96,
      far: Math.min(REACH, R + popRoom - 4), may, ready: calm() || (!gauge?.closing && s.stretch.done && s.tilt.done), map: (x, y) => [x, y],
    };
  }
  let popRoom = 1e4;
  let speedNow = 0;
  /** Where clicks belong to this ring, beside the disc. */
  function tellBox() {
    let b = null;
    if (open) { const t = tallness(); b = { x0: side < 0 ? -R - CARD : -R, x1: side < 0 ? R : R + CARD, y0: up ? -R - t : -R, y1: up ? R : R + t }; } else if (pop.busy()) {
      const far = pop.inspect().cards.length > 1 ? Math.min(REACH, R + popRoom - 4) : R + 15 + 116;
      b = { x0: side < 0 ? -far : -R, x1: side < 0 ? R : far, y0: -58, y1: 58 };
    }
    const sig = JSON.stringify(b);
    if (sig === boxed) return;
    boxed = sig;
    on.card?.(b);
  }

  /** Opens on the side where there is room: decided once, when it opens. */
  function show(want) {
    if (!want) waiting = false;
    if (want === open || (want && room().shut)) return;
    if (want && pop.busy() && !calm()) { pop.put(); waiting = true; on.wake(); return; } // first the picture goes back in
    waiting = false;
    open = want;
    if (open) {
      if (s.ext.x < 1) {
        const free = room();
        side = free.right >= CARD + 6 || free.right >= free.left ? 1 : -1;
        up = free.below < tallness() + 14;
        card.classList.toggle('left', side < 0);
        card.classList.toggle('up', up);
        arrange();
      }
    } else {
      pinned = false;
      if (item?.activity?.state === 'error') on.seen?.(item.activity); // somebody has read it
      if (gauge) { gauge.read(); strip?.choose(null); state(); }
    }
    node.classList.toggle('open', open);
    if (open && gauge) lines();
    tellBox();
    pulse.arm();
    say();
    on.wake();
  }

  /** Speed shows: the disc gets a little longer the way it goes, and the ring leans into it. */
  function motion(vx, vy, held, drop = null) {
    drip = drop;
    const speed = Math.hypot(vx, vy);
    speedNow = speed;
    if (speed > 30 && !pop.busy()) {
      // The axis turns with it, by the shorter way: there is no front and back.
      const next = Math.atan2(vy, vx);
      angle += Math.atan2(Math.sin(2 * (next - angle)), Math.cos(2 * (next - angle))) / 2;
    }
    s.stretch.to(calm() || open ? 0 : 0.085 * smooth(120, 2600, speed));
    s.tilt.to(calm() ? 0 : clamp(vx * 0.006, -9, 9));
    node.classList.toggle('held', Boolean(held));
    if (held && (open || waiting)) show(false);
  }

  function step(dt) {
    let moving = false;
    const tall = open ? tallness() : 0;
    if (calm()) { s.ext.jump(open ? CARD : 0); s.tall.jump(tall); } else {
      s.ext.to(open ? CARD : 0, open ? 0.36 : 0.26, open ? 0.78 : 1);
      s.tall.to(s.ext.x > CARD * 0.4 ? tall : 0, 0.3, 0.86);
    }
    s.text.to(open && s.ext.x > CARD * 0.5 ? 1 : 0, open ? 0.24 : 0.1, 1);
    for (const x of Object.values(s)) if (x.step(dt)) moving = true;
    if (gauge?.step(dt)) moving = true;
    if (gauge && pop.step(dt, popAt())) moving = true;
    if (busyWith !== pop.busy()) {
      busyWith = !busyWith;
      put(path, 'pointerEvents', busyWith ? 'none' : '');
      if (!busyWith && waiting) { waiting = false; show(true); moving = true; }
    }
    if (gauge) tellBox();
    const ext = Math.max(0, s.ext.x);
    const px = (v) => `${v.toFixed(2)}px`;
    const kick = s.kick.done ? 0 : s.kick.x;
    if (busyWith || kick) {
      put(path, 'd', [boxArcs({ x: kick, y: 0, w: 2 * R, h: 2 * R, r: R }), ...pop.outlines()].map((arcs) => pathOf(arcs, INK)).join(''));
    } else put(path, 'd', drip && ext < 0.5 ? pathOf(tipOf(drip), INK) : blackPath(ext, Math.max(0, s.tall.x), side, up));
    const k = busyWith ? 0 : s.stretch.x * (1 - smooth(0, 20, ext));
    const off = s.x.done && s.y.done ? '' : `translate(${px(s.x.x)}, ${px(s.y.x)}) `;
    const turn = `rotate(${angle.toFixed(4)}rad) scale(${(1 + k).toFixed(4)}, ${(1 - k * 0.8).toFixed(4)}) rotate(${(-angle).toFixed(4)}rad)`;
    put(blob, 'transform', Math.abs(k) < 0.0008 ? off || 'none' : off + turn);
    put(face, 'transform', `${kick ? `translateX(${px(kick)}) ` : ''}${off}rotate(${s.tilt.x.toFixed(2)}deg)`);
    put(card, 'opacity', s.text.x.toFixed(3));
    if (few) put(strip.node, 'opacity', smooth(0.75, 1, s.tall.x / STRIP).toFixed(3)); // not before there is black behind it
    put(card, 'visibility', s.text.x > 0.004 ? 'visible' : 'hidden');
    put(card, 'transform', `translateX(${px((1 - s.text.x) * (calm() ? 0 : -14) * side)})`);
    const now = gauge?.pct ?? lerp(from, to, s.count.x);
    const full = clamp(now, 0, 100) / 100;
    const over = clamp((now - 100) / 100, 0, 0.97);
    put(value, 'display', full > 0.0005 ? '' : 'none');
    put(value, 'stroke-dasharray', full >= 1 ? 'none' : `${(full * LENGTH).toFixed(2)} ${LENGTH}`);
    for (const x of [lap, gap]) put(x, 'display', over > 0.0005 ? '' : 'none');
    if (over > 0) {
      put(lap, 'stroke-dasharray', `${(over * LENGTH).toFixed(2)} ${LENGTH}`);
      put(gap, 'cx', (22 + 20 * Math.cos(2 * Math.PI * over)).toFixed(2));
      put(gap, 'cy', (22 + 20 * Math.sin(2 * Math.PI * over)).toFixed(2));
    }
    return moving;
  }

  /* ---- pointer ---- */

  let press = null;
  let over = false;
  let timer = null;
  let dropped = 0;
  let tapped = 0;
  const wait = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  function hover(want) {
    if (want === over) return;
    over = want;
    on.hover?.(want || Boolean(press));
    if (press?.moved || pinned) return;
    wait(() => { if (over === want && !press?.moved && !pinned) show(want); }, want ? HOVER_MS : LEAVE_MS);
  }
  const cleanup = new AbortController();
  const listen = (target, type, fn) => target.addEventListener(type, fn, { signal: cleanup.signal });
  // Over the picture that is out it stays; a gap between two of a stack does not count as gone.
  let gone = null;
  listen(popLayer, 'pointerover', (e) => { if (e.pointerType === 'mouse') { gone = cancel(gone); pop.hover(true); on.hover?.(true); } });
  listen(popLayer, 'pointerout', (e) => { if (e.pointerType === 'mouse' && !popLayer.contains(e.relatedTarget)) { cancel(gone); gone = setTimeout(() => { pop.hover(false); on.hover?.(over); }, 160); } });
  // The system or the browser has the pointer until the picture is dropped somewhere, and no release comes back.
  listen(node, 'dragstart', (e) => { if (e.target.closest?.('.media-thumb')) { press = null; hover(false); } });
  for (const target of [face, path, card]) {
    listen(target, 'pointerenter', (e) => { if (e.pointerType === 'mouse') hover(true); });
    listen(target, 'pointermove', (e) => { if (e.pointerType === 'mouse' && !press) hover(true); }); // an entry can get lost
    listen(target, 'pointerleave', (e) => { if (e.pointerType === 'mouse' && e.relatedTarget !== face && e.relatedTarget !== path && !card.contains(e.relatedTarget)) hover(false); });
  }
  listen(face, 'pointerdown', (e) => {
    if (e.button !== 0 || !e.isPrimary) return;
    e.preventDefault(); // no focus and no text selection by pointer
    press = { id: e.pointerId, x: e.screenX, y: e.screenY, moved: false };
    try { face.setPointerCapture(e.pointerId); } catch { /* the pointer is gone already */ }
    on.hover?.(true);
  });
  listen(face, 'pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { release(e); return; } // the release never arrived
    if (press.moved) { on.move(e); return; }
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) < GRAB) return;
    press.moved = true;
    clearTimeout(timer);
    pop.put();
    show(false);
    on.grab(e);
  });
  function release(e) {
    if (!press || e.pointerId !== press.id) return;
    const { moved } = press;
    press = null;
    if (moved) { on.drop(e); dropped = performance.now(); }
    on.hover?.(over);
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) listen(face, type, release);
  listen(face, 'click', (e) => {
    if (dropped && performance.now() - dropped < 60) return; // the end of a drag
    const twice = e.detail !== 0 && performance.now() - tapped < 380;
    tapped = twice ? 0 : performance.now();
    if (twice) { on.back(); return; }
    if (on.click() === true) return;
    const want = !pinned || !open;
    clearTimeout(timer);
    show(want);
    pinned = want && open;
  });
  listen(face, 'contextmenu', (e) => { e.preventDefault(); if (!press?.moved) on.menu(e); });
  listen(face, 'dragstart', (e) => e.preventDefault());
  listen(face, 'keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (by && on.nudge) on.nudge(by.map((v) => v * (e.shiftKey ? 64 : 16)));
    else if (e.key === 'Escape' && open) show(false);
    else if (['Escape', 'Delete', 'Backspace'].includes(e.key)) on.back();
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  listen(face, 'blur', () => { if (!over) show(false); });

  return {
    node, face, update, show, motion, step,
    /** The handover happened between two pixels: starts `x`, `y` off and closes the rest. */
    nudgeIn(x, y) { s.x.jump(x).to(0); s.y.jump(y).to(0); on.wake(); },
    letGo() { press = null; },
    unhover() { over = false; clearTimeout(timer); pop.hover(false); if (!pinned) show(false); },
    fade(o) { put(node, 'opacity', String(o)); put(node, 'visibility', o < 0.02 ? 'hidden' : 'visible'); },
    visible(on2) { shown = on2; mark?.show?.(on2); if (!on2) pop.clear(); pulse.arm(); on.wake(); },
    isOpen: () => open,
    inspect: () => ({ open, pop: pop.inspect(), gauge: gauge?.phase ?? null, pulsing: pulse.running(), side, up }),
    destroy() { dead = true; clearTimeout(timer); cancel(gone); if (said) cancel(said.timer); pulse.stop(); pop.destroy(); cleanup.abort(); mark?.stop(); node.remove(); },
  };
}

/* ------------------------------------------------------------------ its own window */

function startWindow(bridge) {
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const speed = new Speed();
  let free = { left: 0, right: 1e4, below: 1e4 };
  const point = (e) => ({ x: e.screenX, y: e.screenY });
  let ticker = null;
  let waiting = false; // for an answer: a click goes there
  // What a picture can do goes through main; it answers with { type: 'media', n, ok, message }.
  const asked = new Map();
  let n = 0;
  const edge = {
    dragMedia: (id) => bridge.send({ type: 'drag', media: id }),
    openMedia: (id, how) => new Promise((done) => {
      n += 1;
      asked.set(n, done);
      bridge.send({ type: 'media', n, media: id, how });
    }),
  };
  const ring = createRing({
    edge,
    calm: () => quiet.matches,
    room: () => free,
    on: {
      grab: (e) => { speed.samples.length = 0; speed.add(e.screenX, e.screenY, e.timeStamp); bridge.send({ type: 'grab', ...point(e) }); },
      move: (e) => { speed.add(e.screenX, e.screenY, e.timeStamp); bridge.send({ type: 'move', ...point(e) }); },
      drop: (e) => { const [vx, vy] = speed.at(e.timeStamp); bridge.send({ type: 'drop', vx, vy }); },
      click: () => { if (waiting) bridge.send({ type: 'open' }); return waiting; },
      card: (box) => bridge.send({ type: 'card', box }),
      back: () => bridge.send({ type: 'back' }),
      menu: () => bridge.send({ type: 'menu' }),
      hover: (want) => bridge.send({ type: 'hover', on: want }),
      seen: (a) => bridge.send({ type: 'seen', session: a.id }),
      wake: () => ticker?.wake(),
    },
  });
  ticker = new Ticker((dt) => ring.step(dt));
  ring.node.hidden = true;
  ring.visible(false);
  document.body.append(ring.node);

  bridge.on((m) => {
    if (m.type === 'item') {
      waiting = m.item.activity?.state === 'waiting';
      ring.update(m.item, m.currency, m.theme, m.now);
    } else if (m.type === 'show') {
      // Painted first, reported then: only when this is on the screen does the overlay let go of its own picture.
      free = m.room ?? free;
      ring.nudgeIn(m.fx ?? 0, m.fy ?? 0);
      ring.motion(m.vx ?? 0, m.vy ?? 0, m.held, m.tip);
      ring.fade(m.opacity ?? 1);
      ring.node.hidden = false;
      ring.visible(true);
      ring.step(0);
      ticker.wake();
      requestAnimationFrame(() => requestAnimationFrame(() => bridge.send({ type: 'painted', turn: m.turn })));
    } else if (m.type === 'motion') { ring.motion(m.vx, m.vy, m.held, m.tip); ticker.wake(); } else if (m.type === 'rest') {
      free = m.room ?? free;
      ring.motion(0, 0, false);
      ticker.wake();
    } else if (m.type === 'hide') {
      ring.letGo();
      ring.unhover();
      ring.visible(false);
      ring.node.hidden = true;
    } else if (m.type === 'fade') ring.fade(m.opacity); else if (m.type === 'room') free = m.room; else if (m.type === 'left') ring.unhover(); else if (m.type === 'media') { asked.get(m.n)?.({ ok: m.ok, message: m.message }); asked.delete(m.n); }
  });
  requestAnimationFrame(() => bridge.send({ type: 'ready' }));
}

/* ------------------------------------------------------------------ inside a page */

/**
 * createFloatLayer({ root, edge, stage, body, insets, onOpen })
 *   root    the drawn desktop, a positioned element with a size. The rings live in a layer on top of everything in it
 *   edge    the bridge of the page (mock-bridge.js). floatStart, floatMove, floatEnd, floatDock, floatAvoid, floatOut, floatBack and
 *           onFloating are added to it, so create the layer BEFORE the sidebar, the island or createHost
 *   stage   () => the element of sidebar or island; default: the .edge-stage or .notch-stage inside root
 *   body    () => { side, x, y, width, height } of the open rail or tray in the stage's pixels; default: worked out
 *   insets  { top, bottom } menu bar and dock of the drawn desktop
 *   onOpen(id)  a ring that waits for an answer was clicked; return true when that was all
 * Returns { floats, layer, launch(id, from), recall(id), setTimeScale(k), inspect(), destroy() }.
 */
export function createFloatLayer({ root, edge, stage = () => root.querySelector('.edge-stage, .notch-stage'), body = null, insets = {}, onOpen = () => false }) {
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const status = el('div', 'sr');
  status.setAttribute('role', 'status');
  const layer = el('div', 'float-layer', status);
  root.append(layer);
  const views = new Map();
  const tips = new Map();
  const cards = new Map(); // id -> box of the open card
  const listeners = new Set();
  const cleanup = new AbortController();
  const { signal } = cleanup;
  let snapshot = null;
  let settings = null;
  let anchorY = null;
  let notch = null;
  let seen = { x: 0, y: 0 }; // from screen to client coordinates, as of the last pointer event
  let holding = null; // the ring the body's pointer still holds
  let menu = null;
  let sent = '';
  let question = null; // where the page shows a permission request, in the stage's pixels

  const size = () => ({ W: root.clientWidth || 1, H: root.clientHeight || 1 });
  const frameOf = (node) => {
    const box = node.getBoundingClientRect();
    return { box, k: box.width / (node.offsetWidth || box.width || 1) || 1 };
  };
  const local = (x, y) => { const { box, k } = frameOf(root); return { x: (x + seen.x - box.left) / k, y: (y + seen.y - box.top) / k }; };
  const look = (e) => { seen = { x: e.clientX - e.screenX, y: e.clientY - e.screenY }; };
  for (const type of ['pointerdown', 'pointermove', 'pointerup']) addEventListener(type, look, { capture: true, signal });

  /** The stage in the pixels of the layer. */
  function overlay() {
    const node = stage();
    if (!node) return null;
    const [r, s] = [frameOf(root), frameOf(node)];
    return {
      x: (s.box.left - r.box.left) / r.k, y: (s.box.top - r.box.top) / r.k, k: s.k / r.k, width: node.clientWidth, height: node.clientHeight,
      side: node.classList.contains('notch-stage') ? 'top' : (node.dataset.edge ?? settings?.edge) === 'left' ? 'left' : 'right',
    };
  }
  function dock() {
    const o = overlay();
    if (!o) return null;
    const count = Math.max(1, (snapshot?.items?.length ?? 1) - floats.list().length + 1);
    const b = body?.() ?? bodyRect({ side: o.side, bounds: { x: 0, y: 0, width: o.width, height: o.height }, anchorY, count, lines: settings?.ringLabel === 'money' ? 2 : 1, notch });
    return b && { side: b.side ?? o.side, x: o.x + b.x * o.k, y: o.y + b.y * o.k, width: b.width * o.k, height: b.height * o.k };
  }

  const floats = createFloats({
    displays: () => {
      const { W, H } = size();
      return [{ id: 1, bounds: { x: 0, y: 0, width: W, height: H }, workArea: { x: 0, y: insets.top ?? 0, width: W, height: H - (insets.top ?? 0) - (insets.bottom ?? 0) } }];
    },
    dock,
    boxOf: (id) => cards.get(id) ?? null,
    calm: () => quiet.matches,
    onChange: () => changed(),
    onLost: (id) => remove(id),
  });
  let inTick = false;
  const ticker = new Ticker((dt) => {
    inTick = true;
    let moving = floats.step(dt);
    inTick = false;
    for (const [id, v] of views) {
      const r = floats.get(id);
      if (r) v.motion(r.p.vx, r.p.vy, r.phase === 'held', tips.get(id));
      if (v.step(dt)) moving = true;
    }
    return moving;
  });

  function itemOf(id) {
    const item = snapshot?.items?.find((i) => i.id === id);
    if (item) return item;
    const p = settings?.providers?.find((x) => x.id === id);
    return { id, name: p?.name ?? id, title: p?.name ?? id, icon: p?.icon ?? 'generic', color: p?.color, status: 'loading', pct: null, spent: 0 };
  }
  const refresh = (id, v) => v.update(itemOf(id), snapshot?.currency ?? settings?.currency ?? 'EUR', settings?.theme);

  function view(id) {
    let v = views.get(id);
    if (v) return v;
    const speed = new Speed();
    const at = (e) => { look(e); return local(e.screenX, e.screenY); };
    v = createRing({
      edge,
      tempo: () => ticker.scale ?? 1,
      calm: () => quiet.matches,
      room: () => floats.space(id),
      on: {
        grab: (e) => { closeMenu(); const p = at(e); speed.samples.length = 0; speed.add(p.x, p.y, e.timeStamp); floats.grab(id, p); },
        move: (e) => { const p = at(e); speed.add(p.x, p.y, e.timeStamp); floats.move(id, p); },
        drop: (e) => { const [vx, vy] = speed.at(e.timeStamp); floats.end(id, { vx, vy }); },
        click: () => itemOf(id).activity?.state === 'waiting' && onOpen(id) === true,
        back: () => recall(id),
        card: (box) => { if (box) cards.set(id, box); else cards.delete(id); floats.recheck(); },
        menu: () => openMenu(id),
        nudge: ([dx, dy]) => { const { p } = floats.get(id); floats.put(id, { x: p.x + dx, y: p.y + dy, displayId: 1 }); },
        seen: (a) => edge.seenSession?.(a.id),
        wake: () => ticker.wake(),
        say: (what) => text(status, what),
      },
    });
    refresh(id, v);
    v.motion(0, 0, floats.get(id)?.phase === 'held'); // it looks like in the hand from its first frame
    views.set(id, v);
    layer.append(v.node);
    return v;
  }

  function changed() {
    const list = floats.list();
    const ids = new Set(list.map((r) => r.id));
    for (const [id, v] of views) if (!ids.has(id)) { v.destroy(); views.delete(id); cards.delete(id); }
    for (const r of list) {
      const v = view(r.id);
      tips.set(r.id, r.tip);
      // Still on the neck, or being swallowed: the body draws it.
      const theirs = r.bound || (r.phase === 'dock' && !quiet.matches);
      const unseen = r.opacity < 0.02;
      put(v.node, 'visibility', unseen || (theirs && listeners.size) ? 'hidden' : 'visible');
      put(v.node, 'opacity', String(r.opacity));
      if (v.face.disabled !== r.opacity < 0.5) v.face.disabled = r.opacity < 0.5;
      put(v.node, 'transform', `translate(${r.x.toFixed(2)}px, ${r.y.toFixed(2)}px)`);
    }
    tell(list);
    ticker.wake();
  }
  function tell(list = floats.list()) {
    const o = overlay();
    if (!o) return;
    const out = list.map((r) => {
      const [x, y] = [(r.x - o.x) / o.k, (r.y - o.y) / o.k];
      return { id: r.id, x, y, u: o.side === 'right' ? o.width - x : x, v: y, vx: r.vx / o.k, vy: r.vy / o.k, near: r.near, phase: r.phase, attached: r.attached, live: !r.bound };
    });
    const sig = JSON.stringify(out);
    if (sig === sent) return;
    sent = sig;
    const liquid = inTick && out.some((r) => r.near > 0 || r.phase === 'dock');
    for (const cb of [...listeners]) {
      try { cb(out, liquid); } catch (error) { console.error(error); } // one listener that fails must not stop the ring
    }
  }
  function remove(id) {
    if (!floats.has(id)) return;
    if (holding === id) holding = null;
    if (views.get(id)?.face === document.activeElement) queueMicrotask(() => stage()?.querySelector(`button`)?.focus({ preventScroll: true }));
    floats.remove(id);
    text(status, `${itemOf(id).name} is back in place`);
  }
  function recall(id) {
    closeMenu();
    if (!stage() || question) remove(id); else floats.recall(id);
  }
  /** from = { x, y } in the stage's pixels: where the ring sits in the body. */
  function launch(id, from) {
    if (floats.has(id)) return;
    const o = overlay();
    const d = dock();
    const p = from && o ? { x: o.x + from.x * o.k, y: o.y + from.y * o.k } : d ? { x: d.x + d.width / 2, y: d.y + d.height / 2 } : { x: size().W / 2, y: size().H / 2 };
    floats.launch(id, p);
    text(status, `${itemOf(id).name} floats now`);
  }

  /** No ring covers a question. */
  function makeRoom() {
    const o = question && overlay();
    floats.avoid(o ? { x: o.x + question.x * o.k, y: o.y + question.y * o.k, width: question.width * o.k, height: question.height * o.k } : null);
  }

  /* ---- right click ---- */

  function openMenu(id) {
    closeMenu();
    const { p } = floats.get(id);
    const { W, H } = size();
    const button = el('button', '', 'Put back');
    button.type = 'button';
    button.setAttribute('role', 'menuitem');
    button.addEventListener('click', () => recall(id));
    menu = el('div', 'float-menu', button);
    menu.setAttribute('role', 'menu');
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); views.get(id)?.face.focus(); } });
    menu.style.transform = `translate(${clamp(p.x - 20, 6, W - 140)}px, ${p.y + R + 50 > H ? p.y - R - 46 : p.y + R + 6}px)`;
    layer.append(menu);
    requestAnimationFrame(() => menu?.classList.add('on'));
    button.focus({ preventScroll: true });
  }
  function closeMenu() { menu?.remove(); menu = null; }
  addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, { signal });

  /* ---- the bridge ---- */

  const added = {
    floatStart(id, s) {
      holding = id;
      const o = overlay()?.k ?? 1;
      const p = local(s.screenX, s.screenY);
      const more = Object.fromEntries(['dx', 'dy', 'gripX', 'gripY', 'vx', 'vy'].map((k) => [k, (s[k] ?? 0) * o]));
      floats.start(id, { ...more, screenX: p.x, screenY: p.y });
    },
    floatMove(s) { if (holding !== null) floats.move(holding, local(s.screenX, s.screenY)); },
    floatEnd(s) {
      const id = holding;
      holding = null;
      if (id === null) return;
      if (Number.isFinite(s.screenX)) floats.move(id, local(s.screenX, s.screenY));
      const k = overlay()?.k ?? 1;
      floats.end(id, { vx: (s.vx || 0) * k, vy: (s.vy || 0) * k });
      text(status, `${itemOf(id).name} floats now`);
    },
    floatDock(id, index) {
      remove(id);
      const shown = (snapshot?.items ?? []).map((i) => i.id).filter((x) => !floats.has(x));
      const providers = settings?.providers && reorder(settings.providers, id, index, shown);
      if (providers && providers !== settings.providers) edge.saveSettings?.({ ...settings, providers });
    },
    floatAvoid(box) { question = box ?? null; makeRoom(); },
    floatOut: launch,
    floatBack: recall,
    onFloating(cb) { listeners.add(cb); return () => listeners.delete(cb); },
  };
  Object.assign(edge, added);

  function heed(p) {
    settings = p?.settings ?? p;
    if (Number.isFinite(p?.anchorY)) anchorY = p.anchorY;
    if (p?.notch) notch = p.notch;
    for (const r of floats.list()) {
      if (settings.providers && !settings.providers.some((x) => x.id === r.id && x.enabled !== false) && !snapshot?.items?.some((i) => i.id === r.id)) remove(r.id);
    }
    for (const [id, v] of views) refresh(id, v);
    makeRoom();
    sent = '';
    tell(); // the stage may be somewhere else now
  }
  const stops = [
    edge.onSnapshot?.((s) => { snapshot = s; for (const [id, v] of views) refresh(id, v); }),
    edge.onSettings?.(heed),
  ];
  Promise.resolve(edge.getState?.()).then((s) => {
    if (!s || signal.aborted) return;
    snapshot ??= s.snapshot;
    if (!settings) heed(s);
  }).catch(() => {});
  const resize = new ResizeObserver(() => { makeRoom(); floats.settle(); });
  resize.observe(root);

  return {
    floats,
    layer,
    launch,
    recall,
    setTimeScale(k) { ticker.scale = clamp(Number(k) || 1, 0.05, 1); },
    inspect: () => ({ list: floats.list(), running: ticker.running, dock: dock(), views: Object.fromEntries([...views].map(([id, v]) => [id, v.inspect()])) }),
    destroy() {
      cleanup.abort();
      resize.disconnect();
      ticker.stop();
      for (const stop of stops) if (typeof stop === 'function') stop();
      for (const v of views.values()) v.destroy();
      views.clear();
      listeners.clear();
      layer.remove();
      for (const [k, fn] of Object.entries(added)) if (edge[k] === fn) delete edge[k];
    },
  };
}

if (typeof document !== 'undefined' && document.documentElement.classList.contains('float-app') && window.floatRing) startWindow(window.floatRing);
