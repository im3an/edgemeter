// The smallest body that rings can be pulled out of: what sidebar.js and notch.js have to do for tear.js, and nothing else.
import { themed } from '/src/shared/themes.js';
import { providerIcon, svg } from '/src/renderer/parts/icons.js';
import * as edgeShape from '/src/renderer/motion/shape.js';
import * as topShape from '/src/renderer/motion/notch-shape.js';
import { Spring, Ticker } from '/src/renderer/motion/spring.js';
import { createTear } from '/src/renderer/motion/tear.js';
import { edgeMap, pathOf } from '/src/renderer/motion/tear-shape.js';

const { clamp, lerp } = edgeShape;

export function createBody({ stage, edge, side, items, anchorY, notch, theme, events = [] }) {
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const black = svg('path', {});
  stage.append(svg('svg', { class: 'body' }, black));
  const size = () => ({ W: stage.clientWidth, H: stage.clientHeight });
  const wall = new Spring(0, { response: 0.34, damping: 0.42, rest: 0.02 }); // how far the wall is pushed out
  const meters = items.map((item) => {
    const c = { cx: 22, cy: 22, r: 20 };
    const value = svg('circle', { ...c, class: 'value', 'stroke-dasharray': `${(item.pct / 100) * 125.66} 126`, transform: 'rotate(-90 22 22)' });
    value.style.stroke = themed(item.color, theme);
    const node = document.createElement('button');
    node.className = 'meter';
    node.dataset.id = item.id;
    const icon = document.createElement('span');
    icon.append(providerIcon(item.icon));
    node.append(svg('svg', { viewBox: '0 0 44 44' }, svg('circle', c), value), icon);
    stage.append(node);
    return { id: item.id, node, pos: new Spring(0, { response: 0.38, damping: 0.78 }), ripple: new Spring(0, { response: 0.3, damping: 0.4 }), scale: new Spring(1, { response: 0.36, damping: 0.8, rest: 0.001 }), home: [0, 0], placed: false };
  });
  let place = null;
  let away = [];
  let dragging = null; // 'along'

  /** Rings that are in the body, plus a free place for the one that is coming. */
  function arrange() {
    const guest = tear.guest();
    const inside = meters.filter((m) => !tear.floating(m.id) || guest?.id === m.id);
    const { W, H } = size();
    const n = Math.max(1, inside.length);
    let at;
    if (side === 'top') {
      place = topShape.layout({ W, H, notch: topShape.readNotch(notch, W), count: n });
      at = place.rings.map((x, i) => [x, place.ringsY[i]]);
      place.scale = place.ring / 44;
    } else {
      place = edgeShape.layout({ H, anchorY: anchorY ?? H / 2, count: n });
      at = place.rings.map((y) => [36, y]);
    }
    inside.forEach((m, i) => {
      m.home = at[i];
      const p = at[i][side === 'top' ? 0 : 1];
      if (m.placed && !quiet.matches && !(guest?.id === m.id)) { m.pos.to(p); m.scale.to(place.scale); } else { m.pos.jump(p); m.scale.jump(place.scale); m.placed = true; }
    });
    ends[0].to(side === 'top' ? place.half : place.top);
    ends[1].to(side === 'top' ? place.trayBottom : place.bottom);
    ticker.wake();
  }
  const ends = [0, 1].map(() => new Spring(0, { response: 0.42, damping: 0.72 }));

  const tear = createTear({
    edge,
    side,
    calm: () => quiet.matches,
    homeOf: (id) => {
      const m = meters.find((x) => x.id === id);
      return m && (side === 'top' ? [m.pos.x, m.home[1]] : [36, m.pos.x]);
    },
    indexOf: (id, at) => meters.filter((m) => m.id !== id && !tear.floating(m.id) && m.home[side === 'top' ? 0 : 1] < at[side === 'top' ? 0 : 1]).length,
    onEvent(name, info) {
      if (name === 'draw') { if (ready) frame(0); return; }
      if (name !== 'wake') events.push({ name, ...info });
      if (name === 'list') { away = info.ids; arrange(); }
      if (name === 'snap') wall.v -= 260;
      if (name === 'touch') wall.v += 90;
      if (name === 'swallow') { wall.v += Math.min(260, 60 + info.speed * 0.2); const m = meters.find((x) => x.id === info.id); m.ripple.v += 3; }
      if (name === 'wake') { const g = tear.guest()?.id ?? null; if (g !== hosted) { hosted = g; arrange(); } }
      ticker.wake();
    },
  });
  let hosted = null;
  let ready = false;

  function frame(dt) {
    let moving = tear.step(dt);
    for (const s of [wall, ...ends]) if (s.step(dt)) moving = true;
    const { W, H } = size();
    const push = clamp(wall.x, -9, 14);
    const shape = side === 'top'
      ? topShape.silhouette({ W, H, notch: topShape.readNotch(notch, W), half: ends[0].x, bottom: ends[1].x + push, r: 26, shoulder: 12 })
      : edgeShape.silhouette({ W, H, edge: side, w: 72 + push, top: ends[0].x, bottom: ends[1].x });
    const { body, extra } = tear.dress(shape.body);
    const map = side === 'top' ? {} : edgeMap(side, W);
    black.setAttribute('d', [pathOf(body, map), ...extra.map((a) => pathOf(a, map))].join(''));
    for (const m of meters) {
      for (const s of [m.pos, m.ripple, m.scale]) if (s.step(dt)) moving = true;
      const r = tear.ring(m.id);
      const [a, b] = r ? [r.x, r.y] : side === 'top' ? [m.pos.x, m.home[1]] : [36, m.pos.x];
      const x = side === 'right' ? W - a : a;
      m.node.style.visibility = !r && tear.floating(m.id) ? 'hidden' : 'visible';
      m.node.style.transform = `translate(${x.toFixed(2)}px, ${b.toFixed(2)}px) scale(${(lerp(m.scale.x, 1, r?.out ?? 0) * (1 + m.ripple.x * 0.6)).toFixed(4)})`;
    }
    return moving;
  }
  const ticker = new Ticker(frame);

  const local = (e) => {
    const box = stage.getBoundingClientRect();
    const [x, y] = [e.clientX - box.left, e.clientY - box.top];
    return [side === 'right' ? stage.clientWidth - x : x, y];
  };
  const held = { id: null };
  stage.addEventListener('pointerdown', (e) => {
    const id = e.target.closest?.('.meter')?.dataset.id;
    if (e.button !== 0 || !id || !tear.press(id, local(e))) return;
    held.id = e.pointerId;
    e.target.closest('.meter').setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== held.id) return;
    if (e.pointerType === 'mouse' && e.buttons === 0) { release(e); return; } // the release never arrived
    const says = tear.move(local(e), e);
    if (says === 'along') { dragging = 'along'; events.push({ name: 'along' }); held.id = null; }
    ticker.wake();
  });
  function release(e) {
    if (e.pointerId !== held.id) return;
    held.id = null;
    const says = e.type === 'pointercancel' ? (tear.cancel(), 'cancel') : tear.end(local(e), e);
    events.push({ name: `end:${says}` });
    ticker.wake();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) stage.addEventListener(type, release);
  arrange();
  for (const s of ends) s.jump(s.target);
  ready = true;
  return { tear, ticker, events, arrange, inspect: () => ({ running: ticker.running, away, place, dragging, homes: Object.fromEntries(meters.map((m) => [m.id, m.home])) }) };
}
