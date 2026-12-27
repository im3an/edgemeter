// What a session is doing, drawn over its usage ring. The usage arcs keep their place and colour, their "!" keeps the
// lower corner; this mark has the upper right one, and a shape of its own for each state:
//   working  a light runs round the ring          (without motion: three dots)
//   waiting  the ring glows twice, then a plain amber dot
//   done     the light closes into a ring, then a tick, for four seconds that somebody could see
//   error    a red cross
// More than one session: how many, beside it.
// Only transform and opacity ever move, all of it by Web Animations: nothing runs while the mark is empty or hidden.
import { svg as make } from './icons.js';

const AMBER = 'var(--amber, #ffb340)';
const RED = 'var(--red, #ff453a)';
const GREEN = '#5be08f';
const TURN = 3200; // once round
const COMET = 100; // degrees
const SEEN_MS = 4000;
const CORNER = Math.SQRT1_2;

const point = (r, degrees) => {
  const a = (degrees * Math.PI) / 180;
  return `${(22 + r * Math.cos(a)).toFixed(3)} ${(22 + r * Math.sin(a)).toFixed(3)}`;
};
const arc = (r, from, to) => `M${point(r, from)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${point(r, to)}`;

let names = 0;

/* ------------------------------------------------------------------ words */

const WORDS = {
  working: 'Working', 'working:agents': 'Agents still working',
  waiting: 'Needs you', 'waiting:permission': 'Needs your permission', 'waiting:question': 'Has a question', 'waiting:plan': 'Has a plan to approve',
  done: 'Finished', error: 'Stopped by an error', 'error:limit': 'Stopped: limit reached', 'error:login': 'Stopped: sign in again',
};

/** "Needs your permission": for cards, the island and VoiceOver. */
export function activityText(activity) {
  return activity ? WORDS[`${activity.state}:${activity.detail}`] ?? WORDS[activity.state] ?? '' : '';
}

/** "now", "4 min", "2 h": how long it has been like this. */
export function activityAge(since, now = Date.now()) {
  const minutes = Math.floor((now - since) / 60000);
  if (!(minutes >= 1)) return 'now';
  return minutes < 60 ? `${minutes} min` : minutes < 2880 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 1440)} d`;
}

/* ------------------------------------------------------------------ mark */

/**
 * @param {SVGSVGElement} svg an empty svg over the ring: same box, viewBox "0 0 44 44", overflow visible; above the usage
 *   arcs, below the "!" badge
 * @param {{ size?: number, radius?: number, width?: number, onSeen?: (activity: object) => void }} options
 *   size: px on the screen (small ones get a bolder mark and no number); radius, width: of the usage ring in the viewBox;
 *   onSeen: the tick has been on show for its four seconds
 */
export function createActivityMark(svg, { size = 44, radius = 20, width = 4, onSeen = () => {} } = {}) {
  const small = size < 30;
  const R = small ? 8.4 : size > 54 ? 6 : 6.6; // the badge
  const LINE = small ? 2.6 : 1.7;
  const X = 22 + radius * CORNER + 0.9;
  const Y = 22 - radius * CORNER - 0.9;
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
  const running = new Set();
  let root = null; // nothing is built before there is something to show
  let part = {};
  let shown = { state: null, count: 0 };
  let activity = null;
  let visible = true;
  let timer = 0;
  let left = 0; // of the four seconds
  let from = 0;
  let turned = 0; // where the light stopped, in degrees

  const stroke = (color, w, more) => ({ fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', ...more });
  const turning = (node) => {
    node.style.transformBox = 'view-box';
    node.style.transformOrigin = '22px 22px';
    return node;
  };

  function build() {
    const id = `activity-${names += 1}`;
    // The light runs in a dark groove, so it is seen on a white ring too, and is never taken for usage.
    const fade = (name, color, most) => {
      const [x1, y1] = point(radius, -90 - COMET).split(' ');
      return make('linearGradient', { id: `${id}-${name}`, gradientUnits: 'userSpaceOnUse', x1, y1, x2: 22, y2: 22 - radius },
        ...[[0, 0], [0.35, 0.16], [0.7, 0.55], [1, 1]].map(([offset, o]) => make('stop', { offset, 'stop-color': color, 'stop-opacity': o * most })));
    };
    const comet = turning(make('g', { class: 'comet' },
      make('defs', {}, fade('light', '#fff', 1), fade('dark', '#000', 0.9)),
      make('path', { d: arc(radius, -90 - COMET, -90 + 5), ...stroke(`url(#${id}-dark)`, width + 0.6) }),
      make('path', { d: arc(radius, -90 - COMET, -90), ...stroke(`url(#${id}-light)`, width * (small ? 0.8 : 0.66)) })));
    // A ring that closes, with transforms alone: two half circles, each turning into view behind its own edge.
    // They overlap by a hair, or the seam would show.
    const half = (side, a) => {
      const move = turning(make('path', { d: arc(radius, a - 1, a + 181), ...stroke('#fff', width * 0.64), 'stroke-linecap': 'butt' }));
      return [make('g', { 'clip-path': `url(#${id}-${side})` }, move), move];
    };
    const [right, first] = half('r', -90);
    const [left2, second] = half('l', 90);
    const ring = turning(make('g', { class: 'closing' },
      make('defs', {},
        make('clipPath', { id: `${id}-r` }, make('rect', { x: 21.75, y: -8, width: 30.25, height: 60 })),
        make('clipPath', { id: `${id}-l` }, make('rect', { x: -8, y: -8, width: 30.25, height: 60 }))),
      make('circle', { cx: 22, cy: 22, r: radius, class: 'groove', ...stroke('#000', width + 0.8) }), right, left2));
    const glow = make('circle', { cx: 22, cy: 22, r: radius, class: 'glow', ...stroke(AMBER, width) });

    const plate = make('rect', { class: 'plate' });
    const glyph = {
      waiting: make('g', {}),
      done: make('path', { d: `M${-R * 0.42} ${R * 0.03}l${R * 0.3} ${R * 0.31}l${R * 0.54} ${-R * 0.63}`, ...stroke('#04190d', LINE) }),
      error: make('path', { d: `M${-R * 0.33} ${-R * 0.33}L${R * 0.33} ${R * 0.33}M${R * 0.33} ${-R * 0.33}L${-R * 0.33} ${R * 0.33}`, ...stroke('#fff', LINE) }),
      working: make('g', { fill: '#fff' }, ...[-1, 0, 1].map((i) => make('circle', { cx: i * R * 0.48, cy: 0, r: R * 0.17 }))),
    };
    const number = make('text', {
      y: 0, 'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': 9.2, 'font-weight': 700, 'font-family': '-apple-system, system-ui, sans-serif',
    });
    number.style.fontVariantNumeric = 'tabular-nums';
    const inner = make('g', { class: 'badge-in' }, plate, ...Object.values(glyph), number);
    inner.style.transformOrigin = '0 0';
    const badge = make('g', { class: 'activity-badge', transform: `translate(${X.toFixed(2)} ${Y.toFixed(2)})` }, inner);
    part = { comet, ring, groove: ring.querySelector('.groove'), first, second, glow, badge, inner, plate, glyph, number };
    root = make('g', { class: 'activity' }, comet, ring, glow, badge);
    svg.append(root);
  }

  const show = (node, on) => { node.style.display = on ? '' : 'none'; };

  function run(node, frames, options) {
    const a = node.animate(frames, options);
    running.add(a);
    a.finished.then(() => running.delete(a), () => running.delete(a));
    return a;
  }

  function halt() {
    clearTimeout(timer);
    timer = 0;
    for (const a of running) a.cancel();
    running.clear();
  }

  /** The badge in its final shape. */
  function dress(state, count) {
    const many = count > 1 && !small;
    const digits = many ? (count > 9 ? '9+' : String(count)) : '';
    // Tick and cross keep their place and get the number beside them. The light and the dot need no sign of their own.
    const sign = !many || state === 'done' || state === 'error';
    const room = digits.length * 5.4;
    const r = state === 'waiting' && !many ? R * 0.88 : R;
    const wide = 2 * r + (many && sign ? room + 1.4 : Math.max(0, room - 5.4));
    for (const [name, node] of Object.entries(part.glyph)) show(node, sign && name === state);
    const plate = {
      x: -r, y: -r, width: wide, height: 2 * r, rx: state === 'error' ? r * 0.6 : r, stroke: '#000', 'stroke-width': small ? 5 : 4.4, 'paint-order': 'stroke',
      fill: { waiting: AMBER, done: GREEN, error: RED, working: '#45454c' }[state],
    };
    for (const [k, v] of Object.entries(plate)) part.plate.setAttribute(k, v);
    show(part.number, many);
    part.number.textContent = digits;
    part.number.setAttribute('fill', { waiting: '#231500', done: '#04190d' }[state] ?? '#fff');
    part.number.setAttribute('x', sign ? (r * 0.62 + wide - 2 * r + r * 0.72) / 2 : wide / 2 - r);
  }

  const spin = () => run(part.comet, [{ transform: `rotate(${turned}deg)` }, { transform: `rotate(${turned + 360}deg)` }], {
    duration: TURN, iterations: Infinity,
    // The page paints every step itself. Thirty a second, or twenty for a small one, look the same as 120 and cost a fraction.
    easing: `steps(${Math.round(TURN / (small ? 50 : 33))}, end)`,
  });

  function angle() {
    const m = /matrix\(([^,]+), ([^,]+)/.exec(getComputedStyle(part.comet).transform);
    return m ? ((Math.atan2(+m[2], +m[1]) * 180) / Math.PI + 360) % 360 : 0;
  }

  /** Puts everything in its place; news: the state has just begun, so it may arrive with a movement. */
  function draw(news) {
    const { state, count } = shown;
    if (part.comet?.style.display === '' && running.size) turned = angle();
    halt();
    if (!root) {
      if (!state) return;
      build();
    }
    show(root, Boolean(state));
    if (!state) return;
    const still = calm.matches;
    const p = part;
    show(p.comet, state === 'working' && !still);
    show(p.ring, state === 'done');
    show(p.glow, state === 'waiting' && news && !still);
    show(p.badge, state !== 'working' || still || (count > 1 && !small));
    dress(state, count);
    if (!visible) return;

    if (state === 'working' && !still) spin();
    const pop = (delay = 0) => run(p.inner, still ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ transform: 'scale(.2)', opacity: 0 }, { transform: 'scale(1.16)', opacity: 1, offset: 0.62 }, { transform: 'scale(1)', opacity: 1 }],
    { duration: still ? 200 : 360, delay, fill: 'backwards', easing: 'cubic-bezier(.3, 0, .3, 1)' });
    if (state === 'waiting' && news) {
      if (!still) run(p.glow, [{ opacity: 0 }, { opacity: 0.95 }, { opacity: 0 }], { duration: 1150, iterations: 2, fill: 'forwards', easing: 'ease-in-out' });
      pop();
    }
    if (state === 'error' && news) pop();
    if (state === 'done') {
      if (news) {
        left = SEEN_MS;
        pop(still ? 0 : 520);
        if (!still) {
          p.ring.style.transform = `rotate(${turned}deg)`;
          run(p.groove, [{ opacity: 0 }, { opacity: 1 }], { duration: 600, fill: 'backwards' });
          run(p.first, [{ transform: 'rotate(-180deg)' }, { transform: 'rotate(0deg)' }], { duration: 300, easing: 'cubic-bezier(.4, 0, 1, 1)', fill: 'backwards' });
          run(p.second, [{ transform: 'rotate(-180deg)' }, { transform: 'rotate(0deg)' }], { duration: 300, delay: 300, easing: 'cubic-bezier(0, 0, .3, 1)', fill: 'backwards' });
        }
      }
      from = performance.now();
      timer = setTimeout(leave, left);
    }
  }

  function leave() {
    const seen = activity;
    const end = () => {
      if (activity !== seen || shown.state !== 'done') return;
      shown = { state: null, count: 0 };
      draw(false);
      onSeen(seen);
    };
    run(root, [{ opacity: 1 }, { opacity: 0 }], { duration: 420, easing: 'ease-in', fill: 'forwards' }).finished.then(end, () => {});
  }

  /** What is on show counts, not what is there: the host says when its ring is out of sight. */
  function setVisible(on) {
    if (on === visible) return;
    visible = on;
    if (!on && timer) left = Math.max(1200, left - (performance.now() - from));
    draw(false);
  }
  let wanted = true;
  const look = () => setVisible(wanted && !document.hidden);
  const calmer = () => draw(false);
  document.addEventListener('visibilitychange', look);
  calm.addEventListener('change', calmer);

  return {
    /** activity: an entry of item.sessions (or just its state) or null; count: how many are in that state */
    set(next, count = 1) {
      const state = (typeof next === 'string' ? next : next?.state) ?? null;
      const key = (a) => (a && typeof a === 'object' ? `${a.id}|${a.state === 'working' ? '' : a.since}` : a);
      const same = state === shown.state && (state === 'working' || key(next) === key(activity));
      // A tick that has gone does not come back before the list knows that it was seen.
      if (state === 'done' && shown.state === null && key(next) === key(activity)) return;
      activity = next ?? null;
      if (same && count === shown.count) return;
      shown = { state, count: state ? count : 0 };
      if (same) dress(state, count);
      if (same && (state !== 'working' || part.badge.style.display === (count > 1 && !small ? '' : 'none') || calm.matches)) return;
      draw(!same);
    },
    /** false while the ring cannot be seen: nothing runs, and the four seconds wait */
    show(on) {
      wanted = Boolean(on);
      look();
    },
    stop() {
      halt();
      document.removeEventListener('visibilitychange', look);
      calm.removeEventListener('change', calmer);
      root?.remove();
      root = null;
      shown = { state: null, count: 0 };
      activity = null;
    },
  };
}
