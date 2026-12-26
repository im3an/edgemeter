// The notch mode: the black of the notch is the material. State, pointer and keyboard, and one frame function that
// turns springs into pixels. Same public interface as sidebar.js, whose texts it shares.
import { applyTheme, themed } from '../../shared/themes.js';
import { activityAge, activityText, createActivityMark } from '../parts/activity-mark.js';
import { createGestures, isNotched } from '../parts/gestures.js';
import { chartIcon, gearIcon, pinIcon, providerIcon, svg } from '../parts/icons.js';
import { Gauge, createPop, createPulse, createShelf, credits, isMedia, madeText, making, shortLeft } from '../parts/media.js';
import { NOTCH, distanceTo, layout, readNotch, restShape, silhouette, textWidth, toPath, wideShoulder } from '../motion/notch-shape.js';
import { clamp, lerp, smooth } from '../motion/shape.js';
import { condense, describe, extraLine, money, paceLine, peekText, percent, resetTime, sparkPath, tokens } from './sidebar.js';
import { Spring, Ticker } from '../motion/spring.js';
import { BLOB_R, chainOf, pathOf } from '../motion/tear-shape.js';
import { createTear } from '../motion/tear.js';
import { chipsKey, createChip, loadMarks, projectsBySession } from '../parts/project-chip.js';

const MAX_RINGS = 12;
const GRACE_MS = 400; // pointer left: wait before flowing back
const DWELL_MS = 90; // the pointer has to mean it: the menu bar is a busy road
const FAST = 0.55; // px/ms: faster than this it is only passing through
const FIRST_CARD_MS = 300; // the tray gets to arrive before a card follows
const AIM_MS = 170; // on the way down to the card: do not switch to the ring it brushes
const INTRO_MS = 8000;
const PEEK_MS = 4500;
const LINGER_MS = 2200;
const HELLO_MS = 750;
const CALL_MS = 480;
const DONE_MS = 4000; // the check of a finished session, as long as the one of activity-mark.js
const UNANSWERED_MS = 30e3;
const TAP_SLOP = 10;
const RING_LENGTH = 2 * Math.PI * 20;
const PERIODS = ['today', '7d', '30d', 'month'];
const PERIOD_NAMES = { today: 'Today', '7d': '7 days', '30d': '30 days', month: 'Month' };
const SHORT = { 'claude-code': 'Claude', 'gemini-cli': 'Gemini' };
const DOWN = [0, 1];
const TOLD_MS = 3200; // how long the ear says what is being made before only the time stays
const GUESTS = new Set(['prompt', 'mcp', 'project', 'board']); // panels that go back to where they were called from
const AHEAD = new Set(['insights', 'project', 'board']); // panels that read something first: drawn unseen, before the outline moves
const BOARD_W = 480; // room for two columns
const NEAR_OPENS = 0.3; // a floating ring this close: the tray comes out to take it

/* ------------------------------------------------------------------ small things */

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
const button = (className, ...children) => { const b = el('button', className, ...children); b.type = 'button'; return b; };
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setAttr = (node, name, value) => {
  if (value === null || value === undefined || value === false) node.removeAttribute(name);
  else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
};
/** Writes only what changed: rewriting the same value still makes a browser repaint, WebKit above all. */
function put(node, name, value) {
  const seen = (node.edgeSeen ??= {});
  if (seen[name] === value) return;
  seen[name] = value;
  if (name.startsWith('--')) node.style.setProperty(name, value);
  else node.style[name] = value;
}
function draw(node, name, value) {
  const seen = (node.edgeSeen ??= {});
  if (seen[name] === value) return;
  seen[name] = value;
  node.setAttribute(name, value);
}
const px = (v) => `${v.toFixed(2)}px`;
const show = (node, opacity) => {
  put(node, 'opacity', clamp(opacity, 0, 1).toFixed(3));
  put(node, 'visibility', opacity > 0.004 ? 'visible' : 'hidden');
};
const SAFE_COLOR = /^#[0-9a-f]{6}$/i;
const hasNumbers = (item) => item.spent > 0 || item.tokens?.total > 0 || Boolean(item.credits);
const isPlan = (item) => item.flat === true; // the money is only what it would have cost

/* ------------------------------------------------------------------ what a session is doing */

const RANK = { working: 1, done: 2, error: 3, waiting: 4 };
const activityOf = (item) => {
  const a = item?.activity;
  const state = typeof a === 'string' ? a : a?.state;
  return RANK[state] ? { ...(typeof a === 'object' ? a : {}), state } : null;
};
const countOf = (item, state = activityOf(item)?.state) => (item?.sessions ?? []).filter((s) => s.state === state).length;
const shortName = (item) => {
  const name = SHORT[item.kind] ?? item.name ?? '';
  return name.length > 11 ? `${name.slice(0, 10)}…` : name;
};
/* ------------------------------------------------------------------ rings */

/** One ring: track, value, a second lap over 100 %, icon, mark. Drawn on a 44 px grid, shown at any size. */
class Ring {
  constructor(size, onSeen) {
    const c = { cx: 22, cy: 22, r: 20 };
    this.value = svg('circle', { ...c, class: 'value' });
    this.gap = svg('circle', { r: 4.6, class: 'gap' });
    this.lap = svg('circle', { ...c, class: 'lap' });
    this.wave = svg('circle', { ...c, class: 'wave' });
    this.flash = svg('circle', { ...c, class: 'flash' });
    this.arcs = svg('svg', { class: 'arcs', viewBox: '0 0 44 44', 'aria-hidden': 'true' }, this.wave, svg('circle', { ...c, class: 'track' }),
      svg('circle', { ...c, class: 'spinner', 'stroke-dasharray': `${RING_LENGTH * 0.22} ${RING_LENGTH}` }),
      svg('g', { transform: 'rotate(-90 22 22)' }, this.value, this.gap, this.lap), this.flash);
    this.icon = el('span', 'icon');
    this.marks = svg('svg', { viewBox: '0 0 44 44', 'aria-hidden': 'true' });
    this.marks.classList.add('activity-layer');
    this.mark = createActivityMark(this.marks, { size, width: size < 30 ? 5 : 4, onSeen });
    this.node = el('span', 'ring', this.arcs, this.icon, this.marks);
  }

  look(name) {
    if (this.iconName === name) return false;
    this.iconName = name;
    this.icon.replaceChildren(providerIcon(name));
    return true;
  }

  paint(pct) {
    const first = clamp(pct, 0, 100) / 100;
    const over = clamp((pct - 100) / 100, 0, 0.97);
    put(this.value, 'display', first > 0.0005 ? '' : 'none');
    // Exactly full: no dash, or the seam at 12 o'clock would show.
    draw(this.value, 'stroke-dasharray', first >= 1 ? 'none' : `${(first * RING_LENGTH).toFixed(2)} ${RING_LENGTH}`);
    put(this.lap, 'display', over > 0.0005 ? '' : 'none');
    put(this.gap, 'display', over > 0.0005 ? '' : 'none');
    if (over > 0) {
      draw(this.lap, 'stroke-dasharray', `${(over * RING_LENGTH).toFixed(2)} ${RING_LENGTH}`);
      const a = 2 * Math.PI * over;
      draw(this.gap, 'cx', (22 + 20 * Math.cos(a)).toFixed(2));
      draw(this.gap, 'cy', (22 + 20 * Math.sin(a)).toFixed(2));
    }
  }
}

/** What stands beside a ring: [main, sub]. `roll` = values that may still be rolling. */
function labelOf(item, { ringLabel, currency, tier }, roll) {
  if (item.status === 'loading') return ['', ''];
  if (item.status === 'add') return ['Add a tool', ''];
  const dim = ['setup', 'error'].includes(item.status) && !hasNumbers(item);
  const name = tier === 'named' ? item.name : '';
  if (dim) return [item.status === 'setup' ? 'Set up' : '–', name];
  if (isMedia(item)) return [credits(item), name];
  const known = Number.isFinite(item.pct);
  if (ringLabel === 'tokens') return [tokens(roll.tokens), name];
  if (ringLabel === 'money') {
    if (isPlan(item)) return known ? [percent(roll.pct), `${money(roll.spent, currency)} API`] : [tokens(roll.tokens), name]; // what a plan is worth is no expense
    return [money(roll.spent, currency), known ? percent(roll.pct) : name];
  }
  if (known) return [percent(roll.pct), name];
  return [isPlan(item) ? tokens(roll.tokens) : money(roll.spent, currency), name];
}

class Meter {
  constructor(id, onSeen) {
    this.id = id;
    this.ring = new Ring(38, onSeen);
    this.badge = el('span', 'badge');
    this.badge.setAttribute('aria-hidden', 'true');
    this.inner = el('span', 'inner', this.ring.node, this.badge);
    this.main = el('b');
    this.sub = el('small');
    this.label = el('span', 'label', this.main, this.sub);
    this.label.setAttribute('aria-hidden', 'true');
    this.button = button('meter', this.inner, this.label);
    this.x = new Spring(0);
    this.y = new Spring(0);
    this.placed = false;
    this.pop = new Spring(0, { rest: 0.002 });
    this.sweep = new Spring(0, { response: 0.6, damping: 1, rest: 0.0005 });
    this.count = new Spring(1, { response: 0.6, damping: 1, rest: 0.0005 });
    this.wait = 0;
    this.from = this.to = null;
  }

  current() {
    if (!this.to) return { pct: 0, spent: 0, tokens: 0 };
    const mix = (k) => lerp(this.from[k], this.to[k], this.count.x);
    return { pct: mix('pct'), spent: mix('spent'), tokens: mix('tokens') };
  }

  /** Returns what happened to a ring somebody is looking at: 'more', 'reset' or null. */
  update(item, currency, color, visible) {
    this.news = isMedia(item) ? (this.gauge ??= new Gauge(this.gaugeOptions)).update(item, Date.now()) : null;
    const next = { pct: item.pct ?? 0, spent: item.spent ?? 0, tokens: item.tokens?.total ?? 0 };
    let event = null;
    if (item.status === 'loading') {
      this.from = this.to = null;
      this.sweep.jump(0);
    } else if (!this.to || !visible || this.currency !== currency) {
      this.from = this.to = next;
      this.count.jump(1);
      if (visible) this.sweep.to(1);
    } else if (Object.keys(next).some((k) => next[k] !== this.to[k])) {
      if (next.spent < this.to.spent * 0.6 || next.pct < this.to.pct * 0.6) event = 'reset';
      else if (next.spent > this.to.spent || next.tokens > this.to.tokens) event = 'more';
      this.from = this.current();
      this.to = next;
      this.count.jump(0);
      this.count.to(1);
    }
    this.item = item;
    this.currency = currency;
    this.ring.look(item.icon);
    this.button.style.setProperty('--color', color);
    this.button.dataset.status = item.status;
    this.button.toggleAttribute('data-dim', ['setup', 'error', 'loading', 'add'].includes(item.status) && !hasNumbers(item));
    const activity = activityOf(item);
    this.marks();
    setText(this.badge, ['warn', 'over', 'error'].includes(item.status) ? '!' : '');
    const what = activity ? `, ${activityText(activity).toLowerCase()}${countOf(item) > 1 ? `, ${countOf(item)} sessions` : ''}` : '';
    setAttr(this.button, 'aria-label', describe(item, currency) + what);
    return event;
  }

  marks() {
    const { item, gauge } = this;
    const activity = activityOf(item);
    if (activity || !gauge) this.ring.mark.set(activity, countOf(item));
    else this.ring.mark.set(gauge.mark, gauge.mark ? Math.max(1, item.making?.length ?? 0) : 0);
  }

  paint(how) {
    const at = this.current();
    const k = this.sweep.x;
    const roll = { pct: at.pct * k, spent: at.spent * k, tokens: at.tokens * k };
    this.ring.paint(this.gauge?.pct ?? (Number.isFinite(this.item.pct) ? roll.pct : 0));
    if (how.tier === 'bare') return;
    const [main, sub] = labelOf(this.item, how, roll);
    setText(this.main, main);
    setText(this.sub, sub);
  }
}

/* ------------------------------------------------------------------ card */

const ROW = 20;
const LINE_CHARS = 50;

class Card {
  constructor(id, { edge, onPin, onSettings, onInsights, onSession, onSay, onResize, onProject, projectOf }) {
    this.id = id;
    this.title = el('span', 'card-title');
    this.pct = el('span', 'card-pct');
    this.pin = button('pin', pinIcon());
    this.pin.addEventListener('click', onPin);
    this.more = button('more', chartIcon());
    this.more.setAttribute('aria-label', 'Insights');
    this.more.addEventListener('click', onInsights);
    const figure = () => { const node = el('div', 'figure', el('b'), el('span')); return { node, value: node.firstChild, label: node.lastChild }; };
    this.a = figure();
    this.b = figure();
    this.line = svg('path', { class: 'line' });
    this.area = svg('path', { class: 'area' });
    this.dot = svg('circle', { r: 2.2 });
    this.spark = svg('svg', { class: 'spark', height: 32, width: 118, 'aria-hidden': 'true' }, this.area, this.line, this.dot);
    this.figures = el('div', 'figures', this.a.node, this.b.node, this.spark);
    this.limits = el('div', 'limits');
    this.pace = el('p', 'pace');
    this.pace.hidden = true;
    this.makeShelf = () => createShelf({ edge, cols: 6, rows: 2, cell: 42, gap: 6, say: onSay, resized: () => { this.height = 24 + this.shelf.height; onResize(); } });
    this.shelf = null; // pictures, for the ring that has some
    this.extra = el('p', 'extra');
    this.note = el('p', 'note');
    this.sessions = el('div', 'sessions');
    this.link = button('link', 'Open settings');
    this.link.addEventListener('click', onSettings);
    this.onSession = onSession;
    this.onProject = onProject;
    this.projectOf = projectOf;
    this.node = el('div', 'card', el('div', 'card-head', this.title, this.pct, this.more, this.pin), this.limits, this.pace, this.figures, this.extra, this.note, this.sessions, this.link);
    this.node.setAttribute('role', 'group');
    this.node.inert = true;
    this.height = 90;
  }

  /** `bare`: the row has no labels, so the card says the percentage. Its height is worked out here, never measured. */
  update(item, currency, now, color, bare, theme) {
    this.item = item;
    this.currency = currency;
    this.node.style.setProperty('--color', color);
    setText(this.title, item.title || item.name || '');
    setAttr(this.title, 'title', item.title && item.name && item.title !== item.name ? `${item.name}: ${item.title}` : null);
    setAttr(this.node, 'aria-label', item.title || item.name);
    const plain = item.status === 'loading' || (['setup', 'error', 'add'].includes(item.status) && !hasNumbers(item));
    const windows = plain || !isPlan(item) || item.status === 'error' ? [] : (item.windows ?? []).filter((w) => Number.isFinite(w.pct) && !(w.resetsAt && w.resetsAt < now)).slice(0, 3);
    this.plain = plain;
    setText(this.pct, !bare || plain || !Number.isFinite(item.pct) ? '' : percent(item.pct));
    let height = 24;

    this.more.hidden = plain;
    this.note.hidden = !plain;
    this.link.hidden = !plain || item.status === 'loading';
    if (plain) {
      const text = item.status === 'loading' ? 'Reading your usage…' : item.message || 'No data yet.';
      setText(this.note, text);
      height += 4 + 17 * clamp(Math.ceil(text.length / LINE_CHARS), 1, 3) + (this.link.hidden ? 0 : 26);
    }

    if (this.shelf) this.shelf.node.hidden = plain || !isMedia(item);
    if (!plain && isMedia(item)) {
      this.plain = true; // no money in here
      for (const node of [this.more, this.limits, this.pace, this.figures, this.extra, this.sessions]) node.hidden = true;
      setText(this.pct, '');
      if (!this.shelf) { this.shelf = this.makeShelf(); this.link.after(this.shelf.node); }
      this.height = height + this.shelf.update(item, Date.now());
      return;
    }

    this.limits.hidden = !windows.length;
    if (windows.length) {
      while (this.limits.children.length > windows.length) this.limits.lastChild.remove();
      while (this.limits.children.length < windows.length) this.limits.append(el('div', 'limit', el('span'), el('i', '', el('i')), el('b'), el('small')));
      windows.forEach((w, i) => {
        const row = this.limits.children[i];
        const [name, bar, pct, reset] = row.children;
        setText(name, w.label);
        bar.firstChild.style.transform = `scaleX(${clamp(w.pct / 100, 0, 1).toFixed(4)})`;
        row.dataset.level = w.pct >= 100 ? 'over' : w.pct >= 80 ? 'warn' : 'ok';
        setText(pct, percent(w.pct));
        setText(reset, w.resetsAt ? resetTime(w.resetsAt, now) : '');
        setAttr(row, 'aria-label', `${w.label} limit, ${percent(w.pct)} used${w.resetsAt ? `, resets ${resetTime(w.resetsAt, now)}` : ''}`);
      });
      height += 6 + ROW * windows.length;
    }
    const pace = windows.length ? paceLine(item, now) : null;
    this.pace.hidden = !pace;
    if (pace) { setText(this.pace, pace.text); this.pace.classList.toggle('soon', pace.soon); height += 18; }

    this.figures.hidden = plain;
    this.figures.classList.toggle('small', windows.length > 0);
    if (!plain) {
      this.paint({ spent: item.spent, tokens: item.tokens?.total ?? 0 });
      const spark = item.status === 'error' || windows.length ? null : sparkPath(condense(item.history, now, 24), 112, 26);
      this.spark.style.display = spark ? '' : 'none';
      if (spark) {
        this.line.setAttribute('d', spark.d);
        this.area.setAttribute('d', `${spark.d}V30H0Z`);
        this.dot.setAttribute('cx', spark.end[0]);
        this.dot.setAttribute('cy', spark.end[1]);
      }
      height += windows.length ? 26 : 46;
    }

    let text = plain ? '' : extraLine(item, currency, now);
    if (windows.length && item.status !== 'error') text = '';
    this.extra.hidden = !text;
    setText(this.extra, text);
    const lines = text ? clamp(Math.ceil(text.length / LINE_CHARS), 1, 2) : 0;
    if (lines) height += 5 + 16 * lines;

    const list = plain ? [] : [...(item.sessions ?? [])].sort((a, b) => (RANK[b.state] ?? 0) - (RANK[a.state] ?? 0));
    const shown = list.slice(0, 3);
    this.sessions.hidden = !shown.length;
    if (shown.length) {
      this.sessions.replaceChildren(...shown.map((session) => {
        const [name, what, age] = [session.project || 'Session', activityText(session), activityAge(session.since, now)];
        const go = button('session-go'); // lies over the whole line, under the chip
        setAttr(go, 'aria-label', `${name}: ${what}, ${age}`);
        const row = el('div', 'session', go, el('i'), el('span', '', name), el('b', '', what), el('small', '', age));
        const project = this.projectOf(session.id);
        if (project) {
          const chip = createChip((id) => this.onProject(id));
          chip.set(project, theme);
          row.children[2].replaceChildren(chip.node);
        }
        row.dataset.state = session.state;
        row.addEventListener('click', () => this.onSession(session));
        return row;
      }));
      if (list.length > shown.length) this.sessions.append(el('p', '', `and ${list.length - shown.length} more`));
      height += 13 + 22 * shown.length + (list.length > shown.length ? 18 : 0);
    }
    this.height = height;
  }

  /** The two figures, for values that may still be rolling. */
  paint({ spent, tokens: used }) {
    if (this.plain) return;
    const { item, currency } = this;
    const left = Number.isFinite(item.left) ? item.left + item.spent - spent : null;
    const over = left !== null && left < 0;
    setText(this.a.value, money(spent, currency));
    setText(this.a.label, isPlan(item) ? 'At API prices' : 'Spent');
    this.b.node.classList.toggle('over', over);
    setText(this.b.value, left === null ? tokens(used) : money(Math.abs(left), currency));
    setText(this.b.label, left === null ? 'Tokens' : over ? 'Over' : 'Left');
  }
}

/* ------------------------------------------------------------------ the notch */

/**
 * createNotch({ stage, edge, loadSettings, loadWelcome, loadRequests, loadInsights, loadPrompt, loadMcp, loadProject, loadBoard })
 * Public interface as createSidebar. Differences:
 *   start(state)                   reads state.notch { width, height, real } and state.naturalScroll
 *   setSettings(settings, anchorY, notch, naturalScroll)   anchorY means nothing here
 * Floating rings are the business of tear.js, which listens to edge.onFloating itself.
 */
export function createNotch({ stage, edge, loadSettings, loadWelcome, loadRequests, loadInsights, loadPrompt, loadMcp, loadProject, loadBoard }) {
  const bodyPath = svg('path', { class: 'body' });
  const ghostPath = svg('path', { class: 'ghost' });
  const ink = svg('svg', { class: 'ink', 'aria-hidden': 'true' }, ghostPath, bodyPath);
  const halo = el('span', 'halo');
  const tab = button('tab'); // the closed shape as one button, for clicks and VoiceOver

  /* the strip: left and right of the notch */
  const earRing = new Ring(20, (a) => seen(a));
  const earName = el('span', 'ear-name');
  const earLeft = el('div', 'ear left', earRing.node, earName);
  const earText = el('span', 'ear-text');
  const tickLine = svg('path', { d: 'M3.2 8.6 6.6 12 12.9 4.6', pathLength: 1 });
  const tick = svg('svg', { class: 'tick', viewBox: '0 0 16 16', width: 16, height: 16, 'aria-hidden': 'true' }, tickLine);
  const earRight = el('div', 'ear right', earText, tick);
  const periodText = el('span');
  const period = button('head left', periodText);
  const total = el('div', 'head right');
  const strip = el('div', 'strip', earLeft, earRight, period, total);

  /* below the notch */
  const tray = el('div', 'tray');
  tray.setAttribute('role', 'toolbar');
  tray.setAttribute('aria-orientation', 'horizontal');
  tray.setAttribute('aria-label', 'AI usage');
  const turn = el('span', 'turn', gearIcon());
  const gear = button('gear', turn, el('i', 'mark'));
  gear.setAttribute('aria-label', 'Settings');
  const marker = el('i', 'marker');
  const slot = el('i', 'slot');
  const cards = el('div', 'cards');
  const peekName = el('b');
  const peekLine = el('span');
  const peekIcon = el('span', 'peek-icon');
  const peek = el('div', 'peek', peekIcon, peekName, peekLine);
  peek.setAttribute('aria-hidden', 'true'); // spoken through `live`

  const makePanel = (name, label, load) => {
    const node = el('section', 'panel');
    node.setAttribute('aria-label', label);
    node.inert = true;
    return { name, node, load, api: null, loading: null, form: new Spring(0, { rest: 0.002 }) };
  };
  const panels = {
    settings: makePanel('settings', 'EdgeMeter settings', loadSettings),
    welcome: makePanel('welcome', 'Welcome to EdgeMeter', loadWelcome),
    request: makePanel('request', 'Permission request', loadRequests),
    insights: makePanel('insights', 'Insights', loadInsights),
    prompt: makePanel('prompt', 'Quick prompt', loadPrompt),
    mcp: makePanel('mcp', 'MCP servers', loadMcp),
    project: makePanel('project', 'Project', loadProject),
    board: makePanel('board', 'Projects', loadBoard),
  };
  const allPanels = Object.values(panels);
  const settingsNode = panels.settings.node;
  const note = el('p', 'notice');
  const live = el('div', 'sr');
  live.setAttribute('role', 'status');

  // Two plain boxes cut the content: `below` at the notch's lower edge, `cut` at the outline's. `cut` moves, `hold` moves back.
  const hold = el('div', 'hold', marker, slot, tray, cards, note, gear, peek, ...allPanels.map((p) => p.node));
  const cut = el('div', 'cut', hold);
  const popLayer = el('div', 'media-pop');
  const content = el('div', 'content', strip, el('div', 'below', cut), popLayer);
  stage.classList.add('notch-stage');
  stage.replaceChildren(halo, ink, tab, content, live);

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const s = {
    half: new Spring(100),
    bottom: new Spring(32),
    neck: new Spring(0),
    r: new Spring(NOTCH.earR),
    round: new Spring(0, { rest: 0.001 }),
    sag: new Spring(0),
    shoulder: new Spring(NOTCH.shoulder),
    lean: new Spring(0, { rest: 0.002 }), // notices the pointer
    ears: new Spring(0, { rest: 0.002 }),
    head: new Spring(0, { rest: 0.002 }),
    gear: new Spring(0, { rest: 0.002 }),
    card: new Spring(0, { rest: 0.002 }),
    markX: new Spring(320),
    markY: new Spring(0),
    mark: new Spring(0, { rest: 0.002 }),
    spin: new Spring(0),
    pill: new Spring(0, { rest: 0.002 }),
    pct: new Spring(0, { response: 0.6, damping: 1, rest: 0.02 }), // the ring in the ear
    drag: new Spring(0, { rest: 0.01 }), // a swipe that is not one yet: -1..1, up or down
    side: new Spring(0), // the same sideways, px
  };

  let settings = null;
  let draftTheme = null;
  let snapshot = null;
  let notch = readNotch(null);
  let items = [];
  let meters = [];
  let cardNodes = new Map();
  let size = { W: 640, H: 680 };
  let place = null;
  let rest = null;
  let shape = null;
  let ready = false;
  let dead = false;
  let timeScale = 1;

  let mode = 'dot'; // 'dot' = idle | 'peek' | 'rail' = the tray | the name of a panel
  let phase = 'rest'; // which part of a longer movement is running, see steer()
  let card = null;
  let pinned = false;
  let keyboard = false;
  let visited = true;
  let lingerFrom = -Infinity;
  let auto = false;
  let tour = 0;
  let openedAt = 0;
  let hot = null;
  let hovered = null;

  let asked = 0;
  let coming = null;
  let dirty = false;
  let quietFocus = false;
  let focusPanel = false;
  let resizing = false; // an open panel changes its height: its footer rides on the lower edge

  let requests = [];
  let calling = null;
  let goBack = null; // what a question interrupted
  let trail = []; // where the panels in GUESTS were called from, the oldest first: { open, card, pinned } or { panel, how }
  let shown = {}; // what the one in front was opened with
  let projects = null; // what edge.getProjects() said last
  let ofSession = new Map(); // session id -> project
  const answered = new Set();
  let startedAt = 0;

  let peeking = null;
  let peekQueue = [];
  let peekTimer = null;
  let settingsTouched = false;

  let subject = null; // whose ring is in the ear
  let earKind = '';
  let doneFor = null; // { id, timer }: a session has just finished
  let guest = null; // { id, at, near, index }: a floating ring that wants in
  let strays = []; // rings that have left the row but are still drawn by the body
  let noteTimer = null;
  let noteHeight = 0;
  let menuOpen = false; // the native menu has the pointer now

  const pointer = { inside: false, x: -1e4, y: 0, dx: 0, dy: 0, t: 0, speed: 0 };
  let felt = null;
  let pointerType = 'mouse';
  let naturalScroll = true;
  let touching = false;
  let tap = null;
  let grabbed = null; // { id, pointerId, x, y, pulling, along }: a pointer that is down on a ring
  let interactive = false;
  let keyboardSent = false;
  let leaveTimer = null;
  let intentTimer = null;
  let dwellTimer = null;
  let swallowClick = false;

  const watchers = new Set();
  let reported = null;
  const cleanup = new AbortController();
  const on = (target, type, handler, options = {}) => target.addEventListener(type, handler, { ...options, signal: cleanup.signal });

  /* Timers follow the time scale, so slow motion keeps its choreography. */
  const timers = new Set();
  function later(fn, ms) {
    const id = setTimeout(() => { timers.delete(id); fn(); }, ms / timeScale);
    timers.add(id);
    return id;
  }
  function cancel(id) {
    if (id === null) return null;
    clearTimeout(id);
    timers.delete(id);
    return null;
  }
  function animate(node, frames, options) {
    if (motion.matches && !options.calm) return null;
    const { calm, ...how1 } = options;
    const a = node.animate(frames, how1);
    a.playbackRate = timeScale;
    return a;
  }
  function pace() {
    for (const a of stage.getAnimations({ subtree: true })) if (a.playbackRate !== timeScale) a.playbackRate = timeScale;
  }
  for (const type of ['transitionrun', 'animationstart']) on(stage, type, () => { if (timeScale !== 1) pace(); });

  const base = () => (settings?.collapse === false ? 'rail' : 'dot');
  const index = (id) => meters.findIndex((m) => m.id === id);
  const closed = () => mode === 'dot' || mode === 'peek';
  const front = () => panels[mode] ?? null;
  const formsShown = () => Math.max(...allPanels.map((p) => p.form.x));
  const newcomer = () => settings?.welcomed === false;
  const theme = () => draftTheme ?? settings?.theme;
  const tint = (color) => themed(SAFE_COLOR.test(color) ? color : '#c4c4cc', theme());
  const nowMs = () => (snapshot?.generatedAt ? Math.max(Date.now(), snapshot.generatedAt) : Date.now());
  const currency = () => snapshot?.currency ?? settings?.currency ?? 'EUR';
  const seen = (activity) => { if (activity?.id) edge.seenSession?.(activity.id); };
  const waitingItem = () => items.find((i) => activityOf(i)?.state === 'waiting') ?? null;

  /* ---- data ---- */

  function trayData() {
    const away = new Set((settings?.floating ?? []).map((f) => f.id));
    const isAway = (id) => (tear.enabled ? tear.floating(id) || (away.has(id) && !tear.ring(id)) : away.has(id));
    const enabled = (settings?.providers ?? []).filter((p) => p.enabled);
    const all = snapshot ? snapshot.items ?? []
      : enabled.map((p) => ({ id: p.id, kind: p.kind, name: p.name, title: p.name, icon: p.icon, color: p.color, status: 'loading', pct: null, spent: 0 }));
    const here = all.filter((i) => !isAway(i.id)).slice(0, MAX_RINGS);
    if (here.length) return here;
    const add = { name: 'EdgeMeter', icon: 'plus', color: '#c4c4cc', status: 'add', pct: null, spent: 0 };
    if (all.length) return [{ ...add, id: ' away', title: 'All your rings are on the desktop', message: 'Drag one back up here, or switch on another tool in settings.' }];
    return [{ ...add, id: ' none', title: 'No tool yet', message: 'Switch on a tool in settings to see your usage here.' }];
  }

  const how = () => ({ ringLabel: settings.ringLabel, currency: currency(), tier: place?.tier ?? 'full' });

  let painted = null; // the colours an open request was last given
  function recolor() {
    const now = JSON.stringify([theme(), settings.providers?.map((p) => p.color)]);
    if (now === painted) return;
    painted = now;
    panels.request.api?.recolor?.();
  }
  function renderData() {
    if (dead) return;
    if (!settings) return;
    applyTheme(stage, theme());
    items = trayData();
    const now = nowMs();
    const old = new Map([...strays, ...meters].map((m) => [m.id, m]));
    const sameOrder = meters.length === items.length && meters.every((m, i) => m.id === items[i].id);
    meters = items.map((item) => old.get(item.id) ?? addMeter(item.id));
    for (const item of items) if (!cardNodes.has(item.id)) addCard(item.id);
    if (!sameOrder) {
      const gone = [...old.values()].filter((m) => !meters.includes(m));
      strays = gone.filter((m) => tear.ring(m.id));
      const leaving = gone.filter((m) => !strays.includes(m) && !m.stray && mode === 'rail' && m.pop.x > 0.5);
      for (const m of strays) { m.stray = true; m.button.inert = true; }
      for (const m of meters) {
        if (!m.stray) continue;
        m.stray = false; // back in the row, at the place the liquid brought it to
        m.button.inert = false;
        m.placed = false;
      }
      for (const m of gone) if (!strays.includes(m)) m.ring.mark.stop();
      tray.replaceChildren(...meters.map((m) => m.button), ...[...strays, ...leaving].map((m) => m.button));
      leaving.forEach(leave);
      const keep = new Set(items.map((i) => i.id));
      for (const [id, c] of cardNodes) if (!keep.has(id)) { c.node.remove(); cardNodes.delete(id); }
      if (card !== null && !keep.has(card)) { card = null; pinned = false; }
      roving(card ?? items[0].id);
    }
    items.forEach((item, i) => {
      const m = meters[i];
      const color = tint(item.color);
      const event = m.update(item, currency(), color, mode === 'rail' && m.pop.x > 0.5);
      const c = cardNodes.get(item.id);
      c.update(item, currency(), now, color, place?.tier === 'bare', theme());
      if (!m.count.done) c.paint(m.current()); // its figures roll along with the ring
      if (event && !settingsTouched && !m.gauge) celebrate(m.ring, event);
      if (m.news) pictures(m, m.news);
    });
    recolor();
    renderHead();
    renderEars();
    if (peeking !== null) fillPeek();
  }

  /** Something was made: the ring closes and the picture drops out, unless its card is open and shows it there. */
  let popId = null; // whose pictures
  let telling = null; // timer: the ear says what is being made
  function pictures(m, { started, finished, failed }) {
    popId = m.id;
    pop.update(m.item.results ?? []);
    if (started) { cancel(telling); telling = later(() => { telling = null; retarget(); }, TOLD_MS); }
    if (finished.length) {
      if (!(mode === 'rail' && card === m.id)) pop.offer(finished);
      if (doneFor) cancel(doneFor.timer);
      doneFor = { id: m.id, timer: later(() => { doneFor = null; retarget(); }, DONE_MS + 2500) }; // as long as the picture
      animate(tickLine, [{ strokeDashoffset: 1 }, { strokeDashoffset: 1, offset: 0.45 }, { strokeDashoffset: 0 }], { duration: 900, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'backwards' });
    }
    if (finished.length || failed) setText(live, failed && !finished.length ? 'Making a picture has failed' : madeText(finished));
  }

  function renderHead() {
    const span = PERIOD_NAMES[snapshot?.period ?? settings.period] ?? 'Today';
    setText(periodText, span);
    setAttr(period, 'aria-label', `Period: ${span}. Show the next one`);
    const used = (snapshot?.items ?? []).filter((i) => !isMedia(i) && hasNumbers(i)); // those on the desktop too
    const spent = used.reduce((a, i) => a + (i.spent ?? 0), 0);
    // With a subscription the sum is what it would cost at API prices, and it says so.
    const plan = used.some(isPlan);
    setText(total, spent > 0 ? `${money(spent, currency())}${plan ? ' API' : ''}` : '');
    setAttr(total, 'title', plan ? 'What the tokens would cost at API prices' : null);
  }

  const askerWithoutRing = (tool) => {
    const p = settings.providers?.find((x) => x.kind === tool);
    return p ? { ...p, plan: null, status: 'ok', pct: null, spent: 0, tokens: { total: 0 } } : null;
  };

  const gaugeOf = (item) => meters[index(item.id)]?.gauge ?? null;

  /** Whose ring sits in the ear: a tool that asks or works comes before the one that is used up most. */
  function pickSubject() {
    if (peeking !== null) return items.find((i) => i.id === peeking) ?? null;
    if (requests.length && (mode === 'request' || calling !== null)) {
      const { tool } = requests[0];
      return items.find((i) => (i.kind ?? i.id) === tool) ?? askerWithoutRing(tool);
    }
    const waiting = waitingItem();
    if (waiting) return waiting;
    const finished = doneFor && items.find((i) => i.id === doneFor.id);
    if (finished) return finished;
    // An error first, then something that is being made, then a session that works.
    const urgent = (i) => {
      const state = activityOf(i)?.state ?? gaugeOf(i)?.mark?.state;
      return state === 'error' ? 3 : state !== 'working' ? 0 : isMedia(i) ? 2 : 1;
    };
    const busy = items.filter(urgent).sort((a, b) => urgent(b) - urgent(a))[0];
    if (busy) return busy;
    const known = items.filter((i) => !['loading', 'add', 'setup'].includes(i.status) && (hasNumbers(i) || i.status !== 'error'));
    if (!known.length) return null;
    const weight = (i) => (i.pct >= 1 ? 1000 + i.pct : Math.min(999, i.spent ?? 0));
    const best = known.reduce((a, b) => (weight(b) > weight(a) ? b : a));
    // Two that are neck and neck do not keep swapping places.
    const current = known.find((i) => i.id === subject);
    return current && weight(best) - weight(current) < 2 ? current : best;
  }

  /** What the ears say: { item, name, text, kind, mark }. */
  function earContent() {
    const item = notch.quiet || newcomer() ? null : pickSubject();
    if (!item) return null;
    if (requests.length && mode === 'request') return { item, name: '', text: requests.length > 1 ? String(requests.length) : '', kind: 'ask', mark: { state: 'waiting' } };
    if (isMedia(item)) return mediaEars(item);
    const activity = activityOf(item);
    if (activity?.state === 'waiting' && peeking === null && closed()) return { item, name: shortName(item), text: 'needs you', kind: 'waiting', mark: activity };
    if (doneFor?.id === item.id && peeking === null) return { item, name: '', text: '', kind: 'done', mark: activity?.state === 'done' ? activity : { state: 'done' } };
    const text = Number.isFinite(item.pct) ? percent(item.pct) : isPlan(item) ? tokens(item.tokens?.total ?? 0) : money(item.spent ?? 0, currency());
    const many = countOf(item);
    return { item, name: activity && many > 1 ? String(many) : '', text, kind: item.status === 'over' || item.status === 'warn' ? item.status : 'number', mark: activity?.state === 'done' ? null : activity };
  }

  function mediaEars(item) {
    const mark = gaugeOf(item)?.mark ?? null;
    if (item.making?.length) {
      const next = shortLeft(item, Date.now()) || (telling !== null ? '' : item.making.length > 1 ? String(item.making.length) : { image: 'image', video: 'video', audio: 'sound', '3d': '3D' }[item.making[0].type] ?? '');
      return { item, name: telling !== null ? making(item) : '', text: next, kind: 'number', mark };
    }
    if (doneFor?.id === item.id) return { item, name: '', text: '', kind: 'done', mark: null };
    if (mark?.state === 'error') return { item, name: '', text: 'failed', kind: 'over', mark };
    return { item, name: '', text: credits(item), kind: item.status === 'over' || item.status === 'warn' ? item.status : 'number', mark: null };
  }

  function renderEars() {
    const c = earContent();
    const kind = c?.kind ?? 'none';
    if (c) {
      const { item } = c;
      const swapped = subject !== item.id;
      if (earRing.look(item.icon) && subject !== null) animate(earRing.node, [{ opacity: 0, transform: 'scale(.6)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(.3,1.5,.5,1)' });
      if (kind !== earKind && ready) for (const node of [earName, earText]) animate(node, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out', calm: true });
      subject = item.id;
      earLeft.style.setProperty('--color', tint(item.color));
      setText(earName, c.name);
      setText(earText, c.text);
      earRing.mark.set(c.mark, c.mark ? Math.max(1, countOf(item), item.making?.length ?? 0) : 0);
      const pct = item.pct ?? 0;
      if (!ready || swapped || motion.matches) s.pct.jump(pct); else s.pct.to(pct);
    } else {
      subject = null;
      earRing.mark.set(null, 0);
    }
    earKind = kind;
    earLeft.dataset.kind = earRight.dataset.kind = kind;
    const left = c ? 20 + (c.name ? 6 + textWidth(c.name, 12) : 0) : 0;
    const right = c ? (kind === 'done' ? 16 : c.text ? textWidth(c.text, 12) : 8) : 0;
    rest = restShape({ notch, left, right, W: size.W });
    setAttr(tab, 'aria-label', `AI usage${c ? `. ${describe(c.item, currency())}` : ''}. Open`);
  }

  /** Money was spent: one soft ripple. A new period began: a short flash while the ring runs back. */
  function celebrate(ring, event) {
    const soft = event === 'more';
    animate(ring.wave, [
      { opacity: soft ? 0.55 : 0.8, transform: 'scale(1)' }, { opacity: 0, transform: `scale(${soft ? 1.3 : 1.4})` },
    ], { duration: soft ? 900 : 1000, easing: 'cubic-bezier(.2,.6,.3,1)' });
    if (!soft) animate(ring.flash, [{ opacity: 0 }, { opacity: 0.75, offset: 0.18 }, { opacity: 0 }], { duration: 750, easing: 'ease-out' });
  }

  function leave(m) {
    m.button.inert = true;
    const a = animate(m.button, [{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'forwards' });
    if (a) a.onfinish = () => m.button.remove();
    else m.button.remove();
  }

  function addMeter(id) {
    const m = new Meter(id, (a) => { if (!m.gauge) seen(a); });
    m.gaugeOptions = { calm: () => motion.matches, onClosed: () => { if (!front()) celebrate(mode === 'rail' ? m.ring : earRing, 'reset'); } };
    if (tear.ring(id)) put(m.label, 'opacity', '0'); // comes back in as a bare ring
    on(m.button, 'click', () => {
      auto = false;
      if (m.item.status === 'add') { openPanel('settings'); return; }
      if (isAsking(m)) { openPanel('request'); return; }
      if (pointerType !== 'mouse' && !keyboard) { // a tap shows the card, the second one pins it
        if (card !== id) openCard(id); else setPinned(!pinned);
        return;
      }
      if (settings.click !== 'pin' && edge.openTool) { openTool(id); return; }
      if (pinned && card === id) setPinned(false);
      else {
        openCard(id);
        setPinned(true);
      }
    });
    on(m.button, 'contextmenu', (event) => { event.preventDefault(); event.stopPropagation(); menu(id); });
    on(m.button, 'focus', () => {
      if (!quietFocus && (keyboard || m.button.matches(':focus-visible')) && mode === 'rail') openCard(id);
      roving(id);
    });
    on(m.button, 'pointerdown', (event) => grab(m, event));
    return m;
  }

  function addCard(id) {
    const c = new Card(id, {
      edge,
      onSay: (text) => notice(text),
      onResize: () => { if (card === id) retarget(); },
      projectOf: (session) => ofSession.get(session) ?? null,
      onProject: (project) => { auto = false; openPanel('project', { id: project }); },
      onPin: () => { auto = false; setPinned(!pinned); },
      onSettings: () => { auto = false; openPanel('settings'); },
      onInsights: () => { auto = false; openPanel('insights', { providerId: id }); },
      onSession: (session) => { if (edge.openSession) edge.openSession(session.id); else openTool(id); },
    });
    cardNodes.set(id, c);
    cards.append(c.node);
  }

  function roving(id) {
    for (const m of meters) m.button.tabIndex = m.id === id ? 0 : -1;
  }

  /* ---- quick actions ---- */

  async function openTool(id) {
    const m = meters[index(id)];
    if (m) animate(m.ring.node, [{ transform: 'scale(1)' }, { transform: 'scale(1.12)', offset: 0.35 }, { transform: 'scale(1)' }], { duration: 340, easing: 'ease-out' });
    let result;
    try {
      result = await edge.openTool?.(id);
    } catch (error) {
      result = { ok: false, message: String(error?.message ?? error) };
    }
    if (dead || result?.ok !== false) return;
    openCard(id);
    notice(result.message);
  }

  /** One line of ours, under everything else, for a few seconds. The tray comes out for it if it has to. */
  function notice(message) {
    const text = String(message || 'That did not work.');
    setText(live, text);
    if (front()) return;
    setText(note, text);
    noteHeight = 10 + 17 * clamp(Math.ceil(text.length / 46), 1, 3);
    noteTimer = cancel(noteTimer);
    const ms = 3600 + 25 * text.length;
    if (closed()) { open(); linger(ms); }
    note.classList.add('on');
    retarget();
    noteTimer = later(() => { endNotice(); retarget(); }, ms);
  }
  function endNotice() {
    noteTimer = cancel(noteTimer);
    noteHeight = 0;
    note.classList.remove('on');
  }
  function menu(id) {
    if (!edge.showMenu) return;
    menuOpen = true; // until `menu:closed`, which always comes
    edge.showMenu({ providerId: id === null || id.startsWith(' ') ? null : id, pinned: pinned && card === id && id !== null });
  }
  on(content, 'contextmenu', (event) => {
    if (front()) return;
    event.preventDefault();
    menu(null);
  });
  on(tab, 'contextmenu', (event) => { event.preventDefault(); menu(null); });

  function nextPeriod() {
    if (!settings || !edge.saveSettings) return;
    const next = PERIODS[(PERIODS.indexOf(settings.period) + 1) % PERIODS.length];
    animate(periodText, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(.2,.8,.3,1)' });
    Promise.resolve(edge.saveSettings({ ...settings, period: next })).catch((error) => console.error(error));
  }
  on(period, 'click', () => { auto = false; nextPeriod(); });

  /* ---- layout and targets ---- */

  /** The widest label of a tier, estimated. */
  function widest(tier, big, small) {
    const look = { ringLabel: settings?.ringLabel, currency: currency(), tier };
    return 2 + Math.max(26, ...items.map((item) => {
      const [main, sub] = labelOf(item, look, { pct: item.pct ?? 0, spent: item.spent ?? 0, tokens: item.tokens?.total ?? 0 });
      return Math.max(textWidth(main, big), textWidth(sub, small));
    }));
  }

  const peekShape = () => ({ half: Math.min(size.W / 2 - wideShoulder(size.W) - 1, Math.max(NOTCH.panelW / 2, notch.real ? notch.width / 2 + 58 : 0)), bottom: (notch.real ? notch.height : 4) + NOTCH.peek });

  /** Floating rings must not cover a question: they are told where it will be as soon as it starts to open, and when it is over. */
  let avoided = null;
  function avoid(box) {
    const now = box && JSON.stringify(box);
    if (now === avoided) return;
    avoided = now;
    edge.floatAvoid?.(box);
  }

  function measure() {
    size = { W: stage.clientWidth || 640, H: stage.clientHeight || 680 };
    ink.setAttribute('viewBox', `0 0 ${size.W} ${size.H}`);
    const p = front();
    place = layout({
      ...size, notch, count: meters.length, labels: [widest('named', 14, 11), widest('full', 14, 11), widest('small', 12, 10)],
      cardH: mode === 'rail' && card !== null ? cardNodes.get(card)?.height ?? 90 : 0,
      panel: p ? { width: panelWidth(p.name), height: panelHeight() } : null,
      extra: guest && mode === 'rail' && index(guest.id) < 0 ? clamp(guest.index, 0, meters.length) : null,
    });
    place.goal = (mode === 'rail' && card !== null ? place.openBottom : place.trayBottom) + (mode === 'rail' ? noteHeight : 0);
    put(stage, '--strip', `${notch.height}px`);
    put(stage, '--top', `${place.strip}px`);
    put(stage, '--ring', `${place.ring}px`);
    put(stage, '--slot', px(place.slot));
    put(stage, '--card-w', px(place.cardW));
    put(stage, '--panel-w', `${panelWidth()}px`);
    put(panels.board.node, '--panel-w', `${panelWidth('board')}px`);
    put(note, 'top', px(place.goal - noteHeight - 8 - place.strip));
    put(stage, '--card-top', `${place.cardTop - place.strip}px`);
    setAttr(stage, 'data-tier', place.tier);
    setAttr(stage, 'data-notch', notch.real ? 'real' : 'none');
    meters.forEach((m, i) => {
      const y = place.ringsY[i] - place.strip;
      if (m.placed && mode === 'rail') { m.x.to(place.rings[i], 0.4, 0.82); m.y.to(y, 0.4, 0.82); } else { m.x.jump(place.rings[i]); m.y.jump(y); }
      m.placed = true;
    });
    const button1 = mode === 'peek' ? peekShape() : rest;
    put(tab, 'left', px(place.cx - button1.half));
    put(tab, 'width', px(2 * button1.half));
    put(tab, 'height', px(button1.bottom));
    const reach = p ? Math.ceil(place.panelHalf + wideShoulder(size.W)) : 0;
    avoid(mode !== 'request' ? null : { x: Math.floor(place.cx - reach), y: 0, width: 2 * reach, height: Math.ceil(place.panelBottom) });
  }

  const panelWidth = (name) => Math.min(name === 'board' ? BOARD_W : NOTCH.panelW, size.W - 2 * wideShoulder(size.W) - 4);

  function panelHeight() {
    const h = front()?.api?.height?.();
    return Number.isFinite(h) && h > 0 ? h : 420;
  }

  /** Something about the state changed: update everything that is not a spring, then let steer() aim the springs. */
  function retarget(kind = 'move') {
    if (!ready) return;
    if (noteHeight && mode !== 'rail') endNotice(); // it belongs to the tray: a panel must not have it shine through
    renderEars();
    const tier = place?.tier;
    measure();
    if (tier !== place.tier) for (const c of cardNodes.values()) c.update(c.item, currency(), nowMs(), tint(c.item.color), place.tier === 'bare', theme());
    const i = mode === 'rail' && card !== null ? index(card) : -1;
    if (i >= 0) {
      const y = place.ringsY[i] - place.strip + 23;
      if (s.mark.x < 0.05) { s.markX.jump(place.rings[i]); s.markY.jump(y); } else { s.markX.to(place.rings[i], 0.34, 0.78); s.markY.to(y, 0.34, 0.9); }
      put(marker, '--color', tint(items[i].color));
    }
    slideText(i >= 0 ? card : null);
    for (const [id, c] of cardNodes) {
      const open1 = i >= 0 && id === card;
      c.node.classList.toggle('on', open1);
      c.node.inert = !open1;
      setAttr(c.pin, 'aria-pressed', open1 && pinned);
      setAttr(c.pin, 'aria-label', open1 && pinned ? 'Unpin' : 'Pin: keep open');
    }
    for (const m of meters) setAttr(m.button, 'aria-pressed', pinned && m.id === card);
    tray.inert = period.inert = gear.inert = mode !== 'rail';
    tab.inert = !closed();
    for (const p of allPanels) p.node.inert = p !== front();
    setAttr(gear, 'aria-expanded', mode === 'settings');
    markWaiting();
    stage.dataset.mode = mode;
    stage.toggleAttribute('data-keys', keyboard);
    warm();
    report();
    pulse.arm();
    if (kind === 'instant') settle();
    else if (motion.matches) swap();
    ticker.wake();
  }

  /** From one ring to the next the old text leaves on one side and the new one comes in on the other. */
  let textOf = null;
  function slideText(id) {
    if (id === textOf) return;
    const read = items.find((i) => i.id === textOf); // its card has been open: a session that stopped has been noticed
    if (read && gaugeOf(read)) { gaugeOf(read).read(); meters[index(read.id)].marks(); }
    const stopped = (read?.sessions ?? []).filter((x) => x.state === 'error');
    if (stopped.length) queueMicrotask(() => stopped.forEach(seen)); // the answer is a new snapshot: not in the middle of this
    const [from, to] = [cardNodes.get(textOf)?.node, cardNodes.get(id)?.node];
    const way = from && to && s.card.x > 0.4 ? Math.sign(index(id) - index(textOf)) : 0;
    textOf = id;
    from?.style.setProperty('--slide', -way);
    // One that is still fading out turns round where it is.
    if (!to || getComputedStyle(to).opacity !== '0') return;
    to.style.transition = 'none';
    to.style.setProperty('--slide', way);
    void to.offsetWidth;
    to.style.transition = '';
  }

  /** The pointer touches the closed shape: it gives way a little at once, long before it opens. */
  const nudged = () => pointer.inside && pointerType === 'mouse' && !motion.matches && Boolean(shape) && distanceTo(shape, pointer.x, pointer.y) <= 2;

  /**
   * Aims the springs. Called on every frame, because the longer movements have parts that begin when an earlier one is
   * far enough. Nothing here waits for a clock, so any part can be interrupted at any time.
   *   opening   drop:    a drop gathers under the notch, held by a neck
   *             spread:  it runs out to both sides, the neck fills up, the corners tighten last
   *   closing   empty:   contents fade
   *             gather:  the neck narrows and what is left is drawn up into the notch
   */
  function steer() {
    const p = place;
    const top = p.strip;
    const tilting = pointerType === 'mouse' && gear.matches(':hover');
    s.spin.to(front() ? 120 : tilting ? 30 : 0, 0.5, 0.62);
    s.lean.to(closed() && phase === 'rest' && nudged() ? 1 : 0, 0.26, 0.7);
    const withCard = mode === 'rail' && card !== null;
    // Only once there is room under the rings: it must not shine through them.
    s.card.to(withCard && phase !== 'drop' && s.bottom.x > lerp(p.trayBottom, p.openBottom, 0.25) ? 1 : 0, withCard ? 0.26 : 0.12, 1);
    s.mark.to(withCard ? 1 : 0, 0.24, 0.8);
    const peeks = mode === 'peek';
    s.pill.to(peeks && s.bottom.x > top + NOTCH.peek * 0.66 && s.half.x > 130 ? 1 : 0, peeks ? 0.28 : 0.1, 1);
    const earsHere = earKind !== 'none' && mode !== 'rail' && (notch.real || mode === 'dot')
      && (mode !== 'dot' || phase === 'rest' || (s.bottom.x < rest.bottom + 12 && s.half.x < rest.half + 24));
    s.ears.to(earsHere ? 1 : 0, earsHere ? 0.24 : 0.09, 1);
    s.head.to(mode === 'rail' && notch.real && s.half.x > p.half - 22 ? 1 : 0, mode === 'rail' ? 0.3 : 0.09, 1);
    s.gear.to(mode === 'rail' && s.half.x > p.half - 12 && s.bottom.x > p.trayBottom - 10 ? 1 : 0, mode === 'rail' ? 0.4 : 0.08, mode === 'rail' ? 0.7 : 1);
    s.shoulder.to(mode === 'dot' ? rest.shoulder : wideShoulder(size.W), 0.4, 1);

    if (front()) {
      if (phase === 'swell') {
        // Before it opens by itself, the notch takes a breath. At the top of it, the drop runs out into the panel.
        s.half.to(rest.half + 12, 0.42, 0.7);
        s.bottom.to(rest.bottom + 16, 0.5, 0.62);
        s.round.to(1, 0.24, 1);
        s.neck.to(8, 0.3, 1);
        s.sag.to(5, 0.4, 0.8);
        if (s.bottom.x < rest.bottom + 13 || s.bottom.v > 10) return;
      }
      phase = 'rest';
      s.sag.to(0, 0.3, 1);
      s.half.to(p.panelHalf, 0.42, 0.74);
      s.bottom.to(p.panelBottom, 0.46, 0.84);
      s.neck.to(s.half.x < p.panelHalf * 0.86 ? 20 : 0, 0.26, 1);
      s.r.to(NOTCH.r, 0.4, 1);
      s.round.to(0, 0.34, 1);
      return;
    }
    if (phase === 'swell') phase = 'rest';

    if (mode === 'rail') {
      if (phase === 'empty' || phase === 'gather') phase = 'rest';
      if (phase === 'drop' && s.bottom.x > top + 16) phase = 'spread';
      if (phase === 'drop') {
        s.half.to(rest.half + 16, 0.24, 0.9);
        s.bottom.to(top + 40, 0.24, 1);
        s.neck.to(18, 0.2, 1);
        s.round.to(1, 0.16, 1);
        s.sag.to(7, 0.22, 1);
        return;
      }
      const spreading = phase === 'spread';
      const wide = s.half.x / p.half;
      s.half.to(p.half, spreading ? 0.42 : 0.38, spreading ? 0.68 : 0.8);
      s.bottom.to(p.goal + 10 * s.drag.x, spreading ? 0.44 : 0.36, spreading ? 0.72 : 0.78);
      s.neck.to(spreading && wide < 0.84 ? 24 : 0, 0.24, 1);
      s.sag.to(spreading && wide < 0.9 ? 6 : 0, 0.34, 0.9);
      s.r.to(NOTCH.r, 0.3, 1);
      s.round.to(spreading && wide < 0.9 ? 0.8 : 0, spreading ? 0.2 : 0.42, 1);
      if (spreading && wide > 0.97 && s.round.x < 0.03 && s.neck.x < 1) phase = 'rest';
      return;
    }

    if (peeks) {
      phase = 'rest';
      const q = peekShape();
      s.half.to(q.half, 0.4, 0.68);
      s.bottom.to(q.bottom + 10 * s.drag.x, 0.38, 0.66);
      s.neck.to(s.half.x < q.half * 0.86 ? 14 : 0, 0.24, 1);
      s.r.to(22, 0.3, 1);
      s.round.to(0, 0.3, 1);
      s.sag.to(0, 0.3, 1);
      return;
    }

    // idle
    if (phase !== 'gather' && phase !== 'rest') phase = 'empty';
    s.sag.to(0, 0.2, 1);
    if (phase === 'empty') {
      s.neck.to(14, 0.2, 1);
      if (formsShown() < 0.35 && s.card.x < 0.4 && s.pill.x < 0.4 && meters.every((m) => m.pop.x < 0.45)) phase = 'gather';
      else return;
    }
    if (phase === 'gather') {
      // The height goes first; the sides follow and swing a little past the ears before they come to rest.
      const high = s.bottom.x - rest.bottom;
      s.bottom.to(rest.bottom, 0.34, 1);
      s.half.to(rest.half, high > 90 ? 0.6 : 0.4, 0.66);
      s.neck.to(high > 14 ? 40 : 0, high > 14 ? 0.24 : 0.16, 1);
      s.round.to(high > 5 ? 1 : 0, 0.18, 1);
      s.r.to(rest.r, 0.3, 1);
      if (high < 0.6 && s.neck.x < 1 && Math.abs(s.half.v) < 40) phase = 'rest';
      return;
    }
    const tug = Math.max(0, s.drag.x);
    const full = pop.wants() && popMay(); // it has something for you
    if (full) s.sag.to(3, 0.3, 0.8);
    s.half.to(rest.half + 3 * s.lean.x + 8 * tug, 0.42, 0.62);
    s.bottom.to(rest.bottom + (full ? 5 : 4 * s.lean.x) + 16 * tug, full ? 0.26 : 0.34, 0.8);
    s.neck.to(0, 0.2, 1);
    s.r.to(rest.r, 0.3, 1);
    s.round.to(0, 0.3, 1);
  }

  /** Straight to the end of the current movement. */
  function settle() {
    for (let i = 0; i < 8; i += 1) {
      steer();
      for (const spring of Object.values(s)) spring.jump();
      phase = 'rest';
    }
    const here = mode === 'rail' ? 1 : 0;
    for (const p of allPanels) p.form.jump(p === front() ? 1 : 0);
    for (const m of meters) {
      m.x.jump();
      m.y.jump();
      m.pop.jump(here);
      m.sweep.jump(here);
      m.count.jump(1);
      m.wait = 0;
    }
  }

  /** Reduced motion: the new outline fades in over the old one, then the old one fades out. No morph. */
  let fades = [];
  const aim = () => [s.half, s.bottom].map((x) => x.x.toFixed(1)).join();
  function swap() {
    const old = bodyPath.getAttribute('d');
    const before = aim();
    settle();
    if (before === aim() || !old) return;
    for (const f of fades) f?.cancel();
    ghostPath.setAttribute('d', old);
    ghostPath.style.display = 'block';
    fades = [
      animate(bodyPath, [{ opacity: 0 }, { opacity: 1 }], { duration: 110, easing: 'ease-out', calm: true }),
      animate(content, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'ease-out', calm: true }),
      animate(ghostPath, [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { duration: 220, calm: true }),
    ];
    fades[2].onfinish = () => { ghostPath.style.display = 'none'; };
  }

  /* ---- one frame ---- */

  let even = 0; // the frames after a panel was laid out take longer: they must not look like a jump
  let drawing = false;
  function frame(dt) {
    drawing = true;
    try { return paint(dt); } finally { drawing = false; }
  }
  function paint(dt) {
    if (even > 0) { even -= 1; dt = Math.min(dt, 1 / 60); }
    if (timeScale !== 1) pace();
    steer();
    let moving = phase !== 'rest';
    // In steps of at most one 60 Hz frame, so the choreography is the same at 30 fps.
    const steps = Math.max(1, Math.ceil(dt * 60 - 0.2));
    for (let i = 0; i < steps; i += 1) {
      if (i > 0) steer();
      for (const spring of Object.values(s)) moving = spring.step(dt / steps) || moving;
    }

    // Speed shows in the shape: what falls hangs through a little.
    const fall = clamp(s.bottom.v * 0.011, 0, 14);
    shape = silhouette({
      ...size, notch, half: s.half.x, bottom: s.bottom.x, neck: s.neck.x, neckY: place.strip || 14, r: s.r.x, round: s.round.x,
      sag: Math.max(0, s.sag.x) + fall, shoulder: s.shoulder.x,
    });
    if (tear.step(dt)) moving = true;
    let outline = '';
    let low = shape.g.low;
    if (tear.busy() || tear.guest()) {
      const { body, extra } = tear.dress(shape.body);
      shape = { ...shape, body };
      outline = extra.map((arcs) => pathOf(arcs)).join('');
      for (const m of [...meters, ...strays]) low = Math.max(low, (tear.ring(m.id)?.y ?? 0) + BLOB_R + 8);
    }
    if (pop.step(dt, popAt())) moving = true;
    outline += pop.outlines().map((arcs) => pathOf(arcs)).join('');
    draw(bodyPath, 'd', toPath(shape) + outline);
    const { g } = shape;

    // Nothing is clipped by the outline itself: a clip that changes shape on every frame is what phones choke on.
    if (formsShown() > 0) {
      // Panels are black boxes themselves in places: they end where the round corner begins to cut into them.
      const a = clamp(panelWidth(mode) / 2 - (g.half - g.r), 0, g.r);
      low = g.bottom - g.r + Math.sqrt(g.r * g.r - a * a);
    }
    const up = Math.round((Math.min(low, size.H) - size.H) * 100) / 100;
    put(cut, 'transform', `translateY(${px(up)})`);
    put(hold, 'transform', `translateY(${px(-up)})`);

    // The strip. The wall there is the neck's.
    const wall = g.neckHalf;
    const inset = notch.real ? lerp(10, 20, smooth(rest.half + 4, rest.half + 40, wall)) : 8;
    const fits = notch.real ? smooth(rest.ear - 12, rest.ear - 2, wall - notch.width / 2) : smooth(rest.half - 6, rest.half - 1, wall);
    put(earLeft, 'transform', `translateX(${px(g.cx - wall + inset)})`);
    put(earRight, 'transform', `translateX(${px(g.cx + wall - inset - 131)})`);
    show(earLeft, s.ears.x * fits);
    show(earRight, s.ears.x * fits);
    earRing.paint(meters[index(subject)]?.gauge?.pct ?? s.pct.x);
    earRing.mark.show(s.ears.target > 0 || s.ears.x > 0.01);
    for (const m of meters) m.ring.mark.show(mode === 'rail');
    const head = s.head.x * smooth(place.half - 30, place.half - 8, wall);
    put(period, 'transform', `translateX(${px(g.cx - wall + 13)})`);
    put(total, 'transform', `translateX(${px(g.cx + wall - 21 - 130)})`);
    show(period, head);
    show(total, head);

    // The row of rings hangs on the lower edge while it falls.
    const calm = motion.matches;
    const drop = calm ? 0 : clamp((Math.min(g.bottom, place.trayBottom + 4) - place.trayBottom) * 0.55, -22, 3);
    const rowY = place.rowY - place.strip;
    for (const m of meters) moving = paintMeter(m, dt, g, drop) || moving;
    if (strays.length) {
      for (const m of strays) paintMeter(m, dt, g, 0);
      if (strays.some((m) => !tear.ring(m.id))) dropStrays();
    }
    put(gear, 'transform', `translate(${px(place.gearX + g.half - Math.max(g.half, place.half))}, ${px(rowY + drop)}) scale(${lerp(0.6, 1, s.gear.x).toFixed(3)})`);
    show(gear, s.gear.x);
    put(turn, 'transform', `rotate(${s.spin.x.toFixed(2)}deg)`);
    put(marker, 'transform', `translate(${px(s.markX.x)}, ${px(s.markY.x + drop)}) scaleX(${(0.3 + 0.7 * clamp(s.mark.x, 0, 1.2)).toFixed(3)})`);
    show(marker, mode === 'rail' ? s.mark.x : s.card.x);
    welcomeGuest();
    if (guest || slot.style.opacity) {
      if (place.slotAt) put(slot, 'transform', `translate(${px(place.slotAt[0])}, ${px(place.slotAt[1] - place.strip)})`);
      show(slot, guest && place.slotAt ? 1 : 0);
    }

    const cardDrop = calm ? 0 : clamp((Math.min(g.bottom, place.openBottom) - place.openBottom) * 0.12, -9, 0);
    put(cards, 'transform', `translate(${px(g.cx - place.half + s.side.x)}, ${px(cardDrop)})`);
    show(cards, s.card.x);

    if (mode === 'peek' || s.pill.x > 0) {
      put(peek, 'transform', `translate(${px(g.cx)}, ${px((g.bottom - peekShape().bottom) * 0.8)})`);
      show(peek, s.pill.x);
    } else show(peek, 0);
    for (const p of allPanels) if (paintPanel(p, dt, g)) moving = true;

    // The outline moved under a resting pointer: clicks must follow it.
    updateInteractive();
    if (pointer.inside && mode === 'rail' && !auto && !grabbed && pointerType === 'mouse') {
      const where = `${zone()} ${ringUnderPointer()}`;
      if (where !== felt) { felt = where; evaluate(); moving = true; }
    } else felt = null;
    return moving;
  }

  function paintPanel(p, dt, g) {
    const { node, form } = p;
    const open1 = p === front();
    if (!open1) form.to(0, 0.1, 1);
    else if (form.target === 0 && phase !== 'swell' && s.half.x > place.panelHalf * 0.93 && g.bottom > lerp(place.strip, place.panelBottom, 0.4)
      && meters.every((m) => m.pop.x < 0.25) && s.card.x < 0.25 && allPanels.every((other) => other === p || other.form.x < 0.2)) {
      form.to(1, 0.26, 1);
      if (!p.rows) prepare(p);
      for (const a of p.rows) a.play();
      p.rows = null;
    }
    const busy = form.step(dt) || (open1 && form.target === 0);
    if (open1) {
      // Only when an open panel changes its height does its footer ride on the lower edge; opening is a matter of the box above.
      if (resizing && s.bottom.done) resizing = false;
      put(node, 'height', px(resizing ? g.bottom - place.strip : place.panelBottom - place.panelTop));
      put(node, 'transform', `translate(${px(g.cx)}, ${px(resizing || motion.matches ? 0 : clamp((g.bottom - place.panelBottom) * 0.08, -28, 2))})`);
    }
    // One percent cannot be seen, but unlike zero it is painted: that happens at the click and not halfway. A question
    // stays at zero, because its buttons count from the moment it comes into view.
    show(node, open1 && p !== panels.request ? Math.max(0.01, form.x) : form.x);
    if (open1 && focusPanel && form.x > 0.004) {
      focusPanel = false;
      if (!node.contains(document.activeElement)) p.api.focus?.();
    }
    return busy;
  }

  /** One ring: comes in with a small spring once the liquid has reached it, the ones next to the notch first. */
  function paintMeter(m, dt, g, drop) {
    let busy = m.x.step(dt);
    if (m.gauge?.step(dt)) busy = true;
    if (m.y.step(dt)) busy = true;
    const x = m.x.x;
    const out = tear.ring(m.id); // under a finger, or on its way back in
    if (out && (mode === 'rail' || out.out > 0.05)) {
      m.pop.jump(1);
      m.sweep.jump(1);
      if (!m.count.done) m.count.step(dt);
      put(m.button, 'transform', `translate(${px(out.x)}, ${px(out.y - place.strip)})`);
      // Outside it is as large as every floating ring, 44 px.
      put(m.inner, 'transform', `scale(${lerp(1, 44 / place.ring, out.out).toFixed(4)})`);
      put(m.label, 'opacity', out.out < 0.2 && ['swallow', 'return'].includes(out.phase) ? '' : '0');
      show(m.button, 1);
      m.paint(how());
      return true;
    }
    const reach = smooth(0, 14, g.half - Math.abs(x - g.cx) - place.ring / 2 - 9) * smooth(place.trayBottom - 22, place.trayBottom - 8, g.bottom);
    if (mode === 'rail') {
      if (m.pop.target === 0) {
        busy = true;
        if (reach > 0.4 && formsShown() < 0.2) {
          m.wait -= dt;
          if (m.wait <= 0) {
            m.pop.to(1, 0.4, 0.6);
            m.sweep.to(1);
          }
        }
      }
    } else {
      m.pop.to(0, 0.12, 1);
      if (m.pop.x < 0.02 && m.sweep.x > 0) m.sweep.jump(0);
    }
    if (m.pop.step(dt)) busy = true;
    if (m.sweep.step(dt)) busy = true;
    if (!m.count.done) {
      if (m.count.step(dt)) busy = true;
      cardNodes.get(m.id)?.paint(m.current());
    }
    const pop = m.pop.x;
    const rowY = m.y.x + drop;
    const seen = clamp(pop * 1.25, 0, 1) * (mode === 'rail' ? 1 : reach);
    put(m.button, 'transform', `translate(${px(x)}, ${px(rowY - (1 - Math.min(1, pop)) * 9)})`);
    put(m.inner, 'transform', pop === 1 ? '' : `scale(${(0.78 + 0.22 * pop).toFixed(4)})`);
    put(m.label, 'opacity', '');
    put(m.button, 'opacity', seen.toFixed(3));
    put(m.button, 'visibility', seen > 0.004 || mode === 'rail' ? 'visible' : 'hidden');
    m.paint(how());
    return busy;
  }

  /** The panel's rows will come down one after the other. Measured and laid out at the click, played when there is room. */
  function prepare(p) {
    for (const a of p.rows ?? []) a.cancel();
    p.rows = [];
    if (motion.matches) return;
    put(p.node, 'height', px(place.panelBottom - place.panelTop));
    let rows = [];
    for (const child of p.node.children) {
      let node = child;
      if (node.matches('.st-scroll, .in-scroll')) {
        while (node && node.children.length) {
          const shown = [...node.children].filter((c) => c.offsetHeight > 0);
          if (shown.length !== 1) { rows.push(...shown); break; }
          [node] = shown;
        }
      } else if (node.offsetHeight > 2) rows.push(node);
    }
    rows = rows.slice(0, 14);
    p.rows = rows.map((row, i) => {
      const a = animate(row, [{ opacity: 0, transform: 'translateY(-9px)' }, { opacity: 1, transform: 'none' }], {
        duration: 300, delay: i * 20, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards',
      });
      a.pause();
      return a;
    });
    even = 3;
  }

  const ticker = new Ticker(frame);

  /* ---- pictures that have just been made: media.js has the physics, here is where they come out ---- */

  const pop = createPop({
    layer: popLayer, edge, calm: () => motion.matches, wake: () => ticker.wake(), later, cancel,
    say: (text) => notice(text),
    more(result) { // a right click: the card has everything that can be done with it
      auto = false;
      visited = true;
      if (closed()) open(popId); else openCard(popId);
      cardNodes.get(popId)?.shelf?.choose(result.id);
    },
    onEvent: (name, speed) => { s.bottom.v += name === 'out' ? 70 : Math.min(150, 40 + speed * 0.15); },
  });
  /** Is there room and peace for a picture? Everything else goes first. */
  function popMay() {
    return (mode === 'dot' || (mode === 'rail' && card === null)) && index(popId) >= 0 && !notch.quiet && !requests.length && !coming && !tear.pulling() && !guest && !noteHeight && s.card.x < 0.3;
  }
  function popAt() {
    const m = meters[index(popId)];
    const tray1 = mode === 'rail';
    return {
      chain: () => chainOf(shape.body), wall: shape.g.low, along: tray1 && m ? m.x.x : place.cx, dir: DOWN, lo: 6, hi: size.W - 6, may: popMay(),
      ready: motion.matches || (phase === 'rest' && !m?.gauge?.closing && (tray1 ? m?.pop.x > 0.95 : s.bottom.x > rest.bottom + 3.5)),
      map: (x, y) => [x, y],
    };
  }
  /** While something is being made the ring moves in small steps: a timer, no frames. */
  const makes = () => meters.find((m) => m.gauge && m.item.making?.length);
  const pulse = createPulse(() => {
    const m = !dead && (mode === 'rail' || mode === 'dot') && makes();
    if (!m || (mode === 'dot' && subject !== m.id)) return null;
    return m.gauge.pace(Date.now()) ?? (card === m.id ? 1000 : null);
  }, () => {
    const m = makes();
    if (!m) return; // its ring was taken away
    const now = Date.now();
    m.gauge.tick(now);
    m.paint(how());
    if (card === m.id) cardNodes.get(card)?.shelf?.tick(now);
    if (mode === 'dot') {
      earRing.paint(m.gauge.pct ?? s.pct.x);
      const said = earText.textContent;
      renderEars();
      if (said !== earText.textContent) retarget();
    }
    if (!m.gauge.x.done) ticker.wake();
  });

  /* ---- what the others hear about it ---- */

  function stateName() {
    if (mode === 'settings') return settingsNode.querySelectorAll('[role="tab"]')[1]?.getAttribute('aria-selected') === 'true' ? 'costs' : 'settings';
    if (mode === 'rail' && card !== null) return `${pinned ? 'pinned' : 'card'}:${index(card)}`;
    return mode;
  }
  function report() {
    const name = stateName();
    if (name === reported) return;
    reported = name;
    for (const cb of watchers) cb(name);
  }
  on(settingsNode, 'click', () => queueMicrotask(report));
  on(settingsNode, 'keyup', () => queueMicrotask(report));
  // Opened by itself, the welcome panel leaves the keyboard where it is until somebody clicks into it.
  on(panels.welcome.node, 'pointerdown', () => { if (!auto && mode === 'welcome') sendKeyboard(true); });

  /** The ring in use glows a little, the others step back. */
  function warm(id) {
    if (id !== undefined) hovered = id;
    const own = mode === 'rail' ? hovered ?? card : null;
    if (own === hot) return;
    hot = own;
    tray.classList.toggle('has-hot', hot !== null && meters.length > 1);
    for (const m of meters) m.button.classList.toggle('hot', m.id === hot);
  }

  /* ---- state changes ---- */

  function clearTimers() {
    leaveTimer = cancel(leaveTimer);
    intentTimer = cancel(intentTimer);
    dwellTimer = cancel(dwellTimer);
    calling = cancel(calling);
  }

  /** Idle or peek -> tray. `id` = a card to open along with it. */
  function open(id = null) {
    if (!closed()) return;
    const fromPeek = mode === 'peek';
    if (fromPeek) endPeek(false);
    clearTimers();
    mode = 'rail';
    phase = fromPeek || s.bottom.x > place.strip + 24 ? 'spread' : 'drop';
    openedAt = performance.now();
    if (id !== null && index(id) >= 0) {
      card = id;
      roving(id);
    }
    retarget();
    line();
  }

  /** Who comes in when: from the middle outwards. */
  function line() {
    const far = meters.map((m, i) => [Math.abs(place.rings[i] - place.cx), m]).sort((a, b) => a[0] - b[0]);
    far.forEach(([, m], rank) => { m.wait = rank * Math.min(0.035, 0.2 / far.length); });
  }

  function openCard(id) {
    if (mode !== 'rail' || index(id) < 0 || card === id) return;
    card = id;
    roving(id);
    retarget();
  }

  function setPinned(want) {
    const was = pinned;
    pinned = want && card !== null;
    retarget();
    if (pinned && !was) {
      animate(cardNodes.get(card).pin.firstChild, [
        { transform: 'scale(1) rotate(0)' }, { transform: 'scale(.72) rotate(-14deg)', offset: 0.22 },
        { transform: 'scale(1.24) rotate(4deg)', offset: 0.58 }, { transform: 'scale(1) rotate(0)' },
      ], { duration: 380, easing: 'ease-out' });
    }
    if (!pinned) evaluate();
  }

  /** Back into the notch, or to the bare tray if it is always visible. */
  function collapse() {
    clearTimers();
    asked += 1;
    coming = null;
    front()?.api?.close?.();
    if (mode === 'peek') endPeek(false);
    if (draftTheme) { draftTheme = null; renderData(); }
    dirty = false;
    goBack = null;
    pinned = false;
    card = null;
    keyboard = false;
    visited = true;
    auto = false;
    touching = false;
    hovered = null;
    mode = base();
    phase = mode === 'dot' ? 'empty' : 'rest';
    if (stage.contains(document.activeElement)) document.activeElement.blur();
    sendKeyboard(false);
    retarget();
  }

  function sendKeyboard(want) {
    if (want === keyboardSent) return;
    keyboardSent = want;
    edge.setKeyboard(want);
  }

  /** Stays for a while even if the pointer is somewhere else. */
  function linger(ms) {
    visited = false;
    lingerFrom = performance.now();
    leaveTimer = cancel(leaveTimer);
    leaveTimer = later(() => {
      leaveTimer = null;
      visited = true;
      evaluate();
    }, ms);
  }

  /** After a panel that was called from somewhere: the pointer still rests where its larger outline was, so there is time to come over. */
  function awaitPointer() {
    if (auto || keyboard || pinned) evaluate(); else { linger(LINGER_MS); evaluate(); }
  }

  function openByKeyboard() {
    keyboard = true;
    clearTimers();
    const id = card ?? waitingItem()?.id ?? meters[0]?.id ?? null;
    open(id);
    sendKeyboard(true);
    openCard(id);
    const target = meters[Math.max(0, index(id))];
    // Not painted yet, but focus needs it to be visible now.
    if (target) put(target.button, 'visibility', 'visible');
    target?.button.focus({ preventScroll: true, focusVisible: true });
  }

  /* ---- peek: the notch speaks up by itself ---- */

  function fillPeek() {
    const item = items.find((i) => i.id === peeking);
    if (!item) return null;
    const text = peekText(item, currency(), nowMs(), snapshot?.period);
    if (isPlan(item) && !Number.isFinite(item.left) && /spent/.test(text.line)) text.line = `${money(item.spent, currency())} at API prices`;
    // Beside a real notch the ears carry ring and number.
    setText(peekName, notch.real ? item.name : text.title);
    setText(peekLine, text.line);
    peek.dataset.status = item.status;
    peek.style.setProperty('--color', tint(item.color));
    if (peek.dataset.icon !== item.icon) {
      peek.dataset.icon = item.icon;
      peekIcon.replaceChildren(providerIcon(item.icon));
    }
    return text;
  }

  function showPeek(id, stay = false) {
    if (mode !== 'dot' || index(id) < 0 || requests.length || coming || notch.quiet) return;
    peeking = id;
    const said = fillPeek();
    mode = 'peek';
    setText(live, `${said.title}. ${said.line}`);
    peekTimer = cancel(peekTimer);
    if (!stay) peekTimer = later(() => endPeek(true), PEEK_MS);
    retarget();
  }

  function endPeek(sink) {
    peekTimer = cancel(peekTimer);
    peeking = null;
    setText(live, '');
    if (!sink) { peekQueue = []; return; }
    if (mode !== 'peek') return;
    mode = 'dot';
    phase = 'empty';
    retarget();
    if (peekQueue.length) {
      peekTimer = later(() => {
        peekTimer = null;
        const next = peekQueue.shift();
        if (next) showPeek(next);
      }, 700);
    }
  }

  /** Only news counts: something crossed a line since the last snapshot, and not because a setting changed. */
  function lookForNews(before, after) {
    if (!ready || !before || !after) return;
    for (const item of items) {
      const old = before.items.find((i) => i.id === item.id);
      if (old) activityNews(item, activityOf(old), activityOf(item));
    }
    if (settingsTouched || !closed() || settings.notifications === false || newcomer()) return;
    if (['mode', 'period', 'currency'].some((k) => before[k] !== after[k])) return;
    const rank = { warn: 1, over: 2 };
    for (const item of items) {
      const old = before.items.find((i) => i.id === item.id);
      if (!old) continue;
      const crossed = (rank[item.status] ?? 0) > (rank[old.status] ?? 0);
      const broke = item.status === 'error' && old.status !== 'error';
      if ((crossed || broke) && peeking !== item.id && !peekQueue.includes(item.id)) peekQueue.push(item.id);
    }
    if (mode === 'dot' && peekTimer === null && peekQueue.length) showPeek(peekQueue.shift());
  }

  function activityNews(item, was, is) {
    if (settings.codeStates === false || !is || (was?.state === is.state && was?.id === is.id)) return;
    const where = is.project ? ` in ${is.project}` : '';
    if (is.state === 'done') {
      if (doneFor) cancel(doneFor.timer);
      setText(live, `${shortName(item)} is done${where}`);
      doneFor = { id: item.id, timer: later(() => { doneFor = null; retarget(); }, DONE_MS) };
      retarget();
      // The arc closes, then the check is drawn.
      animate(tickLine, [{ strokeDashoffset: 1 }, { strokeDashoffset: 1, offset: 0.55 }, { strokeDashoffset: 0 }], { duration: 900, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'backwards' });
    } else if (is.state === 'waiting') {
      setText(live, `${shortName(item)} needs you${where}`);
      if (closed() && !motion.matches) { // one knock from inside
        s.bottom.v += 100;
        glow(tint(item.color));
      }
      retarget();
    }
  }

  /** The light of a tool behind the black, once. */
  function glow(color) {
    halo.style.setProperty('--color', color);
    animate(halo, [
      { opacity: 0, transform: 'scale(.4, .3)' }, { opacity: 1, transform: 'scale(1)', offset: 0.42, easing: 'ease-in-out' }, { opacity: 0, transform: 'scale(1.35, 1.2)' },
    ], { duration: 900, easing: 'cubic-bezier(.2,.7,.3,1)' });
  }

  /* ---- panels ---- */

  const optionsFor = {
    settings: () => ({
      edge,
      getSnapshot: () => snapshot,
      onDirty: (value) => { dirty = Boolean(value); if (!dirty) evaluate(); },
      onClose: () => closePanel('settings'),
      onWelcome: () => openPanel('welcome'),
      onInsights: () => openPanel('insights', {}),
      onMcp: () => openPanel('mcp'),
      onBoard: loadBoard && (() => openPanel('board')),
      onPreview: (draft) => { draftTheme = draft?.theme ?? null; renderData(); ticker.wake(); }, // colours show before they are saved
    }),
    welcome: () => ({
      edge,
      getSettings: () => settings,
      getSnapshot: () => snapshot,
      onDone: () => leaveWelcome(LINGER_MS),
      onClose: () => leaveWelcome(newcomer() ? LINGER_MS : 0),
      onSettings: () => openPanel('settings'),
    }),
    request: () => ({ edge, onEmpty: noneLeft, onBack: () => takeKeys(false), getColor: colorOf }),
    prompt: () => ({ edge, getSettings: () => settings, getColor: colorOf, onClose: () => closePanel('prompt'), onProject: loadProject && ((id) => openPanel('project', { id })) }),
    mcp: () => ({ edge, getSettings: () => settings, getColor: colorOf, onClose: () => closePanel('mcp') }),
    project: () => ({
      edge, getSettings: () => settings, getColor: colorOf, onBack: () => closePanel('project'), onClose: () => closePanel('project', true),
      onPrompt: (id) => openPanel('prompt', { id }), onBoard: () => openPanel('board'), onRequest: (id) => openRequest(id),
    }),
    board: () => ({
      edge, getSettings: () => settings, getColor: colorOf, onBack: () => closePanel('board'), onClose: () => closePanel('board', true),
      onProject: (id) => openPanel('project', { id }), onRequest: (id) => openRequest(id),
    }),
    insights: () => ({ edge, getSettings: () => (draftTheme ? { ...settings, theme: draftTheme } : settings), onClose: () => closePanel('insights'), onPlanPrice: (providerId) => openPanel('settings', { planPrice: providerId }) }),
  };
  function leaveWelcome(ms) {
    closePanel('welcome');
    if (mode === 'rail' && !auto && ms) linger(ms);
  }

  /** Loads a panel once. A broken file must not take the meter down with it. */
  function ensure(p) {
    p.loading ??= (async () => {
      let api;
      try {
        const mount = await p.load();
        if (dead) return;
        api = mount(p.node, optionsFor[p.name]());
      } catch (error) {
        console.error(`The ${p.name} panel could not be loaded`, error);
        const close = button('', 'Close');
        close.addEventListener('click', () => closePanel(p.name));
        p.node.replaceChildren(el('div', 'panel-fallback', 'This part could not be loaded. Restart EdgeMeter, or install it again if that does not help.', close));
        api = { broken: true, open() {}, set() {}, close() {}, update() {}, isDirty: () => false, height: () => 150 };
      }
      on(p.node, 'settings:resize', () => {
        report();
        if (mode !== p.name) return;
        const h = clamp(panelHeight(), 100, place.maxPanel);
        if (Math.abs(h - (place.panelBottom - place.panelTop)) <= 0.5) return;
        if (p.form.x > 0.9) resizing = true;
        retarget();
      });
      p.api = api;
      if (projects && (p === panels.project || p === panels.board)) api.update?.(projects);
    })();
    return p.loading;
  }

  async function openPanel(name, how = {}) {
    if (mode === name) {
      if ((name === 'insights' && Object.keys(how).length) || (name === 'prompt' && how.id)) fill(front(), how);
      else if (name === 'project' && how.id !== shown.id) { // another one, in the same place
        trail = how.trail ?? [...trail, { panel: name, how: shown }];
        shown = { id: how.id };
        asked += 1;
        coming = null;
        fill(front(), how);
        animate(front().node, [{ opacity: 0.15 }, { opacity: 1 }], { duration: 220, easing: 'ease-out' });
      }
      return;
    }
    const p = panels[name];
    const byKeyboard = keyboard || gear.matches(':focus-visible');
    clearTimers();
    const mine = (asked += 1);
    coming = name;
    const known = () => ({ settings, snapshot, secrets: {} });
    const [state] = await Promise.all([name === 'settings' ? Promise.resolve(edge.getState()).catch(known).then((now) => ({ ...now, ...how })) : how, ensure(p)]);
    if (AHEAD.has(name) && p.api && mode !== name && mine === asked && !dead) { // its figures first, then the movement: building them takes a while
      const figures = fill(p, how);
      await Promise.race([figures, new Promise((done) => { later(done, 250 * timeScale); })]);
      if (mine !== asked && mode !== name && coming !== name) p.api.close?.();
    }
    if (dead || mine !== asked) return; // something else was asked for meanwhile
    coming = null;
    if (mode === name || !p.api) return;
    if (name === 'request') {
      if (!requests.length) return;
      if (p.api.broken) { // nothing to show it with: the tool shall ask in the terminal, now and not after a timeout
        for (const r of requests) if (r.answerable) Promise.resolve(edge.answerRequest?.(r.id, 'terminal')).catch(() => {});
        return;
      }
      goBack = how.back ?? (pinned ? spot() : { open: mode === 'rail', card: null });
    } else if (mode === 'request' && how.trail && requests.length) { p.api.close?.(); return; } // another one has come in on the way back
    if (GUESTS.has(name)) { // when it closes, everything is as it was
      if (how.trail) trail = how.trail; // on the way back
      else if (GUESTS.has(mode)) {
        const seen = trail.findIndex((x) => x.panel === name && x.how?.id === how.id);
        trail = seen < 0 ? [...trail, { panel: mode, how: shown }] : trail.slice(0, seen); // it lies further down: no going in circles
      } else trail = [['settings', 'insights'].includes(mode) ? { panel: mode } : mode === 'request' ? goBack : spot()];
      shown = { ...how, trail: undefined };
    }
    const fromIdle = mode === 'dot';
    if (mode === 'peek') endPeek(false);
    front()?.api.close?.();
    if (draftTheme) { draftTheme = null; renderData(); }
    dirty = false;
    resizing = false;
    mode = name;
    if (name === 'request') { // the one that was asked for is chosen before anything is painted
      p.api.set(requests);
      if (how.id) p.api.show?.(how.id);
      p.api.open();
    }
    else if (!AHEAD.has(name)) fill(p, state);
    if (fromIdle && ['welcome', 'request'].includes(name) && !motion.matches) phase = 'swell';
    if (name === 'request') announce();
    else if (!auto && (['settings', 'insights'].includes(name) || GUESTS.has(name) || keyboardSent)) sendKeyboard(true);
    if (gear === document.activeElement && !byKeyboard) gear.blur(); // or Esc would leave a focus ring there
    retarget();
    prepare(p);
    focusPanel = byKeyboard && name !== 'request'; // a question never takes the focus by itself
    if (name === 'prompt' && !auto) { // the first letter must not be lost: it has the keyboard before it can be seen
      put(p.node, 'visibility', 'visible');
      p.api.focus?.();
      if (!p.node.contains(document.activeElement)) focusPanel = true;
    }
  }

  /** Tells a panel what to show. Resolves when it is drawn. */
  function fill(p, how) {
    const what = { project: how.id, prompt: { settings, ...(how.id && { project: how.id }) }, board: undefined, mcp: undefined };
    return (async () => p.api.open(Object.hasOwn(what, p.name) ? what[p.name] : how))().catch((error) => console.error(error));
  }

  const spot = () => ({ open: mode === 'rail', card: mode === 'rail' ? card : null, pinned });
  /** The question of a project. Afterwards the panel that showed it is there again. */
  function openRequest(id) {
    if (!requests.some((r) => r.id === id)) return;
    openPanel('request', { id, back: GUESTS.has(mode) && mode !== 'prompt' ? { panel: mode, how: { ...shown, trail } } : undefined });
  }

  /** Asks first if there are unsaved edits; the form then calls onClose. */
  function askToClose() {
    if (mode === 'request') return; // it stays until it is answered
    const p = front();
    if (p?.api.requestClose) p.api.requestClose();
    else closePanel(mode);
  }

  /** One step back; `all`: to how it was before the first of the panels that lead to each other. */
  function closePanel(name, all = false) {
    if (mode !== name) return;
    const p = panels[name];
    const from = GUESTS.has(name) ? (all ? trail[0] : trail.at(-1)) ?? { open: false, card: null } : name === 'request' ? goBack : null;
    if (from?.panel) {
      if (panels[from.panel].api?.broken) { collapse(); return; }
      openPanel(from.panel, from.how?.trail ? from.how : { ...from.how, ...(GUESTS.has(from.panel) && { trail: trail.slice(0, -1) }) }).then(() => {
        if (dead || mode !== from.panel) return;
        awaitPointer();
      });
      return;
    }
    p.api.close?.();
    if (draftTheme) { draftTheme = null; renderData(); }
    dirty = false;
    const back1 = from ?? (name === 'request' ? null : { open: true, card: pinned ? card : null });
    goBack = null;
    if (p.node.contains(document.activeElement)) document.activeElement.blur();
    if (name !== 'request' && requests.length && !panels.request.api?.broken) { // it has waited long enough
      if (!keyboard) sendKeyboard(false);
      openPanel('request', { back: back1 }).then(() => closePanel(name)); // does nothing unless the request is gone by now
      return;
    }
    if (!back1?.open) { collapse(); return; }
    mode = 'rail';
    phase = 'rest';
    openedAt = performance.now();
    visited = true;
    card = back1.card !== null && index(back1.card) >= 0 ? back1.card : null;
    pinned = card !== null && back1.pinned !== false;
    if (!keyboard) sendKeyboard(false);
    retarget();
    line();
    if (keyboard) { put(gear, 'visibility', 'visible'); gear.focus({ preventScroll: true, focusVisible: true }); }
    if (GUESTS.has(name) && from) awaitPointer(); else evaluate();
  }

  /* ---- permission requests ---- */

  const isAsking = (m) => requests.some((r) => r.tool === (m.item.kind ?? m.item.id));
  const colorOf = (tool) => tint(settings.providers?.find((p) => p.kind === tool)?.color ?? '#6cb6ff');

  /** The ring of a tool that waits, and the gear when something was put off. */
  function markWaiting() {
    const waiting = requests.length > 0 && front() !== null && mode !== 'request';
    const mark = waiting ? 'request' : newcomer() && mode !== 'welcome' ? 'welcome' : null;
    setAttr(gear, 'data-mark', mark);
    if (waiting) gear.style.setProperty('--color', colorOf(requests[0].tool));
    const count = requests.length;
    const more = { request: `, ${count === 1 ? 'a permission request is' : `${count} permission requests are`} waiting`, welcome: ', set up your tools' };
    setAttr(gear, 'aria-label', `Settings${more[mark] ?? ''}`);
    for (const m of meters) m.button.toggleAttribute('data-asking', isAsking(m));
  }

  function announce() {
    const [r] = requests;
    const name = settings.providers?.find((p) => p.kind === r.tool)?.name ?? r.tool;
    setText(live, `${name} asks for permission: ${r.title ?? ''}`);
    if (phase === 'swell') glow(colorOf(r.tool));
  }

  /** Opens the question from idle, peek or tray. Never over another panel, and not while a ring is being pulled. */
  function callForAnswer() {
    if (!ready || !requests.length || front() || tear.pulling() || calling !== null || (coming && coming !== 'request')) return;
    if (closed()) { openPanel('request'); return; }
    calling = later(() => { calling = null; if (!tear.pulling()) openPanel('request'); }, CALL_MS);
  }

  function setRequests(list) {
    if (dead) return;
    const next = (Array.isArray(list) ? list : []).filter((r) => !answered.has(r.id));
    const known = new Set(requests.map((r) => r.id));
    const isNew = next.some((r) => !known.has(r.id));
    requests = next;
    if (!ready) return;
    markWaiting();
    if (mode === 'request') {
      panels.request.api.set(requests);
      if (requests.length) renderEars();
      // It says how it ended and then calls onEmpty().
      else later(() => { if (!requests.length) closePanel('request'); }, UNANSWERED_MS);
    } else if (!requests.length) calling = cancel(calling);
    else if (isNew) callForAnswer();
    ticker.wake();
  }

  /* ---- projects ---- */

  function setProjects(next) {
    if (dead) return;
    projects = next ?? null;
    const map = projectsBySession(projects);
    const changed = chipsKey(map) !== chipsKey(ofSession);
    ofSession = map;
    for (const p of [panels.project, panels.board]) p.api?.update?.(projects);
    if (!ready) return;
    if (changed) renderData();
    if (projects?.enabled) loadMarks().then(() => { if (!dead) renderData(); });
    if (panels.insights.api) warmProjects();
    ticker.wake();
  }
  /** Whoever uses projects gets their panels before asking for them. */
  function warmProjects() {
    if (dead || !projects?.enabled) return;
    if (loadBoard && !panels.board.loading) (window.requestIdleCallback ?? setTimeout)(() => { if (!dead) ensure(panels.board); });
    if (loadProject && !panels.project.loading) (window.requestIdleCallback ?? setTimeout)(() => { if (!dead) ensure(panels.project); });
  }

  function noneLeft() {
    if (mode !== 'request') return; // it was put aside meanwhile and has not seen what is new
    for (const r of requests) answered.add(r.id);
    requests = [];
    closePanel('request');
    markWaiting();
  }

  /** The shortcut is a hand reaching for it: only then the keyboard comes along. */
  function takeKeys(want) {
    if (mode !== 'request') return;
    sendKeyboard(want);
    focusPanel = want;
    if (!want && panels.request.node.contains(document.activeElement)) document.activeElement.blur();
    ticker.wake();
  }

  /** Typing somewhere, or moving through the form with the keyboard. A clicked tab does not count. */
  function editing() {
    const a = document.activeElement;
    return a && front()?.node.contains(a) && (a.matches('input:not([type="checkbox"], [type="radio"], [type="range"]), select, textarea') || a.matches(':focus-visible'));
  }

  const held = () => tear.pulling() || Boolean(guest) || menuOpen || pinned || keyboard || !visited || auto || touching
    || calling !== null || mode === 'request' || mode === 'prompt' || (mode === 'welcome' && newcomer())
    || Boolean(front() && (dirty || front().api.isDirty?.() || editing()));

  /* ---- pointer ---- */

  /** 'on' the shape, right beside it, or inside the box it is on its way to; else 'out'. */
  function zone() {
    if (!pointer.inside || !shape) return 'out';
    const { x, y } = pointer;
    if (closed()) return distanceTo(shape, x, y) <= 1 ? 'on' : 'out';
    if (Math.min(distanceTo(shape, x, y), pop.distance(x, y)) <= 16) return 'on';
    const p = front();
    const half = (p ? place.panelHalf : place.half) + 16;
    const low = (p ? place.panelBottom : Math.max(place.goal, place.openBottom)) + 18;
    return Math.abs(x - place.cx) <= half && y <= low && y > -4 ? 'on' : 'out';
  }

  function ringUnderPointer() {
    const { x, y } = pointer;
    if (y < place.strip || y > place.rowEnd + 7 || x > place.gearX - 20) return null;
    let best = null;
    place.rings.forEach((at, i) => {
      const from = at - place.ring / 2 - (place.pitch - place.slot) / 2;
      const top = place.ringsY[i] - 23;
      if (x >= from && x < from + place.pitch && (place.rows === 1 || (y >= top && y < top + 46))) best = meters[i]?.id ?? null;
    });
    return best;
  }

  /** Decides what the pointer wants. Called on every move and when a timer runs out. */
  function evaluate() {
    if (!shape || dead) return;
    updateInteractive();
    if (tear.pulling()) return;
    const where = zone();
    // An outline that shrinks past a resting pointer is not a visit.
    if (where === 'on' && (visited || pointer.t > lingerFrom + 500)) visited = true;

    if (closed()) {
      if (where !== 'on') dwellTimer = cancel(dwellTimer);
      else if (dwellTimer === null) dwell(DWELL_MS);
      if ((s.lean.target > 0) !== nudged()) ticker.wake();
      return;
    }

    // Leaving
    const resting = mode === base() && card === null;
    if (!visited) {
      // Nobody has been here yet; the timer of linger() keeps running.
    } else if (where === 'on' || held() || resting) {
      leaveTimer = cancel(leaveTimer);
    } else if (leaveTimer === null) {
      leaveTimer = later(() => {
        leaveTimer = null;
        if (zone() !== 'on' && !held()) collapse();
      }, GRACE_MS);
    }

    // Choosing a ring
    if (mode !== 'rail' || pointerType !== 'mouse') return;
    const want = where === 'on' ? ringUnderPointer() : null;
    warm(want);
    if (want === null || want === card || pinned || gestures.busy()) { // a pinned card stays; a click moves the pin
      intentTimer = cancel(intentTimer);
      return;
    }
    const now = performance.now();
    let wait = 0;
    if (card === null) wait = Math.max(0, FIRST_CARD_MS - (now - openedAt) * timeScale);
    else if (now - pointer.t < 60 && pointer.dy > 0.5 && Math.abs(pointer.dx) < pointer.dy * 2.2) wait = AIM_MS; // heading for the card
    intentTimer = cancel(intentTimer);
    if (wait === 0) openCard(want);
    else {
      intentTimer = later(() => {
        intentTimer = null;
        pointer.dx = pointer.dy = 0;
        evaluate();
      }, wait);
    }
  }

  /** Opens once the pointer has slowed down on the notch. One that rushes through to a menu does not count. */
  function dwell(ms) {
    dwellTimer = later(() => {
      dwellTimer = null;
      if (!closed() || zone() !== 'on') return;
      if (performance.now() - pointer.t < 50 && pointer.speed > FAST) { dwell(50); return; }
      openHere();
    }, ms);
  }
  function openHere() {
    auto = false;
    touching = false;
    open(peeking ?? waitingItem()?.id ?? null);
    evaluate();
  }

  /** Clicks belong to us only over the black itself: the menu bar beside it stays the menu bar. */
  function updateInteractive() {
    const near = pointer.inside && Boolean(shape);
    const onPicture = near && !grabbed && pop.distance(pointer.x, pointer.y) <= 1;
    if (pointerType === 'mouse') pop.hover(onPicture);
    const want = Boolean(grabbed) || onPicture || (near && distanceTo(shape, pointer.x, pointer.y) <= (closed() ? 0 : 1));
    if (want === interactive) return;
    interactive = want;
    edge.setInteractive(want);
  }

  /** Event position in the stage's own pixels (it may be scaled or scrolled). */
  function locate(event) {
    const box = stage.getBoundingClientRect();
    return { x: (event.clientX - box.left) / (box.width / size.W || 1), y: (event.clientY - box.top) / (box.height / size.H || 1) };
  }

  function track(event) {
    const { x, y } = locate(event);
    const now = performance.now();
    const gap = now - pointer.t;
    if (!pointer.inside) pointer.dx = pointer.dy = pointer.speed = 0;
    else {
      const [dx, dy] = [x - pointer.x, y - pointer.y];
      const k = gap > 80 ? 1 : 0.4; // it had come to rest: old speed says nothing about this move
      pointer.dx = lerp(pointer.dx, dx, k);
      pointer.dy = lerp(pointer.dy, dy, k);
      pointer.speed = lerp(pointer.speed, Math.hypot(dx, dy) / Math.max(4, gap), k);
    }
    Object.assign(pointer, { x, y, t: now, inside: true });
  }

  function left() {
    if (!pointer.inside || grabbed) return;
    pointer.inside = false;
    warm(null);
    evaluate();
  }

  // Fires before the matching mouse event, so by then it is known whether a finger or a mouse made it.
  on(document, 'pointermove', (event) => { pointerType = event.pointerType || 'mouse'; }, { capture: true });
  on(document, 'pointerdown', (event) => { pointerType = event.pointerType || 'mouse'; }, { capture: true });
  on(document, 'mousemove', (event) => {
    if (!ready || pointerType !== 'mouse') return;
    track(event);
    if (auto && !closed() && zone() === 'on') { auto = false; tour += 1; } // a real pointer takes over from goto()
    if (touching && zone() === 'on') touching = false;
    evaluate();
  });
  on(document, 'mouseleave', left);
  on(document, 'mouseout', (event) => { if (!event.relatedTarget) left(); });
  on(gear, 'pointerenter', () => ticker.wake());
  on(gear, 'pointerleave', () => ticker.wake());

  /* ---- fingers and pens ---- */

  on(document, 'pointerdown', (event) => {
    tap = event.pointerType && event.pointerType !== 'mouse' && event.isPrimary ? { id: event.pointerId, x: event.clientX, y: event.clientY } : null;
  });
  on(document, 'pointercancel', () => { tap = null; });
  on(document, 'pointerup', (event) => {
    if (!tap || event.pointerId !== tap.id || !ready) return;
    const still = Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < TAP_SLOP;
    tap = null;
    if (!still) return;
    const { x, y } = locate(event);
    if (pop.distance(x, y) <= 4) { auto = false; return; } // the picture answers it
    const far = distanceTo(shape, x, y);
    if (closed()) {
      if (far > 12) return;
      openByFinger();
      ignoreClick(); // the click that follows must not land on what has just appeared there
    } else if (far > 14) {
      auto = false;
      if (front()) askToClose();
      else if (!pinned) collapse();
    } else {
      auto = false;
      touching = true;
    }
  });
  function openByFinger() {
    auto = false;
    touching = true;
    tour += 1;
    open(peeking ?? waitingItem()?.id ?? null);
  }

  let ignoring = null;
  function ignoreClick(ms = 350) {
    swallowClick = true;
    clearTimeout(ignoring);
    ignoring = setTimeout(() => { swallowClick = false; }, ms);
  }
  on(document, 'click', (event) => {
    if (!swallowClick || !event.isTrusted || !stage.contains(event.target)) return;
    swallowClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });
  on(tab, 'click', () => { if (closed()) openHere(); });
  on(gear, 'click', () => {
    auto = false;
    openPanel(newcomer() ? 'welcome' : 'settings');
  });

  /* ---- gestures: down opens, up closes, sideways steps ---- */

  // gestures.js thinks in "away from the edge" along x and "steps" along y. Here it is the other way round, so it gets
  // every event with x and y exchanged and is told that its edge is the left one.
  const flipWheel = (e) => ({
    deltaMode: e.deltaMode, deltaX: e.deltaY, deltaY: e.deltaX, wheelDeltaX: e.wheelDeltaY, wheelDeltaY: e.wheelDeltaX, momentum: e.momentum,
    ctrlKey: false, timeStamp: e.timeStamp, target: e.target, real: e,
  });
  const flipPointer = (e) => ({
    type: e.type, pointerType: e.pointerType, isPrimary: e.isPrimary, pointerId: e.pointerId, timeStamp: e.timeStamp, clientX: e.clientY, clientY: e.clientX, target: e.target, real: e,
  });
  /** 'idle' | 'tray' | 'open' = tray with a card | 'panel' | null = not ours */
  function gesturePlace(event) {
    if (!shape || tear.pulling()) return null;
    const { x, y } = locate(event.real ?? event);
    const finger = event.pointerType === 'touch';
    if (pop.distance(x, y) <= 4) return null;
    if (distanceTo(shape, x, y) > (finger ? 12 : 2)) return null;
    if (front()) return 'panel';
    if (closed()) return 'idle';
    if (finger && tear.enabled && event.target?.closest?.('.meter')) return null; // a finger on a ring pulls the ring
    return card !== null ? 'open' : 'tray';
  }
  function meaning({ kind, to, where }) {
    const here = where === 'tray' || where === 'open';
    if (kind === 'swipe') {
      if (to === 'away') return where === 'idle' ? 'open' : where === 'open' ? 'next-period' : null;
      return here || (where === 'idle' && mode === 'peek') ? 'close' : null;
    }
    if (kind === 'step') return here ? 'step' : null;
    if (to === 'out') return here ? 'insights' : null;
    return here || where === 'panel' ? 'back' : null;
  }
  function step(by) {
    auto = false;
    if (mode !== 'rail' || !meters.length) return;
    const at = card === null ? (by > 0 ? -1 : meters.length) : index(card);
    const { id } = meters[clamp(at + by, 0, meters.length - 1)];
    if (id === card) { s.side.v = -by * 240; ticker.wake(); return; } // the end of the row: it gives a little
    card = id;
    roving(id);
    hovered = null;
    retarget();
  }
  const gestures = createGestures({
    where: gesturePlace, accepts: meaning, edge: () => 'left', natural: () => naturalScroll, enabled: () => ready && !dead && settings?.gestures !== false,
    onProgress({ kind, to, by, progress, state }) {
      if (motion.matches) return;
      const way = state === 'track' ? progress : 0;
      if (kind === 'swipe') s.drag.to(to === 'away' ? way * (closed() ? 1 : 0.5) : -way, way ? 0.12 : 0.3, way ? 1 : 0.6);
      else if (kind === 'step') s.side.to(-(by ?? 0) * way * 14, way ? 0.12 : 0.3, way ? 1 : 0.6);
      ticker.wake();
    },
    onSwipe(g) {
      const what = meaning(g);
      if (what === 'open') {
        if (g.source === 'touch') openByFinger();
        else { openHere(); linger(700); }
      } else if (what === 'close') collapse();
      else if (what === 'next-period') nextPeriod();
      auto = false;
      tour += 1;
    },
    onStep: ({ by }) => step(by),
    onPinch(g) {
      auto = false;
      const what = meaning(g);
      if (what === 'insights') openPanel('insights', { providerId: card });
      else if (what === 'back') back();
    },
  });
  on(document, 'wheel', (event) => {
    // A pinch and a wheel with notches come as they are: a mouse wheel steps through the rings.
    if (gestures.wheel(event.ctrlKey || isNotched(event) ? event : flipWheel(event))) event.preventDefault();
  }, { passive: false });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    on(document, type, (event) => {
      if (event.pointerType === 'touch' && gestures.pointer(flipPointer(event)) && type === 'pointerup') { tap = null; ignoreClick(); }
    }, { capture: true });
  }

  /* ---- rings that leave and come back: tear.js has the physics, here is what belongs to the tray ---- */

  const tear = createTear({
    edge, side: 'top', calm: () => motion.matches,
    homeOf(id, wanted) {
      const i = index(id);
      if (!place || mode !== 'rail') return null;
      if (i >= 0) return [wanted ? place.rings[i] : meters[i].x.x, place.ringsY[i]];
      return wanted ? place.slotAt : null;
    },
    indexOf: (id, at) => landing(at),
    onEvent(name, info) {
      if (dead) return;
      if (name === 'draw') { if (ready && !drawing) frame(0); return; } // the handover to the window: not one frame twice or not at all
      if (name === 'list') { if (ready) { renderData(); retarget(); } }
      else if (name === 'pull') { card = null; pinned = false; auto = false; retarget(); }
      else if (name === 'snap') s.bottom.v -= 260; // the neck has broken: the body wobbles back
      else if (name === 'swallow') {
        s.bottom.v += 150;
        const m = meters[index(info.id)];
        if (m) celebrate(m.ring, 'more');
      } else if (name === 'settled') dropStrays();
      ticker.wake();
    },
  });

  /* ---- a picture that is dragged out: the system has the pointer until it is dropped, and no release comes back ---- */

  on(stage, 'dragstart', (event) => {
    if (!event.target.closest?.('.media-thumb')) return;
    tap = null;
    pointer.inside = false; // whatever is below the window can take it, and the next real move puts this right
    warm(null);
    evaluate();
  });

  /** The place in the row for a ring at this point. */
  function landing([x, y]) {
    if (!place) return 0;
    const row = clamp(Math.round((y - place.rowY) / 46), 0, place.rows - 1) * Math.ceil(meters.length / place.rows);
    const last = Math.min(meters.length, row + Math.ceil(meters.length / place.rows));
    for (let i = row; i < last; i += 1) if (x < meters[i].x.target) return i;
    return last;
  }
  function dropStrays() {
    for (const m of strays) if (!tear.ring(m.id)) { m.button.remove(); m.ring.mark.stop(); }
    strays = strays.filter((m) => tear.ring(m.id));
  }

  /** A floating ring comes near: the tray comes out, and the others make room where it would land. */
  function welcomeGuest() {
    const had = guest;
    const now = front() ? null : tear.guest();
    guest = now && { id: now.id, at: now.at, near: now.near, index: now.index ?? landing(now.at) };
    if (!guest && !had) return;
    if (guest && closed() && guest.near > NEAR_OPENS) { open(); return; }
    if (had?.index !== guest?.index || had?.id !== guest?.id) retarget();
    if (!guest) {
      if (!pointer.inside && !closed()) linger(900);
      evaluate();
    }
  }

  function grab(m, event) {
    if (event.button !== 0 || mode !== 'rail' || m.item.status === 'add' || !tear.enabled) return;
    const { x, y } = locate(event);
    if (!tear.press(m.id, [x, y])) return;
    grabbed = { id: m.id, pointerId: event.pointerId, x, y, pulling: false, along: false };
    updateInteractive();
  }
  on(document, 'pointermove', (event) => {
    if (event.pointerId !== grabbed?.pointerId || grabbed.along) return;
    if (event.pointerType === 'mouse' && event.buttons === 0) { letGo(event); return; } // the release never arrived
    const { x, y } = locate(event);
    const does = tear.move([x, y], event);
    if (does === 'along') grabbed.along = true; // not pulled out: a swipe that began on a ring
    if (does !== 'pull') return;
    if (!grabbed.pulling) {
      grabbed.pulling = true;
      stage.setPointerCapture?.(event.pointerId);
      stage.classList.add('pulling');
    }
    ticker.wake();
  });
  function letGo(event) {
    if (event.pointerId !== grabbed?.pointerId) return;
    // A finger is captured by what it touched first; when the stage takes over, that element loses it. No release.
    if (event.type === 'lostpointercapture' && event.target !== stage) return;
    const { x, y } = locate(event);
    const was = grabbed;
    grabbed = null;
    stage.classList.remove('pulling');
    if (was.pulling) {
      if (event.type === 'pointercancel') tear.cancel(); else tear.end([x, y], event);
      tap = null;
      ignoreClick(50); // the release also makes a click on whatever is under it
      if (!pointer.inside || event.pointerType !== 'mouse') touching = false;
      ticker.wake();
    } else {
      if (was.along) tear.cancel(); else tear.end([x, y], event);
      if (was.along && event.pointerType === 'touch' && event.type === 'pointerup') {
        const [dx, dy] = [x - was.x, y - was.y];
        if (Math.abs(dx) > Math.max(24, Math.abs(dy))) step(-Math.sign(dx));
        else if (dy < -24) { collapse(); return; }
      }
    }
    evaluate();
    callForAnswer();
  }
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(document, type, letGo);

  /* ---- keyboard ---- */

  on(document, 'keydown', (event) => {
    // Inside a bigger page, keys belong to the notch only while it has the focus.
    const ours = keyboard || stage.contains(document.activeElement) || document.activeElement === document.body;
    if (event.defaultPrevented || event.isComposing || closed() || !ours) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      auto = false;
      back();
      return;
    }
    if (mode !== 'rail' || event.metaKey || event.ctrlKey || event.altKey || !(keyboard || stage.contains(document.activeElement))) return;
    const stops = [...meters.map((m) => m.button), gear];
    const at = stops.indexOf(document.activeElement);
    const next = { ArrowRight: at + 1, ArrowLeft: at < 0 ? stops.length - 1 : at - 1, Home: 0, End: stops.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      stops[(next + stops.length) % stops.length].focus({ focusVisible: true });
      return;
    }
    // Down into the card and up again.
    const pin = card !== null ? cardNodes.get(card)?.pin : null;
    if (event.key === 'ArrowDown' && pin && at >= 0 && at < meters.length) {
      event.preventDefault();
      pin.focus({ focusVisible: true });
    } else if (event.key === 'ArrowUp' && card !== null && cards.contains(document.activeElement)) {
      event.preventDefault();
      meters[index(card)].button.focus({ focusVisible: true });
    }
  });

  /** Esc: panel -> tray, card -> tray, tray -> notch. */
  function back() {
    if (front()) askToClose();
    else if (card !== null) {
      const id = card;
      card = null;
      pinned = false;
      if (keyboard && cards.contains(document.activeElement)) {
        // Focus must not vanish with the card, and must not bring it back either.
        quietFocus = true;
        meters[index(id)]?.button.focus({ focusVisible: true });
        quietFocus = false;
      }
      retarget();
      if (!keyboard && zone() === 'out') evaluate();
    } else collapse();
  }

  on(window, 'blur', () => {
    if (mode === 'prompt' && !auto) { closePanel('prompt', true); return; } // like every such field; what was typed is kept
    if (!keyboard) return;
    keyboard = false;
    if (front() || pinned) { evaluate(); return; }
    if (zone() !== 'on') collapse();
  });
  const resize = new ResizeObserver(() => {
    if (ready && (stage.clientWidth !== size.W || stage.clientHeight !== size.H)) retarget('instant');
  });
  resize.observe(stage);
  on(motion, 'change', () => retarget('instant'));

  /* ---- being shown around ---- */

  async function goto(state) {
    const [name, arg] = String(state).split(':');
    tour += 1;
    const mine = tour;
    asked += 1;
    const pause = (ms) => new Promise((done) => { later(done, motion.matches ? 60 : ms); });
    const mineStill = () => mine === tour && !dead;
    clearTimers();
    peekTimer = cancel(peekTimer);
    keyboard = false;
    auto = true;

    /** The tray, from wherever we are. */
    const toTray = async (id = null) => {
      if (front()) {
        const waiting = requests;
        requests = []; // or closing one panel would open the next
        goBack = { open: true, card: null };
        trail = [goBack];
        closePanel(mode);
        requests = waiting;
        markWaiting();
        clearTimers();
        auto = true;
        if (id !== null) await pause(260);
      } else if (closed()) {
        const fromPeek = mode === 'peek';
        open(fromPeek ? id : null);
        if (id !== null && !fromPeek) await pause(FIRST_CARD_MS + 60);
      }
      return mineStill();
    };

    if (name === 'dot') {
      if (mode !== 'dot') collapse();
      auto = true;
    } else if (name === 'peek') {
      if (mode === 'peek') return;
      if (mode !== 'dot') {
        collapse();
        auto = true;
        await pause(520);
        if (!mineStill()) return;
      }
      peekQueue = [];
      const weight = { over: 4, warn: 3, error: 2 };
      const best = items.reduce((a, b) => ((weight[b.status] ?? 0) * 1e4 + (b.pct ?? 0) > (weight[a.status] ?? 0) * 1e4 + (a.pct ?? 0) ? b : a));
      showPeek(best.id, true);
    } else if (name === 'rail') {
      if (!(await toTray())) return;
      hovered = null;
      card = null;
      pinned = false;
      retarget();
    } else if (name === 'card' || name === 'pinned') {
      const { id } = meters[clamp(Math.trunc(Number(arg)) || 0, 0, meters.length - 1)];
      if (!(await toTray(id))) return;
      hovered = null;
      const wasOpen = card === id;
      if (pinned && !(wasOpen && name === 'pinned')) pinned = false;
      if (wasOpen) retarget();
      else openCard(id);
      if (name === 'pinned' && !pinned) {
        if (!wasOpen) await pause(360);
        if (mineStill()) setPinned(true);
      }
    } else if (['welcome', 'request', 'prompt'].includes(name)) {
      await openPanel(name, arg ? { id: arg } : {});
    } else if (['settings', 'costs', 'insights', 'mcp', 'board', 'project'].includes(name)) {
      const fresh = mode !== 'settings';
      if (closed()) {
        await toTray();
        await pause(460);
        if (!mineStill()) return;
      }
      if (name === 'insights' || GUESTS.has(name)) { await openPanel(name, arg ? { [name === 'project' ? 'id' : 'view']: arg } : {}); return; }
      await openPanel('settings');
      if (!mineStill()) return;
      if (fresh && name === 'costs') await pause(420);
      if (!mineStill() || mode !== 'settings') return;
      const chosen = settingsNode.querySelectorAll('[role="tab"]')[name === 'costs' ? 1 : 0];
      if (chosen?.getAttribute('aria-selected') === 'false') chosen.click();
      report();
    } else throw new RangeError(`Unknown state: ${state}`);
  }

  /* ---- public ---- */

  return {
    async start(state) {
      settings ??= state.settings;
      snapshot ??= state.snapshot ?? null;
      notch = readNotch(state.notch, stage.clientWidth || 640);
      naturalScroll = state.naturalScroll !== false;
      if (!requests.length && Array.isArray(state.requests)) requests = state.requests;
      renderData();
      mode = base();
      ready = true;
      startedAt = performance.now();
      retarget('instant');
      if (mode === 'dot' && !motion.matches) { // the ears grow out of the notch
        s.half.x = notch.real ? notch.width / 2 : 12;
        s.ears.x = 0;
      }
      frame(0);
      ticker.wake();
      // Mount the form while nothing is happening, so the first click on the gear is instant.
      (window.requestIdleCallback ?? setTimeout)(() => {
        if (dead) return;
        const idle = window.requestIdleCallback ?? setTimeout;
        ensure(panels.settings).then(() => idle(() => {
          if (dead) return;
          (loadPrompt ? ensure(panels.prompt) : Promise.resolve()).then(() => idle(() => { if (!dead && loadInsights) ensure(panels.insights).then(warmProjects); }));
        }));
      });
      callForAnswer();
    },

    setSnapshot(next) {
      if (next === undefined || dead) return;
      const before = snapshot;
      snapshot = next;
      if (next) panels.settings.api?.update?.(next);
      if (mode === 'insights') panels.insights.api?.update?.(next);
      if (!ready) return;
      renderData();
      retarget(); // labels, card and ears may be wider now
      lookForNews(before, next);
      if (next) settingsTouched = false;
    },

    setSettings(next, _anchorY, nextNotch, natural, more) {
      if (dead) return;
      if (more) panels.mcp.api?.update?.(more);
      const old = settings;
      settings = next ?? settings;
      const gist = (x) => x && JSON.stringify([x.mode, x.period, x.currency, x.warnAt, x.fxOverride, x.rates, x.providers]);
      if (old && gist(old) !== gist(settings)) settingsTouched = true;
      if (JSON.stringify(old?.theme) !== JSON.stringify(settings?.theme)) draftTheme = null;
      const was = JSON.stringify(notch);
      if (nextNotch) notch = readNotch(nextNotch, stage.clientWidth || 640);
      if (typeof natural === 'boolean') naturalScroll = natural;
      if (!ready) return;
      renderData();
      if (closed() && base() === 'rail') open();
      retarget(was !== JSON.stringify(notch) ? 'instant' : 'move');
      evaluate();
    },

    command(name) {
      if (!ready || dead) return;
      auto = false;
      tour += 1;
      if (name === 'menu:closed') { menuOpen = false; evaluate(); return; }
      const at = String(name).indexOf(':');
      const [what, arg] = at < 0 ? [name, ''] : [name.slice(0, at), name.slice(at + 1)];
      if (what === 'notice') { notice(arg); return; }
      if (what === 'insights') {
        if (zone() !== 'on') visited = false;
        openPanel('insights', { providerId: arg && arg !== 'all' ? arg : null });
        return;
      }
      if (what === 'pin') {
        if (index(arg) < 0 || front()) return;
        if (pinned && card === arg) { setPinned(false); return; }
        open(arg);
        openCard(arg);
        setPinned(true);
        return;
      }
      if (name === 'settings') { if (zone() !== 'on') visited = false; openPanel('settings'); return; }
      if (name === 'welcome') {
        const alone = HELLO_MS - (performance.now() - startedAt); // let the shape be seen first
        if (mode === 'dot' && newcomer() && alone > 0 && !motion.matches) later(() => { if (newcomer() && !front()) openPanel('welcome'); }, alone);
        else openPanel('welcome');
        return;
      }
      if (GUESTS.has(what)) {
        if (!arg && mode === what && ['prompt', 'board'].includes(what)) { closePanel(what, what === 'board'); return; } // the shortcut again
        if (front() && (dirty || front().api.isDirty?.())) return; // something unsaved is in the way
        if (what !== 'prompt' && zone() !== 'on') visited = false;
        openPanel(what, arg ? { id: arg } : {});
        return;
      }
      if (name === 'collapse') { collapse(); return; }
      if (what === 'request') {
        const known = requests.some((r) => r.id === arg);
        if (known && mode === 'request') { front().api.show?.(arg); return; }
        if (known && !(front() && (dirty || front().api.isDirty?.()))) { openRequest(arg); return; }
        name = 'open'; // it has just been answered, or something unsaved is in the way
      }
      if (requests.length && (mode === 'request' || !front())) {
        const take = name === 'toggle' && !(mode === 'request' && keyboardSent);
        if (mode !== 'request') openPanel('request').then(() => { if (take) takeKeys(true); });
        else if (name === 'toggle') takeKeys(take);
        return;
      }
      if (front() && name === 'open') return;
      const isOpen = (mode !== base() && mode !== 'peek') || keyboard || card !== null;
      if (name === 'toggle' && isOpen) collapse();
      else if (name === 'toggle') openByKeyboard();
      else if (name === 'open' && !isOpen) { // show up without taking the keyboard, and leave again if nobody comes to look
        clearTimers();
        open();
        linger(INTRO_MS);
      }
    },

    setRequests,
    setProjects,
    goto,

    setTimeScale(value) {
      timeScale = clamp(Number(value) || 1, 0.05, 1);
      ticker.scale = timeScale;
      pace();
    },

    onState(cb) {
      watchers.add(cb);
      cb(stateName());
      return () => watchers.delete(cb);
    },

    destroy() {
      if (dead) return;
      dead = true;
      avoid(null);
      tour += 1;
      ticker.stop();
      pulse.stop();
      pop.destroy();
      cleanup.abort();
      gestures.destroy();
      tear.destroy();
      resize.disconnect();
      for (const id of timers) clearTimeout(id);
      clearTimeout(ignoring);
      earRing.mark.stop();
      for (const m of [...meters, ...strays]) m.ring.mark.stop();
      for (const a of stage.getAnimations({ subtree: true })) a.cancel();
      for (const p of allPanels) { p.api?.close?.(); p.api?.destroy?.(); }
      if (interactive) edge.setInteractive(false);
      sendKeyboard(false);
      watchers.clear();
      stage.replaceChildren();
      stage.classList.remove('notch-stage', 'pulling');
      for (const name of ['data-mode', 'data-tier', 'data-notch', 'data-keys', 'style']) stage.removeAttribute(name);
      delete stage.edgeSeen;
    },

    /** For tests: a look inside without touching anything. */
    inspect: () => ({
      pop: pop.inspect(), gauge: makes()?.gauge.phase ?? meters.find((m) => m.gauge)?.gauge.phase ?? null, pulsing: pulse.running(),
      mode, phase, card, pinned, keyboard, interactive, peeking, subject, ears: earKind, guest, state: stateName(), running: ticker.running, place, rest, shape, notch,
      springs: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.x])),
    }),
  };
}
