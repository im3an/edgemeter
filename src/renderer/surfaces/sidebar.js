// The sidebar: state, pointer and keyboard, and one frame function that turns springs into pixels.
import { MAX_RAIL } from '../../shared/defaults.js';
import { activityAge, activityText, createActivityMark } from '../parts/activity-mark.js';
import { applyTheme, themed } from '../../shared/themes.js';
import { Gauge, createPop, createPulse, createShelf, credits, describeMedia, isMedia, madeText, making } from '../parts/media.js';
import { chartIcon, gearIcon, pinIcon, providerIcon, svg } from '../parts/icons.js';
import { GEAR_BELOW, RAIL, clamp, distanceTo, layout, lerp, silhouette, smooth, toPath } from '../motion/shape.js';
import { Spring, Ticker } from '../motion/spring.js';
import { createTear } from '../motion/tear.js';
import { chainOf, edgeMap, pathOf } from '../motion/tear-shape.js';
import { createGestures, gestureAction } from '../parts/gestures.js';
import { chipsKey, createChip, loadMarks, projectsBySession } from '../parts/project-chip.js';

const CARD_W = 204;
const CARD_H = 118;
const PERIODS = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month' };
const NEAR_OPENS = 0.3; // a floating ring this close: the rail comes out to take it
const SESSION_H = 18; // one line of the card per coding session
const SESSIONS = 3;
const GUESTS = new Set(['prompt', 'mcp', 'project', 'board']); // panels that go back to where they were called from
const AHEAD = new Set(['insights', 'project', 'board']); // panels that read something first: drawn unseen, before the outline moves
const OUTWARD = [1, 0];
const PACE_H = 17; // the line that says when a limit is used up
const READ_FIRST_MS = 260;
const READ_MS = 1200; // a card that has been open this long has been read
const GRACE_MS = 400; // pointer left: wait before flowing back
const SLOW_GRACE_MS = 800; // pointer is crossing the empty corner between card and gear
const DWELL_MS = 50; // a pointer that only brushes the edge does not open anything
const FIRST_CARD_MS = 260; // the rail gets to arrive before a card follows
const AIM_MS = 170; // heading for the card: do not switch to the ring on the way
const INTRO_MS = 8000;
const DRAG_THRESHOLD = 5;
const PEEK_MS = 4500;
const KNOCK_MS = 9000; // a session that waits: long enough to be seen from the corner of an eye
const LINGER_MS = 2200; // after the welcome panel: long enough to see the rings arrive
const HELLO_MS = 750; // first start: the dot alone, before it opens
const CALL_MS = 480; // a ring calls before the rail turns into its question
const UNANSWERED_MS = 30e3; // the longest a panel may keep the place after its last request is gone
const NEAR_PX = 70; // the bump notices a pointer from here
const TAP_SLOP = 10;
const RING_LENGTH = 2 * Math.PI * 20;

/* ------------------------------------------------------------------ text */

const formats = new Map();
function numberFormat(options) {
  const key = JSON.stringify(options);
  if (!formats.has(key)) formats.set(key, new Intl.NumberFormat(undefined, options));
  return formats.get(key);
}

export function money(value, currency) {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const options = { style: 'currency', currency, currencyDisplay: 'narrowSymbol' };
  if (abs >= 1e5) Object.assign(options, { notation: 'compact', maximumFractionDigits: 1 });
  else if (abs >= 1000) Object.assign(options, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  try {
    return numberFormat(options).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

export function tokens(value) {
  if (!Number.isFinite(value)) return '–';
  const [div, unit] = value >= 999.5e6 ? [1e9, 'B'] : value >= 999.5e3 ? [1e6, 'M'] : value >= 1000 ? [1e3, 'K'] : [1, ''];
  const v = value / div;
  return numberFormat({ maximumFractionDigits: unit && v < 99.95 ? 1 : 0 }).format(v) + unit;
}

export function percent(value) {
  if (!Number.isFinite(value)) return '–';
  if (value >= 1000) return `>${numberFormat({ style: 'percent' }).format(9.99)}`;
  return numberFormat({ style: 'percent', maximumFractionDigits: 0 }).format(value / 100);
}

/** "14:20" today, "Mon 14:20" within a week, else a date. */
export function resetTime(at, now) {
  const d = new Date(at);
  const time = { hour: 'numeric', minute: '2-digit' };
  if (d.toDateString() === new Date(now).toDateString() || at - now < 6 * 3600e3) {
    // "4:37am": the line in the card has no room to spare.
    return new Intl.DateTimeFormat(undefined, time).format(d).replace(/\s([AP])M$/, (_, x) => `${x.toLowerCase()}m`);
  }
  if (at - now < 6.5 * 86400e3) return new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(d);
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' }).format(d);
}

const hasNumbers = (item) => item.spent > 0 || item.tokens?.total > 0 || Boolean(item.credits);

/** The one line under the figures: whatever helps most right now. */
const openWindows = (item, now) => (item.windows ?? []).filter((w) => Number.isFinite(w.pct) && !(w.resetsAt && w.resetsAt < now));

export function extraLine(item, currency, now) {
  if ((item.status === 'error' || item.status === 'setup') && item.message) return item.message;
  const windows = openWindows(item, now);
  const tightest = windows.reduce((a, b) => (!a || b.pct > a.pct ? b : a), null);
  const limit = tightest && `${tightest.label} ${percent(tightest.pct)}${tightest.resetsAt ? ` · resets ${resetTime(tightest.resetsAt, now)}` : ''}`;
  const forecast = Number.isFinite(item.forecast) && item.forecast > item.spent * 1.02 ? `On pace for ${money(item.forecast, currency)}` : null;
  if (forecast && item.budget > 0 && item.forecast > item.budget && item.status !== 'over' && !(tightest?.pct >= 80)) return forecast;
  if (limit) return limit;
  if (forecast) return forecast;
  if (item.status === 'empty') return item.message || 'Nothing used yet';
  return '';
}

/**
 * When the tightest limit of a plan is used up if it goes on like this: { text, short, soon, at }, or null when it lasts.
 * Estimated from the last while, so it always says "at this pace". soon = before the limit starts again.
 */
export function paceLine(item, now) {
  const w = openWindows(item, now).filter((x) => Number.isFinite(x.runsOutAt) && x.runsOutAt > now && x.pct < 100).sort((a, b) => a.runsOutAt - b.runsOutAt)[0];
  if (!w) return null;
  const at = resetTime(w.runsOutAt, now);
  const when = /\d[:.]\d/.test(at) ? `at ${at}` : `on ${at}`;
  const long = /^\d+\s*h/i.test(w.label) ? '' : `${w.label}: `; // the short window needs no name
  return { text: `${long}${long ? 'at' : 'At'} this pace used up ${when}`, short: `At this pace used up ${when}`, soon: !w.resetsAt || w.runsOutAt < w.resetsAt, at: w.runsOutAt };
}

/** What a ring says to VoiceOver. */
export function describe(item, currency) {
  if (isMedia(item)) return describeMedia(item);
  if (item.status === 'loading') return `${item.title}, reading usage`;
  if (item.status === 'add') return 'Add a provider in settings';
  if (!hasNumbers(item) && item.message) return `${item.title}, ${item.message}`;
  const parts = [item.title];
  if (Number.isFinite(item.pct)) parts.push(`${percent(item.pct)} used`);
  parts.push(`${money(item.spent, currency)} ${item.flat ? 'at API prices' : 'spent'}`);
  if (Number.isFinite(item.left)) parts.push(item.left < 0 ? `${money(-item.left, currency)} over budget` : `${money(item.left, currency)} left`);
  if (item.status === 'warn') parts.push('close to the limit');
  if (item.status === 'over' && !(item.left < 0)) parts.push('over the limit');
  if (item.message && (item.status === 'error' || item.status === 'setup')) parts.push(item.message);
  if (item.activity) parts.push(activityText(item.activity));
  return parts.join(', ');
}

/** The two lines of the pill that slides out when a limit is crossed. */
export function peekText(item, currency, now, period = 'today') {
  const pct = Number.isFinite(item.pct) ? ` ${percent(item.pct)}` : '';
  const span = { today: ' today', month: ' this month' }[period] ?? '';
  if (item.status === 'error') return { title: item.name, line: item.message || 'No connection' };
  if (item.status === 'loading') return { title: item.name, line: 'Reading your usage…' };
  if (item.status === 'add') return { title: item.name, line: 'No provider yet' };
  if (isMedia(item)) return { title: item.name, line: item.making?.length ? making(item) : `${credits(item)} credits left` };
  const pace = item.status === 'over' ? null : paceLine(item, now);
  if (pace?.soon) return { title: `${item.name}${pct}`, line: pace.short };
  const limit = (item.windows ?? []).find((w) => Number.isFinite(w.pct) && Number.isFinite(item.pct) && Math.abs(w.pct - item.pct) < 0.5);
  let line = '';
  if (limit && !Number.isFinite(item.left)) line = `${limit.label} limit${limit.resetsAt ? ` · resets ${resetTime(limit.resetsAt, now)}` : ''}`;
  else if (Number.isFinite(item.left)) line = item.left < 0 ? `${money(-item.left, currency)} over${span}` : `${money(item.left, currency)} left${span}`;
  else line = item.message || `${money(item.spent, currency)} ${item.flat ? 'at API prices' : 'spent'}${span}`;
  return { title: `${item.name}${pct}`, line };
}

/** Smooth line through the history. Tangents are limited so the line never dips below a real value. */
export function sparkPath(values, width, height) {
  const max = Math.max(...values);
  if (values.length < 2 || !(max > 0)) return null;
  const dx = width / (values.length - 1);
  const y = values.map((v) => height - (Math.max(0, v) / max) * height);
  const slope = y.map((_, i) => {
    if (i === 0 || i === y.length - 1) return 0;
    const a = y[i] - y[i - 1];
    const b = y[i + 1] - y[i];
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  const f = (v) => Math.round(v * 100) / 100;
  let d = `M0 ${f(y[0])}`;
  for (let i = 1; i < y.length; i += 1) {
    d += `C${f((i - 1) * dx + dx / 3)} ${f(y[i - 1] + slope[i - 1] / 3)} ${f(i * dx - dx / 3)} ${f(y[i] - slope[i] / 3)} ${f(i * dx)} ${f(y[i])}`;
  }
  return { d, end: [width, y.at(-1)] };
}

/** 24 hourly points are too noisy for 40 pixels: join neighbours until at most `limit` remain. */
export function condense(history, now, limit = 12) {
  const past = (history ?? []).filter((p) => Number.isFinite(p.spent) && !(p.t > now)).map((p) => p.spent);
  const group = Math.ceil(past.length / limit);
  if (group <= 1) return past;
  const out = [];
  for (let end = past.length; end > 0; end -= group) out.unshift(past.slice(Math.max(0, end - group), end).reduce((a, b) => a + b, 0));
  return out;
}

/* ------------------------------------------------------------------ DOM */

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}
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
  node.style[name] = value;
}
function draw(node, name, value) {
  const seen = (node.edgeSeen ??= {});
  if (seen[name] === value) return;
  seen[name] = value;
  node.setAttribute(name, value);
}
const SAFE_COLOR = /^#[0-9a-f]{6}$/i;
/** A tool's colour in the chosen theme. */
const tint = (color, theme) => themed(SAFE_COLOR.test(color) ? color : '#c4c4cc', theme);

class Meter {
  constructor(id, onSeen) {
    this.id = id;
    const c = { cx: 22, cy: 22, r: 20 };
    this.value = svg('circle', { ...c, class: 'value' });
    this.gap = svg('circle', { r: 4.5, class: 'gap' });
    this.lap = svg('circle', { ...c, class: 'lap' });
    this.wave = svg('circle', { ...c, class: 'wave' });
    this.launch = svg('circle', { class: 'launch', cx: 22, cy: 22, r: 20, 'stroke-dasharray': '26 200' });
    this.flash = svg('circle', { ...c, class: 'flash' });
    this.arcs = svg('svg', { class: 'arcs', viewBox: '0 0 44 44', 'aria-hidden': 'true' },
      this.wave,
      svg('circle', { ...c, class: 'track' }),
      svg('circle', { ...c, class: 'spinner', 'stroke-dasharray': `${RING_LENGTH * 0.22} ${RING_LENGTH}` }),
      svg('g', { transform: 'rotate(-90 22 22)' }, this.value, this.gap, this.lap), this.launch, this.flash);
    this.icon = el('span', 'icon');
    const layer = svg('svg', { class: 'activity-layer', viewBox: '0 0 44 44', 'aria-hidden': 'true' });
    this.mark = createActivityMark(layer, { size: 44, onSeen }); // what its coding sessions are doing
    this.mark.show(false);
    this.marked = false;
    this.badge = el('span', 'badge');
    this.badge.setAttribute('aria-hidden', 'true');
    this.main = document.createTextNode('');
    this.sub = document.createElement('small');
    this.label = el('span', 'meter-label', this.main, this.sub);
    this.label.setAttribute('aria-hidden', 'true');
    // Outside: scaled by the entry spring. Inside: scaled by CSS for hover and press.
    this.ring = el('span', 'meter-ring', el('span', 'meter-inner', this.arcs, this.icon, layer, this.badge));
    this.button = el('button', 'meter', this.ring, this.label);
    this.button.type = 'button';
    this.y = new Spring(0); // its height, which changes when providers come and go
    this.placed = false;
    this.pop = new Spring(0, { rest: 0.002 }); // the ring itself coming and going
    this.sweep = new Spring(0, { response: 0.6, damping: 1, rest: 0.0005 }); // arc and number on arrival
    this.count = new Spring(1, { response: 0.6, damping: 1, rest: 0.0005 }); // from the old to the new value
    this.wait = 0;
    this.from = null;
    this.to = null;
  }

  current() {
    if (!this.to) return { pct: 0, spent: 0, tokens: 0 };
    const mix = (k) => lerp(this.from[k], this.to[k], this.count.x);
    return { pct: mix('pct'), spent: mix('spent'), tokens: mix('tokens') };
  }

  /** Returns what happened to a ring somebody is looking at: 'more', 'reset' or null. */
  update(item, currency, ringLabel, visible, theme) {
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
    this.marks();
    this.currency = currency;
    this.ringLabel = ringLabel;
    if (this.iconName !== item.icon) {
      this.iconName = item.icon;
      this.icon.replaceChildren(providerIcon(item.icon));
    }
    this.button.style.setProperty('--color', tint(item.color, theme));
    this.button.dataset.status = item.status;
    this.dim = ['setup', 'error', 'loading', 'add'].includes(item.status) && !hasNumbers(item);
    this.button.toggleAttribute('data-dim', this.dim);
    // The badge must not sit on the end of the arc: that is what the ring is read by.
    const end = Number.isFinite(item.pct) ? item.pct % 100 : 0;
    this.button.toggleAttribute('data-flip', end > 50 && end < 75);
    setText(this.badge, ['warn', 'over', 'error'].includes(item.status) ? '!' : '');
    setAttr(this.button, 'aria-label', describe(item, currency));
    return event;
  }

  marks() {
    const { item, gauge } = this;
    const code = item.activity;
    if (code || !gauge) this.mark.set(code ?? null, (item.sessions ?? []).filter((x) => x.state === code?.state).length);
    else this.mark.set(gauge.mark, gauge.mark ? Math.max(1, item.making?.length ?? 0) : 0);
  }

  paint() {
    const { item } = this;
    const at = this.current();
    const k = this.sweep.x;
    const now = { pct: at.pct * k, spent: at.spent * k, tokens: at.tokens * k };
    const pct = this.gauge?.pct ?? (Number.isFinite(item.pct) ? now.pct : 0);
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

    let main;
    let sub = '';
    if (item.status === 'loading') main = '';
    else if (item.status === 'add') main = 'Add';
    else if (this.dim) main = item.status === 'setup' ? 'Set up' : '–';
    else if (isMedia(item)) main = credits(item);
    else if (this.ringLabel === 'tokens') main = tokens(now.tokens);
    else if (this.ringLabel === 'money') {
      main = money(now.spent, this.currency);
      sub = this.lines > 1 && Number.isFinite(item.pct) ? percent(now.pct) : '';
    } else main = Number.isFinite(item.pct) ? percent(now.pct) : money(now.spent, this.currency);
    if (this.main.data !== main) this.main.data = main;
    setText(this.sub, sub);
  }
}

class Card {
  constructor(id, { edge, onPin, onSettings, onInsights, onSession, onSay, onResize, onProject, projectOf }) {
    this.id = id;
    this.title = el('span', 'card-title');
    this.pct = el('span', 'card-pct');
    this.pin = el('button', 'pin', pinIcon());
    this.pin.type = 'button';
    this.pin.addEventListener('click', onPin);
    this.more = el('button', 'more', chartIcon());
    this.more.type = 'button';
    this.more.setAttribute('aria-label', 'Insights');
    this.more.addEventListener('click', onInsights);
    this.limits = el('div', 'limits');
    this.pace = el('p', 'pace');
    this.pace.hidden = true;
    this.makeShelf = () => createShelf({ edge, cols: 4, rows: 2, cell: 40, gap: 5, say: onSay, resized: () => { this.height = 46 + this.shelf.height; onResize(); } });
    this.shelf = null; // pictures, for the ring that has some
    this.sessions = el('div', 'sessions');
    this.said = el('span', 'card-say'); // covers the title for a moment
    this.said.setAttribute('aria-hidden', 'true');
    this.onSession = onSession;
    this.onProject = onProject;
    this.projectOf = projectOf;
    this.height = CARD_H;
    const figure = () => {
      const node = el('div', 'figure', el('b'), el('span'));
      return { node, value: node.firstChild, label: node.lastChild };
    };
    this.a = figure();
    this.b = figure();
    this.figures = el('div', 'figures', this.a.node, this.b.node);
    this.sparkLine = svg('path');
    this.sparkDot = svg('circle', { r: 1.9 });
    this.spark = svg('svg', { class: 'spark', height: 12, 'aria-hidden': 'true' }, this.sparkLine, this.sparkDot);
    this.extraText = el('p');
    this.extra = el('div', 'extra', this.spark, this.extraText);
    this.note = el('p', 'note');
    this.link = el('button', 'link', 'Open settings');
    this.link.type = 'button';
    this.link.addEventListener('click', onSettings);
    this.node = el('div', 'card', el('div', 'card-head', this.title, this.pct, this.more, this.pin), this.limits, this.pace, this.figures, this.extra, this.note, this.link, this.sessions, this.said);
    this.node.setAttribute('role', 'group');
    this.node.inert = true;
  }

  update(item, currency, now, theme) {
    this.node.style.setProperty('--color', tint(item.color, theme));
    setText(this.title, item.title || item.name || '');
    setAttr(this.title, 'title', item.title && item.name && item.title !== item.name ? `${item.name}: ${item.title}` : null);
    setAttr(this.node, 'aria-label', item.title || item.name);
    const pace = item.flat && item.status !== 'error' ? paceLine(item, now) : null;
    this.pace.hidden = !pace;
    if (pace) { setText(this.pace, pace.text); setAttr(this.pace, 'title', pace.text); this.pace.classList.toggle('soon', pace.soon); }
    this.showSessions(item.sessions ?? [], now, pace ? PACE_H : 0, theme);
    const plain = item.status === 'loading' || (['setup', 'error', 'add'].includes(item.status) && !hasNumbers(item));
    this.plain = plain;
    this.item = item;
    this.currency = currency;
    this.figures.hidden = this.extra.hidden = plain;
    setText(this.pct, !plain && Number.isFinite(item.pct) ? percent(item.pct) : '');
    this.node.classList.toggle('trouble', item.status === 'error');
    this.more.hidden = plain;
    // On a flat plan the limits are what counts; the money is only what it would have cost.
    const windows = plain || !item.flat || item.status === 'error' ? [] : openWindows(item, now).slice(0, 3);
    this.limits.hidden = !windows.length;
    if (windows.length) this.figures.hidden = true;
    this.showLimits(windows, now);
    this.note.hidden = !plain;
    this.link.hidden = !plain || item.status === 'loading';
    if (this.shelf) this.shelf.node.hidden = plain || !isMedia(item);
    if (plain) {
      setText(this.note, item.status === 'loading' ? 'Reading your usage…' : item.message || 'No data yet.');
      return;
    }
    if (isMedia(item)) {
      this.plain = true; // no money in here
      this.figures.hidden = this.extra.hidden = this.more.hidden = true;
      setText(this.pct, '');
      if (!this.shelf) { this.shelf = this.makeShelf(); this.link.after(this.shelf.node); }
      this.height = 46 + this.shelf.update(item, Date.now());
      return;
    }
    this.paint({ spent: item.spent, tokens: item.tokens?.total ?? 0 });

    const text = windows.length ? `${money(item.spent, currency)} at API prices` : extraLine(item, currency, now);
    setText(this.extraText, text);
    setAttr(this.extraText, 'title', text.length > 24 ? text : null);
    this.extra.classList.toggle('long', item.status === 'error');
    const width = text ? 40 : 150;
    // An error message needs the room more than the curve does.
    const spark = item.status === 'error' ? null : sparkPath(condense(item.history, now, text ? 12 : 24), width, 11);
    this.spark.style.display = spark ? '' : 'none';
    if (spark) {
      this.spark.setAttribute('width', width);
      this.sparkLine.setAttribute('d', spark.d);
      this.sparkDot.setAttribute('cx', spark.end[0]);
      this.sparkDot.setAttribute('cy', spark.end[1]);
    }
  }

  /** What the coding sessions are doing, the most urgent one first. The card is taller by these lines. */
  showSessions(list, now, more = 0, theme = undefined) {
    const rank = ['waiting', 'error', 'done', 'working'];
    const all = [...list].sort((a, b) => rank.indexOf(a.state) - rank.indexOf(b.state) || b.since - a.since);
    const shown = all.slice(0, SESSIONS);
    while (this.sessions.children.length > shown.length) this.sessions.lastChild.remove();
    shown.forEach((x, i) => {
      let row = this.sessions.children[i];
      if (!row) {
        const go = el('button', 'session-go'); // lies over the whole line, under the chip
        go.type = 'button';
        row = this.sessions.appendChild(el('div', 'session', go, el('i'), el('b'), el('span'), el('span', 'session-age')));
        row.chip = createChip((id) => this.onProject(id));
        row.children[2].after(row.chip.node);
        row.addEventListener('click', () => this.onSession(row.session));
      }
      row.session = x;
      row.dataset.state = x.state;
      const [go, , name, , text, age] = row.children;
      const project = this.projectOf(x.id);
      row.chip.set(project, theme);
      name.hidden = Boolean(project);
      const rest = i === SESSIONS - 1 ? all.length - SESSIONS : 0;
      setText(name, x.project || 'Session');
      setText(text, x.state === 'error' ? 'Stopped' : activityText({ state: x.state }));
      const since = activityAge(x.since, now);
      setText(age, rest > 0 ? `+${rest}` : project ? since.replace(/ (?=[mh])/, '').replace('min', 'm') : since); // the chip needs the room
      const full = `${x.project || 'Session'}: ${activityText(x)}, ${activityAge(x.since, now)}${rest > 0 ? `, and ${rest} more` : ''}`;
      setAttr(go, 'title', full);
      setAttr(go, 'aria-label', full);
    });
    this.sessions.style.top = more ? `${112 + more}px` : '';
    this.height = CARD_H + more + (shown.length ? shown.length * SESSION_H + 7 : 0);
  }

  /** One thin bar per limit: how much of it is used, and when it starts again. */
  showLimits(windows, now) {
    while (this.limits.children.length > windows.length) this.limits.lastChild.remove();
    windows.forEach((w, i) => {
      const row = this.limits.children[i] ?? this.limits.appendChild(el('div', 'limit', el('span', 'limit-name'), el('i', 'limit-bar', el('i')), el('b'), el('span', 'limit-reset')));
      const [name, bar, pct, reset] = row.children;
      setText(name, w.label);
      bar.firstChild.style.transform = `scaleX(${clamp(w.pct / 100, 0, 1).toFixed(4)})`;
      row.classList.toggle('full', w.pct >= 100);
      setText(pct, percent(w.pct));
      const when = w.resetsAt ? resetTime(w.resetsAt, now) : '';
      setText(reset, when);
      setAttr(reset, 'aria-label', when && `resets ${when}`);
    });
  }

  /** The two figures, for values that may still be rolling. */
  paint({ spent, tokens: used }) {
    if (this.plain) return;
    const { item, currency } = this;
    if (!this.limits.hidden) setText(this.extraText, `${money(spent, currency)} at API prices`);
    const left = Number.isFinite(item.left) ? item.left + item.spent - spent : null;
    const over = left !== null && left < 0;
    setText(this.a.value, money(spent, currency));
    setText(this.a.label, item.flat ? 'At API prices' : 'Spent');
    this.b.node.classList.toggle('over', over);
    setText(this.b.value, left === null ? tokens(used) : money(Math.abs(left), currency));
    setText(this.b.label, left === null ? 'Tokens' : over ? 'Over' : 'Left');
  }
}

/* ------------------------------------------------------------------ sidebar */

/**
 * createSidebar({ stage, edge, loadSettings, loadWelcome, loadRequests, loadInsights, loadPrompt, loadMcp, loadProject, loadBoard }) fills `stage`, any positioned element with a size.
 * The loaders resolve to mountSettings, mountWelcome, mountRequests, mountInsights, mountPrompt, mountMcp, mountProject and mountBoard; each panel is loaded when it is first needed.
 *   start(state)            state = what edge.getState() returned
 *   setSnapshot(snapshot)   null = nothing read yet
 *   setSettings(settings, anchorY)
 *   setRequests(list)       permission requests that wait for an answer, oldest first
 *   setProjects(list)       what edge.getProjects() returns
 *   command('toggle' | 'open' | 'settings' | 'welcome' | 'collapse' | 'prompt[:<project>]' | 'mcp' | 'board' | 'project:<id>' | 'insights:<id|all>' | 'pin:<id>' | 'notice:<text>' | 'menu:closed')
 *   goto('dot' | 'peek' | 'rail' | 'card:<i>' | 'pinned:<i>' | 'settings' | 'costs' | 'insights[:<view>]' | 'welcome' | 'request' | 'prompt[:<project>]' | 'mcp' | 'board' | 'project:<id>')
 *                           stays until the next goto or a real pointer; 'request' needs a waiting request
 *   setTimeScale(0.1..1)    slow motion for everything
 *   onState(cb)             cb(name) now and on every change; returns unsubscribe
 *   destroy()
 */
export function createSidebar({ stage, edge, loadSettings, loadWelcome, loadRequests, loadInsights, loadPrompt, loadMcp, loadProject, loadBoard }) {
  const bodyPath = svg('path', { class: 'body' });
  const ghostPath = svg('path', { class: 'ghost' });
  const ink = svg('svg', { class: 'ink', 'aria-hidden': 'true' }, ghostPath, bodyPath);
  const dot = el('span', 'dot', el('i'));
  const grip = el('span', 'grip');
  const rail = el('div', 'rail');
  rail.setAttribute('role', 'toolbar');
  rail.setAttribute('aria-orientation', 'vertical');
  rail.setAttribute('aria-label', 'AI usage');
  const turn = el('span', 'turn', gearIcon());
  const gear = el('button', 'gear', turn, el('i', 'mark'));
  gear.type = 'button';
  gear.setAttribute('aria-label', 'Settings');
  const deck = el('div', 'deck');
  const cards = el('div', 'cards', deck); // a plain box that ends where the card ends; the deck inside it stays put
  const makePanel = (name, label, load) => {
    const node = el('section', 'panel');
    node.setAttribute('aria-label', label);
    node.inert = true;
    return { name, node, load, api: null, loading: null, form: new Spring(0, { rest: 0.002 }) };
  };
  /* The panels share one place. Only the one that `mode` names is open; the others are fading or gone. */
  const panels = {
    settings: makePanel('settings', 'EdgeMeter settings', loadSettings),
    welcome: makePanel('welcome', 'Welcome to EdgeMeter', loadWelcome),
    insights: makePanel('insights', 'Insights', loadInsights),
    request: makePanel('request', 'Permission request', loadRequests),
    prompt: makePanel('prompt', 'Quick prompt', loadPrompt),
    mcp: makePanel('mcp', 'MCP servers', loadMcp),
    project: makePanel('project', 'Project', loadProject),
    board: makePanel('board', 'Projects', loadBoard),
  };
  const allPanels = Object.values(panels);
  const settingsNode = panels.settings.node;
  const live = el('div', 'sr');
  live.setAttribute('role', 'status');

  const ringBox = { cx: 17, cy: 17, r: 15 };
  const peekValue = svg('circle', { ...ringBox, class: 'value', transform: 'rotate(-90 17 17)' });
  const peekIcon = el('span', 'peek-icon');
  const peekTitle = el('b');
  const peekLine = el('span');
  const pill = el('div', 'peek',
    el('span', 'peek-ring', svg('svg', { viewBox: '0 0 34 34', width: 34, height: 34 }, svg('circle', { ...ringBox, class: 'track' }), peekValue), peekIcon),
    el('span', 'peek-text', peekTitle, peekLine));
  pill.setAttribute('aria-hidden', 'true'); // spoken through `live`

  const halo = el('span', 'halo');
  const note = el('div', 'notice');
  note.setAttribute('aria-hidden', 'true'); // `live` says it
  const popLayer = el('div', 'media-pop');
  const slot = el('i', 'slot'); // the place kept free for a floating ring that comes back
  const content = el('div', 'content', dot, grip, slot, rail, cards, gear, pill, popLayer, ...allPanels.map((p) => p.node));
  stage.classList.add('edge-stage');
  stage.replaceChildren(halo, ink, content, note, live);

  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const s = {
    w: new Spring(RAIL.dotW),
    top: new Spring(300),
    bottom: new Spring(318),
    soft: new Spring(1, { rest: 0.001 }),
    bulge: new Spring(0),
    ext: new Spring(0),
    cardTop: new Spring(300),
    cardH: new Spring(CARD_H),
    dotY: new Spring(309),
    lean: new Spring(0, { rest: 0.002 }),
    tug: new Spring(0, { rest: 0.002 }), // a swipe that has not decided yet: 1 = away from the edge, -1 = into it
    nudge: new Spring(0, { rest: 0.05 }), // the same for a step up or down, in px
    gear: new Spring(0, { rest: 0.0005 }),
    spin: new Spring(0),
    hello: new Spring(1, { rest: 0.002 }), // the white dot: 0 = not there yet, more than 1 = about to say something
    pill: new Spring(0, { rest: 0.002 }),
    pillRing: new Spring(0, { rest: 0.0005 }),
  };

  let settings = null;
  let snapshot = null;
  let items = [];
  let meters = [];
  let strays = []; // rings that have left the row but are still drawn by the body
  let guest = null; // { id, at, near, index }: a floating ring that wants in
  let cardNodes = new Map();
  let anchorY = null;
  let size = { W: 480, H: 760 };
  let place = null;
  let shape = null;
  let ready = false;
  let dead = false;
  let timeScale = 1;

  let mode = 'dot'; // 'dot' | 'peek' | 'rail' | the name of a panel
  let phase = 'rest'; // which part of a longer movement is running, see steer()
  let origin = 'rail'; // what the rail is coming from
  let card = null; // provider id of the open card
  let pinned = false;
  let keyboard = false; // opened by hotkey: stays until Esc, hotkey or focus loss
  let carry = null; // from pill to rail: the outer edge must not fall back while the card takes over
  let swallow = null; // where the card's far edge was when the panel started to grow
  let lingerFrom = -Infinity;
  let visited = true; // opened from the menu bar: wait for the pointer to come by before leaving counts
  let auto = false; // brought here by goto(): stays until a real pointer takes over
  let tour = 0; // the running goto()
  let openedAt = 0;
  let openedV = 0; // the height at which the pointer touched the edge
  let level = 'ok';
  let hot = null; // the ring that glows
  let hovered = null; // the ring the pointer is on

  let asked = 0; // counts wishes, so that a late answer cannot override a newer one
  let menuOpen = false; // the native menu: it has the pointer now
  let coming = null; // the panel that is being loaded
  let dirty = false;
  let quietFocus = false;
  let focusPanel = false; // opened by keyboard: focus the form as soon as it is visible

  let draftTheme = null; // colours being tried out in the settings
  let requests = [];
  let calling = null; // timer: the ring calls, then its question opens
  let goBack = null; // what a question interrupted
  let trail = []; // where the panels in GUESTS were called from, the oldest first: { open, card, pinned } or { panel, how }
  let shown = {}; // what the one in front was opened with
  let projects = null; // what edge.getProjects() said last
  let ofSession = new Map(); // session id -> project
  let floor = null; // the lower edge of the question
  const answered = new Set(); // ids that are done here, whatever the list still says
  let startedAt = 0;

  let peeking = null; // provider id in the pill
  let peekQueue = [];
  const knocking = new Set(); // ids whose pill says that a session waits
  let pillPct = 0;
  let peekTimer = null;
  let settingsTouched = false; // the next snapshot differs because the user changed something

  const pointer = { inside: false, u: 1e4, v: 0, du: 0, dv: 0, t: 0 };
  let felt = null; // what was under the pointer on the last frame
  let pointerType = 'mouse';
  let touching = false; // opened by a tap: no hover, closes by tapping outside
  let tap = null;
  let swiped = false; // closed by a swipe, and the pointer is still there
  let stepped = null; // where the pointer was when a swipe chose the ring
  let naturalScroll = true;
  /** A swipe chose another ring and the card moved away from under a pointer that rests: nobody has left, and the next swipe counts. */
  const rests = () => Boolean(stepped && mode === 'rail' && pointer.inside && Math.hypot(pointer.u - stepped.u, pointer.v - stepped.v) < 8);
  let drag = null;
  let interactive = false;
  let keyboardSent = false;
  let leaveTimer = null;
  let leaveAt = 0;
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
    const { calm, ...rest } = options;
    const a = node.animate(frames, rest);
    a.playbackRate = timeScale;
    return a;
  }
  function pace() {
    for (const a of stage.getAnimations({ subtree: true })) if (a.playbackRate !== timeScale) a.playbackRate = timeScale;
  }
  for (const type of ['transitionrun', 'animationstart']) on(stage, type, () => { if (timeScale !== 1) pace(); });

  const base = () => (settings?.collapse === false ? 'rail' : 'dot');
  const railItems = () => meters.map((m) => m.id);
  const index = (id) => meters.findIndex((m) => m.id === id);
  const closed = () => mode === 'dot' || mode === 'peek';
  const front = () => panels[mode] ?? null;
  const formsShown = () => Math.max(...allPanels.map((p) => p.form.x));
  const theme = () => draftTheme ?? settings?.theme;
  const newcomer = () => settings?.welcomed === false;

  /* ---- data ---- */

  function railData() {
    const away = new Set((settings?.floating ?? []).map((f) => f.id));
    const isAway = (id) => (tear.enabled ? tear.floating(id) || (away.has(id) && !tear.ring(id)) : away.has(id));
    const all = snapshot ? snapshot.items ?? []
      : (settings?.providers ?? []).filter((p) => p.enabled).map((p) => ({ id: p.id, name: p.name, title: p.name, icon: p.icon, color: p.color, status: 'loading', pct: null, spent: 0 }));
    const here = all.filter((i) => !isAway(i.id)).slice(0, MAX_RAIL);
    if (here.length) return here;
    const add = { name: 'EdgeMeter', icon: 'plus', color: '#c4c4cc', status: 'add', pct: null, spent: 0 };
    if (all.length) return [{ ...add, id: ' away', title: 'All your rings are on the desktop', message: 'Drag one back in here, or switch on another tool in settings.' }];
    return [{ ...add, id: ' none', title: 'No provider yet', message: 'Switch on a provider in settings to see your usage here.' }];
  }

  const nowMs = () => (snapshot?.generatedAt ? Math.max(Date.now(), snapshot.generatedAt) : Date.now());

  let painted = null; // the colours an open request was last given
  function recolor() {
    const now = JSON.stringify([theme(), settings.providers?.map((p) => p.color)]);
    if (now === painted) return;
    painted = now;
    panels.request.api?.recolor?.();
  }
  function renderData() {
    if (!settings) return;
    applyTheme(stage, theme());
    items = railData();
    const currency = snapshot?.currency ?? settings.currency ?? 'EUR';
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
        m.stray = false; // back in the row, at the place the liquid brings it to
        m.button.inert = false;
        m.placed = false;
      }
      for (const m of gone) if (!strays.includes(m)) m.mark.stop();
      rail.replaceChildren(...meters.map((m) => m.button), ...[...strays, ...leaving].map((m) => m.button));
      leaving.forEach(leave);
      const keep = new Set(items.map((i) => i.id));
      for (const [id, c] of cardNodes) if (!keep.has(id)) { c.node.remove(); cardNodes.delete(id); }
      if (card !== null && !keep.has(card)) { card = null; pinned = false; }
      roving(card ?? items[0].id);
    }
    items.forEach((item, i) => {
      const m = meters[i];
      const event = m.update(item, currency, settings.ringLabel, mode === 'rail' && m.pop.x > 0.5, theme());
      const c = cardNodes.get(item.id);
      c.update(item, currency, now, theme());
      if (!m.count.done) c.paint(m.current()); // its figures roll along with the ring
      if (event && !settingsTouched && !m.gauge) celebrate(m, event);
      if (m.news) pictures(m, m.news);
    });

    recolor();
    panels.insights.api?.update?.(snapshot);

    const rank = { over: 2, warn: 1 };
    const worst = items.reduce((a, i) => Math.max(a, rank[i.status] ?? 0, i.activity?.state === 'waiting' ? 1 : 0), 0);
    const nextLevel = ['ok', 'warn', 'over'][worst];
    dot.dataset.level = nextLevel;
    if (worst > (rank[level] ?? 0)) {
      dot.classList.remove('pulse');
      void dot.offsetWidth; // restart the animation
      dot.classList.add('pulse');
    }
    level = nextLevel;
    for (const m of meters) m.paint();
    if (peeking !== null) fillPill();
  }
  on(dot, 'animationend', () => dot.classList.remove('pulse'));

  /** Something was made: the ring closes and the picture comes out, unless its card is open and shows it there. */
  let popId = null; // whose pictures
  function pictures(m, { finished, failed }) {
    popId = m.id;
    pop.update(m.item.results ?? []);
    if (finished.length && !(mode === 'rail' && card === m.id)) pop.offer(finished);
    if (finished.length || failed) setText(live, failed && !finished.length ? 'Making a picture has failed' : madeText(finished));
  }

  /** Money was spent: one soft ripple. A new period began: a short flash while the ring runs back. */
  function celebrate(m, event) {
    const soft = event === 'more';
    animate(m.wave, [
      { opacity: soft ? 0.55 : 0.8, transform: 'scale(1)' }, { opacity: 0, transform: `scale(${soft ? 1.32 : 1.42})` },
    ], { duration: soft ? 900 : 1000, easing: 'cubic-bezier(.2,.6,.3,1)' });
    if (!soft) animate(m.flash, [{ opacity: 0 }, { opacity: 0.75, offset: 0.18 }, { opacity: 0 }], { duration: 750, easing: 'ease-out' });
  }

  /** A ring that is no longer there while the rail is open. */
  function leave(m) {
    m.mark.stop();
    m.button.inert = true;
    const a = animate(m.button, [{ opacity: 1 }, { opacity: 0 }], { duration: 140, easing: 'ease-out', fill: 'forwards' });
    if (a) a.onfinish = () => m.button.remove();
    else m.button.remove();
  }

  function addMeter(id) {
    const m = new Meter(id, (a) => { if (!m.gauge) edge.seenSession?.(a.id); });
    m.gaugeOptions = { calm: () => motion.matches, onClosed: () => { if (mode === 'rail') celebrate(m, 'reset'); } };
    on(m.button, 'click', () => {
      auto = false;
      if (m.item.status === 'add') { openPanel('settings'); return; }
      if (isAsking(m)) { openPanel('request'); return; }
      if (pointerType === 'mouse' && settings.click !== 'pin') { launch(m); return; }
      if (pointerType !== 'mouse' && card !== id && !keyboard) openCard(id); // the second tap pins
      else if (pinned && card === id) setPinned(false);
      else {
        openCard(id);
        setPinned(true);
      }
    });
    on(m.button, 'focus', () => {
      if (!quietFocus && (keyboard || m.button.matches(':focus-visible')) && mode === 'rail') openCard(id);
      roving(id);
    });
    return m;
  }

  /** Opens the tool. The ring answers at once: starting an app can take a while. */
  function launch(m, session = null) {
    animate(m.launch, [
      { opacity: 0, transform: 'rotate(-90deg)' }, { opacity: 1, offset: 0.15 }, { opacity: 1, offset: 0.75 }, { opacity: 0, transform: 'rotate(330deg)' },
    ], { duration: 950, easing: 'cubic-bezier(.4,.1,.3,1)' });
    Promise.resolve(session && edge.openSession ? edge.openSession(session.id) : edge.openTool?.(m.id)).then((r) => { if (r?.ok === false && !dead) notice(r.message, m); }).catch((error) => console.error(error));
  }

  /** A short sentence next to the rail. It has no buttons and goes away by itself. */
  let noticeTimer = null;
  let noted = ''; // where it stands
  function notice(text, m = null) {
    if (!text) return;
    setText(note, String(text).slice(0, 200));
    setText(live, note.textContent);
    const out = pop.inspect().box;
    const u = closed() && out ? out.x + out.w / 2 + 12 : (front() ? RAIL.panelW : mode === 'rail' ? RAIL.w + (card === null ? 0 : CARD_W) : RAIL.dotW) + 12;
    if (u > size.W - 128) return; // no room beside it, and it must not cover anything: then it is only spoken
    note.style.setProperty('--u', px(u));
    note.style.top = px(clamp(m ? m.y.x : closed() ? place.dotY : pointer.inside ? pointer.v : (g.top + g.bottom) / 2, 30, size.H - 30));
    note.classList.add('on');
    noted = `${mode} ${card === null}`;
    noticeTimer = cancel(noticeTimer);
    noticeTimer = later(() => { noticeTimer = null; note.classList.remove('on'); }, 3600 + 25 * note.textContent.length);
  }

  function addCard(id) {
    const c = new Card(id, {
      edge,
      onSay: (text) => notice(text, meters[index(id)]),
      onResize: () => { if (card === id) retarget(); },
      projectOf: (session) => ofSession.get(session) ?? null,
      onProject: (project) => { auto = false; openPanel('project', { id: project }); },
      onPin: () => { auto = false; setPinned(!pinned); },
      onSettings: () => { auto = false; openPanel('settings'); },
      onInsights: () => { auto = false; openPanel('insights', { providerId: id }); },
      onSession: (x) => {
        auto = false;
        const m = meters[index(id)];
        if (x.state === 'waiting' && isAsking(m)) openPanel('request');
        else launch(m, x);
      },
    });
    cardNodes.set(id, c);
    deck.append(c.node);
  }

  function roving(id) {
    for (const m of meters) m.button.tabIndex = m.id === id ? 0 : -1;
  }

  /* ---- layout and targets ---- */

  /** Floating rings must not cover a question: they are told where it will be as soon as it starts to open, and when it is over. */
  let avoided = null;
  function avoid(box) {
    const now = box && JSON.stringify(box);
    if (now === avoided) return;
    avoided = now;
    edge.floatAvoid?.(box);
  }

  function measure() {
    size = { W: stage.clientWidth || 480, H: stage.clientHeight || 760 };
    ink.setAttribute('viewBox', `0 0 ${size.W} ${size.H}`);
    const free = guest && mode === 'rail' && index(guest.id) < 0 ? clamp(guest.index, 0, meters.length) : null;
    place = layout({
      H: size.H, anchorY: anchorY ?? size.H / 2, count: meters.length + (free === null ? 0 : 1), lines: settings?.ringLabel === 'money' ? 2 : 1, cardH: card === null ? CARD_H : cardNodes.get(card)?.height ?? CARD_H,
      panelH: front() ? panelHeight() : null,
    });
    if (free !== null) {
      [place.slotY] = place.rings.splice(free, 1);
      place.cardTops.splice(free, 1);
    }
    if (mode === 'request') { // a taller question grows upwards, so that Deny and Allow stay where the hand is
      const from = `${size.H} ${anchorY}`;
      if (floor?.from !== from) floor = { from, at: place.panelBottom };
      const h = place.panelBottom - place.panelTop;
      place.panelTop = Math.max(RAIL.topFillet, floor.at - h);
      place.panelBottom = place.panelTop + h;
    } else floor = null;
    stage.toggleAttribute('data-bare', !place.labels); // too many rings for labels: the cards say the percentage
    meters.forEach((m, i) => {
      m.lines = place.lines;
      if (m.placed && mode === 'rail') m.y.to(place.rings[i], 0.4, 0.9);
      else m.y.jump(place.rings[i]);
      m.placed = true;
    });
    const top = Math.max(0, Math.floor(place.panelTop - RAIL.topFillet));
    avoid(mode !== 'request' ? null : {
      x: settings.edge === 'left' ? 0 : size.W - RAIL.panelW, y: top, width: RAIL.panelW, height: Math.min(size.H, Math.ceil(place.panelBottom + GEAR_BELOW)) - top,
    });
  }

  function panelHeight() {
    const h = front()?.api?.height?.();
    return Number.isFinite(h) && h > 0 ? h : 420;
  }

  /** Something about the state changed: update everything that is not a spring, then let steer() aim the springs. */
  function retarget(kind = 'move') {
    if (!ready) return;
    measure();
    const i = mode === 'rail' && card !== null ? index(card) : -1;
    if (i >= 0) {
      const { height } = cardNodes.get(card);
      if (s.ext.x < 2 && s.ext.target === 0) {
        s.cardTop.jump(place.cardTops[i]);
        s.cardH.jump(height);
      } else {
        s.cardTop.to(place.cardTops[i], 0.36, 0.84);
        s.cardH.to(height, 0.36, 0.84);
      }
    }
    slideText(i >= 0 ? card : null);
    readCard(i >= 0 ? card : null);
    for (const [id, c] of cardNodes) {
      const open = i >= 0 && id === card;
      c.node.classList.toggle('on', open);
      c.node.inert = !open;
      setAttr(c.pin, 'aria-pressed', open && pinned);
      setAttr(c.pin, 'aria-label', open && pinned ? 'Unpin' : 'Pin: keep open');
    }
    for (const m of meters) setAttr(m.button, 'aria-pressed', pinned && m.id === card);
    rail.inert = mode !== 'rail';
    gear.inert = closed();
    for (const p of allPanels) p.node.inert = p !== front();
    setAttr(gear, 'aria-expanded', mode === 'settings');
    markWaiting();
    stage.dataset.mode = mode;
    if (noticeTimer !== null && noted !== `${mode} ${card === null}`) { // it would lie on what comes now
      noticeTimer = cancel(noticeTimer);
      note.classList.remove('on');
    }
    stage.toggleAttribute('data-keys', keyboard);
    warm();
    report();
    pulse.arm();

    if (kind === 'instant') settle();
    else if (motion.matches) swap();
    ticker.wake();
  }

  /** An error of a session stays on the ring until its card has been read. */
  let reading = null;
  let readTimer = null;
  function readCard(id) {
    if (id === reading) return;
    reading = id;
    readTimer = cancel(readTimer);
    if (id !== null) {
      readTimer = later(() => {
        readTimer = null;
        const m = meters[index(id)];
        if (m?.gauge) { m.gauge.read(); m.marks(); }
        for (const x of m?.item.sessions ?? []) if (x.state === 'error') edge.seenSession?.(x.id);
      }, READ_MS);
    }
  }

  /** From one ring to the next, the old text runs a little ahead of the card and the new one follows it. */
  let textOf = null;
  function slideText(id) {
    if (id === textOf) return;
    const [from, to] = [cardNodes.get(textOf)?.node, cardNodes.get(id)?.node];
    const way = from && to && s.ext.x > 60 ? Math.sign(index(id) - index(textOf)) : 0;
    textOf = id;
    from?.style.setProperty('--slide', way);
    // One that is still fading out turns round where it is.
    if (!to || getComputedStyle(to).opacity !== '0') return;
    to.style.transition = 'none';
    to.style.setProperty('--slide', -way);
    void to.offsetWidth;
    to.style.transition = '';
  }

  /** The body has a flat end again, so the gear can come out without a kink. */
  const canCarryGear = () => s.soft.x < 0.12 && s.w.x > 60;

  /**
   * Aims the springs. Called on every frame, because the longer movements have parts that begin when an earlier one
   * is far enough. Nothing here waits for a clock, so any part can be interrupted at any time.
   *   opening   drop:     the bump swells into a round drop where the pointer is
   *             spread:   it runs up and down the edge, wall still bowed, corners last
   *   closing   empty:    contents fade, card and gear are pulled in
   *             contract: what is left gathers into a drop and sinks back
   */
  function steer() {
    const p = place;
    const v = clamp(openedV, p.dotY - 26, p.dotY + 26);
    s.pill.to(mode === 'peek' && s.w.x > RAIL.peekW * 0.72 ? 1 : 0, mode === 'peek' ? 0.3 : 0.12, 1);
    s.spin.to((front() ? 120 : 0) + (gear.matches(':hover') && pointerType === 'mouse' ? 30 : 0), 0.5, 0.62);
    s.lean.to(mode === 'dot' && phase === 'rest' ? lean() : 0, 0.32, 0.8);
    const i = mode === 'rail' && card !== null ? index(card) : -1;

    if (front()) {
      if (phase === 'swell') {
        // Before it opens by itself, the dot takes a breath. At the top of it, the drop runs out into the panel.
        s.w.to(33, 0.52, 0.62);
        s.top.to(p.dotY - 25, 0.52, 0.7);
        s.bottom.to(p.dotY + 25, 0.52, 0.7);
        s.soft.to(1, 0.2, 1);
        s.bulge.to(0, 0.2, 1);
        s.gear.to(0, 0.2, 1);
        s.hello.to(1.7, 0.45, 0.6);
        s.dotY.to(p.dotY, 0.3, 1);
        if (s.w.x < 31 || s.w.v > 12) return;
      }
      if (swallow === null) swallow = s.w.x + s.ext.x;
      phase = 'rest';
      s.hello.to(1, 0.3, 1);
      s.w.to(RAIL.panelW, 0.46, 0.86);
      s.top.to(p.panelTop, 0.46, 0.9);
      s.bottom.to(p.panelBottom, 0.46, 0.86);
      s.soft.to(0, 0.26, 1);
      s.bulge.to(0, 0.2, 1);
      s.ext.to(0, 0.9, 1);
      s.dotY.jump(p.dotY);
      if (canCarryGear() || s.gear.x > 0.6) s.gear.to(1, 0.5, 0.78);
      return;
    }
    swallow = null;
    s.hello.to(1, 0.42, 0.6);
    if (phase === 'swell') phase = 'rest';

    if (mode === 'rail') {
      if (phase === 'empty' || phase === 'contract') phase = 'rest';
      if (phase === 'drop' && s.w.x > 34) phase = 'spread';
      if (phase === 'spread' && s.soft.x < 0.02) phase = 'rest';
      s.w.to(drag?.moved ? RAIL.w - 6 : RAIL.w, origin === 'panel' ? 0.4 : 0.38, origin === 'rail' ? 0.66 : 0.95);
      if (phase === 'drop') {
        s.top.to(v - 25, 0.24, 1);
        s.bottom.to(v + 25, 0.24, 1);
        s.soft.to(1, 0.2, 1);
        s.bulge.to(0, 0.2, 1);
      } else {
        const spreading = phase === 'spread';
        s.top.to(p.top, spreading ? 0.36 : 0.4, origin === 'panel' ? 0.95 : 0.84);
        s.bottom.to(p.bottom, spreading ? 0.36 : 0.4, origin === 'panel' ? 0.95 : 0.84);
        s.soft.to(0, i >= 0 ? 0.24 : 0.36, 1);
        s.bulge.to(spreading && i < 0 && s.soft.x > 0.3 ? 11 : 0, 0.22, 1);
      }
      if (canCarryGear() || s.gear.x > 0.6) s.gear.to(1, 0.5, 0.74);
      else if (phase === 'drop') s.gear.to(0, 0.2, 1);
      s.dotY.to(p.dotY, 0.3, 1);
      s.ext.to(i >= 0 ? CARD_W : 0, i >= 0 ? 0.38 : 0.28, i >= 0 ? 0.76 : 1);
      return;
    }

    if (mode === 'peek') {
      phase = 'rest';
      // A drop first, then it runs out into a pill.
      s.w.to(RAIL.peekW, s.bottom.x - s.top.x < RAIL.peekH * 0.7 ? 0.8 : 0.44, 0.76);
      s.top.to(p.peekTop, 0.24, 0.8);
      s.bottom.to(p.peekTop + RAIL.peekH, 0.24, 0.8);
      s.soft.to(1, 0.2, 1);
      s.bulge.to(0, 0.2, 1);
      s.ext.to(0, 0.24, 1);
      s.gear.to(0, 0.24, 1);
      s.dotY.jump(p.dotY);
      return;
    }

    // dot
    if (phase !== 'contract' && phase !== 'rest') phase = 'empty';
    s.gear.to(0, 0.4, 1);
    s.ext.to(0, 0.3, 1);
    s.dotY.to(p.dotY, 0.3, 1);
    if (phase === 'empty') {
      if (s.w.x > RAIL.w + 4 && s.soft.x < 0.5) {
        s.w.to(RAIL.w, 0.32, 1);
        s.top.to(Math.max(p.top, s.top.x), 0.32, 1); // a small panel does not get taller on its way out
        s.bottom.to(Math.min(p.bottom, s.bottom.x), 0.32, 1);
      }
      if (s.gear.x < 0.5 && s.ext.x < 50 && (s.w.x < 190 || s.soft.x > 0.5)) phase = 'contract';
    }
    if (phase === 'contract' || phase === 'rest') {
      const k = s.lean.x;
      const shift = clamp((pointer.v - p.dotY) / 40, -1, 1) * 3 * k;
      const done = phase === 'rest';
      const full = done && pop.wants() && popMay(); // it has something for you
      // The height goes first, the width follows: a drop that sinks into the edge.
      // A pill does it the other way round: it draws its length in and only then loses its height.
      const long = !done && s.w.x > 100;
      const half = long ? RAIL.peekH * 0.42 : full ? 24 : RAIL.dotH / 2;
      s.w.to(full ? 21 : RAIL.dotW + 6 * k, done ? 0.3 : long ? 0.42 : 0.5, done ? 0.8 : 0.84);
      s.top.to(p.dotY - half - k + shift, done ? 0.3 : 0.36, 1);
      s.bottom.to(p.dotY + half + k + shift, done ? 0.3 : 0.36, 1);
      s.soft.to(1, 0.24, 1);
      s.bulge.to(!done && s.soft.x < 0.7 ? 8 : 0, 0.18, 1);
      if (!done && s.w.x < RAIL.dotW + 6 && s.soft.x > 0.98) phase = 'rest';
    }
  }

  /** 0..1: how much the bump notices the pointer. */
  function lean() {
    if (!pointer.inside || motion.matches || pointerType !== 'mouse' || drag) return 0;
    return 1 - smooth(10, NEAR_PX, Math.hypot(Math.max(0, pointer.u - RAIL.dotW), pointer.v - place.dotY));
  }

  /** Straight to the end of the current movement. */
  function settle() {
    settled = true;
    for (let i = 0; i < 6; i += 1) {
      steer();
      for (const spring of Object.values(s)) spring.jump();
      phase = 'rest';
    }
    const here = mode === 'rail' ? 1 : 0;
    for (const p of allPanels) p.form.jump(p === front() ? 1 : 0);
    s.pill.jump(mode === 'peek' ? 1 : 0);
    s.pillRing.jump(mode === 'peek' ? 1 : 0);
    for (const m of meters) {
      m.y.jump();
      m.pop.jump(here);
      m.sweep.jump(here);
      m.count.jump(1);
      m.wait = 0;
    }
  }

  /** Reduced motion: the new outline fades in over the old one, then the old one fades out. No morph. */
  let fades = [];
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
  const aim = () => [s.w, s.top, s.bottom, s.ext, s.cardTop, s.gear].map((x) => x.x.toFixed(1)).join();

  /* ---- one frame ---- */

  const px = (v) => `${v.toFixed(2)}px`;

  let even = 0; // frames that took long for a good reason: the movement starts there, it does not jump
  let drawing = false;
  let slide = 0; // how much the card is on its way to another ring
  function frame(dt) {
    drawing = true;
    try { return paint(dt) || fading; } finally { drawing = false; }
  }
  /** However fast the outline is when somebody changes their mind: nothing appears or goes within a single frame. */
  const faded = { gear: 0, cards: 0 };
  let fading = false;
  let fadeStep = 1;
  function fade(name, to) {
    faded[name] += clamp(to - faded[name], -fadeStep, fadeStep);
    if (faded[name] !== to) fading = true;
    return faded[name];
  }
  let settled = true; // no movement at all: straight to the end
  function paint(dt) {
    fading = false;
    fadeStep = settled ? 1 : dt * 14;
    settled = false;
    if (even > 0) { even -= 1; dt = Math.min(dt, 1 / 60); }
    if (timeScale !== 1) pace();
    steer();
    let moving = phase !== 'rest';
    // In steps of at most one 60 Hz frame, so the choreography is the same on a phone that saves power at 30 fps.
    const steps = Math.max(1, Math.ceil(dt * 60 - 0.2));
    for (let i = 0; i < steps; i += 1) {
      if (i > 0) steer();
      for (const spring of Object.values(s)) moving = spring.step(dt / steps) || moving;
    }

    // The panel widens over the card, whose far edge stays put until it is covered.
    if (swallow !== null && s.ext.x > 0 && s.ext.x > swallow - s.w.x) {
      s.ext.x = Math.max(0, swallow - s.w.x);
      if (s.ext.x === 0) s.ext.jump(0);
    }

    if (carry !== null) {
      if (mode !== 'rail' || card === null || s.ext.x > CARD_W * 0.97) carry = null;
      else if (s.ext.x < carry - s.w.x) {
        s.ext.x = carry - s.w.x;
        s.ext.v = Math.max(0, -s.w.v);
      }
    }

    // Speed shows in the shape: a card on its way out has a rounder nose, one that slides is a little flatter and longer.
    const rush = smooth(0.12, 1, Math.abs(s.ext.v) / 1500) * smooth(0, 60, s.ext.x);
    slide += (smooth(0.05, 1, Math.abs(s.cardTop.v) / 650) * smooth(60, 180, s.ext.x) - slide) * (1 - Math.exp(-dt / 0.045)); // not all at once
    if (slide < 0.002) slide = 0; else moving = true;
    const fullH = s.cardH.x;
    const cardH = fullH * (1 - 0.05 * rush - 0.075 * slide);
    shape = silhouette({
      W: size.W, H: size.H, edge: settings.edge,
      w: s.w.x + (closed() ? 16 * Math.max(0, s.tug.x) : mode === 'rail' ? 10 * Math.min(0, s.tug.x) : 0), top: s.top.x, bottom: s.bottom.x, soft: s.soft.x, bulge: s.bulge.x, gear: s.gear.x,
      ext: s.ext.x + 7 * slide + 9 * s.tug.x * smooth(60, 180, s.ext.x), cardTop: s.cardTop.x + s.nudge.x + (fullH - cardH) / 2, cardH, cardR: lerp(RAIL.r, 50, rush),
    });
    if (tear.step(dt)) moving = true;
    let drops = '';
    if (tear.busy() || tear.guest()) {
      const { body, extra } = tear.dress(shape.body);
      shape = { ...shape, body };
      const map = edgeMap(shape.g.edge, size.W);
      drops = extra.map((arcs) => pathOf(arcs, map)).join('');
    }
    if (pop.step(dt, popAt())) moving = true;
    if (pop.outlines().length) drops += pop.outlines().map((arcs) => pathOf(arcs, edgeMap(shape.g.edge, size.W))).join('');
    draw(bodyPath, 'd', toPath(shape) + drops);
    const { g } = shape;
    const right = g.edge === 'right';
    const inward = right ? 1 : -1; // towards the screen edge

    // Nothing is clipped by the outline: a clip or mask that changes on every frame is what phones choke on.
    // Text hangs on the outer wall instead and moves with it, so it comes out of the screen edge and goes back into it.
    put(dot, 'transform', `translate(${px(-2.5 * inward * s.lean.x)}, ${px(s.dotY.x + s.lean.x * clamp((pointer.v - place.dotY) / 40, -1, 1) * 3)}) scale(${s.hello.x.toFixed(3)})`);
    put(dot, 'opacity', ((1 - smooth(23, 42, g.w)) * smooth(9, 14, g.w)).toFixed(3));

    for (const m of meters) moving = paintMeter(m, dt, g, inward) || moving;
    if (strays.length) {
      for (const m of strays) paintMeter(m, dt, g, inward);
      if (strays.some((m) => !tear.ring(m.id))) dropStrays();
    }
    if (guest || slot.style.opacity > 0) {
      if (place.slotY !== undefined) put(slot, 'transform', `translateY(${px(place.slotY)}) scale(${place.scale.toFixed(4)})`);
      put(slot, 'opacity', guest && place.slotY !== undefined && mode === 'rail' ? '1' : '0');
    }

    const gc = shape.gear;
    put(gear, 'transform', `translate(${px(right ? g.W - gc.cx : gc.cx)}, ${px(gc.cy)}) scale(${lerp(0.6, 1, gc.shown).toFixed(3)})`);
    const gearSeen = fade('gear', gc.shown);
    put(gear, 'opacity', gearSeen.toFixed(3));
    put(gear, 'visibility', gearSeen > 0.01 ? 'visible' : 'hidden');
    put(turn, 'transform', `rotate(${s.spin.x.toFixed(2)}deg)`);

    // The card's text trails its shape by a few pixels.
    const out = clamp(g.ext / CARD_W, 0, 1);
    const trail = motion.matches ? 0 : (1 - out) * 18;
    const lag = motion.matches ? 0 : clamp(-s.cardTop.v * 0.006, -5, 5) * out;
    const pull = Math.max(0, RAIL.w + CARD_W - g.w - g.ext);
    put(cards, 'transform', `translate(${px(pull * inward)}, ${px((g.cardTop + g.cardBottom - fullH) / 2)})`);
    put(cards, 'height', px(fullH));
    put(deck, 'transform', `translate(${px((trail - pull) * inward)}, ${px(lag)})`);
    put(cards, 'opacity', fade('cards', smooth(0.45, 0.95, out)).toFixed(3));
    put(cards, 'visibility', g.ext > 1 ? '' : 'hidden');

    put(pill, 'transform', `translate(${px(Math.max(0, RAIL.peekW - g.w) * inward)}, ${px((g.top + g.bottom) / 2 - RAIL.peekH / 2)})`);
    put(pill, 'opacity', s.pill.x.toFixed(3));
    put(pill, 'visibility', s.pill.x > 0.004 ? 'visible' : 'hidden');
    if (peeking !== null) draw(peekValue, 'stroke-dasharray', `${(clamp(pillPct / 100, 0, 1) * s.pillRing.x * 2 * Math.PI * 15).toFixed(2)} 95`);
    if (mode === 'peek' && s.pill.x > 0.2) s.pillRing.to(1, 0.6, 1);
    if (!s.pillRing.done || !s.pill.done) moving = true;

    if (drag?.moved || grip.style.opacity !== '') {
      put(grip, 'transform', `translate(${px(right ? g.W - 7 : 4)}, ${px((g.top + g.bottom) / 2 - 14)})`);
    }

    for (const p of allPanels) if (paintPanel(p, dt, g, inward)) moving = true;

    welcomeGuest();
    // The outline moved under a resting pointer: clicks must follow it.
    updateInteractive();
    if (pointer.inside && mode === 'rail' && !auto && !drag && pointerType === 'mouse') {
      const where = `${zone()} ${ringUnderPointer()}`;
      if (where !== felt) { felt = where; evaluate(); moving = true; }
    } else felt = null;
    return moving;
  }

  function paintPanel(p, dt, g, inward) {
    const { node, form } = p;
    const open = p === front();
    if (!open) {
      form.to(0, 0.12, 1);
      if (p.rows) { for (const a of p.rows) a.cancel(); p.rows = null; }
    }
    else if (form.target === 0 && phase !== 'swell' && s.w.x > RAIL.panelW * 0.72 && meters.every((m) => m.pop.x < 0.2)
      && allPanels.every((other) => other === p || other.form.x < 0.2)) {
      form.to(1, 0.26, 1);
      if (!p.rows) prepare(p);
      for (const a of p.rows) a.play();
      p.rows = null;
    }
    let busy = form.step(dt) || (open && form.target === 0);
    if (open || form.x > 0) {
      const growing = open && g.bottom - g.top < place.panelBottom - place.panelTop - 6;
      if (growing !== p.growing) node.toggleAttribute('data-growing', p.growing = growing);
      // The form is as tall as the outline is right now, so its footer rides on the lower edge while that springs.
      put(node, 'height', px(g.bottom - g.top));
      put(node, 'transform', `translate(${px(Math.max(0, RAIL.panelW - g.w) * inward)}, ${px(g.top)})`);
    }
    // One percent cannot be seen, but unlike zero it is painted: that happens at the click and not halfway. A question
    // stays at zero, because its buttons count from the moment it comes into view.
    put(node, 'opacity', (open && p !== panels.request ? Math.max(0.01, form.x) : form.x).toFixed(3));
    put(node, 'visibility', open || form.x > 0.004 ? 'visible' : 'hidden');
    if (open && focusPanel && form.x > 0.004) {
      focusPanel = false;
      if (!node.contains(document.activeElement)) p.api.focus?.();
    }
    return busy;
  }

  /** One ring: comes in with a small spring once the body has reached it, the ones next to the pointer first. */
  function paintMeter(m, dt, g, inward) {
    const moves = [m.y.step(dt), m.gauge?.step(dt)].some(Boolean);
    const out = tear.ring(m.id); // under a finger, or on its way back in
    if (out) {
      m.pop.jump(1);
      m.sweep.jump(1);
      if (!m.count.done) m.count.step(dt);
      const scale = lerp(place.scale, 1, out.out); // outside it is as large as every floating ring
      put(m.button, 'transform', `translate(${px((RAIL.w / 2 - out.x) * inward)}, ${px(out.y - 22 * scale)}) scale(${scale.toFixed(4)})`);
      put(m.ring, 'transform', '');
      put(m.label, 'opacity', out.out < 0.2 && ['swallow', 'return'].includes(out.phase) ? '' : '0');
      put(m.button, 'opacity', '1');
      put(m.button, 'visibility', 'visible');
      if (!m.marked) m.mark.show(m.marked = true);
      m.paint();
      return true;
    }
    put(m.label, 'opacity', '');
    const y = m.y.x;
    // How far the ring is from the nearest end of the body, and how far it will be at rest: it shows up once it fits.
    const below = 2 * place.mid + 2;
    const room = (top, bottom) => Math.min(40, y - top, bottom - y - below);
    const rest = Math.min(40, m.y.target - place.top, place.bottom - m.y.target - below);
    const reach = smooth(rest - 18 * place.scale, rest - 3 * place.scale, room(g.top, g.bottom)) * smooth(53, RAIL.w - 7, g.w);
    if (mode === 'rail') {
      if (m.pop.target === 0 && reach > 0.3 && formsShown() < 0.2) {
        m.wait -= dt;
        if (m.wait <= 0) {
          m.pop.to(1, 0.4, 0.62);
          m.sweep.to(1);
        }
      }
    } else {
      m.pop.to(0, 0.13, 1);
      if (m.pop.x < 0.02 && m.sweep.x > 0) m.sweep.jump(0);
    }
    let busy = moves || (mode === 'rail' && m.pop.target === 0);
    if (m.pop.step(dt)) busy = true;
    if (m.sweep.step(dt)) busy = true;
    if (!m.count.done) {
      if (m.count.step(dt)) busy = true;
      cardNodes.get(m.id)?.paint(m.current());
    }
    const show = clamp(m.pop.x * 1.25, 0, 1) * reach;
    const seen = mode === 'rail' && m.pop.x > 0.6 && show > 0.5; // nothing may move where nobody sees it
    if (seen !== m.marked) m.mark.show(m.marked = seen);
    put(m.button, 'transform', `translate(${px((1 - Math.min(1, m.pop.x)) * 8 * inward)}, ${px(y - 22 * place.scale)}) scale(${place.scale.toFixed(4)})`);
    put(m.ring, 'transform', m.pop.done && m.pop.x === 1 ? '' : `scale(${(0.78 + 0.22 * m.pop.x).toFixed(4)})`);
    put(m.button, 'opacity', show.toFixed(3));
    put(m.button, 'visibility', show > 0.004 || mode === 'rail' ? 'visible' : 'hidden');
    m.paint();
    return busy;
  }

  /** The form's rows rise in one after the other. */
  /** Draws the form while everything still stands still, and lines its rows up. In the middle of the movement this
      would cost a phone several frames. */
  function prepare(p) {
    for (const a of p.rows ?? []) a.cancel();
    p.rows = [];
    if (motion.matches) return;
    put(p.node, 'height', px(place.panelBottom - place.panelTop));
    let rows = [];
    for (const child of p.node.children) {
      let node = child;
      if (node.matches('.st-scroll')) {
        while (node && node.children.length) {
          const shown = [...node.children].filter((c) => c.offsetHeight > 0);
          if (shown.length !== 1) { rows.push(...shown); break; }
          [node] = shown;
        }
      } else if (node.offsetHeight > 2) rows.push(node);
    }
    rows = rows.slice(0, 14);
    rows.forEach((row, i) => {
      const a = animate(row, [{ opacity: 0, transform: 'translateY(9px)' }, { opacity: 1, transform: 'none' }], {
        duration: 300, delay: i * 22, easing: 'cubic-bezier(.2,.8,.3,1)', fill: 'backwards',
      });
      a.pause();
      p.rows.push(a);
    });
    even = 2;
  }

  const ticker = new Ticker(frame);

  /* ---- pictures that have just been made: media.js has the physics, here is where they come out ---- */

  const pop = createPop({
    layer: popLayer, edge, calm: () => motion.matches, wake: () => ticker.wake(), later, cancel,
    say: (text) => notice(text),
    more(result) { // a right click: the card has everything that can be done with it
      auto = false;
      visited = true;
      if (closed()) open(place.dotY, popId); else openCard(popId);
      cardNodes.get(popId)?.shelf?.choose(result.id);
    },
    onEvent: (name, speed) => { s.w.v += name === 'out' ? 70 : Math.min(150, 40 + speed * 0.15); },
  });
  /** Is there room and peace for a picture? Everything else goes first. */
  function popMay() {
    return (mode === 'dot' || (mode === 'rail' && card === null)) && index(popId) >= 0 && !requests.length && !coming && !tear.pulling() && !guest && s.ext.x < 6;
  }
  function popAt() {
    const m = meters[index(popId)];
    const right = shape.g.edge === 'right';
    const rail = mode === 'rail';
    return {
      chain: () => chainOf(shape.body), wall: shape.g.w, along: rail && m ? m.y.x : s.dotY.x, dir: OUTWARD, lo: 6, hi: size.H - 6, may: popMay(), mirror: right,
      ready: motion.matches || (phase === 'rest' && !m?.gauge?.closing && (rail ? m?.pop.x > 0.95 : s.w.x > 18)),
      map: (u, v) => [right ? size.W - u : u, v],
    };
  }
  /** While something is being made the ring moves in small steps: a timer, no frames. */
  const makes = () => meters.find((m) => m.gauge && m.item.making?.length);
  const pulse = createPulse(() => {
    const m = !dead && mode === 'rail' && makes();
    return m ? m.gauge.pace(Date.now()) ?? (card === m.id ? 1000 : null) : null;
  }, () => {
    const m = makes();
    if (!m) return; // its ring was taken away
    const now = Date.now();
    m.gauge.tick(now);
    m.paint();
    if (card === m.id) cardNodes.get(card)?.shelf?.tick(now);
    if (!m.gauge.x.done) ticker.wake();
  });

  /* ---- what the others hear about it ---- */

  function stateName() {
    if (drag?.moved) return 'dragging';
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
    const own = mode === 'rail' ? hovered ?? (pinned && !keyboard ? null : card) : null;
    if (own === hot) return;
    hot = own;
    rail.classList.toggle('has-hot', hot !== null && meters.length > 1);
    for (const m of meters) m.button.classList.toggle('hot', m.id === hot);
  }

  /* ---- state changes ---- */

  function clearTimers() {
    leaveTimer = cancel(leaveTimer);
    intentTimer = cancel(intentTimer);
    dwellTimer = cancel(dwellTimer);
    calling = cancel(calling);
  }

  /** Dot or pill -> rail. `at` = the height of the pointer, `id` = a card to open along with it. */
  function open(at = place.dotY, id = null) {
    if (!closed()) return;
    const fromPill = mode === 'peek';
    if (fromPill) endPeek(false);
    clearTimers();
    mode = 'rail';
    origin = fromPill ? 'peek' : 'rail';
    phase = fromPill || s.w.x > 34 ? 'spread' : 'drop';
    openedAt = performance.now();
    openedV = at;
    const near = place.rings.map((y, i) => [Math.abs(y + place.mid - at), i]).sort((a, b) => a[0] - b[0]);
    near.forEach(([, i], rank) => { if (meters[i]) meters[i].wait = rank * 0.045; });
    if (id !== null && index(id) >= 0) {
      card = id;
      roving(id);
      if (fromPill) carry = s.w.x + s.ext.x;
    }
    retarget();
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

  /** Back to the resting state: the dot, or the bare rail if it is always visible. */
  function collapse() {
    clearTimers();
    asked += 1;
    coming = null;
    const from = front();
    from?.api?.close?.();
    dropDraft();
    if (mode === 'peek') endPeek(false);
    dirty = false;
    goBack = null;
    pinned = false;
    card = null;
    keyboard = false;
    visited = true;
    auto = false;
    touching = false;
    hovered = null;
    origin = from ? 'panel' : 'rail';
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

  /** Show up without taking the keyboard, and leave again if nobody comes to look. */
  function introduce() {
    clearTimers();
    open();
    linger(INTRO_MS);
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
    open();
    sendKeyboard(true);
    const id = card ?? meters[0]?.id;
    const target = meters[Math.max(0, index(id))];
    openCard(id);
    // Not painted yet, but focus needs it to be visible now.
    if (target) put(target.button, 'visibility', 'visible');
    target?.button.focus({ preventScroll: true, focusVisible: true });
  }

  /* ---- peek: the dot speaks up by itself ---- */

  function fillPill() {
    const item = items.find((i) => i.id === peeking);
    if (!item) return;
    const waits = knocking.has(item.id) ? item.sessions?.find((x) => x.state === 'waiting') : null;
    const text = waits ? { title: item.name, line: waits.project ? `Needs you · ${waits.project}` : activityText(waits) } : peekText(item, snapshot?.currency ?? settings.currency, nowMs(), snapshot?.period);
    setText(peekTitle, text.title);
    setText(peekLine, text.line);
    pillPct = item.pct ?? 0;
    pill.dataset.status = item.status;
    pill.style.setProperty('--color', tint(item.color, theme()));
    if (pill.dataset.icon !== item.icon) {
      pill.dataset.icon = item.icon;
      peekIcon.replaceChildren(providerIcon(item.icon));
    }
    return text;
  }

  function showPeek(id, stay = false) {
    if (mode !== 'dot' || index(id) < 0 || requests.length || coming) return;
    peeking = id;
    const { title, line } = fillPill();
    mode = 'peek';
    s.pillRing.jump(0);
    setText(live, `${title}. ${line}`);
    peekTimer = cancel(peekTimer);
    if (!stay) peekTimer = later(() => endPeek(true), knocking.has(id) ? KNOCK_MS : PEEK_MS);
    retarget();
  }

  /** The pill is over. `sink`: back into the dot, then the next one in the queue. Otherwise something else took over. */
  function endPeek(sink) {
    peekTimer = cancel(peekTimer);
    knocking.delete(peeking);
    peeking = null;
    setText(live, '');
    if (!sink) { peekQueue = []; knocking.clear(); return; }
    if (mode !== 'peek') return;
    mode = 'dot';
    phase = 'contract';
    retarget();
    if (peekQueue.length) {
      peekTimer = later(() => {
        peekTimer = null;
        const next = peekQueue.shift();
        if (next) showPeek(next);
      }, 700);
    }
  }

  /** A session of this tool has just begun to wait; one that has waited since before the start is old news. A request that is answered here opens its own panel instead. */
  const waitsNow = (item, old) => settings.codeStates !== false && !requests.length
    && Boolean(item.sessions?.some((x) => x.state === 'waiting' && nowMs() - x.since < 120_000 && !old.sessions?.some((o) => o.id === x.id && o.state === 'waiting')));

  /** Only news counts: something crossed a line or began to wait since the last snapshot, and not because a setting changed. */
  function lookForNews(before, after) {
    if (!ready || !before || !after || settingsTouched || !closed() || settings.notifications === false || newcomer()) return;
    if (['mode', 'period', 'currency'].some((k) => before[k] !== after[k])) return;
    const rank = { warn: 1, over: 2 };
    const shown = after.items.slice(0, MAX_RAIL);
    for (const item of shown) {
      const old = before.items.find((i) => i.id === item.id);
      if (!old) continue;
      const crossed = (rank[item.status] ?? 0) > (rank[old.status] ?? 0);
      const broke = item.status === 'error' && old.status !== 'error';
      const waits = waitsNow(item, old);
      if (waits) knocking.add(item.id);
      if ((crossed || broke || waits) && peeking !== item.id && !peekQueue.includes(item.id)) peekQueue.push(item.id);
    }
    if (mode === 'dot' && peekTimer === null && peekQueue.length) showPeek(peekQueue.shift());
  }

  /* ---- panels: settings, welcome, permission request ---- */

  const optionsFor = {
    settings: () => ({
      edge,
      getSnapshot: () => snapshot,
      onDirty: (value) => { dirty = Boolean(value); if (!dirty) evaluate(); },
      onClose: () => closePanel('settings'),
      onWelcome: () => openPanel('welcome'),
      onInsights: () => openPanel('insights'),
      onMcp: () => openPanel('mcp'),
      onBoard: loadBoard && (() => openPanel('board')),
      onPreview: (draft) => { // colours show at once, before they are saved
        draftTheme = draft?.theme ?? null;
        renderData();
      },
    }),
    welcome: () => ({
      edge,
      getSettings: () => settings,
      getSnapshot: () => snapshot,
      onDone: () => leaveWelcome(LINGER_MS),
      onClose: () => leaveWelcome(newcomer() ? LINGER_MS : 0),
      onSettings: () => openPanel('settings'),
    }),
    insights: () => ({
      edge,
      getSettings: () => (draftTheme ? { ...settings, theme: draftTheme } : settings),
      onClose: () => closePanel('insights'),
      onPlanPrice: (providerId) => openPanel('settings', { planPrice: providerId }),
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
  };
  /** Back to the rail, where the rings sweep in, and then to the dot. */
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
        const close = el('button', '', 'Close');
        close.type = 'button';
        close.addEventListener('click', () => closePanel(p.name));
        p.node.replaceChildren(el('div', 'panel-fallback', 'This part could not be loaded. Restart EdgeMeter, or install it again if that does not help.', close));
        api = { broken: true, open() {}, set() {}, close() {}, update() {}, isDirty: () => false, height: () => 150 };
      }
      // The natural height changes with tabs, disclosure rows and messages; the panel tells when.
      on(p.node, 'settings:resize', () => {
        report();
        if (mode !== p.name) return;
        const h = clamp(panelHeight(), 120, place.maxPanel);
        if (Math.abs(h - (place.panelBottom - place.panelTop)) > 0.5) retarget();
      });
      p.api = api;
      if (projects && (p === panels.project || p === panels.board)) api.update?.(projects);
    })();
    return p.loading;
  }

  async function openPanel(name, how = {}) {
    if (mode === name) {
      if (name === 'insights' || (name === 'prompt' && how.id)) fill(front(), how);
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
    const [state] = await Promise.all([name === 'settings' ? Promise.resolve(edge.getState()).catch(known) : null, ensure(p)]);
    if (dead || mine !== asked) return; // something else was asked for meanwhile
    if (AHEAD.has(name) && p.api) {
      // It is read and drawn first, unseen, so that nothing is built while the outline moves. Not for long:
      // when it takes more time the panel opens and says that it is reading.
      const drawn = fill(p, how);
      await Promise.race([drawn, new Promise((done) => { later(done, READ_FIRST_MS); })]);
      if (dead || mine !== asked) {
        if (!dead && coming !== name && mode !== name) p.api.close?.();
        return;
      }
    }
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
    const fromDot = mode === 'dot';
    if (mode === 'peek') endPeek(false);
    front()?.api.close?.();
    dropDraft();
    dirty = false;
    mode = name;
    if (name === 'request') { // the one that was asked for is chosen before anything is painted
      p.api.set(requests);
      if (how.id) p.api.show?.(how.id);
      p.api.open();
    }
    else if (!AHEAD.has(name)) fill(p, name === 'settings' ? { ...state, ...how } : how);
    if (fromDot && ['welcome', 'request'].includes(name) && !motion.matches) phase = 'swell';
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

  function dropDraft() {
    if (!draftTheme) return;
    draftTheme = null;
    renderData();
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
    dirty = false;
    dropDraft();
    const back = from ?? (name === 'request' ? null : { open: true, card: pinned ? card : null });
    goBack = null;
    if (p.node.contains(document.activeElement)) document.activeElement.blur();
    if (name !== 'request' && requests.length && !panels.request.api?.broken) { // it has waited long enough
      if (!keyboard) sendKeyboard(false);
      openPanel('request', { back }).then(() => closePanel(name)); // does nothing unless the request is gone by now
      return;
    }
    if (!back?.open) { collapse(); return; }
    mode = 'rail';
    origin = 'panel';
    phase = 'rest';
    openedAt = performance.now();
    visited = true;
    meters.forEach((m, i) => { m.wait = i * 0.03; });
    card = back.card !== null && index(back.card) >= 0 ? back.card : null;
    pinned = card !== null && back.pinned !== false;
    if (!keyboard) sendKeyboard(false);
    retarget();
    if (keyboard) gear.focus({ preventScroll: true, focusVisible: true });
    if (GUESTS.has(name) && from) awaitPointer(); else evaluate();
  }

  /* ---- permission requests ---- */

  const isAsking = (m) => requests.some((r) => r.tool === (m.item.kind ?? m.item.id));
  function colorOf(tool) {
    const c = settings.providers?.find((p) => p.kind === tool)?.color;
    return tint(c, theme());
  }

  /** The ring of a tool that waits, and the gear when something waits behind the panel in front or was put off. */
  function markWaiting() {
    const waiting = requests.length > 0 && front() !== null && mode !== 'request';
    const mark = waiting ? 'request' : newcomer() && mode !== 'welcome' ? 'welcome' : null;
    setAttr(gear, 'data-mark', mark);
    if (waiting) gear.style.setProperty('--color', colorOf(requests[0].tool));
    const count = requests.length;
    const more = { request: `, ${count === 1 ? 'a permission request is' : `${count} permission requests are`} waiting`, welcome: ', set up your tools' };
    setAttr(gear, 'aria-label', `Settings${more[mark] ?? ''}`);
    for (const m of meters) m.button.toggleAttribute('data-asking', isAsking(m) && !m.item.activity); // without code states there is no mark that says it
  }

  /** A light in the tool's colour behind the swelling dot. The panel itself speaks to VoiceOver. */
  function announce() {
    const [r] = requests;
    if (phase !== 'swell') return;
    halo.style.setProperty('--color', colorOf(r.tool));
    halo.style.top = px(place.dotY);
    animate(halo, [
      { opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'scale(1)', offset: 0.42, easing: 'ease-in-out' }, { opacity: 0, transform: 'scale(1.5)' },
    ], { duration: 820, easing: 'cubic-bezier(.2,.7,.3,1)' });
  }

  /** Opens the question from dot, pill or rail. Never over another panel, and not under a drag. */
  function callForAnswer() {
    if (!ready || !requests.length || front() || drag || tear.pulling() || calling !== null || (coming && coming !== 'request')) return;
    if (closed()) { openPanel('request'); return; }
    calling = later(() => { calling = null; if (!drag && !tear.pulling()) openPanel('request'); }, CALL_MS);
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
      // It says how it ended and then calls onEmpty().
      if (!requests.length) later(() => { if (!requests.length) closePanel('request'); }, UNANSWERED_MS);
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

  /* ---- right click ---- */

  on(document, 'contextmenu', (event) => {
    if (!edge.showMenu || !ready || !stage.contains(event.target)) return;
    if (event.target.closest('input, textarea, .panel')) return; // text fields keep their own menu
    event.preventDefault();
    const m = meters.find((x) => x.button.contains(event.target)) ?? (event.target.closest('.card') ? meters[index(card)] : null);
    const id = m && m.item.status !== 'add' ? m.id : null;
    auto = false;
    menuOpen = true; // until `menu:closed`, which always comes
    edge.showMenu({ providerId: id, pinned: pinned && card === id && id !== null });
  });

  /** Typing somewhere, or moving through the form with the keyboard. A clicked tab does not count. */
  function editing() {
    const a = document.activeElement;
    return a && front()?.node.contains(a) && (a.matches('input:not([type="checkbox"], [type="radio"], [type="range"]), select, textarea') || a.matches(':focus-visible'));
  }

  const held = () => Boolean(drag) || tear.pulling() || Boolean(guest) || pinned || keyboard || !visited || auto || touching
    || menuOpen || calling !== null || mode === 'request' || mode === 'prompt' || (mode === 'welcome' && newcomer())
    || Boolean(front() && (dirty || front().api.isDirty?.() || editing()));

  /* ---- pointer ---- */

  /** 'on' silhouette or right next to it, 'corner' = on the way between card and gear, 'out'. */
  function zone() {
    if (!pointer.inside || !shape) return 'out';
    const { u, v } = pointer;
    if (pop.distance(u, v) <= 8) return 'on';
    const { g, gear: gc } = shape;
    if (distanceTo(shape, u, v) <= 18) return 'on';
    if (closed() || u < -4) return 'out';
    const reach = g.w + g.ext + 14;
    if (u < g.w + 14 && v > g.top - 24 && v < gc.cy + gc.r + 14) return 'on';
    if (g.ext > 8 && u < reach && v >= g.cardTop - 14 && v < gc.cy + gc.r + 14) {
      // Triangle spanned by the card's far lower corner and the gear.
      const t = clamp((v - g.cardBottom) / Math.max(1, gc.cy + gc.r - g.cardBottom), 0, 1);
      if (u < lerp(reach, gc.cx + gc.r + 14, t)) return 'corner';
    }
    return 'out';
  }

  function ringUnderPointer() {
    const { g, gear: gc } = shape;
    const { u, v } = pointer;
    if (u > Math.min(g.w, RAIL.w) + 4 || Math.hypot(u - gc.cx, v - gc.cy) < gc.r + 5) return null;
    let best = null;
    let near = place.pitch / 2 + 1;
    place.rings.forEach((y, i) => {
      const dist = Math.abs(v - (y + place.mid));
      if (dist < near) { near = dist; best = meters[i]?.id ?? null; }
    });
    return best;
  }

  /** Decides what the pointer wants. Called on every move and when a timer runs out. */
  function evaluate() {
    if (!shape || dead) return;
    updateInteractive();
    if (drag) return;
    const where = zone();
    // An outline that shrinks past a resting pointer is not a visit.
    if (where === 'on' && (visited || pointer.t > lingerFrom + 500)) visited = true;

    if (closed()) {
      const over = pointer.inside && (distanceTo(shape, pointer.u, pointer.v) <= 7
        || (pointer.u <= 6 && pointer.u > -4 && Math.abs(pointer.v - s.dotY.x) <= 26));
      if (!over) swiped = false;
      const wants = over && !swiped && !gestures.busy(); // swiped shut: only a pointer that comes back opens it again
      if (!wants) dwellTimer = cancel(dwellTimer);
      else if (!dwellTimer) {
        dwellTimer = later(() => {
          dwellTimer = null;
          if (!closed() || !pointer.inside || gestures.busy()) return;
          auto = false;
          touching = false;
          open(pointer.v, peeking);
          evaluate();
        }, DWELL_MS);
      }
      // The bump follows a pointer that comes close; one that is far away costs nothing.
      if (mode === 'dot' && phase === 'rest' && Math.abs(lean() - s.lean.target) > 0.004) ticker.wake();
      else if (s.lean.target > 0) ticker.wake();
      return;
    }

    // Leaving
    const resting = mode === base() && card === null;
    if (!visited) {
      // Nobody has been here yet; the timer of linger() keeps running.
    } else if (where === 'on' || held() || resting || rests()) {
      leaveTimer = cancel(leaveTimer);
    } else {
      const at = performance.now() + (where === 'corner' ? SLOW_GRACE_MS : GRACE_MS) / timeScale;
      if (!leaveTimer || at < leaveAt) {
        leaveAt = at;
        cancel(leaveTimer);
        leaveTimer = later(() => {
          leaveTimer = null;
          if (zone() !== 'on' && !held() && !rests()) collapse();
        }, (at - performance.now()) * timeScale);
      }
    }

    // Choosing a ring
    if (mode !== 'rail') return;
    if (gestures.busy()) return;
    if (stepped) { // chosen by a swipe: that holds until the pointer goes somewhere
      if (Math.hypot(pointer.u - stepped.u, pointer.v - stepped.v) < 8) return;
      stepped = null;
    }
    const want = where === 'on' ? ringUnderPointer() : null;
    warm(want ?? (where === 'on' && distanceTo(shape, pointer.u, pointer.v) === 0 && pointer.u > shape.g.w ? card : null));
    if (want === null || want === card) {
      intentTimer = cancel(intentTimer);
      return;
    }
    if (pinned) return; // a pinned card stays; a click moves the pin
    const now = performance.now();
    let wait = 0;
    if (card === null) wait = Math.max(0, FIRST_CARD_MS - (now - openedAt) * timeScale);
    else if (now - pointer.t < 60 && pointer.du > 0.5 && Math.abs(pointer.dv) < pointer.du * 2.2) wait = AIM_MS;
    intentTimer = cancel(intentTimer);
    if (wait === 0) openCard(want);
    else {
      intentTimer = later(() => {
        intentTimer = null;
        pointer.du = pointer.dv = 0;
        evaluate();
      }, wait);
    }
  }

  function updateInteractive() {
    // While it rests the window keeps the wheel, or the next swipe would go to what is behind.
    const near = pointer.inside && Boolean(shape);
    const onPicture = near && !drag && pop.distance(pointer.u, pointer.v) <= 2;
    if (pointerType === 'mouse') pop.hover(onPicture);
    const want = Boolean(drag) || rests() || onPicture || (near && distanceTo(shape, pointer.u, pointer.v) <= 2);
    if (want === interactive) return;
    interactive = want;
    edge.setInteractive(want);
  }

  /** Event position as distance from the edge and height, in the stage's own pixels (it may be scaled or scrolled). */
  function locate(event) {
    const box = stage.getBoundingClientRect();
    const scaleX = box.width / size.W || 1;
    const scaleY = box.height / size.H || 1;
    return {
      u: (settings.edge === 'left' ? event.clientX - box.left : box.right - event.clientX) / scaleX,
      v: (event.clientY - box.top) / scaleY,
    };
  }

  function track(event) {
    const { u, v } = locate(event);
    if (pointer.inside && performance.now() - pointer.t > 80) {
      // It had come to rest: old speed says nothing about this move.
      pointer.du = u - pointer.u;
      pointer.dv = v - pointer.v;
    } else if (pointer.inside) {
      pointer.du = pointer.du * 0.6 + (u - pointer.u) * 0.4;
      pointer.dv = pointer.dv * 0.6 + (v - pointer.v) * 0.4;
    } else pointer.du = pointer.dv = 0;
    pointer.u = u;
    pointer.v = v;
    pointer.t = performance.now();
    pointer.inside = true;
  }

  function left() {
    if (!pointer.inside || drag) return;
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
    // A real pointer on the sidebar takes over from goto().
    if (auto && !closed() && zone() === 'on') { auto = false; tour += 1; }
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
    if (!still || drag?.moved || drag?.pulling) return;
    const { u, v } = locate(event);
    if (pop.distance(u, v) <= 4) { auto = false; return; } // the picture answers it
    const far = distanceTo(shape, u, v);
    if (closed()) {
      if (far > (mode === 'dot' ? 24 : 10) || u < -10) return;
      auto = false;
      touching = true;
      tour += 1;
      open(v, peeking);
      // The click that follows must not land on a ring that has just appeared there.
      ignoreClick();
    } else if (far > 14) {
      auto = false;
      if (front()) askToClose();
      else if (!pinned) collapse();
    } else {
      auto = false;
      touching = true;
    }
  });

  let ignoring = null;
  function ignoreClick(ms = 350) {
    swallowClick = true;
    clearTimeout(ignoring);
    ignoring = setTimeout(() => { swallowClick = false; }, ms);
  }

  /* ---- rings that leave and come back: tear.js has the physics, here is what belongs to the rail ---- */

  const tear = createTear({
    edge, side: 'right', calm: () => motion.matches,
    homeOf(id, wanted) {
      const i = index(id);
      if (!place || mode !== 'rail') return null;
      if (i >= 0) return [RAIL.w / 2, wanted ? place.rings[i] : meters[i].y.x];
      return wanted && place.slotY !== undefined ? [RAIL.w / 2, place.slotY] : null;
    },
    indexOf: (id, at) => landing(at),
    onEvent(name, info) {
      if (dead) return;
      if (name === 'draw') { if (ready && !drawing) frame(0); return; } // the handover to the window: not doubled or missing for a frame
      if (name === 'list') { if (ready) { renderData(); retarget(); } }
      else if (name === 'pull') { card = null; pinned = false; auto = false; tour += 1; retarget(); }
      else if (name === 'snap') s.w.v -= 260; // the neck has broken: the wall wobbles back
      else if (name === 'touch') s.w.v += 90;
      else if (name === 'swallow') {
        s.w.v += Math.min(260, 60 + info.speed * 0.2);
        const m = meters[index(info.id)];
        if (m) celebrate(m, 'more');
      } else if (name === 'settled') dropStrays();
      ticker.wake();
    },
  });

  /** The place in the row for a ring at this point. */
  function landing([, y]) {
    const i = meters.findIndex((m) => y < m.y.target);
    return i < 0 ? meters.length : i;
  }
  function dropStrays() {
    for (const m of strays) if (!tear.ring(m.id)) { m.button.remove(); m.mark.stop(); }
    strays = strays.filter((m) => tear.ring(m.id));
  }

  /** A floating ring comes near: the rail comes out, and the others make room where it would land. */
  function welcomeGuest() {
    const had = guest;
    const now = front() ? null : tear.guest();
    guest = now && { id: now.id, at: now.at, near: now.near, index: now.index ?? landing(now.at) };
    if (!guest && !had) return;
    if (guest && closed() && guest.near > NEAR_OPENS) { auto = false; open(guest.at[1]); return; }
    if (had?.index !== guest?.index || had?.id !== guest?.id) retarget();
    if (!guest) {
      if (!pointer.inside && !closed()) linger(1600);
      evaluate();
    }
  }

  /* ---- gestures: away from the edge opens, towards it closes, up and down steps ---- */

  function gesturePlace(event) {
    if (!shape || drag?.moved || tear.pulling()) return null;
    const { u, v } = locate(event);
    const finger = event.pointerType === 'touch';
    if (pop.distance(u, v) <= 4) return null;
    if (distanceTo(shape, u, v) > (finger ? (closed() ? 24 : 8) : 3) && (finger || !rests())) return null;
    if (front()) return 'panel';
    if (closed()) return 'dot';
    if (finger && u <= RAIL.w) return null; // there a finger moves the sidebar or pulls a ring
    return card !== null ? 'card' : 'rail';
  }
  function step(by) {
    if (mode !== 'rail' || !meters.length) return;
    const at = card === null ? (by > 0 ? -1 : meters.length) : index(card);
    const { id } = meters[clamp(at + by, 0, meters.length - 1)];
    stepped = pointer.inside ? { u: pointer.u, v: pointer.v } : null;
    intentTimer = cancel(intentTimer);
    if (id === card) { s.nudge.v = by * 220; ticker.wake(); return; } // the end of the row: it gives a little
    openCard(id);
    warm(id);
  }
  function nextPeriod() {
    const all = Object.keys(PERIODS);
    const period = all[(all.indexOf(settings.period) + 1) % all.length];
    const { said } = cardNodes.get(card) ?? {};
    if (said) {
      setText(said, PERIODS[period]);
      said.getAnimations().forEach((a) => a.cancel());
      animate(said, [
        { opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none', offset: 0.12 }, { opacity: 1, transform: 'none', offset: 0.85 }, { opacity: 0, transform: 'none' },
      ], { duration: 1700, easing: 'ease-out', calm: true });
    }
    setText(live, PERIODS[period]);
    Promise.resolve(edge.saveSettings?.({ ...settings, period })).catch((error) => console.error(error));
  }
  function byGesture({ source }) {
    auto = false;
    touching = source === 'touch'; // a finger cannot rest on it to keep it open
  }
  const gestures = createGestures({
    where: gesturePlace,
    edge: () => (settings?.edge === 'left' ? 'left' : 'right'),
    natural: () => naturalScroll,
    enabled: () => ready && !dead && settings?.gestures !== false,
    momentumKnown: /^Mac/.test(navigator.platform) && 'momentum' in WheelEvent.prototype,
    onProgress({ kind, to, by, progress, state }) {
      if (state === 'cancel') later(evaluate, 30); // hovering counts again
      if (motion.matches) return;
      const way = state === 'track' ? progress : 0;
      const [response, damping] = way ? [0.12, 1] : [0.3, 0.6];
      if (kind === 'swipe') s.tug.to(to === 'away' ? way : -way, response, damping);
      else if (kind === 'step') s.nudge.to((by ?? 0) * way * 9, response, damping);
      ticker.wake();
    },
    onSwipe(g) {
      const what = gestureAction(g);
      byGesture(g);
      tour += 1;
      if (what === 'open') {
        open(touching ? place.dotY : pointer.v, peeking);
        if (!touching) linger(700);
      } else if (what === 'close') { collapse(); swiped = pointer.inside; } else if (what === 'next-period') nextPeriod();
    },
    onStep(g) {
      byGesture(g);
      step(g.by);
    },
    onPinch(g) {
      byGesture(g);
      const what = gestureAction(g);
      if (what === 'insights') openPanel('insights', { providerId: card });
      else if (what === 'back') {
        const from = front();
        back();
        if (from && mode === 'rail') linger(1600); // the pointer is where the panel was
      }
    },
  });
  // Or the browser takes a finger that pulls at the dot for a pan of the page.
  on(stage, 'touchmove', (event) => { if (event.cancelable && (closed() || gestures.busy())) event.preventDefault(); }, { passive: false });
  on(document, 'wheel', (event) => { if (gestures.wheel(event)) event.preventDefault(); }, { passive: false });
  for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
    on(document, type, (event) => {
      if (event.pointerType === 'touch' && gestures.pointer(event) && type === 'pointerup') { tap = null; ignoreClick(); }
    }, { capture: true });
  }

  /* ---- a picture that is dragged out: the system has the pointer until it is dropped, and no release comes back ---- */

  on(stage, 'dragstart', (event) => {
    if (!event.target.closest?.('.media-thumb')) return;
    tap = null;
    pointer.inside = false; // whatever is below the window can take it, and the next real move puts this right
    warm(null);
    evaluate();
  });

  /* ---- drag along the edge ---- */

  on(document, 'pointerdown', (event) => { // a click beside it is meant for something else
    if (!rests()) return;
    const { u, v } = locate(event);
    if (distanceTo(shape, u, v) <= 2) return;
    stepped = null;
    evaluate();
  });
  on(stage, 'pointerdown', (event) => {
    if (event.button !== 0 || mode !== 'rail' || !shape) return;
    const { u, v } = locate(event);
    if (event.pointerType === 'mouse') track(event);
    if (u > RAIL.w || gear.contains(event.target) || v > shape.g.bottom) return;
    // On a ring it is not decided yet: away from the edge pulls it off, along the edge moves the whole sidebar.
    const m = meters.find((x) => x.button.contains(event.target));
    const ring = Boolean(m) && m.item.status !== 'add' && tear.enabled && tear.press(m.id, [u, v]);
    drag = { id: event.pointerId, y: event.screenY, moved: false, ring, pulling: false };
    updateInteractive();
  });
  const endDrag = (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    if (event.type === 'lostpointercapture' && event.target !== stage) return; // handed from the ring to the stage
    const { moved, ring, pulling } = drag;
    drag = null;
    if (ring) {
      const { u, v } = locate(event);
      if (event.type === 'pointerup' || event.type === 'pointermove') tear.end([u, v], event); else tear.cancel();
      if (pulling) {
        stage.classList.remove('pulling');
        ignoreClick(50); // the release also makes a click on whatever is under it
        report();
        ticker.wake();
        if (!touching) linger(900);
      }
    }
    if (moved) {
      // The release also produces a click on whatever is under it.
      ignoreClick(0);
      stage.classList.remove('dragging');
      edge.drag('end', event.screenY);
      report();
      ticker.wake();
    }
    evaluate();
    callForAnswer();
  };
  on(document, 'pointermove', (event) => {
    if (!drag || event.pointerId !== drag.id) return;
    // The release never arrived (Mission Control, a dialog on top). Without this the window would keep taking clicks.
    if (event.pointerType === 'mouse' && event.buttons === 0) { endDrag(event); return; }
    if (drag.ring) {
      const { u, v } = locate(event);
      const does = tear.move([u, v], event);
      if (does === 'wait') return;
      if (does === 'pull') {
        if (!drag.pulling) {
          drag.pulling = true;
          gestures.cancel();
          stage.setPointerCapture?.(event.pointerId);
          stage.classList.add('pulling');
          report();
        }
        ticker.wake();
        return;
      }
      drag.ring = false;
    }
    if (!drag.moved) {
      if (Math.abs(event.screenY - drag.y) < DRAG_THRESHOLD) return;
      drag.moved = true;
      gestures.cancel();
      auto = false;
      stage.setPointerCapture?.(event.pointerId);
      stage.classList.add('dragging');
      edge.drag('start', drag.y);
      report();
    }
    edge.drag('move', event.screenY);
    ticker.wake();
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) on(document, type, endDrag);
  on(document, 'click', (event) => {
    if (!swallowClick || !event.isTrusted || !stage.contains(event.target)) return;
    swallowClick = false;
    event.stopPropagation();
    event.preventDefault();
  }, { capture: true });
  on(bodyPath, 'click', () => { if (closed() && !(pop.distance(pointer.u, pointer.v) <= 0)) { auto = false; open(pointer.inside ? pointer.v : place.dotY, peeking); } });
  on(gear, 'click', () => {
    auto = false;
    if (front() && mode !== 'request') askToClose();
    else openPanel(newcomer() && mode === 'rail' ? 'welcome' : 'settings');
  });

  /* ---- keyboard ---- */

  on(document, 'keydown', (event) => {
    // Inside a bigger page, keys belong to the sidebar only while it has the focus.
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
    const next = { ArrowDown: at + 1, ArrowUp: at < 0 ? stops.length - 1 : at - 1, Home: 0, End: stops.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      stops[(next + stops.length) % stops.length].focus({ focusVisible: true });
      return;
    }
    // Towards the card and back.
    const outward = settings.edge === 'left' ? 'ArrowRight' : 'ArrowLeft';
    const inward = settings.edge === 'left' ? 'ArrowLeft' : 'ArrowRight';
    const pin = card !== null ? cardNodes.get(card)?.pin : null;
    if (event.key === outward && pin && at >= 0 && at < meters.length) {
      event.preventDefault();
      pin.focus({ focusVisible: true });
    } else if (event.key === inward && card !== null && cards.contains(document.activeElement)) {
      event.preventDefault();
      meters[index(card)].button.focus({ focusVisible: true });
    }
  });

  /** Esc: settings -> rail, card -> rail, rail -> dot. */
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

    /** The rail, from wherever we are. */
    const toRail = async (id = null) => {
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
      }
      else if (closed()) {
        const fromPill = mode === 'peek';
        open(place.dotY, fromPill ? id : null);
        if (id !== null && !fromPill) await pause(FIRST_CARD_MS + 60);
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
        await pause(480);
        if (!mineStill()) return;
      }
      peekQueue = [];
      const weight = { over: 4, warn: 3, error: 2 };
      const best = items.reduce((a, b) => ((weight[b.status] ?? 0) * 1e4 + (b.pct ?? 0) > (weight[a.status] ?? 0) * 1e4 + (a.pct ?? 0) ? b : a));
      showPeek(best.id, true);
    } else if (name === 'rail') {
      if (!(await toRail())) return;
      hovered = null;
      card = null;
      pinned = false;
      retarget();
    } else if (name === 'card' || name === 'pinned') {
      const id = meters[clamp(Math.trunc(Number(arg)) || 0, 0, meters.length - 1)].id;
      if (!(await toRail(id))) return;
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
    } else if (name === 'insights' || name === 'mcp' || name === 'board' || name === 'project') {
      if (closed()) {
        await toRail();
        await pause(460);
        if (!mineStill()) return;
      }
      await openPanel(name, arg ? { [name === 'project' ? 'id' : 'view']: arg } : {});
    } else if (name === 'settings' || name === 'costs') {
      const fresh = mode !== 'settings';
      if (closed()) {
        await toRail();
        await pause(460);
        if (!mineStill()) return;
      }
      await openPanel('settings');
      if (!mineStill()) return;
      if (fresh && name === 'costs') await pause(420);
      if (!mineStill() || mode !== 'settings') return;
      const tab = settingsNode.querySelectorAll('[role="tab"]')[name === 'costs' ? 1 : 0];
      if (tab?.getAttribute('aria-selected') === 'false') tab.click();
      report();
    } else throw new RangeError(`Unknown state: ${state}`);
  }

  /* ---- public ---- */

  return {
    async start(state) {
      naturalScroll = state.naturalScroll !== false;
      anchorY = state.anchorY ?? anchorY;
      settings ??= state.settings;
      snapshot ??= state.snapshot ?? null;
      if (!requests.length && Array.isArray(state.requests)) requests = state.requests;
      stage.dataset.edge = settings.edge === 'left' ? 'left' : 'right';
      tear.setSide(stage.dataset.edge);
      renderData();
      mode = base();
      ready = true;
      startedAt = performance.now();
      retarget('instant');
      if (newcomer() && mode === 'dot' && !motion.matches) { // the very first time, the dot grows out of the edge
        s.w.x = 0.5;
        s.hello.x = 0;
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
      const ids = railItems().join();
      snapshot = next;
      if (next) panels.settings.api?.update?.(next);
      if (!ready) return;
      renderData();
      if (ids !== railItems().join()) retarget(closed() ? 'instant' : 'move');
      else if (card !== null && cardNodes.get(card).height !== s.cardH.target) retarget(); // a session more or less
      lookForNews(before, next);
      if (next) settingsTouched = false;
      ticker.wake();
    },

    setSettings(next, anchor, _notch, natural, more) {
      if (dead) return;
      if (more) panels.mcp.api?.update?.(more);
      if (natural !== undefined) naturalScroll = natural !== false;
      const old = settings;
      settings = next ?? settings;
      if (JSON.stringify(old?.theme) !== JSON.stringify(settings?.theme)) draftTheme = null;
      const gist = (x) => x && JSON.stringify([x.mode, x.period, x.currency, x.warnAt, x.fxOverride, x.rates, x.providers]);
      if (old && gist(old) !== gist(settings)) settingsTouched = true;
      const moved = Number.isFinite(anchor) && anchor !== anchorY;
      if (moved && ready) {
        // The window moved the other way by the same amount, so the shape has to jump along to stay put on screen.
        const previous = place;
        anchorY = anchor;
        measure();
        const delta = mode === 'rail' ? place.top - previous.top : place.dotY - previous.dotY;
        for (const x of [s.top, s.bottom, s.cardTop, s.dotY]) { x.x += delta; x.target += delta; }
        if (mode === 'rail') for (const m of meters) m.y.x += delta;
      } else if (Number.isFinite(anchor)) anchorY = anchor;
      if (!ready) return;
      stage.dataset.edge = settings.edge === 'left' ? 'left' : 'right';
      tear.setSide(stage.dataset.edge);
      if (old && old.edge !== settings.edge) { // the window went to the other side and left the pointer behind
        pointer.inside = false;
        if (front()) visited = false;
      }
      renderData();
      if (closed() && base() === 'rail') open();
      retarget(old?.edge !== settings.edge ? 'instant' : 'move');
      evaluate();
    },

    command(name) {
      if (!ready || dead) return;
      auto = false;
      tour += 1;
      if (name === 'settings') { if (zone() !== 'on') visited = false; openPanel('settings'); return; }
      if (name === 'welcome') {
        const alone = HELLO_MS - (performance.now() - startedAt); // let the dot be seen first
        if (mode === 'dot' && newcomer() && alone > 0 && !motion.matches) later(() => { if (newcomer() && !front()) openPanel('welcome'); }, alone);
        else openPanel('welcome');
        return;
      }
      const [verb, arg] = [name.split(':', 1)[0], name.includes(':') ? name.slice(name.indexOf(':') + 1) : ''];
      if (GUESTS.has(verb)) {
        if (!arg && mode === verb && ['prompt', 'board'].includes(verb)) { closePanel(verb, verb === 'board'); return; } // the shortcut again
        if (front() && (dirty || front().api.isDirty?.())) { notice('Save or discard your changes first.'); return; }
        if (verb !== 'prompt' && zone() !== 'on') visited = false;
        openPanel(verb, arg ? { id: arg } : {});
        return;
      }
      if (name === 'collapse') { collapse(); return; }
      if (name === 'menu:closed') { menuOpen = false; evaluate(); return; }
      if (verb === 'notice') { notice(arg); return; }
      if (verb === 'insights') { if (zone() !== 'on') visited = false; openPanel('insights', { providerId: arg === 'all' ? null : arg }); return; }
      if (verb === 'pin') {
        if (index(arg) < 0 || front()) return;
        if (pinned && card === arg) { setPinned(false); return; }
        if (closed()) open(place.dotY, arg);
        openCard(arg);
        setPinned(true);
        return;
      }
      if (verb === 'request') {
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
      else if (name === 'open' && !isOpen) introduce();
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
      resize.disconnect();
      for (const id of timers) clearTimeout(id);
      clearTimeout(ignoring);
      for (const a of stage.getAnimations({ subtree: true })) a.cancel();
      tear.destroy();
      gestures.destroy();
      for (const m of [...meters, ...strays]) m.mark.stop();
      for (const p of allPanels) { p.api?.close?.(); p.api?.destroy?.(); }
      if (interactive) edge.setInteractive(false);
      sendKeyboard(false);
      watchers.clear();
      stage.replaceChildren();
      stage.classList.remove('edge-stage', 'dragging', 'pulling');
      for (const name of ['data-mode', 'data-keys', 'data-bare', 'style']) stage.removeAttribute(name);
    },

    /** For tests: a look inside without touching anything. */
    inspect: () => ({
      pop: pop.inspect(), gauge: makes()?.gauge.phase ?? meters.find((m) => m.gauge)?.gauge.phase ?? null, pulsing: pulse.running(),
      mode, phase, card, pinned, keyboard, interactive, peeking, state: stateName(), running: ticker.running, place, shape,
      springs: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.x])),
    }),
  };
}
