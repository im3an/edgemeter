// What the project card, the board and the settings have in common: reading what main says about projects, the mark of a project,
// what its sessions are doing in words, and the page that offers to switch projects on.
import { PROVIDER_PRESETS } from '../../shared/defaults.js';
import { shade, themeVars, themed } from '../../shared/themes.js';
import { activityAge, activityText } from '../parts/activity-mark.js';
import { providerIcon } from '../parts/icons.js';
import { createOrb } from '../parts/orb.js';
import { PROJECTS_KEPT, cleanError, h, legible, visible } from './settings.js';

export const TOOLS = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };

/* ------------------------------------------------------------------ reading */

const text = (v) => (typeof v === 'string' ? v : '');
const list = (v) => (Array.isArray(v) ? v : []);
const number = (v) => (Number.isFinite(v) ? v : null);
const amount = (v) => ({ spent: number(v?.spent), tokens: number(v?.tokens) ?? 0 });
const STATES = ['waiting', 'error', 'working', 'done'];

export function summaryOf(raw) {
  if (!text(raw?.id) || !text(raw.name)) return null;
  const budget = number(raw.budget);
  return {
    id: raw.id, name: raw.name, hint: text(raw.hint), color: /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : '#c4c4cc', icon: text(raw.icon) || null,
    own: raw.own && typeof raw.own === 'object' ? raw.own : null, lastUsed: number(raw.lastUsed) ?? 0,
    sessions: list(raw.sessions).filter((s) => STATES.includes(s?.state))
      .map((s) => ({ id: text(s.id), providerId: text(s.providerId), state: s.state, since: number(s.since) ?? Date.now(), detail: s.detail ?? null }))
      .sort((a, b) => STATES.indexOf(a.state) - STATES.indexOf(b.state) || a.since - b.since),
    requestId: text(raw.requestId) || null, today: amount(raw.today), month: amount(raw.month), flat: raw.flat === true,
    budget: budget > 0 ? budget : null, pct: number(raw.pct), status: ['ok', 'warn', 'over'].includes(raw.status) ? raw.status : 'ok',
    activity: STATES.includes(raw.activity) ? raw.activity : null,
  };
}

/** What getProjects() and onProjects say: { enabled, since, reading, projects }; reading: the logs are still being counted. Without an id or a name it is no project, and none comes twice. */
export function listOf(raw) {
  const seen = new Set();
  return { enabled: raw?.enabled === true, since: number(raw?.since), reading: raw?.reading === true, projects: list(raw?.projects).map(summaryOf).filter((p) => p && !seen.has(p.id) && seen.add(p.id)) };
}

/** What getProject() says, or null. */
export function detailOf(raw) {
  const base = summaryOf(raw);
  return base && {
    ...base,
    resume: list(raw.resume).filter((s) => text(s?.id) && Object.hasOwn(TOOLS, s.tool))
      .map((s) => ({ id: s.id, tool: s.tool, title: text(s.title).trim(), at: number(s.at) ?? 0, running: s.running === true, resumable: s.resumable === true, why: text(s.why) }))
      .sort((a, b) => b.at - a.at),
    days: list(raw.days).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d?.date) && number(d.spent) !== null).map((d) => ({ date: d.date, spent: Math.max(0, d.spent) })),
  };
}

const label = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
/** The cost of each of the last 30 days, today last. It begins with the first day that was counted; a day without use after that is zero. */
export function lastDays(days, since, now = Date.now()) {
  const spent = new Map(days.map((d) => [d.date, d.spent]));
  const first = since ? label(new Date(since)) : days.map((d) => d.date).sort()[0];
  if (!first) return [];
  const out = [];
  for (let i = 29; i >= 0; i -= 1) {
    const date = new Date(now);
    date.setHours(12, 0, 0, 0);
    date.setDate(date.getDate() - i);
    if (label(date) >= first) out.push(spent.get(label(date)) ?? 0);
  }
  return out;
}

/* ------------------------------------------------------------------ words */

/** "2 h ago"; from a week on the date. */
export function whenText(ms, now = Date.now(), locale = navigator.language) {
  if (!ms) return '';
  const minutes = Math.floor(Math.max(0, now - ms) / 60e3);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.floor(minutes / 60)} h ago`;
  const days = Math.round((new Date(now).setHours(12, 0, 0, 0) - new Date(ms).setHours(12, 0, 0, 0)) / 86400e3);
  return days <= 1 ? 'yesterday' : days < 7 ? `${days} days ago` : dayText(ms, now, locale);
}
/** Since when the amounts count, or that they are not complete yet. */
export const sinceText = (known) => (known.reading ? 'Still counting…' : known.since ? `Counted since ${dayText(known.since)}.` : '');
/** The words are English, so is the month; only the order of day and month follows the region. */
export function dayText(ms, now = Date.now(), locale = navigator.language) {
  const date = new Date(ms);
  const year = date.getFullYear() === new Date(now).getFullYear() ? {} : { year: 'numeric' };
  return new Intl.DateTimeFormat(/^en\b/.test(locale) ? locale : 'en-GB', { day: 'numeric', month: 'short', ...year }).format(date);
}

/** The most urgent session: { state, text: 'Needs your permission', age: '4 min', tool: name, kind, id, more } or null. */
export function doing(project, settings, now = Date.now()) {
  const s = project.sessions[0];
  if (!s) return null;
  const provider = settings?.providers?.find((p) => p.id === s.providerId);
  const kind = provider?.kind ?? (Object.hasOwn(TOOLS, s.providerId) ? s.providerId : null);
  return { state: s.state, text: activityText(s), age: activityAge(s.since, now), tool: provider?.name || TOOLS[kind] || 'A tool', kind, id: s.providerId, more: project.sessions.length - 1 };
}

/* ------------------------------------------------------------------ pictures */

// 20 x 20, lines. The names are what main keeps; null is the orb.
const ICONS = {
  code: 'M7 6l-4 4 4 4M13 6l4 4-4 4',
  terminal: 'M4 6l4 4-4 4M10.5 14.2H16',
  globe: 'M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM3.2 10h13.6M10 3c3.6 4.2 3.6 9.8 0 14M10 3c-3.6 4.2-3.6 9.8 0 14',
  phone: 'M7.4 2.8h5.2c.9 0 1.6.7 1.6 1.6v11.2c0 .9-.7 1.6-1.6 1.6H7.4c-.9 0-1.6-.7-1.6-1.6V4.4c0-.9.7-1.6 1.6-1.6zM9.2 14.6h1.6',
  box: 'M10 2.9l6.2 3.5v7.2L10 17.1l-6.2-3.5V6.4zM3.9 6.5L10 10l6.1-3.5M10 10v7',
  book: 'M10 5.4C8.4 4.2 6 3.9 3 4.1v11c3-.2 5.4.1 7 1.3 1.6-1.2 4-1.5 7-1.3v-11c-3-.2-5.4.1-7 1.3zM10 5.4v11',
  image: 'M4.6 3.8h10.8c.9 0 1.6.7 1.6 1.6v9.2c0 .9-.7 1.6-1.6 1.6H4.6c-.9 0-1.6-.7-1.6-1.6V5.4c0-.9.7-1.6 1.6-1.6zM3.2 13.8L7.4 10l3.4 3.2 2.4-2.1 3.6 3.1M13 7.4h.01',
  chart: 'M4 16.2V11M8 16.2V4.4M12 16.2V8.6M16 16.2V6.2',
  bolt: 'M11.4 2.8L4.6 11.4h4.8l-.8 5.8 6.8-8.6h-4.8z',
  heart: 'M10 16.4C5.6 13.4 3 10.9 3 7.9a3.6 3.6 0 0 1 7-1.2 3.6 3.6 0 0 1 7 1.2c0 3-2.6 5.5-7 8.5z',
  star: 'M10 2.9l2.1 4.5 4.9.6-3.6 3.4.9 4.9L10 13.9l-4.3 2.4.9-4.9L3 8l4.9-.6z',
  tools: 'M12.6 3.2a4.1 4.1 0 0 0-4.3 5.5L3.5 13.5a2.1 2.1 0 0 0 3 3l4.8-4.8a4.1 4.1 0 0 0 5.5-4.3l-2.4 2.2-2.5-.6-.6-2.5z',
  flag: 'M5 17.2V3.6M5 4.2c4-1.8 6 1.6 10.6-.2v7.4C11 13.2 9 9.8 5 11.6',
};
export const PROJECT_ICONS = Object.keys(ICONS);
const SVG = 'http://www.w3.org/2000/svg';

export function drawn(d, size, width = 1.6) {
  const el = document.createElementNS(SVG, 'svg');
  const path = document.createElementNS(SVG, 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 20 20', width: size, height: size, 'aria-hidden': 'true', fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) el.setAttribute(k, v);
  path.setAttribute('d', d);
  el.append(path);
  return el;
}

/** A small quiet line without axes, the last value as a dot; null when there are fewer than three days or nothing was spent. */
export function sparkline(values, { width = 132, height = 30 } = {}) {
  const most = Math.max(...values, 0);
  if (values.length < 3 || !(most > 0)) return null;
  const pad = 3;
  const at = (v, i) => [pad + (i / (values.length - 1)) * (width - 2 * pad), height - pad - (v / most) * (height - 2 * pad)];
  const points = values.map(at);
  const el = document.createElementNS(SVG, 'svg');
  for (const [k, v] of Object.entries({ viewBox: `0 0 ${width} ${height}`, width, height, preserveAspectRatio: 'xMaxYMid meet', class: 'pj-spark', 'aria-hidden': 'true' })) el.setAttribute(k, v);
  const line = document.createElementNS(SVG, 'path');
  line.setAttribute('d', `M${points.map((p) => p.map((n) => n.toFixed(1)).join(' ')).join('L')}`);
  const dot = document.createElementNS(SVG, 'circle');
  for (const [k, v] of Object.entries({ cx: points.at(-1)[0], cy: points.at(-1)[1], r: 2.2 })) dot.setAttribute(k, v);
  el.append(line, dot);
  return el;
}

export const colourOf = (project, theme) => visible(themed(project.color, theme));

/** What an orb shows for a project: what its most urgent session is doing. */
export const orbState = (project) => project.sessions?.[0]?.state ?? 'idle';

/**
 * The mark of a project: its orb, or the coloured tile with the icon the user has chosen. Brings its own style, so it can stand anywhere.
 * state: see ORB_STATES; place: where it stands, if one project has several marks of the same size.
 */
export function projectMark(project, { size = 30, theme, state = 'idle', place = '' } = {}) {
  const colour = colourOf(project, theme);
  if (!Object.hasOwn(ICONS, project.icon ?? '')) {
    const orb = h('span', { class: 'project-mark orb-mark', 'aria-hidden': 'true' }, createOrb({ size, color: colour, key: `${place}|${size}|${project.id}`, seed: `${project.name}/${project.hint ?? ''}`, state }));
    Object.assign(orb.style, { flex: 'none', display: 'grid', placeItems: 'center', width: `${size}px`, height: `${size}px` });
    return orb;
  }
  const el = h('span', { class: 'project-mark', 'aria-hidden': 'true' },
    drawn(ICONS[project.icon], Math.round(size * 0.6), size < 24 ? 1.9 : 1.6));
  Object.assign(el.style, {
    flex: 'none', display: 'grid', placeItems: 'center', width: `${size}px`, height: `${size}px`, borderRadius: `${Math.round(size * 0.3)}px`, color: colour, background: shade(colour, 0.2),
  });
  return el;
}

/** The icon of a tool in the colour the user gave it. */
export function toolIcon(kind, { getColor, settings, id = kind }) {
  const own = settings?.providers?.find((p) => p.id === id) ?? settings?.providers?.find((p) => p.kind === kind);
  const colour = getColor?.(own?.id ?? kind) ?? themed(own?.color ?? PROVIDER_PRESETS[kind]?.color ?? '#c4c4cc', settings?.theme);
  return h('span', { class: 'st-icon', vars: { '--color': colour } }, providerIcon(PROVIDER_PRESETS[kind]?.icon ?? 'generic'));
}

/* ------------------------------------------------------------------ behaviour */

/**
 * Whether the pointer rests on something that must stay where it is, or a press has begun: createHold(root, selector, release) -> { held(), reset() }.
 * release(): called when that is over, so that what was held back can be done.
 */
export function createHold(root, selector, release) {
  let over = false;
  const pressed = new Set();
  const held = () => over || pressed.size > 0;
  const change = (fn) => { const before = held(); fn(); if (before && !held()) release(); };
  root.addEventListener('pointerover', (e) => { if (e.pointerType !== 'touch') change(() => { over = Boolean(e.target.closest(selector)); }); });
  root.addEventListener('pointerleave', () => change(() => { over = false; }));
  root.addEventListener('pointerdown', (e) => { if (e.target.closest(selector)) pressed.add(e.pointerId); });
  // The click comes after the finger has gone.
  const up = (e) => { if (pressed.has(e.pointerId)) setTimeout(() => change(() => pressed.delete(e.pointerId)), 60); };
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  return { held, reset() { over = false; pressed.clear(); } };
}

/** "Projects are switched off": what it would do, the button, and what is kept. done(): it is on. */
export function offer({ edge, done, resized }) {
  const said = h('p', { class: 'st-hint error', role: 'status', hidden: true });
  const words = h('span', { text: 'Switch on projects' });
  let busy = false;
  async function on() {
    if (busy) return;
    busy = true;
    words.textContent = 'Switching on…';
    said.hidden = true;
    let problem = '';
    try {
      const { settings } = await edge.getState();
      const res = await edge.saveSettings({ ...settings, projects: true });
      if (res?.settings && res.settings.projects !== true) problem = 'It could not be switched on.';
    } catch (e) { problem = cleanError(e) || 'It could not be switched on.'; }
    busy = false;
    words.textContent = 'Switch on projects';
    if (!problem) { done(); return; }
    said.textContent = legible(problem);
    said.hidden = false;
    resized();
  }
  return h('div', { class: 'pj-page' }, h('p', { class: 'pj-lead', text: 'See what each project is doing and what it costs, and continue where you left off.' }),
    h('button', { type: 'button', class: 'st-pill', 'data-key': 'on', onclick: on }, words), said, h('p', { class: 'st-hint', text: PROJECTS_KEPT }));
}

/** A page that says that something is being read, with an orb in the accent colour. */
export const loadingPage = (words, theme) => h('div', { class: 'pj-page pj-loading', role: 'status' },
  createOrb({ size: 72, color: themeVars(theme)['--accent'], key: 'loading', state: 'loading' }), h('p', { class: 'pj-lead', text: words }));

/** A page with one message and at most one button. */
export const message = (words, action) => h('div', { class: 'pj-page' }, h('p', { class: 'pj-lead', text: words }),
  action && h('button', { type: 'button', class: 'st-pill dark', 'data-key': 'action', text: action[0], onclick: action[1] }));
