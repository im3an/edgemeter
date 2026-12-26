// Everything about Higgsfield that is not the same as for the other rings: how far something is that is being made, the
// finished picture that pops out of the black, and the shelf of pictures in the card. Used by the sidebar, the island
// and the floating ring; none of it knows where it is.
import { svg } from './icons.js';
import { POP, boxArcs, boxDistance, bridge, pictureSize } from '../motion/media-shape.js';
import { clamp, lerp, smooth } from '../motion/shape.js';
import { Spring } from '../motion/spring.js';

const STAY_MS = 6000; // the picture is out
const AFTER_MS = 1600; // and this long after somebody has had the pointer on it
const LATE_MS = 60e3; // something in the way for longer than this: the card has it, nobody needs to be told any more
const LOAD_MS = 2600; // for a thumbnail that takes its time; then a plain tile goes out
const FLASH_MS = 620; // the ring stays closed
const STACK = 3;
const SEEDLING = POP.seed + 3; // how deep inside the wall it starts
const MOST = 0.95; // the ring never says that something is done before it is

export const isMedia = (item) => item?.kind === 'higgsfield';

/* ------------------------------------------------------------------ words */

const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const NOUN = { image: 'image', video: 'video', audio: 'sound', '3d': '3D model' };
const ONE = { image: 'an image', video: 'a video', audio: 'a sound', '3d': 'a 3D model' };
const capital = (s) => s[0].toUpperCase() + s.slice(1);

/** 1,840 · from a million on 1.2M */
export function credits(item) {
  const n = item?.credits?.left;
  if (!Number.isFinite(n)) return '–';
  return n >= 1e6 ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n) : whole.format(Math.floor(n));
}
/** "Making a video" · "Making 3 images" */
export function making(item) {
  const all = item?.making ?? [];
  if (!all.length) return '';
  const same = all.every((x) => x.type === all[0].type);
  if (all.length === 1) return all.every((x) => x.state === 'queued') ? `${capital(ONE[all[0].type] ?? 'something')} waits` : `Making ${ONE[all[0].type] ?? 'something'}`;
  return `Making ${all.length} ${same ? `${NOUN[all[0].type] ?? 'thing'}s` : 'things'}`;
}
/** What is left, rounded so that it does not fidget. null = nobody knows. */
function remaining(job, now) {
  if (job.state === 'queued' || !(job.expect > 0)) return null;
  return (job.since + job.expect - now) / 1000;
}
/** "about 40 s left": worked out from earlier ones, so it says "about". */
export function timeLeft(job, now) {
  if (job.state === 'queued') return 'waiting in line';
  const s = remaining(job, now);
  if (s === null) return `for ${age(now - job.since)}`;
  if (s < -job.expect / 4000) return 'takes longer than usual';
  if (s < 6) return 'a few seconds left';
  return s > 95 ? `about ${Math.round(s / 60)} min left` : `about ${Math.ceil(s / 5) * 5} s left`;
}
/** The same for the island: "~40 s", or nothing when there is nothing to say. */
export function shortLeft(item, now) {
  const next = first(item, now);
  const s = next && remaining(next, now);
  if (!s || s < 6) return '';
  return s > 95 ? `~${Math.round(s / 60)} min` : `~${Math.ceil(s / 5) * 5} s`;
}
const age = (ms) => (ms < 60e3 ? `${Math.max(1, Math.floor(ms / 5000) * 5)} s` : `${Math.floor(ms / 60e3)} min`);
const ago = (at, now) => {
  const m = Math.floor((now - at) / 60e3);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.floor(m / 60)} h ago` : `${Math.floor(m / 1440)} days ago`;
};
/** "Image is ready" · "3 results are ready" */
export const madeText = (list) => (list.length === 1 ? `${capital(NOUN[list[0].type] ?? 'result')} is ready` : `${list.length} results are ready`);
/** What the ring says to VoiceOver. */
export function describeMedia(item) {
  const parts = [item.name];
  if (item.credits) parts.push(`${credits(item)} credits left`);
  if (item.making?.length) parts.push(making(item));
  if (item.message && ['error', 'setup', 'warn', 'over'].includes(item.status)) parts.push(item.message);
  return parts.join(', ');
}

/* ------------------------------------------------------------------ how far it is */

/** 0..MOST: quick at first and then ever slower. Two thirds of the ring when half the usual time is over. */
export function progress(job, now) {
  if (job.state === 'queued' || !(job.expect > 0)) return null;
  const x = Math.max(0, now - job.since) / job.expect;
  return MOST * (1 - Math.exp(-2 * x));
}
/** Of several, the one that will be ready first. */
function first(item, now) {
  let best = null;
  for (const job of item?.making ?? []) {
    const s = remaining(job, now);
    if (s !== null && (best === null || s < best.s)) best = { job, s };
  }
  return best?.job ?? null;
}

/**
 * The ring of an item that makes something. It shows how much is used up; while something is being made it shows how far
 * that is; when it is done it closes, waits a moment and goes back.
 *   update(item, now, seen)   a new snapshot. Returns { started: bool, finished: [results], failed: bool }; nothing for the first one
 *   pct                       what the ring shows, or null: as usual
 *   mark                      for createActivityMark: 'working' while it is being made, 'error' until read()
 *   pace(now)                 ms until the ring has moved by half a pixel, or null while it stands still
 *   tick(now) · step(dt)      step returns true while something moves
 */
export class Gauge {
  constructor({ calm = () => false, onClosed = () => {} } = {}) {
    this.x = new Spring(0, { rest: 0.02 });
    this.calm = calm;
    this.onClosed = onClosed; // the ring is full
    this.phase = 'rest'; // 'rest' | 'make' | 'full' | 'back'
    this.known = null;
    this.failed = null;
    this.hold = 0;
    this.item = null;
  }

  get pct() { return this.phase === 'rest' ? null : this.x.x; }

  get mark() {
    if (this.item?.making?.length) return { state: 'working', id: 'making' };
    return this.failed ? { state: 'error', id: this.failed } : null;
  }

  /** On its way to being full: the picture waits for that. */
  get closing() { return this.phase === 'full' && !this.told && this.x.x < 88; }

  /** The job the ring stands for has no known end: the ring stays empty and only the light goes round. */
  get open() { return this.phase === 'make' && this.goal === null; }

  read() { this.failed = null; }

  update(item, now) {
    const before = this.item;
    this.item = item;
    const over = new Set((item.results ?? []).map((r) => r.id));
    // `live`: finished while EdgeMeter was watching. What was made before that is no news.
    const fresh = this.known ? (item.results ?? []).filter((r) => r.live && !this.known.has(r.id)) : [];
    this.known = new Set([...(this.known ?? []), ...over]);
    const finished = fresh.filter((r) => r.state === 'done');
    const failed = fresh.find((r) => r.state !== 'done');
    if (failed) this.failed = failed.id;
    const started = (item.making ?? []).some((x) => !(before?.making ?? []).some((y) => y.id === x.id));
    if (started) this.failed = null; // a new try
    if (finished.length && this.phase !== 'full') {
      if (this.phase === 'rest') this.x.jump(item.pct ?? 0);
      this.phase = 'full';
      this.hold = FLASH_MS / 1000;
      this.x.to(100, 0.36, 1);
      if (this.calm()) this.x.jump();
      this.told = false;
    } else if (this.phase !== 'full') this.aim(now);
    return { started, finished, failed: Boolean(failed) };
  }

  aim(now) {
    const { item } = this;
    const busy = Boolean(item.making?.length);
    this.goal = busy ? first(item, now) : null;
    if (busy) {
      if (this.phase === 'rest') this.x.jump(item.pct ?? 0);
      this.phase = 'make';
      const p = this.goal ? 100 * progress(this.goal, now) : 0;
      // Another job than before: the ring runs to its place. The same one: it is there already.
      if (Math.abs(p - this.x.x) > 1.5) this.x.to(p, 0.5, 1); else this.x.jump(p);
    } else if (this.phase !== 'rest') {
      this.phase = 'back';
      this.x.to(item.pct ?? 0, 0.6, 1);
    }
    if (this.calm()) this.x.jump();
  }

  tick(now) { if (this.phase === 'make') this.aim(now); }

  pace(now) {
    if (this.phase !== 'make' || !this.goal) return null;
    const left = MOST - progress(this.goal, now);
    const speed = (left * 2 * 126) / this.goal.expect; // px per ms along the ring
    return clamp(0.4 / Math.max(1e-6, speed), 90, 1000);
  }

  step(dt) {
    let moving = this.x.step(dt);
    if (this.phase === 'full') {
      moving = true;
      if (this.x.x > 99.4) {
        if (!this.told) { this.told = true; this.onClosed(); }
        this.hold -= dt;
        if (this.hold <= 0) { this.phase = 'make'; this.aim(Date.now()); }
      }
    } else if (this.phase === 'back' && !moving) this.phase = 'rest';
    return moving;
  }
}

/* ------------------------------------------------------------------ one picture */

const el = (tag, className, ...children) => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
};
const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
function put(node, name, value) {
  const seen = (node.edgeSeen ??= {});
  if (seen[name] === value) return;
  seen[name] = value;
  node.style[name] = value;
}

const SIGN = {
  video: 'M5.6 3.7v8.6l7-4.3Z',
  audio: 'M2.6 6.6v2.8M5.3 4.4v7.2M8 2.6v10.8M10.7 5v6M13.4 6.8v2.4',
  '3d': 'M8 1.9 13.4 5v6L8 14.1 2.6 11V5ZM2.6 5 8 8.1 13.4 5M8 8.1v6',
  image: 'M2.2 12.4 6 7.6l2.7 3.2 1.9-2.1 3.2 3.7M10.6 5.4h.01',
  failed: 'M4.6 4.6l6.8 6.8M11.4 4.6l-6.8 6.8',
};
function sign(name, size) {
  const filled = name === 'video';
  return svg('svg', { viewBox: '0 0 16 16', width: size, height: size, 'aria-hidden': 'true', class: `sign ${name}` },
    svg('path', filled ? { d: SIGN[name], fill: 'currentColor', stroke: 'currentColor', 'stroke-width': 1.4, 'stroke-linejoin': 'round' }
      : { d: SIGN[name] ?? SIGN.image, fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'failed' ? 2 : 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}
const cleanName = (r) => `${(r.title || NOUN[r.type] || 'picture').replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 60) || 'picture'}`;

/**
 * A thumbnail: a click opens the file, a drag takes the file itself along, a right click asks for more.
 * on = { open(result), menu(result), drag(result) }
 */
function createThumb({ edge, on, tab = false }) {
  const pic = el('img');
  pic.alt = '';
  pic.draggable = false;
  pic.decoding = 'async';
  const node = el('div', 'media-thumb', pic);
  node.setAttribute('role', 'button');
  node.draggable = true;
  if (tab) node.tabIndex = 0; else node.setAttribute('aria-hidden', 'true');
  let result = null;
  let badge = null;
  node.addEventListener('click', (e) => { e.stopPropagation(); on.open(result); });
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); on.menu(result); });
  node.addEventListener('keydown', (e) => {
    if (!['Enter', ' '].includes(e.key) || e.target !== node) return;
    e.preventDefault();
    e.stopPropagation();
    on.open(result);
  });
  node.addEventListener('dragstart', (e) => {
    if (result.state !== 'done' || !result.ready) { e.preventDefault(); return; }
    if (edge.dragsInPage) { // the preview page: the browser drags the little picture
      e.dataTransfer.effectAllowed = 'copy';
      const type = /^data:([^,;]+)/.exec(result.thumb ?? '')?.[1];
      if (type) e.dataTransfer.setData('DownloadURL', `${type}:${cleanName(result)}.${type.split('/')[1].replace(/\W.*/, '')}:${pic.src}`);
      e.dataTransfer.setData('text/plain', cleanName(result));
      e.dataTransfer.setDragImage(pic, pic.offsetWidth / 2, pic.offsetHeight / 2);
    } else {
      e.preventDefault(); // the system takes over, with the real file. No pointer event comes back from it
      edge.dragMedia?.(result.id);
    }
    on.drag(result);
  });
  return {
    node,
    get result() { return result; },
    set(next, now) {
      const was = result;
      result = next;
      const plain = next.state !== 'done' ? 'failed' : next.thumb ? null : next.type;
      const kind = plain ?? (next.type === 'image' ? null : next.type);
      if (kind !== badge) {
        badge = kind;
        node.querySelector('.sign')?.remove();
        if (kind) node.append(sign(kind, plain ? 18 : 11));
      }
      node.dataset.state = next.state;
      node.toggleAttribute('data-plain', Boolean(plain));
      node.toggleAttribute('data-loading', next.state === 'done' && !next.ready);
      if (next.thumb !== was?.thumb) { if (next.thumb) pic.src = next.thumb; else pic.removeAttribute('src'); }
      pic.hidden = !next.thumb;
      const what = capital(NOUN[next.type] ?? 'result');
      const full = next.state === 'done' ? `${next.title || what} (${what.toLowerCase()}, ${ago(next.at, now)})` : `${next.title || what}: ${next.message || (next.state === 'blocked' ? 'not allowed' : 'failed')}`;
      if (node.title !== full) node.title = full;
      if (tab) node.setAttribute('aria-label', `${full}${next.state === 'done' ? '. Click to open, drag to take the file along' : ''}`);
    },
    /** Resolves when the picture can be painted; false when there is none. */
    ready: () => (result.thumb ? pic.decode().then(() => true, () => false) : Promise.resolve(false)),
    ratio: () => (pic.naturalWidth > 0 && pic.naturalHeight > 0 ? pic.naturalWidth / pic.naturalHeight : 1),
  };
}

/** Opens a result and tells what went wrong, if something did. */
async function openResult(edge, result, how, say) {
  let answer;
  try {
    answer = await edge.openMedia?.(result.id, how);
  } catch (error) {
    answer = { ok: false, message: String(error?.message ?? error) };
  }
  if (answer?.ok === false) say(answer.message || 'That did not work.');
  else if (how === 'copy' && answer) say('Copied');
}

/* ------------------------------------------------------------------ the picture that pops out */

/**
 * createPop({ layer, edge, calm, wake, later, cancel, say, more, onEvent, spread })
 *   layer    a positioned element without a size, above the black. Its origin is the origin of the outline
 *   later    (fn, ms) -> id and cancel(id): timers that follow slow motion
 *   say(message)   a click did not work   ·   more(result)   a right click
 *   onEvent('out' | 'in', speed)   it leaves the wall · it is back inside: the body answers with a small jolt
 *   spread   'across' = several lie beside each other along the wall when the pointer comes, 'away' = one behind the other,
 *            closer together when there is no room (at.far: how far from the origin they may reach)
 * offer(results)        finished just now, newest first. One whose file is still loading waits here for it
 * update(results)       a thumbnail has arrived
 * step(dt, at)          at = { chain, wall, along, dir, lo, hi, may, ready, map }: outline, where the wall is, where the middle of the
 *                       picture belongs on it, the way out, the room beside it, whether it may be out now, whether the body
 *                       has made itself ready for it, and how a point of the outline becomes one of the layer
 * outlines()            to be written into the same path as the body
 * wants()               it is out or would like to be: the body gets ready
 * distance(x, y)        from what is out, Infinity while nothing is
 * hover(yes) · put()    the pointer is on it · back in at once
 */
export function createPop({ layer, edge, calm, wake, later, cancel, say, more, onEvent = () => {}, spread = 'across' }) {
  const s = {
    gap: new Spring(-SEEDLING, { rest: 0.02 }),
    along: new Spring(0),
    w: new Spring(78),
    h: new Spring(78),
    fan: new Spring(0, { rest: 0.003 }),
    wide: new Spring(0, { rest: 0.003 }),
    seen: new Spring(0, { rest: 0.004 }), // without motion it fades
  };
  let queue = []; // { result, thumb, ready, since }
  let cards = []; // the ones that are out, the newest first
  let again = false; // called back before anybody could have seen them
  let out = false; // where it is going
  let hovered = false;
  let held = false; // a finger has asked for it
  let timer = null;
  let shownFor = 0; // seconds
  let box = null;
  let arcs = [];
  let last = null;

  const on = {
    open(result) {
      if (cards.length > 1 && s.wide.target === 0 && !hovered) { hold(); return; } // a finger on the stack: first they come apart
      shownFor = 9; // seen, whatever goes on now
      openResult(edge, result, 'file', say);
    },
    menu(result) { shownFor = 9; more(result); },
    drag() { shownFor = 9; hovered = false; held = false; rest(STAY_MS); }, // whatever happens to the pointer now, it goes back in by itself
  };
  function hold() { held = true; rest(STAY_MS); wake(); }

  function offer(results) {
    for (const result of results.toReversed()) {
      const thumb = createThumb({ edge, on });
      thumb.set(result, Date.now());
      const card = { id: result.id, result, thumb, ready: false, since: Date.now(), w: 78, h: 78, x: new Spring(0), y: new Spring(0), k: new Spring(1, { rest: 0.002 }), turn: new Spring(0), show: new Spring(0, { rest: 0.004 }) };
      queue.push(card);
      load(card);
    }
  }
  async function load(card) {
    if (!card.result.ready) return; // update() comes back to it
    if (card.asked === undefined) card.since = Date.now(); // the file may have taken minutes: it is not late, it is here
    const mine = (card.loads = (card.loads ?? 0) + 1);
    card.asked = card.result.thumb;
    const slow = new Promise((done) => { setTimeout(done, card.result.thumb ? LOAD_MS : LOAD_MS * 1.6, 'late'); });
    const there = card.result.thumb ? await Promise.race([card.thumb.ready(), slow]) : await slow;
    if (card.ready || mine !== card.loads) return; // a newer picture is on its way
    Object.assign(card, pictureSize(there === true ? card.thumb.ratio() : 1));
    Object.assign(card.thumb.node.style, { width: `${card.w}px`, height: `${card.h}px`, margin: `${-card.h / 2}px 0 0 ${-card.w / 2}px` });
    card.ready = true;
    wake();
  }
  function update(results) {
    for (const card of [...queue, ...cards]) {
      const next = results.find((r) => r.id === card.id);
      if (!next) continue;
      card.result = next;
      card.thumb.set(next, Date.now());
      if (!card.ready && next.ready && (card.asked === undefined || (next.thumb && next.thumb !== card.asked))) load(card);
    }
  }

  function rest(ms) {
    timer = cancel(timer);
    if (hovered) return;
    timer = later(() => { timer = null; held = false; away(); }, ms);
  }
  function away() {
    if (!out) return;
    out = false;
    timer = cancel(timer);
    wake();
  }
  function hover(yes) {
    if (yes === hovered || !cards.length) return;
    hovered = yes;
    if (yes) shownFor = 9;
    if (yes) { timer = cancel(timer); if (!out && s.gap.x > -4) out = true; } else if (out) rest(AFTER_MS);
    wake();
  }

  /** From the queue to the outside. One that comes while others are out takes the place in front. */
  function next(at) {
    queue = queue.filter((c) => (c.result.ready ? Date.now() - c.since < LATE_MS : !c.result.message));
    if (!at.may || !at.ready || !queue.some((c) => c.ready)) return;
    const ready = queue.filter((c) => c.ready);
    queue = queue.filter((c) => !c.ready);
    for (const card of ready) {
      layer.append(card.thumb.node);
      cards.unshift(card);
      card.k.jump(cards.length > 1 ? 0.72 : 1);
      card.show.jump(cards.length > 1 ? 0 : 1).to(1, 0.2, 1);
    }
    while (cards.length > STACK) cards.pop().thumb.node.remove();
    s.w.to(cards[0].w, 0.36, 0.8);
    s.h.to(cards[0].h, 0.36, 0.8);
    if (s.gap.x <= -SEEDLING + 0.5) { s.along.jump(at.along); s.w.jump(); s.h.jump(); onEvent('out', 0); }
    shownFor = 0;
    again = false;
    out = true;
    for (const [i, c] of cards.entries()) c.thumb.node.style.zIndex = String(STACK - i);
    if (timer !== null) rest(STAY_MS);
    if (calm()) s.gap.jump(POP.gap);
  }

  /** Where the pictures behind the first one lie: a loose pile, or side by side when somebody looks. */
  function arrange(at) {
    const [front] = cards;
    const [dx, dy] = at.dir;
    const across = dx ? 'h' : 'w';
    const long = dx ? 'w' : 'h';
    let before = -front[across] / 2;
    let after = front[across] / 2;
    let far = front[long] / 2;
    const middle = s.along.target;
    // Too long for the room: each lies a little over the one behind it.
    const over = at.wall + POP.gap + POP.frame + cards.reduce((sum, c, i) => sum + (i ? 14 : 0) + c[long], 0) + POP.frame - (at.far ?? Infinity);
    const tight = cards.length > 1 ? Math.max(0, over) / (cards.length - 1) : 0;
    cards.forEach((c, i) => {
      if (i === 0) { c.to = { x: 0, y: 0, k: 1, turn: 0 }; return; }
      const side = i % 2 ? 1 : -1;
      const k = 1 - 0.05 * i;
      // One that is longer than the first sticks out on the far side, never towards the neck.
      const pile = { p: 5 + 3 * i + Math.max(0, (c[long] * k - front[long]) / 2), q: side * 5, k, turn: side * (3 + 2.5 * i) };
      let row;
      if (spread === 'away') { row = { p: far + 14 + c[long] / 2 - i * tight, q: 0 }; far += 14 + c[long]; } else {
        const size = c[across] + 14;
        const down = side > 0 ? middle + after + size + 4 <= at.hi : !(middle + before - size - 4 >= at.lo);
        const q = down ? after + 14 + c[across] / 2 : before - 14 - c[across] / 2;
        if (down) after = q + c[across] / 2; else before = q - c[across] / 2;
        row = { p: 0, q };
      }
      const w = s.wide.x;
      const f = s.fan.x;
      const p = lerp(pile.p * f, row.p, w);
      const q = lerp(pile.q * f, row.q, w);
      c.to = { x: p * dx + (dx ? 0 : q), y: p * dy + (dx ? q : 0), k: lerp(lerp(0.88, pile.k, f), 1, w), turn: pile.turn * f * (1 - w) };
    });
  }

  function step(dt, at) {
    last = at;
    if (queue.length) next(at);
    if (!cards.length) { arcs = []; box = null; return false; }
    if (out && !at.may) { // something more important: back in. If nobody could have seen it yet, it comes again
      again = shownFor < 1.2;
      away();
    } else if (!out && again && at.may) { again = false; out = true; }
    const still = calm();
    if (still) {
      s.seen.to(out ? 1 : 0, 0.2, 1);
      s.gap.jump(POP.gap);
      s.fan.jump(1);
      s.wide.jump(cards.length > 1 && (hovered || held) ? 1 : 0);
      s.along.jump(at.along);
    } else {
      s.seen.jump(1);
      s.gap.to(out ? POP.gap : -SEEDLING, out ? 0.6 : 0.4, out ? 0.56 : 1);
      s.fan.to(out && s.gap.x > 4 ? 1 : 0, out ? 0.45 : 0.14, out ? 0.6 : 1);
      s.wide.to(out && cards.length > 1 && (hovered || held) && s.gap.x > 4 ? 1 : 0, out ? 0.42 : 0.16, out ? 0.74 : 1);
      s.along.to(at.along, 0.4, 0.9);
    }
    const speed = s.gap.v;
    let moving = false;
    for (const x of Object.values(s)) if (x.step(dt)) moving = true;
    if (out && s.gap.x > POP.gap * 0.6) {
      if (timer === null && !hovered) rest(STAY_MS);
      shownFor += dt;
    }

    const [front] = cards;
    const [dx, dy] = at.dir;
    // It grows on its way out. The corners do not: they are as round as they will be from the first moment.
    const t = clamp((s.gap.x + SEEDLING) / (SEEDLING + POP.gap), 0, 1);
    const w = lerp(POP.seed, s.w.x + 2 * POP.frame, t);
    const h = lerp(POP.seed, s.h.x + 2 * POP.frame, t);
    const reach = at.wall + s.gap.x + (dx ? w : h) / 2;
    const half = (dx ? h : w) / 2;
    const along = at.hi - at.lo > 2 * half ? clamp(s.along.x, at.lo + half, at.hi - half) : (at.lo + at.hi) / 2;
    box = dx ? { x: dx * reach, y: along, w, h } : { x: along, y: dy * reach, w, h };

    if (!out && (still ? s.seen.x < 0.01 : s.gap.x <= -SEEDLING + 0.6)) {
      gone(speed);
      return true; // the body goes back to its own shape
    }
    if (still) arcs = [];
    else {
      const neck = bridge(at.chain(), box, at.dir);
      arcs = neck ? [boxArcs(box), neck.arcs] : s.gap.x > 0 ? [boxArcs(box)] : [];
    }
    arrange(at);
    const shown = still ? s.seen.x : smooth(0.42, 0.86, t);
    cards.forEach((c, i) => {
      for (const k of ['x', 'y', 'k', 'turn']) {
        if (still || (i > 0 && !s.fan.done)) c[k].jump(c.to[k]); else c[k].to(c.to[k], 0.36, k === 'k' ? 0.7 : 0.82);
        if (c[k].step(dt)) moving = true;
      }
      if (still) c.show.jump(1); else if (c.show.step(dt)) moving = true;
      const [x, y] = at.map(box.x + c.x.x, box.y + c.y.x);
      const fit = Math.min((w - 2 * POP.frame) / front.w, (h - 2 * POP.frame) / front.h);
      const { node } = c.thumb;
      put(node, 'transform', `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${(c.turn.x * (at.mirror ? -1 : 1)).toFixed(2)}deg) scale(${((i ? lerp(0.5, 1, t) : fit) * c.k.x).toFixed(4)})`);
      put(node, 'opacity', (shown * c.show.x * (i > 0 && !still ? smooth(0.05, 0.4, s.fan.x) : 1)).toFixed(3));
      put(node, 'pointerEvents', out && shown > 0.6 && (i === 0 || s.wide.x > 0.5) ? 'auto' : 'none');
    });
    return moving || (at.may && queue.some((c) => c.ready));
  }

  function gone(speed) {
    for (const c of cards) c.thumb.node.remove();
    if (again) queue.unshift(...cards.toReversed());
    again = false;
    cards = [];
    arcs = [];
    box = null;
    hovered = held = false;
    timer = cancel(timer);
    s.gap.jump(-SEEDLING);
    for (const k of ['fan', 'wide', 'seen']) s[k].jump(0);
    onEvent('in', Math.abs(speed));
    wake();
  }

  function distance(x, y) {
    if (!box || !cards.length || s.gap.x < -8) return Infinity;
    let best = boxDistance(box, x, y);
    // From the wall to the picture, so that the way there does not lead outside.
    if (last) {
      const [dx, dy] = last.dir;
      const from = { x: dx ? dx * (last.wall + POP.gap / 2) : box.x, y: dy ? dy * (last.wall + POP.gap / 2) : box.y, w: dx ? POP.gap + 6 : 26, h: dx ? 26 : POP.gap + 6, r: 4 };
      best = Math.min(best, boxDistance(from, x, y));
    }
    for (const c of cards.slice(1)) best = Math.min(best, boxDistance({ x: box.x + c.x.x, y: box.y + c.y.x, w: c.w + 8, h: c.h + 8 }, x, y));
    return best;
  }

  return {
    offer, update, step, hover, distance,
    outlines: () => arcs,
    wants: () => out || s.gap.x > -18 || queue.some((c) => c.ready),
    waiting: () => queue.some((c) => c.ready),
    put: away,
    busy: () => cards.length > 0,
    /** All of it at once and without a movement, because the place it came out of is gone. */
    clear() { queue = []; again = false; if (cards.length) { out = false; gone(0); } },
    destroy() { timer = cancel(timer); queue = []; for (const c of cards) c.thumb.node.remove(); cards = []; },
    inspect: () => ({ out, hovered, gap: s.gap.x, wide: s.wide.x, cards: cards.map((c) => c.id), queue: queue.map((c) => c.id), box }),
  };
}

/* ------------------------------------------------------------------ the shelf in the card */

const ACTS = [['folder', 'In Finder', 'Show in Finder'], ['copy', 'Copy', 'Copy'], ['web', 'Higgsfield', 'Open Higgsfield']];
const HEAD = 34;
const JOB = 18;
const JOBS = 3;

/**
 * createShelf({ edge, cols, rows, cell, gap, say, resized }) -> { node, update(item, now) -> height, tick(now), choose(id), reset() }
 * Credits, what is being made, and the results as thumbnails. Its height is worked out, never measured.
 */
export function createShelf({ edge, cols, rows = 2, cell, gap, say, resized = () => {}, still = false }) {
  const left = el('b');
  const unit = el('span');
  const head = el('div', 'shelf-head', left, unit);
  const jobs = el('div', 'shelf-jobs');
  const grid = el('div', 'shelf-grid');
  const empty = el('p', 'shelf-empty');
  const title = el('p');
  const acts = ACTS.map(([how, label, full]) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.setAttribute('aria-label', full);
    b.title = full;
    b.addEventListener('click', () => { const r = item?.results?.find((x) => x.id === chosen); if (r) openResult(edge, r, how, say); });
    return b;
  });
  const menu = el('div', 'shelf-menu', title, el('div', '', ...acts));
  menu.hidden = true;
  const node = el('div', 'shelf', head, jobs, grid, empty, menu);
  node.style.setProperty('--cell', `${cell}px`);
  node.style.setProperty('--gap', `${gap}px`);
  node.style.setProperty('--cols', cols);
  let item = null;
  let chosen = null;
  let thumbs = [];
  let height = 0;
  const on = {
    open: (r) => (r.state === 'done' ? openResult(edge, r, 'file', say) : choose(r.id)),
    menu: (r) => choose(chosen === r.id ? null : r.id),
    drag() {},
  };

  function choose(id) {
    chosen = id;
    lay(Date.now());
    resized();
  }

  function lay(now) {
    text(left, credits(item));
    text(unit, planText(item));
    head.hidden = !item.credits;
    let h = item.credits ? HEAD : 4;
    const list = (item.making ?? []).slice(0, JOBS);
    const over = (item.making ?? []).length - list.length;
    while (jobs.children.length > list.length) jobs.lastChild.remove();
    while (jobs.children.length < list.length) jobs.append(el('div', 'shelf-job', el('i'), el('span'), el('small')));
    jobs.hidden = !list.length;
    if (list.length) h += 7 + JOB * list.length;
    list.forEach((job, i) => {
      const [, name] = jobs.children[i].children;
      text(name, i === JOBS - 1 && over > 0 ? `and ${over + 1} more` : `${capital(NOUN[job.type] ?? 'Something')}`);
      jobs.children[i].title = `${job.title || capital(NOUN[job.type] ?? '')}${job.model ? ` · ${job.model}` : ''}`;
    });
    tick(now);
    const all = (item.results ?? []).slice(0, cols * rows);
    if (chosen && !all.some((r) => r.id === chosen)) chosen = null;
    const old = new Map(thumbs.map((t) => [t.result.id, t]));
    thumbs = all.map((r) => {
      const t = old.get(r.id) ?? createThumb({ edge, on, tab: !still });
      t.set(r, now);
      t.node.classList.toggle('chosen', r.id === chosen);
      return t;
    });
    if (thumbs.length !== grid.children.length || thumbs.some((t, i) => grid.children[i] !== t.node)) grid.replaceChildren(...thumbs.map((t) => t.node));
    grid.hidden = !all.length;
    if (all.length) { const n = Math.ceil(all.length / cols); h += 9 + n * cell + (n - 1) * gap; }
    empty.hidden = Boolean(all.length || list.length);
    text(empty, 'What you make next appears here.');
    if (!empty.hidden) h += 20;
    menu.hidden = chosen === null;
    if (chosen) {
      const r = all.find((x) => x.id === chosen);
      text(title, resultText(r));
      acts[0].hidden = acts[1].hidden = r.state !== 'done' || !r.ready;
      h += 42;
    }
    height = h;
    return h;
  }
  function tick(now) {
    if (!item) return;
    (item.making ?? []).slice(0, JOBS).forEach((job, i) => { const row = jobs.children[i]; if (row) text(row.lastChild, timeLeft(job, now)); });
  }

  return {
    node,
    update(next, now) { item = next; return lay(now); },
    tick, choose,
    get height() { return height; },
    /** For somebody who opens the card: nothing is chosen any more. */
    reset() { if (chosen !== null) { chosen = null; lay(Date.now()); } },
  };
}

/**
 * The newest pictures in one row, for the small card of a floating ring. createStrip({ edge, cells, say, chose })
 *   -> { node, acts, update(item, now) -> how many, choose(result | null) }     acts = what can be done with the chosen one
 */
export function createStrip({ edge, cells, say, chose }) {
  const node = el('div', 'media-strip');
  let chosen = null;
  let thumbs = [];
  const acts = el('div', 'media-acts', ...ACTS.map(([how, label, full]) => {
    const b = el('button', '', label);
    b.type = 'button';
    b.tabIndex = -1;
    b.setAttribute('aria-label', full);
    b.title = full;
    b.addEventListener('click', (e) => { e.stopPropagation(); if (chosen) openResult(edge, chosen, how, say); });
    return b;
  }));
  const on = {
    open: (r) => (r.state === 'done' ? openResult(edge, r, 'file', say) : choose(r)),
    menu: (r) => choose(chosen?.id === r.id ? null : r),
    drag() {},
  };
  function mark() {
    for (const t of thumbs) t.node.classList.toggle('chosen', t.result.id === chosen?.id);
    acts.children[0].hidden = acts.children[1].hidden = chosen?.state !== 'done' || !chosen?.ready;
  }
  function choose(r) { chosen = r; mark(); chose(r); }
  return {
    node, acts, choose,
    get chosen() { return chosen; },
    update(item, now) {
      const all = (item.results ?? []).slice(0, cells);
      const old = new Map(thumbs.map((t) => [t.result.id, t]));
      thumbs = all.map((r) => { const t = old.get(r.id) ?? createThumb({ edge, on }); t.set(r, now); return t; });
      if (thumbs.length !== node.children.length || thumbs.some((t, i) => node.children[i] !== t.node)) node.replaceChildren(...thumbs.map((t) => t.node));
      if (chosen) chosen = all.find((r) => r.id === chosen.id) ?? null;
      mark();
      return all.length;
    },
  };
}
/** What the small card says about a result. */
export const resultText = (r) => (r.state === 'done' ? r.title || capital(NOUN[r.type] ?? 'Result') : r.message || 'It could not be made.');
/** How long what is being made still takes, in one line. */
export const nextText = (item, now) => { const job = first(item, now) ?? item.making?.[0]; return job ? timeLeft(job, now) : ''; };
export const planText = (item) => `credits left${item.credits?.plan ? ` · ${capital(item.credits.plan)}` : ''}`;

/** One timer for what changes by itself while something is being made. next() -> ms or null, run() paints it. */
export function createPulse(next, run) {
  let id = null;
  function arm() {
    clearTimeout(id);
    id = null;
    const ms = next();
    if (ms !== null) id = setTimeout(() => { id = null; run(); arm(); }, ms);
  }
  return { arm, stop() { clearTimeout(id); id = null; }, running: () => id !== null };
}
