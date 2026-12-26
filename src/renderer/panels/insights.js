// The insights panel: recap, heatmaps, models, and what a flat plan is worth at API prices.
// It only shows what getInsights() says. The sidebar draws the black silhouette behind it.
import { themeVars, themed } from '../../shared/themes.js';
import { providerIcon } from '../parts/icons.js';
import { EASE, cleanError, h, nextId, radios, reducedMotion, setText, svg } from './settings.js';

/* ------------------------------------------------------------------ pure logic */

const MAX_HEIGHT = 560;
const W = 300;                                   // the content's width
const CLI = ['claude-code', 'codex', 'gemini-cli'];
const RANGES = { recap: ['day', 'week', 'month'], heatmap: ['month', 'year'], models: ['week', 'month', 'year'] };
const FIRST_RANGE = { recap: 'week', heatmap: 'year', models: 'month' };
const RANGE_NAMES = { day: 'Day', week: 'Week', month: 'Month', year: 'Year' };
export const NEUTRAL = '#f2f2f5';

const known = (v) => v !== null && v !== undefined && Number.isFinite(v);
const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);

/** "44.6M", "812", "1.2T" in the locale's own digits. */
export function tokensText(value, locale) {
  if (!known(value)) return '–';
  const step = [[999.5e9, 1e12, 'T'], [999.5e6, 1e9, 'B'], [999.5e3, 1e6, 'M'], [1000, 1e3, 'K']].find(([from]) => value >= from);
  const n = value / (step?.[1] ?? 1);
  return new Intl.NumberFormat(locale, { maximumFractionDigits: step && n < 99.95 ? 1 : 0 }).format(n) + (step?.[2] ?? '');
}

/** The same for a screen reader: "44.6 million". */
export function spokenTokens(value, locale) {
  const short = tokensText(value, locale);
  return short.replace(/[KMBT]$/, (u) => ({ K: ' thousand', M: ' million', B: ' billion', T: ' trillion' }[u]));
}

/** "€0.58", "€612", "€12,480", "€1.2M". No cents from 100 on, and none in currencies without them. */
export function moneyText(value, currency, locale) {
  if (!known(value)) return '–';
  const opts = { style: 'currency', currency, currencyDisplay: 'narrowSymbol' };
  let digits;
  try { digits = new Intl.NumberFormat(locale, opts).resolvedOptions().maximumFractionDigits; } catch { return `${tokensText(value, locale)} ${currency}`; }
  const abs = Math.abs(value);
  const least = 10 ** -digits;
  if (abs > 0 && abs < least) return `<${new Intl.NumberFormat(locale, opts).format(least)}`;
  if (abs < 999500) {
    const plain = abs === 0 || abs >= 99.995 ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {};
    return new Intl.NumberFormat(locale, { ...opts, ...plain }).format(value);
  }
  const [div, unit] = abs >= 999.5e9 ? [1e12, 'T'] : abs >= 999.5e6 ? [1e9, 'B'] : [1e6, 'M'];
  const parts = new Intl.NumberFormat(locale, { ...opts, minimumFractionDigits: 0, maximumFractionDigits: abs / div < 99.95 ? 1 : 0 }).formatToParts(value / div);
  const last = parts.findLastIndex((x) => x.type === 'integer' || x.type === 'fraction');
  return parts.map((x, i) => (i === last ? x.value + unit : x.value)).join('');
}

/** What the user pays, as typed in: "€100", "€17.99". */
export function priceText(value, currency, locale) {
  if (!known(value) || !Number.isInteger(value) || value >= 999500) return moneyText(value, currency, locale);
  return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(value);
}

/** "6.1×", "1,240×", "0.35×". */
export function factorText(f, locale) {
  if (!known(f)) return '–';
  if (f > 0 && f < 0.01) return `<${new Intl.NumberFormat(locale).format(0.01)}×`;
  const digits = f >= 99.95 || f === 0 ? 0 : f >= 0.95 ? 1 : 2;
  return `${f >= 1e6 ? tokensText(f, locale) : new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(f)}×`;
}

export function shareText(share, locale) {
  if (!known(share)) return '–';
  const f = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  if (share > 0 && share < 0.01) return `<${f.format(0.01)}`;
  return f.format(share < 1 ? Math.min(share, 0.99) : 1);
}

/** Tokens now against the span before, in words, or '' when there is nothing honest to say. */
export function changeText(now, before, range, locale) {
  if (!known(before) || !known(now)) return '';
  const span = { week: 'the 7 days before', month: 'the 30 days before', year: 'the year before' }[range];
  if (range === 'day') return before > 0 ? `${tokensText(before, locale)} all day yesterday` : 'Nothing used yesterday';  // today is not over
  if (before === 0) return now > 0 ? `Nothing used in ${span}` : '';
  const ratio = now / before;
  if (ratio >= 3) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: ratio < 10 ? 1 : 0 }).format(ratio)}× ${span}`;
  const by = Math.round(Math.abs(ratio - 1) * 100);
  if (by < 1) return `About the same as ${span}`;
  return `${new Intl.NumberFormat(locale, { style: 'percent' }).format(by / 100)} ${ratio > 1 ? 'more' : 'less'} than ${span}`;
}

/**
 * value -> 0 (nothing) or 1..5. Steps are quintiles of the values above zero, so one wild day does not turn the rest black;
 * a value is never shown weaker than its share of the largest, so equal days stay equally bright.
 */
export function scale(values) {
  const used = values.filter((v) => v > 0).sort((a, b) => a - b);
  const max = used.at(-1) ?? 0;
  const few = used.length < 5;
  const cuts = few ? [] : [0.2, 0.4, 0.6, 0.8].map((q) => used[Math.min(used.length - 1, Math.floor(q * used.length))]);
  return (v) => {
    if (!(v > 0)) return 0;
    const byShare = Math.ceil((v / max) * 5 - 1e-9);
    const other = few ? Math.ceil(Math.sqrt(v / max) * 5 - 1e-9) : 1 + cuts.filter((c) => v >= c).length;
    return Math.max(1, Math.min(5, Math.max(byShare, other)));
  };
}

const linear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);
function toLab(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => linear(parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
function toRgb([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}
/** Five steps of one hue on black, dark = little. Lightness is set, not scaled, so that every colour a user picks gives visible steps. */
export function ramp(color) {
  const [L, a, b] = toLab(/^#[0-9a-f]{6}$/i.test(color ?? '') ? color : NEUTRAL);
  const top = Math.max(0.82, L);
  return [0, 1, 2, 3, 4].map((i) => {
    const l = 0.4 + ((top - 0.4) * i) / 4;
    // Darker steps lose a little colour, lighter ones more: otherwise they glow.
    for (let c = l < L ? 0.4 + 0.6 * (l / L) : 1 - 2.2 * (l - L); ; c -= 0.04) {
      const rgb = toRgb([l, a * c, b * c]);
      if (c <= 0 || rgb.every((v) => v > -0.002 && v < 1.002)) return `#${rgb.map((v) => Math.round(gamma(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, '0')).join('')}`;
    }
  });
}

const pad = (n) => String(n).padStart(2, '0');
const labelOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
/** Noon of the day, so that no clock change moves it to another one. */
export const dateOf = (label) => { const [y, m, d] = label.split('-').map(Number); return new Date(y, m - 1, d, 12); };
const weekdayOf = (label) => (dateOf(label).getDay() + 6) % 7;      // Monday = 0

/** The days up to today; the source may send a whole calendar month or year. */
export const pastDays = (days, now) => { const today = labelOf(new Date(now)); return (days ?? []).filter((d) => d.date <= today); };

/** Weeks as columns, Monday on top. */
export function yearCells(days) {
  if (!days.length) return [];
  const first = weekdayOf(days[0].date);
  return days.map((_, i) => ({ col: Math.floor((i + first) / 7), row: (i + first) % 7 }));
}
/** Weeks as rows, Monday on the left. */
export const monthCells = (days) => yearCells(days).map(({ col, row }) => ({ col: row, row: col }));

/** Some API accounts report money without tokens. */
const isUsed = (x) => x.tokens > 0 || x.spent > 0;

/** "Max" alone says little; "ChatGPT Plus" and "Max 20x" are left as the user typed them. */
const planTitle = (tool, plan) => (!plan ? tool : /\s/.test(plan) ? plan : `${tool} ${plan}`);

/**
 * What the plans cost over the span that is shown, and what the same use costs at API prices. The data side works out the
 * factor and leaves it null when no price is known, or when there is too little history to say what a plan is worth.
 */
export function planValue(plans, { settings, days }) {
  const covered = days.filter((d) => d.known).length;
  const list = (plans ?? []).filter((p) => p.price > 0).map((p) => {
    const provider = settings?.providers?.find((x) => x.id === p.id);
    const monthly = provider?.plan?.price > 0 ? provider.plan.price : p.price;
    const price = p.proratedPrice ?? (p.factor > 0 && p.apiEquivalent > 0 ? p.apiEquivalent / p.factor : (monthly * covered) / 30);
    return {
      id: p.id, name: planTitle(p.name, p.planName || provider?.plan?.name), color: themed(provider?.color ?? NEUTRAL, settings?.theme), icon: provider?.icon ?? 'generic',
      monthly, price, api: p.apiEquivalent, factor: known(p.factor) && known(p.apiEquivalent) && price > 0 ? p.apiEquivalent / price : null,
    };
  });
  const priced = list.filter((p) => p.factor !== null);
  const sum = (k) => priced.reduce((t, p) => t + p[k], 0);
  return { list, covered, monthly: sum('monthly'), price: sum('price'), api: sum('api'), factor: priced.length && sum('price') > 0 ? sum('api') / sum('price') : null };
}

/** The bar lengths of the comparison. `tiles`: the API bar is cut into pieces that are one plan price long. */
export function valueBars(factor, width = W) {
  const unit = factor >= 1 ? width / factor : width;
  const tiles = factor > 1 && unit >= 9;
  return { api: factor > 0 ? Math.max(2, factor * unit) : 0, plan: Math.max(3, tiles ? unit - 2 : unit), unit, tiles };
}

/** Today out of a week's data: the source has no range for a single day. */
export function dayFromWeek(data, now) {
  const days = pastDays(data.days, now);
  const today = days.at(-1);
  const yesterday = days.at(-2);
  if (!today) return { ...data, range: 'day', days, totals: { tokens: 0, spent: 0 }, previous: null, plans: [], bars: [], facts: {} };
  const hours = days.length <= 7 ? data.hours?.[weekdayOf(today.date)] ?? [] : [];
  const most = hours.reduce((best, x, i) => (x.tokens > (hours[best]?.tokens ?? 0) ? i : best), -1);
  return {
    ...data,
    range: 'day', days: [today], hoursToday: hours,
    totals: { tokens: today.tokens, spent: today.spent },
    previous: yesterday?.known ? { tokens: yesterday.tokens, spent: yesterday.spent } : null,
    plans: (data.plans ?? []).map((p) => {
      const api = today.by?.[p.id]?.spent ?? 0;
      const price = p.price / 30;
      const unknown = p.apiEquivalent === null && today.by?.[p.id]?.tokens > 0;
      return { ...p, proratedPrice: price, apiEquivalent: unknown ? null : api, factor: unknown || !(price > 0) ? null : api / price };
    }),
    facts: { ...data.facts, busiestHour: most < 0 ? null : most, busiestHourTokens: hours[most]?.tokens ?? null },
    usual: (() => { const used = days.slice(0, -1).filter((d) => d.tokens > 0); return used.length > 1 ? used.reduce((t, d) => t + d.tokens, 0) / used.length : null; })(),
    top: Object.entries(today.by ?? {}).filter(([, v]) => v.tokens > 0).sort((a, b) => b[1].tokens - a[1].tokens).map(([id, v]) => ({ id, tokens: v.tokens })),
  };
}

const unpricedOf = (data) => (data.models ?? []).filter((m) => isUsed(m) && (m.priced === false || !known(m.spent)));
/** null when no model in the span has a known price: a sum of nothing is not €0. */
export const spentOf = (data) => {
  const models = (data.models ?? []).filter(isUsed);
  return models.length && unpricedOf(data).length === models.length ? null : data.totals?.spent ?? null;
};

/* ---------------------------------------------------------------------- drawing */

const NS = 'http://www.w3.org/2000/svg';
const s = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) { if (k === 'text') el.textContent = v; else el.setAttribute(k, v); }
  el.append(...children);
  return el;
};
const n = (v) => +v.toFixed(2);
function box(x, y, w, hh, r) {
  const q = Math.min(r, w / 2, hh / 2);
  return `M${n(x + q)} ${n(y)}h${n(w - 2 * q)}a${n(q)} ${n(q)} 0 0 1 ${n(q)} ${n(q)}v${n(hh - 2 * q)}a${n(q)} ${n(q)} 0 0 1 ${n(-q)} ${n(q)}h${n(2 * q - w)}a${n(q)} ${n(q)} 0 0 1 ${n(-q)} ${n(-q)}v${n(2 * q - hh)}a${n(q)} ${n(q)} 0 0 1 ${n(q)} ${n(-q)}z`;
}

/* ---------------------------------------------------------------------- panel */

/**
 * mountInsights(root, { edge, getSettings, onClose, onPlanPrice?(providerId), locale?, now? })
 *   -> { open({ view, providerId, range }), close(), update(snapshot), height(), focus(), requestClose() }
 * root must be an element of its own. Fires `settings:resize` ({ detail: { height } }) on it like the settings panel.
 */
export function mountInsights(root, {
  edge, getSettings = () => null, onClose = () => {}, onPlanPrice = null, locale = navigator.language || 'en-US', now = Date.now,
}) {
  let isOpen = false;
  let round = 0;
  let view = 'recap';
  let ranges = { ...FIRST_RANGE };
  let providerId = null;
  let unit = 'tokens';             // heatmap and models: 'tokens' | 'money'
  let asTable = false;
  let allModels = false;
  let picked = null;               // the cell the reader chose: a date, or 'h:weekday:hour'
  let data = null;                 // what is on the screen
  let problem = '';
  let lastHeight = 0;
  let loadedAt = 0;
  let snapMode = null;
  let drawn = '';                  // the settings that show, as they were at the last drawing
  let slowTimer = 0;
  let staleTimer = 0;
  let announceTimer = 0;
  let refreshTimer = 0;
  let calendarScroll = null;       // px from the right end, kept over a refresh
  const cache = new Map();
  const seen = new Set();          // tools found in the data
  let sawAll = false;              // whether `seen` comes from a look at every tool
  const demoTools = new Map();     // the demo has tools of its own, which are not in the settings: id -> snapshot item
  let mode = null;                 // the mode that cache and `seen` belong to

  const settings = () => getSettings() ?? {};
  const isDemo = () => (settings().mode ?? snapMode) === 'demo';
  const providers = () => (isDemo() ? [...demoTools.values()] : settings().providers ?? []);
  const provider = (id) => providers().find((p) => p.id === id);
  const colorOf = (id) => themed(provider(id)?.color ?? NEUTRAL, settings().theme);
  const nameOf = (id) => provider(id)?.name ?? id;
  const range = () => ranges[view];
  const currency = () => data?.currency ?? settings().currency ?? 'EUR';
  const money = (v) => moneyText(v, currency(), locale);
  const tokens = (v) => tokensText(v, locale);
  const fmt = (opts) => new Intl.DateTimeFormat(locale, opts);
  const dayText = (label, opts = { weekday: 'short', day: 'numeric', month: 'short' }) => fmt(opts).format(dateOf(label));
  const hourSpan = (hour) => fmt({ hour: 'numeric' }).formatRange(new Date(2026, 0, 5, hour), new Date(2026, 0, 5, hour + 1));
  const weekday = (row, style) => fmt({ weekday: style }).format(new Date(2026, 0, 5 + row, 12));   // 5 January 2026 is a Monday

  /* ---------- frame */

  const tabs = h('div', { class: 'in-tabs', role: 'tablist', 'aria-label': 'Insights' },
    [['recap', 'Recap'], ['heatmap', 'Heatmap'], ['models', 'Models']].map(([id, text]) => h('button', { type: 'button', role: 'tab', id: nextId('in'), class: 'in-tab', 'data-view': id, 'data-keep': `tab-${id}`, text, onclick: () => show(id) })));
  const closeButton = h('button', { type: 'button', class: 'in-close', 'aria-label': 'Close insights', onclick: () => requestClose() }, svg('close'));
  const header = h('header', { class: 'in-header' }, tabs, closeButton);
  const who = h('div', { class: 'in-pick', role: 'radiogroup', 'aria-label': 'Tool' });
  const span = h('div', { class: 'in-pick', role: 'radiogroup', 'aria-label': 'Time span' });
  const filters = h('div', { class: 'in-filters' }, who, span);
  const body = h('div', { class: 'in-body', role: 'tabpanel', id: nextId('in') });
  const content = h('div', { class: 'in-content' }, body);
  const scroller = h('div', { class: 'in-scroll' }, content);
  const live = h('div', { class: 'in-sr', role: 'status', 'aria-live': 'polite' });
  for (const t of tabs.children) t.setAttribute('aria-controls', body.id);

  tabs.addEventListener('keydown', (e) => {
    const list = [...tabs.children];
    const at = list.indexOf(document.activeElement);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: list.length - 1 }[e.key];
    if (at < 0 || to === undefined) return;
    e.preventDefault();
    const next = list[(to + list.length) % list.length];
    show(next.dataset.view);
    next.focus();
  });
  radios(who, (id) => { if ((id || null) !== providerId) { providerId = id || null; load(); } });
  radios(span, (r) => { if (r !== range()) { ranges[view] = r; picked = null; calendarScroll = null; load(); } });

  function announce(text) {
    clearTimeout(announceTimer);
    live.textContent = '';
    announceTimer = setTimeout(() => { live.textContent = text; }, 60);
  }

  function meet(snapshot) {
    if (snapshot?.mode !== 'demo' || !Array.isArray(snapshot.items)) return;
    demoTools.clear();
    for (const { id, kind, name, icon, color } of snapshot.items) demoTools.set(id, { id, kind, name, icon, color, enabled: true });
  }

  /** The tools worth a filter: the local ones that are switched on, and whatever the history holds. In demo mode only the demo's. */
  function choices() {
    if (isDemo()) {
      const known = [...demoTools.keys()];
      return sawAll ? [...known.filter((id) => seen.has(id)), ...[...seen].filter((id) => !demoTools.has(id))] : [...new Set([...known, ...seen])];
    }
    const ids = providers().filter((p) => p.enabled && CLI.includes(p.kind)).map((p) => p.id);
    for (const id of seen) if (!ids.includes(id)) ids.push(id);
    if (providerId && !ids.includes(providerId)) ids.push(providerId);
    return ids;
  }

  function paintFrame() {
    for (const t of tabs.children) {
      const on = t.dataset.view === view;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      if (on) body.setAttribute('aria-labelledby', t.id);
    }
    const ids = choices();
    const key = JSON.stringify(ids.map((id) => [id, provider(id)?.icon, colorOf(id), nameOf(id)]));
    if (who.dataset.key !== key) {
      who.dataset.key = key;
      who.replaceChildren(h('button', { type: 'button', role: 'radio', 'data-value': '', 'data-keep': 'who-', text: 'All' }),
        ...ids.map((id) => h('button', { type: 'button', role: 'radio', class: 'in-who', 'data-value': id, 'data-keep': `who-${id}`, 'aria-label': nameOf(id), title: nameOf(id), vars: { '--color': colorOf(id) } }, providerIcon(provider(id)?.icon ?? 'generic'))));
    }
    who.hidden = ids.length < 2;
    if (span.dataset.view !== view) {
      span.dataset.view = view;
      span.replaceChildren(...RANGES[view].map((r) => h('button', { type: 'button', role: 'radio', 'data-value': r, 'data-keep': `span-${r}`, text: RANGE_NAMES[r] })));
    }
    for (const [group, value] of [[who, providerId ?? ''], [span, range()]]) {
      for (const b of group.children) {
        const on = b.dataset.value === value;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
    }
  }

  /* ---------- height */

  const height = () => (root.offsetWidth ? Math.min(MAX_HEIGHT, Math.ceil(header.offsetHeight + filters.offsetHeight + content.offsetHeight)) : lastHeight);
  function notifySize() {
    if (!isOpen || !root.offsetWidth) return;
    updateFade();
    const px = height();
    if (px === lastHeight) return;
    lastHeight = px;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: px } }));
  }
  const updateFade = () => scroller.classList.toggle('more-below', scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 2);

  /* ---------- reading */

  const keyOf = () => `${view === 'recap' && range() === 'day' ? 'week' : range()}|${providerId ?? ''}`;

  /** `quiet`: a refresh in the background, which must not move anything. `asked`: the tool was named just now, so it stays. */
  async function load({ quiet = false, asked = false } = {}) {
    const mine = (round += 1);
    const nowMode = settings().mode ?? snapMode;
    if (nowMode !== mode) {
      if (mode === 'demo' || nowMode === 'demo') { data = null; if (!asked) providerId = null; }
      mode = nowMode;
      cache.clear();
      seen.clear();
      sawAll = false;
    }
    let key = keyOf();
    paintFrame();
    clearTimeout(slowTimer);
    clearTimeout(staleTimer);
    const have = cache.get(key);
    if (have && !quiet) render(have);
    else if (!quiet && data) staleTimer = setTimeout(() => body.classList.add('stale'), 120);
    else if (!data) renderLoading();
    root.setAttribute('aria-busy', String(!have && !quiet));
    let got = null;
    let error = '';
    try {
      if (typeof edge.getInsights !== 'function') throw new Error('This version can’t read the history.');
      const [r, id] = key.split('|');
      got = await edge.getInsights({ range: r, providerId: id || null });
      if (!Array.isArray(got?.days)) throw new Error('The history could not be read.');
      if (isDemo() && !demoTools.size) await Promise.resolve(edge.getState?.()).then((s) => meet(s?.snapshot), () => {});
    } catch (e) { error = cleanError(e) || 'The history could not be read.'; }
    if (mine !== round || !isOpen) return;
    clearTimeout(slowTimer);
    clearTimeout(staleTimer);
    root.setAttribute('aria-busy', 'false');
    body.classList.remove('stale');
    loadedAt = now();
    if (error) {
      if (have) return;                      // yesterday's truth beats an error page
      problem = error;
      renderError();
      return;
    }
    const ids = new Set(got.days.flatMap((d) => Object.keys(d.by ?? {}).filter((id) => isUsed(d.by[id]))));
    // In demo mode, asking for a tool of the settings brings its counterpart.
    if (isDemo() && providerId && ids.size === 1 && !ids.has(providerId)) { [providerId] = ids; key = keyOf(); }
    const same = have && JSON.stringify(have) === JSON.stringify(got);
    cache.set(key, got);
    for (const id of ids) seen.add(id);
    if (!providerId) sawAll = true;
    if (same && data === have) return;
    render(got, { quiet: quiet || !!have });
  }

  /* ---------- rendering */

  function put(nodes, { quiet = false } = {}) {
    const keep = root.contains(document.activeElement) ? document.activeElement.dataset.keep : null;
    const strip = body.querySelector('.in-cal');
    if (strip && calendarScroll !== null) calendarScroll = strip.scrollWidth - strip.clientWidth - strip.scrollLeft;
    body.classList.remove('stale');
    body.replaceChildren(...nodes.flat().filter(Boolean));
    if (keep && !root.contains(document.activeElement)) root.querySelector(`[data-keep="${CSS.escape(keep)}"]`)?.focus({ preventScroll: true });
    const fresh = body.querySelector('.in-cal');
    if (fresh) { fresh.scrollLeft = fresh.scrollWidth - fresh.clientWidth - (calendarScroll ?? 0); calendarScroll ??= 0; }
    notifySize();
    if (!quiet && isOpen && !reducedMotion()) body.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: EASE });
  }

  function renderLoading() {
    put([h('div', { class: 'in-bones', 'aria-hidden': 'true' }, ['a', 'b', 'c', 'd', 'e', 'e', 'e'].map((c) => h('i', { class: c }))), h('p', { class: 'in-note in-wait', role: 'status', text: 'Reading your history…' })], { quiet: true });
    slowTimer = setTimeout(() => { const el = body.querySelector('.in-wait'); if (el) setText(el, 'Still reading. The first time can take a moment.'); }, 4000);
  }

  function renderError() {
    data = null;
    put([h('div', { class: 'in-empty' }, h('p', { class: 'in-empty-title', role: 'alert', text: problem }),
      h('button', { type: 'button', class: 'in-small', text: 'Try again', onclick: () => load() }))]);
  }

  function render(got, { quiet = false } = {}) {
    data = got;
    drawn = looks();
    problem = '';
    paintFrame();
    const days = pastDays(got.days, now());
    if (!got.since && !days.some(isUsed)) return renderNoHistory(quiet);
    const nodes = { recap: recapView, heatmap: heatmapView, models: modelsView }[view](got, days);
    return put(nodes, { quiet });
  }

  function renderNoHistory(quiet) {
    const names = choices().map(nameOf);
    const list = new Intl.ListFormat('en', { type: 'disjunction' }).format(providerId ? [nameOf(providerId)] : names.length ? names : ['Claude Code', 'Codex', 'Gemini CLI']);
    put([h('div', { class: 'in-empty' }, h('p', { class: 'in-empty-title', text: 'No history yet' }),
      h('p', { text: `Use ${list} once and this page starts to fill by itself.` }))], { quiet });
  }

  /** The colour of the one tool that is shown, or null for all of them together. */
  const toolColor = () => { const ids = choices(); const id = providerId ?? (ids.length === 1 ? ids[0] : null); return id ? colorOf(id) : null; };
  /** Everything together is drawn in the theme's accent. */
  const scaleColor = () => toolColor() ?? themeVars(settings().theme)['--accent'];

  /** "Since 26 Nov", without the full stop some languages put after a month. */
  const sinceText = (ms) => {
    const d = new Date(ms);
    const old = d.getFullYear() !== new Date(now()).getFullYear();
    return fmt({ day: 'numeric', month: 'short', ...(old && { year: 'numeric' }) }).format(d).replace(/\.$/, '');
  };
  const spanText = (days) => {
    if (!days.length) return '';
    const [a, b] = [dateOf(days[0].date), dateOf(days.at(-1).date)];
    const f = fmt({ day: 'numeric', month: 'short', ...(a.getFullYear() !== b.getFullYear() && days.length > 60 && { year: 'numeric' }) });
    return days.length === 1 ? `Today, ${f.format(b)}` : f.formatRange(a, b);
  };
  /** What the money is: worked out from tokens for the local tools, a real bill for API accounts. */
  function priceWords(d) {
    const ids = new Set((d.models ?? []).filter(isUsed).map((m) => m.providerId));
    const billed = [...ids].filter((id) => provider(id) && !CLI.includes(provider(id).kind)).length;
    return !billed ? 'at API prices' : billed === ids.size ? 'billed' : 'in all, API bills included';
  }
  const demoNote = () => isDemo() && h('p', { class: 'in-note', text: 'Sample numbers, not your usage.' });
  function priceNote(d) {
    const some = unpricedOf(d);
    if (!some.length) return null;
    const what = some.length === 1 ? some[0].title || some[0].model : `${some.length} models`;
    return h('p', { class: 'in-note', text: `${what} ${plural(some.length, 'has', 'have')} no known price and ${plural(some.length, 'is', 'are')} missing from the money. You can enter ${plural(some.length, 'it', 'them')} in the settings under Token costs.` });
  }

  /* ---------- recap */

  function recapView(got) {
    const d = range() === 'day' ? dayFromWeek(got, now()) : got;
    const days = pastDays(d.days, now());
    const total = d.totals?.tokens ?? 0;
    const spent = spentOf(d);
    const covered = days.filter((x) => x.known).length;
    const caption = `${spanText(days)}${isDemo() ? ' · sample numbers' : ''}`;
    const captionEl = h('p', { class: 'in-caption', text: caption });
    const change = changeText(total, d.previous?.tokens, d.range, locale);
    const span = { day: 'today', week: 'in these 7 days', month: `in these ${days.length} days` }[d.range];
    const value = valueSection(d, days);
    // The plan section says the money itself; repeating it above would only add noise, unless a good part was used outside the plans.
    const inPlans = value?.money ?? null;
    const used = total > 0 || spent > 0;
    const sayMoney = !used || spent === null || inPlans === null || spent - inPlans > spent * 0.05;
    const head = h('section', { class: 'in-hero' },
      h('div', { class: 'in-hero-text' },
        h('p', { class: 'in-big' }, h('span', { text: tokens(total) }), h('span', { class: 'in-unit', text: ` ${plural(total, 'token')}` })), captionEl),
      sparkBars(d, days, captionEl, caption),
      change && h('p', { class: 'in-line in-dim', text: change }),
      sayMoney && h('p', { class: 'in-line' },
        used ? h('strong', { text: spent === null ? 'No price known' : money(spent) }) : `Nothing used ${span}.`,
        used && spent !== null && ` ${priceWords(d)}${inPlans > 0 && !priceWords(d).startsWith('in all') ? ' in all' : ''}`),
      d.range !== 'day' && covered > 0 && covered < days.length && h('p', { class: 'in-line in-dim', text: covered === 1 ? 'The first day on record.' : `On record: ${covered} of these ${days.length} days, since ${sinceText(d.since ?? dateOf(days.find((x) => x.known).date).getTime())}` }));
    const facts = factRows(d, days);
    return [head, value, facts.length > 0 && h('dl', { class: 'in-facts' }, facts.map(([k, v, note]) => h('div', {}, h('dt', { text: k }), h('dd', {}, h('span', { text: v }), note && h('span', { class: 'in-dim', text: ` · ${note}` }))))),
      (d.range !== 'day' || (total > 0 && spent === null)) && priceNote(d), total > 0 && copyButton(d, days, facts)];
  }

  const valueRows = (d) => (d.plans ?? []).filter((p) => p.price > 0 && (!providerId || p.id === providerId)).length;

  function factRows(d, days) {
    const f = d.facts ?? {};
    const room = valueRows(d) < 2;             // two plans and four facts would not fit without scrolling
    const rows = [];
    const total = d.totals?.tokens ?? 0;
    if (!(total > 0)) return rows;
    if (d.range === 'day') {
      if (known(f.busiestHour)) rows.push(['Busiest hour', hourSpan(f.busiestHour), tokens(f.busiestHourTokens)]);
      if (d.top?.length > 1) rows.push(['Most used', nameOf(d.top[0].id), shareText(d.top[0].tokens / total, locale)]);
      if (d.usual) rows.push(['A usual day', tokens(d.usual)]);
    } else if (f.busiestDay && days.filter((x) => x.tokens > 0).length > 1) rows.push(['Busiest day', dayText(f.busiestDay.date), tokens(f.busiestDay.tokens)]);
    if (room && (f.streak > 1 || f.longestStreak > 1)) rows.push(['Streak', `${f.streak ?? 0} ${plural(f.streak ?? 0, 'day')}`, f.longestStreak > f.streak ? `longest ${f.longestStreak}` : null]);
    if (d.range !== 'day') {
      const top = [...(d.models ?? [])].sort((a, b) => b.tokens - a.tokens)[0];
      if (top?.tokens > 0) rows.push(['Favourite model', top.title || top.model, shareText(top.tokens / total, locale)]);
      if (f.cacheSaved > 0) rows.push(['Saved by caching', money(f.cacheSaved), 'at API prices']);
    }
    return rows;
  }

  /** The rhythm of the span: one column a day, or an hour. Pointing at one names it in the caption. */
  function sparkBars(d, days, captionEl, caption) {
    const bars = d.range === 'day' ? (d.hoursToday ?? []).map((x, i) => ({ v: x.tokens, known: true, name: hourSpan(i) }))
      : days.map((x) => ({ v: x.tokens, known: x.known, name: dayText(x.date) }));
    const max = Math.max(0, ...bars.map((b) => b.v));
    if (!max || bars.filter((b) => b.known).length < 2) return null;
    const [w, hh] = [120, 46];
    const pitch = w / bars.length;
    const thick = Math.min(9, pitch - Math.min(3, Math.max(1.4, pitch * 0.35)));
    let on = '';
    let off = '';
    let none = '';                             // no data yet: a dot, as in the heatmap
    let today = '';
    bars.forEach((b, i) => {
      const x = w - (bars.length - i) * pitch + (pitch - thick);
      if (b.v > 0) { const t = Math.max(2, (b.v / max) * hh); const bar = box(x, hh - t, thick, t, 1.5); if (d.range !== 'day' && i === bars.length - 1) today = bar; else on += bar; } else if (b.known) off += box(x, hh - 1.5, thick, 1.5, 0.5); else none += box(x + thick / 2 - 0.75, hh - 1.5, 1.5, 1.5, 0.75);
    });
    const color = toolColor();
    const mark = s('path', { fill: '#fff' });
    const el = s('svg', { class: 'in-spark', viewBox: `0 0 ${w} ${hh}`, width: w, height: hh, 'aria-hidden': 'true' }, s('path', { d: off, fill: '#48484d' }), s('path', { d: none, fill: '#48484d' }), s('path', { d: on, fill: color ?? '#c9c9ce' }), s('path', { class: 'in-today', d: today }), mark);
    const point = (e) => {
      const r = el.getBoundingClientRect();
      const i = Math.max(0, Math.min(bars.length - 1, Math.floor(((e.clientX - r.left) / r.width) * bars.length)));
      const t = bars[i].v > 0 ? Math.max(2, (bars[i].v / max) * hh) : 0;
      mark.setAttribute('d', t ? box(w - (bars.length - i) * pitch + (pitch - thick), hh - t, thick, t, 1.5) : '');
      setText(captionEl, `${bars[i].name}: ${bars[i].known ? tokens(bars[i].v) : 'no data'}`);
    };
    el.addEventListener('pointermove', point);
    el.addEventListener('pointerdown', point);
    el.addEventListener('pointerleave', () => { mark.setAttribute('d', ''); setText(captionEl, caption); });
    return el;
  }

  /* ---------- what a plan is worth */

  /** The element has a `money` property when it already shows the money of the plans. */
  function valueSection(d, days) {
    const mine = (d.plans ?? []).filter((p) => !providerId || p.id === providerId);
    const v = planValue(mine, { settings: { theme: settings().theme, providers: providers() }, days });
    if (!v.list.length) return askPrice();
    if (v.factor === null && v.list.some((p) => known(p.api))) {
      return h('section', { class: 'in-value' }, h('p', { class: 'in-line in-dim', text: `What your ${priceText(v.list.reduce((t, p) => t + p.monthly, 0), currency(), locale)} ${plural(v.list.length, 'plan')} ${plural(v.list.length, 'is', 'are')} worth shows after three days of history.` }));
    }
    if (v.factor === null) return h('section', { class: 'in-value' }, h('p', { class: 'in-line in-dim', text: 'What your plan is worth can’t be worked out: these models have no known price.' }));
    const one = v.list.length === 1 ? v.list[0] : null;
    const bars = valueBars(v.factor);
    const thick = 14;
    const parts = [];
    if (one && bars.tiles) {
      let path = '';
      for (let i = 0; i < v.factor - 0.001; i += 1) path += box(i * bars.unit, 0, Math.max(1.5, Math.min(1, v.factor - i) * bars.unit - (v.factor - i > 1 ? 2 : 0)), thick, 3);
      parts.push(s('path', { d: path, fill: one.color }));
    } else {
      const shown = (one ? [one] : v.list).filter((p) => p.api > 0);
      let x = 0;
      for (const p of shown) {
        const len = (p.api / v.api) * bars.api;
        const gap = p === shown.at(-1) ? 0 : 2;
        parts.push(s('path', { d: box(x, 0, Math.max(1.5, len - gap), thick, 3), fill: p.color }));
        x += len;
      }
      if (!shown.length) parts.push(s('path', { d: box(0, 0, 2, thick, 1), fill: '#5e5e64' }));
    }
    const plan = s('path', { d: box(0, thick + 4, bars.plan, thick, 3), fill: NEUTRAL });
    const pays = planCost(v, d, days);
    // Next to a week's money the monthly price would read like a wrong sum.
    const planLabel = pays.whole ? `your ${pays.month} ${plural(v.list.length, 'plan')}` : 'what you pay';
    const title = one ? h('p', { class: 'in-plan' }, h('span', { class: 'in-icon', vars: { '--color': one.color } }, providerIcon(one.icon)), h('span', { class: 'in-cut', text: one.name, title: one.name }))
      : h('p', { class: 'in-plan' }, h('span', { text: 'Your plans together' }));
    const drawing = s('svg', { class: 'in-bars', viewBox: `0 0 ${W} ${thick * 2 + 4}`, width: W, height: thick * 2 + 4, role: 'img', 'aria-label': `${money(v.api)} at API prices, ${factorText(v.factor, locale).replace('×', ' times')} ${pays.spoken}` }, ...parts, plan);
    const el = h('section', { class: 'in-value', 'aria-label': 'What your plan is worth' },
      h('div', { class: 'in-value-head' }, h('div', {}, title, h('p', { class: 'in-worth' }, h('strong', { text: money(v.api) }), ' at API prices')),
        h('p', { class: 'in-factor' }, h('span', { text: factorText(v.factor, locale) }), h('span', { class: 'in-dim', text: planLabel }))),
      drawing,
      h('p', { class: 'in-line in-pays' }, 'You pay ', h('strong', { text: pays.price }), ` ${pays.text}`),
      !one && h('ul', { class: 'in-plans' }, v.list.map((p) => h('li', {},
        h('span', { class: 'in-icon', vars: { '--color': p.color } }, providerIcon(p.icon)), h('span', { class: 'in-cut', text: p.name, title: p.name }),
        h('span', { class: 'in-num', text: known(p.api) ? `${money(p.api)} for ${priceText(isMonth(p) ? p.monthly : roundPrice(p.price), currency(), locale)}` : 'No price known' }), h('span', { class: 'in-num in-x', text: factorText(p.factor, locale) })))));
    el.money = v.api;
    return el;
  }

  /** Of today only the hours that have passed are counted, so 30 days cost a little less than the month's price. */
  const isMonth = ({ price, monthly }) => Math.abs(price / monthly - 1) < 0.045;
  const roundPrice = (v) => (Math.abs(v - Math.round(v)) < 0.005 ? Math.round(v) : v);
  function planCost(v, d, days) {
    const month = priceText(v.monthly, currency(), locale);
    const many = v.list.length > 1 ? 'plans' : 'plan';
    if (isMonth(v)) return { whole: true, price: month, month, text: 'a month', spoken: `your ${month} ${many}` };
    const time = d.range === 'day' ? 'one day' : v.covered < days.length ? v.covered === 1 ? 'the one day on record' : `the ${v.covered} days on record` : d.range === 'week' ? 'the week' : 'these days';
    const price = priceText(roundPrice(v.price), currency(), locale);
    return { price, month, text: `for ${time}${time.endsWith('on record') ? '' : ` (${month} a month)`}`, spoken: `the ${price} your ${many} of ${month} a month cost for ${time}` };
  }

  /** Only for tools that look like a flat plan: somebody with a budget has already said how they pay. */
  function askPrice() {
    if (typeof onPlanPrice !== 'function' || isDemo()) return null;
    const open = providers().filter((p) => p.enabled && CLI.includes(p.kind) && !p.plan && (p.ringSource === 'plan' || !p.budget) && (!providerId || p.id === providerId));
    if (!open.length) return null;
    return h('section', { class: 'in-value in-ask' }, h('p', { class: 'in-line in-dim', text: `On a flat plan? See what ${providerId ? 'it is' : 'yours is'} worth at API prices.` }),
      h('button', { type: 'button', class: 'in-link', 'data-keep': 'ask', text: 'Add what you pay', onclick: () => onPlanPrice(open[0].id) }));
  }

  /* ---------- copying */

  /** The same recap as text, for one tool, or when the app can't write it itself. */
  function ownText(d, days, facts) {
    const v = planValue((d.plans ?? []).filter((p) => !providerId || p.id === providerId), { settings: { theme: settings().theme, providers: providers() }, days });
    const spent = spentOf(d);
    return [
      `${providerId ? nameOf(providerId) : 'AI usage'}, ${spanText(days)}`,
      `${tokens(d.totals.tokens)} tokens${spent === null ? '' : `, ${money(spent)} ${priceWords(d)}`}`,
      v.factor !== null && v.list.length > 0 && `${factorText(v.factor, locale)} ${isMonth(v) ? `my ${priceText(v.monthly, currency(), locale)} ${plural(v.list.length, 'plan')}` : `what I pay for ${plural(v.list.length, 'the plan', 'the plans')} in that time`}`,
      ...facts.map(([k, x, note]) => `${k}: ${x}${note ? ` (${note})` : ''}`),
      isDemo() && 'Sample numbers, not real usage.',
    ].filter(Boolean).join('\n');
  }

  function copyButton(d, days, facts) {
    const label = h('span', { text: 'Copy recap' });
    let timer = 0;
    const button = h('button', { type: 'button', class: 'in-pill', 'data-keep': 'copy', onclick: copy }, svg('check'), label);
    async function copy() {
      let text = '';
      if (!providerId && typeof edge.getRecap === 'function') { try { text = (await edge.getRecap(d.range))?.text ?? ''; } catch { /* our own words will do */ } }
      text ||= ownText(d, days, facts);
      let ok = true;
      try { if (typeof edge.copyText === 'function') await edge.copyText(text); else await navigator.clipboard.writeText(text); } catch { ok = false; }
      setText(label, ok ? 'Copied' : 'Could not copy');
      button.classList.toggle('done', ok);
      announce(ok ? 'Recap copied' : 'The recap could not be copied');
      clearTimeout(timer);
      timer = setTimeout(() => { setText(label, 'Copy recap'); button.classList.remove('done'); }, 1800);
    }
    return button;
  }

  /* ---------- heatmap */

  function unitSwitch() {
    const el = h('div', { class: 'in-pick in-unit-pick', role: 'radiogroup', 'aria-label': 'Show' },
      [['tokens', 'Tokens'], ['money', 'Money']].map(([v, text]) => h('button', { type: 'button', role: 'radio', 'data-value': v, 'data-keep': `unit-${v}`, 'aria-checked': String(unit === v), tabindex: unit === v ? 0 : -1, text })));
    radios(el, (v) => {
      if (v === unit) return;
      unit = v;
      const at = root.contains(document.activeElement) && document.activeElement.dataset.keep?.startsWith('unit-');
      render(data, { quiet: true });
      if (at) root.querySelector(`[data-keep="unit-${v}"]`)?.focus();
    });
    return el;
  }

  function heatmapView(got, days) {
    const readMain = h('p', { class: 'in-read-main' });
    const readSub = h('p', { class: 'in-read-sub' });
    const read = h('div', { class: 'in-read' }, h('div', { class: 'in-read-text' }, readMain, readSub), unitSwitch());
    const value = (x) => (unit === 'money' ? x.spent : x.tokens) ?? 0;
    const colors = ramp(scaleColor());
    const note = historyNote(got, days);
    const describe = {
      day: (i) => {
        const x = days[i];
        const name = dayText(x.date, { weekday: 'long', day: 'numeric', month: 'long' });
        const today = x.date === labelOf(new Date(now()));
        return { sub: today ? `Today, ${dayText(x.date, { day: 'numeric', month: 'long' })}` : name, x: x.known ? x : null, name };
      },
      hour: (i) => { const [r, c] = [Math.floor(i / 24), i % 24]; const name = `${weekday(r, 'long')}, ${hourSpan(c)}`; return { sub: name, x: got.hours[r][c], name }; },
    };
    const words = ({ x }) => {
      if (!x) return ['No data yet', 'no data yet'];
      if (!isUsed(x)) return ['Nothing used', 'nothing used'];
      return [null, `${spokenTokens(x.tokens, locale)} tokens, ${known(x.spent) ? `${money(x.spent)} at API prices` : 'no price known'}`];
    };
    function tell(kind, i) {
      const it = describe[kind](i);
      const [plain] = words(it);
      if (plain) readMain.replaceChildren(h('strong', { text: plain }));
      else {
        const cost = known(it.x.spent) && (it.x.spent > 0 || spentOf(got) !== null) ? money(it.x.spent) : 'no price';
        const [a, b] = unit === 'money' ? [cost, `${tokens(it.x.tokens)} tokens`] : [`${tokens(it.x.tokens)} tokens`, cost];
        readMain.replaceChildren(h('strong', { text: a }), h('span', { class: 'in-dim', text: ` · ${b}` }));
      }
      setText(readSub, it.sub);
    }

    if (asTable) return tableView(got, days, note);

    const charts = [];
    const lastDay = Math.max(0, days.length - 1);
    const chosen = () => (picked?.startsWith('h:') ? ['hour', Number(picked.slice(2))] : ['day', days.some((x) => x.date === picked) ? days.findIndex((x) => x.date === picked) : lastDay]);
    const settle = () => { const [kind, i] = chosen(); if (days.length) tell(kind, i); for (const c of charts) c.mark(c.kind === kind && picked ? i : -1); };
    const choose = (kind, i) => { picked = kind === 'hour' ? `h:${i}` : days[i].date; settle(); };

    const total = got.totals?.tokens ?? 0;
    const f = got.facts ?? {};
    const summary = h('p', { class: 'in-sr', id: nextId('in'), text: [
      `${spokenTokens(total, locale)} tokens on ${days.filter((x) => x.tokens > 0).length} of ${days.filter((x) => x.known).length} days on record.`,
      f.busiestDay && `Busiest day: ${dayText(f.busiestDay.date, { day: 'numeric', month: 'long' })} with ${spokenTokens(f.busiestDay.tokens, locale)}.`,
      known(f.busiestHour) && `Busiest hour: ${hourSpan(f.busiestHour)}.`,
    ].filter(Boolean).join(' ') });

    const dayLevel = scale(days.filter((x) => x.known).map(value));
    const level = days.map((x) => (x.known ? dayLevel(value(x)) : -1));
    const year = range() === 'year';
    const stepDay = (key, i) => ({
      ArrowLeft: i - (year ? 7 : 1), ArrowRight: i + (year ? 7 : 1), ArrowUp: i - (year ? 1 : 7), ArrowDown: i + (year ? 1 : 7), Home: 0, End: lastDay, PageUp: i - 28, PageDown: i + 28,
    })[key];
    const calendar = cellMap({
      kind: 'day', cells: year ? yearCells(days) : monthCells(days), level, colors, year, days, summary,
      label: year ? 'Days of the year' : 'Days of the month', start: () => { const [k, i] = chosen(); return k === 'day' ? i : lastDay; },
      step: stepDay, tell, choose, settle, words: (i) => { const it = describe.day(i); return `${it.name}: ${words(it)[1]}`; },
    });
    charts.push(calendar);

    const hours = got.hours ?? [];
    const anyHour = hours.length === 7 && hours.some((r) => r.some((x) => x.tokens > 0));
    let hourChart = null;
    if (anyHour) {
      const flat = hours.flat();
      const hl = scale(flat.map(value));
      hourChart = cellMap({
        kind: 'hour', cells: flat.map((_, i) => ({ col: i % 24, row: Math.floor(i / 24) })), level: flat.map((x) => hl(value(x))), colors, summary,
        label: 'Weekdays and hours', start: () => { const [k, i] = chosen(); return k === 'hour' ? i : (known(f.busiestHour) ? f.busiestHour : 0); },
        step: (key, i) => ({ ArrowLeft: i % 24 ? i - 1 : i, ArrowRight: i % 24 < 23 ? i + 1 : i, ArrowUp: i >= 24 ? i - 24 : i, ArrowDown: i < 144 ? i + 24 : i, Home: i - (i % 24), End: i - (i % 24) + 23 })[key],
        tell, choose, settle, words: (i) => { const it = describe.hour(i); return `${it.name}: ${words(it)[1]}`; },
      });
      charts.push(hourChart);
    }
    settle();
    const noPrice = unit === 'money' && spentOf(got) === null;
    return [read, summary, calendar.el, legend(colors, days, year),
      hourChart && h('section', { class: 'in-hours' }, h('h3', { class: 'in-title', text: 'By weekday and hour' }), hourChart.el),
      noPrice ? priceNote(got) : null,
      h('div', { class: 'in-foot' }, note, h('button', { type: 'button', class: 'in-link', 'data-keep': 'table', text: 'Table', 'aria-label': 'Show as table', onclick: () => { asTable = true; render(data, { quiet: true }); } }))];
  }

  function historyNote(got, days) {
    if (isDemo()) return demoNote();
    if (!got.since) return h('p', { class: 'in-note' });
    const grows = days.some((x) => !x.known);
    return h('p', { class: 'in-note', text: `History since ${sinceText(got.since)}.${grows ? ' It grows from here.' : ''}` });
  }

  function legend(colors, days, year) {
    const size = 10;
    const el = s('svg', { width: 6 * 13 - 3, height: size, 'aria-hidden': 'true' }, s('path', { d: box(0, 0, size, size, 2.5), fill: '#1c1c1f' }), ...colors.map((c, i) => s('path', { d: box((i + 1) * 13, 0, size, size, 2.5), fill: c })));
    const gap = days.some((x) => !x.known);
    return h('div', { class: 'in-legend' }, gap && h('span', { class: 'in-key' }, year ? s('svg', { width: 10, height: 10, 'aria-hidden': 'true' }, s('circle', { cx: 5, cy: 5, r: 1.25, fill: '#5e5e64' }))
      : s('svg', { width: 10, height: 10, 'aria-hidden': 'true' }, s('path', { d: box(0.5, 0.5, 9, 9, 2.5), fill: 'none', stroke: '#3a3a3e' })), 'No data yet'),
    h('span', { class: 'in-scale' }, 'Less', el, 'More'));
  }

  /**
   * One heatmap: a path per level, however many cells there are. The pointer finds its cell by arithmetic.
   * For the keyboard and VoiceOver it is one control whose value is the cell.
   */
  function cellMap({ kind, cells, level, colors, year, days, label, summary, start, step, tell, choose, settle, words }) {
    const isYear = kind === 'day' && year;
    const isMonth = kind === 'day' && !year;
    const side = isMonth ? 0 : 26;                       // weekday names on the left
    const pitch = isYear ? [13, 13] : isMonth ? [(W + 4) / 7, 30] : [(W - side + 2) / 24, 13];
    const size = isYear ? [10, 10] : isMonth ? [pitch[0] - 4, 26] : [pitch[0] - 2, 11];
    const top = isYear ? 17 : isMonth ? 18 : 0;
    const cols = Math.max(0, ...cells.map((c) => c.col)) + 1;
    const rows = Math.max(0, ...cells.map((c) => c.row)) + 1;
    const [w, hh] = [cols * pitch[0] - (pitch[0] - size[0]), top + rows * pitch[1] - (pitch[1] - size[1]) + (kind === 'hour' ? 17 : 0)];
    const r = isMonth ? 6 : 2.5;
    const at = new Map(cells.map((c, i) => [c.col * 100 + c.row, i]));
    const paths = ['', '', '', '', '', ''];
    let unknown = '';
    cells.forEach((c, i) => {
      const [x, y] = [c.col * pitch[0], top + c.row * pitch[1]];
      if (level[i] >= 0) paths[level[i]] += box(x, y, size[0], size[1], r);
      else if (isMonth) unknown += box(x + 0.5, y + 0.5, size[0] - 1, size[1] - 1, r);
      else unknown += box(x + size[0] / 2 - 1.25, y + size[1] / 2 - 1.25, 2.5, 2.5, 1.25);
    });
    // White around black, so that it shows on the brightest cell as well as on the darkest.
    const gap = s('path', { fill: 'none', stroke: '#000', 'stroke-width': 2 });
    const ring = s('path', { class: 'in-ring', fill: 'none', 'stroke-width': 1.5 });
    const art = s('svg', { width: n(w + 4), height: hh + 4, viewBox: `-2 -2 ${n(w + 4)} ${hh + 4}`, 'aria-hidden': 'true' },
      unknown && s('path', { d: unknown, ...(isMonth ? { fill: 'none', stroke: '#2e2e32' } : { fill: '#55555b' }) }),
      ...paths.map((d, i) => d && s('path', { d, fill: i ? colors[i - 1] : '#1c1c1f' })));
    if (isMonth) {
      for (let c = 0; c < 7; c += 1) art.append(s('text', { class: 'in-axis', x: n(c * pitch[0] + size[0] / 2), y: 9, 'text-anchor': 'middle', text: weekday(c, 'short').replace(/\.$/, '') }));
      cells.forEach((c, i) => art.append(s('text', { class: 'in-day', x: n(c.col * pitch[0] + size[0] / 2), y: top + c.row * pitch[1] + 17, 'text-anchor': 'middle', fill: level[i] < 0 ? '#85858b' : level[i] === 0 ? '#a1a1a6' : level[i] < 3 ? '#fff' : '#000', text: String(dateOf(days[i].date).getDate()) })));
    }
    if (isYear) {
      // A month's name stands over the week with its first day; the first, cut-off month only where it has room.
      const names = [];
      days.forEach((d, i) => { if (i === 0 || d.date.endsWith('-01')) names.push([cells[i].col, d.date]); });
      names.filter(([col], i) => (names[i + 1]?.[0] ?? cols + 2) - col >= 3 && col <= cols - 2)
        .forEach(([col, date]) => art.append(s('text', { class: 'in-axis', x: col * pitch[0], y: 9, text: dayText(date, { month: 'short' }).replace(/\.$/, '') })));
    }
    if (kind === 'hour') {
      const twelve = fmt({ hour: 'numeric' }).resolvedOptions().hour12;
      for (const x of [0, 6, 12, 18]) art.append(s('text', { class: 'in-axis', x: n(x * pitch[0]), y: hh - 2, text: twelve ? fmt({ hour: 'numeric' }).format(new Date(2026, 0, 5, x)) : new Intl.NumberFormat(locale).format(x) }));
    }
    if (kind === 'day' && days.at(-1)?.date === labelOf(new Date(now()))) {
      const c = cells.at(-1);
      art.append(s('path', { class: 'in-today-ring', d: box(c.col * pitch[0] - 1, top + c.row * pitch[1] - 1, size[0] + 2, size[1] + 2, r + 1), fill: 'none' }));
    }
    art.append(gap, ring);

    const spot = h('div', { class: 'in-cells', role: 'slider', tabindex: 0, 'data-keep': `cells-${kind}`, 'aria-label': label, 'aria-roledescription': 'heatmap', 'aria-describedby': summary.id, 'aria-valuemin': 1, 'aria-valuemax': cells.length || 1 }, art);
    const strip = isYear ? h('div', { class: 'in-cal', tabindex: '-1' }, spot) : spot;
    const names = side > 0 && h('div', { class: 'in-side', 'aria-hidden': 'true' }, [0, 2, 4, 6].map((x) => h('span', { text: weekday(x, 'short').replace(/\.$/, ''), vars: { '--y': `${top + x * 13}px` } })));
    const el = h('div', { class: `in-map ${kind}${isYear ? ' year' : ''}` });
    el.append(...[names, strip].filter(Boolean));
    if (isYear) strip.addEventListener('scroll', () => el.classList.toggle('more-before', strip.scrollLeft > 4), { passive: true });

    const mark = (i) => {
      const c = cells[i];
      const around = (by) => (c ? box(c.col * pitch[0] - by, top + c.row * pitch[1] - by, size[0] + 2 * by, size[1] + 2 * by, r + by) : '');
      gap.setAttribute('d', around(0));
      ring.setAttribute('d', around(1.25));
    };
    const speak = (i) => { spot.setAttribute('aria-valuenow', i + 1); spot.setAttribute('aria-valuetext', words(i)); };
    let hovered = -1;
    const find = (e) => {
      const b = art.getBoundingClientRect();
      const k = b.width / (w + 4) || 1;                  // the sidebar may be scaled in the preview
      const col = Math.floor(((e.clientX - b.left) / k - 2 + (pitch[0] - size[0]) / 2) / pitch[0]);
      const row = Math.floor(((e.clientY - b.top) / k - 2 - top + (pitch[1] - size[1]) / 2) / pitch[1]);
      return col < 0 || row < 0 || row > 99 ? -1 : at.get(col * 100 + row) ?? -1;
    };
    spot.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      const i = find(e);
      if (i === hovered) return;
      hovered = i;
      if (i < 0) settle(); else { tell(kind, i); mark(i); }
    });
    spot.addEventListener('pointerleave', () => { if (hovered >= 0) { hovered = -1; settle(); } });
    spot.addEventListener('click', (e) => { const i = find(e); if (i >= 0) { choose(kind, i); speak(i); } });
    spot.addEventListener('focus', () => { if (spot.matches(':focus-visible')) { const i = start(); choose(kind, i); speak(i); } });
    spot.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const from = start();
      const to = step(e.key, from);
      if (to === undefined || !cells.length) return;
      e.preventDefault();
      const i = to < 0 || to >= cells.length ? (e.key.startsWith('Page') ? Math.max(0, Math.min(cells.length - 1, to)) : from) : to;
      choose(kind, i);
      speak(i);
      if (isYear) {
        const x = cells[i].col * pitch[0];
        if (x < strip.scrollLeft + 26) strip.scrollLeft = x - 26;
        else if (x > strip.scrollLeft + strip.clientWidth - 39) strip.scrollLeft = x - strip.clientWidth + 39;
      }
    });
    if (cells.length) speak(Math.min(start(), cells.length - 1));
    return { kind, el, mark };
  }

  /** The heatmap's figures in rows, for whoever would rather read than look. */
  function tableView(got, days, note) {
    const cost = (x) => (known(x.spent) ? money(x.spent) : '–');
    const table = (caption, first, rows) => h('table', { class: 'in-table' }, h('caption', { text: caption }),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col', text: first }), h('th', { scope: 'col', text: 'Tokens' }), h('th', { scope: 'col', text: 'At API prices' }))),
      h('tbody', {}, rows.map(([name, x]) => h('tr', {}, h('th', { scope: 'row', text: name }), h('td', { text: tokens(x.tokens) }), h('td', { text: cost(x) })))));
    const add = (list) => list.reduce((t, x) => ({ tokens: t.tokens + (x.tokens ?? 0), spent: known(x.spent) ? (t.spent ?? 0) + x.spent : t.spent }), { tokens: 0, spent: null });
    const used = days.filter((x) => x.known && isUsed(x)).reverse();
    const idle = days.filter((x) => x.known).length - used.length;
    const yearShown = range() === 'year';
    const hours = got.hours ?? [];
    return [
      h('div', { class: 'in-foot top' }, note, h('button', { type: 'button', class: 'in-link', 'data-keep': 'table', text: 'Heatmap', 'aria-label': 'Show as heatmap', onclick: () => { asTable = false; render(data, { quiet: true }); } })),
      table('Days', 'Day', used.map((x) => [dayText(x.date, { weekday: 'short', day: 'numeric', month: 'short', ...(yearShown && !x.date.startsWith(String(new Date(now()).getFullYear())) && { year: '2-digit' }) }), x])),
      idle > 0 && h('p', { class: 'in-note', text: `Nothing used on ${idle} other ${plural(idle, 'day')}.` }),
      hours.length === 7 && table('Weekdays', 'Weekday', hours.map((r, i) => [weekday(i, 'long'), add(r)])),
      hours.length === 7 && table('Hours', 'Hour', Array.from({ length: 24 }, (_, c) => [hourSpan(c), add(hours.map((r) => r[c]))]).filter(([, x]) => isUsed(x))),
    ];
  }

  /* ---------- models */

  function modelsView(got, days) {
    const list = (got.models ?? []).filter(isUsed);
    const total = got.totals?.tokens ?? 0;
    const spent = spentOf(got);
    const byMoney = unit === 'money';
    const isPriced = (m) => m.priced !== false && known(m.spent);
    const value = (m) => (byMoney ? (isPriced(m) ? m.spent : -1) : m.tokens);
    list.sort((a, b) => value(b) - value(a) || b.tokens - a.tokens);
    const whole = list.reduce((t, m) => t + Math.max(0, value(m)), 0);
    const head = h('div', { class: 'in-read' }, h('div', { class: 'in-read-text' },
      h('p', { class: 'in-read-main' }, byMoney ? [h('strong', { text: spent === null ? 'No price known' : money(spent) }), spent !== null && h('span', { class: 'in-dim', text: ` ${priceWords(got)}` })] : h('strong', { text: `${tokens(total)} tokens` })),
      h('p', { class: 'in-read-sub', text: spanText(days) })), unitSwitch());
    if (!list.length) return [head, h('div', { class: 'in-empty' }, h('p', { text: `Nothing used in this ${range()}.` })), demoNote()];
    const MANY = 8;
    const shown = allModels || list.length <= MANY + 1 ? list : list.slice(0, MANY);
    const several = new Set(list.map((m) => m.providerId)).size > 1;
    const rows = h('ul', { class: 'in-models' }, shown.map((m) => {
      const p = provider(m.providerId);
      const share = whole > 0 ? Math.max(0, value(m)) / whole : 0;
      const name = m.title || m.model;
      const flag = byMoney && !isPriced(m);
      const bar = s('svg', { class: 'in-share', viewBox: `0 0 ${W} 5`, width: W, height: 5, 'aria-hidden': 'true' }, s('path', { d: box(0, 0, W, 5, 2.5), fill: '#1c1c1f' }), share > 0 && s('path', { d: box(0, 0, Math.max(3, share * W), 5, 2.5), fill: colorOf(m.providerId) }));
      return h('li', {},
        h('div', { class: 'in-model' }, several && h('span', { class: 'in-icon', vars: { '--color': colorOf(m.providerId) } }, providerIcon(p?.icon ?? 'generic'), h('span', { class: 'in-sr', text: nameOf(m.providerId) })),
          h('span', { class: 'in-model-name', text: name, title: m.model }), h('span', { class: 'in-num in-share-text', text: flag ? '–' : shareText(share, locale) })),
        bar,
        h('p', { class: 'in-model-sub' }, `${tokens(m.tokens)} tokens · `, isPriced(m) ? money(m.spent) : h('span', { class: 'in-flag', text: 'price not known' })));
    }));
    const more = shown.length < list.length && h('button', { type: 'button', class: 'in-link in-more', 'data-keep': 'more', text: `Show ${list.length - shown.length} more`, onclick: () => { allModels = true; render(data, { quiet: true }); body.querySelectorAll('.in-models li')[MANY]?.scrollIntoView({ block: 'nearest' }); } });
    const t = got.totals ?? {};
    const kinds = [['Input', t.input], ['Output', t.output], ['Cache read', t.cacheRead], ['Cache write', t.cacheWrite]];
    return [head, rows, more,
      kinds.every(([, v]) => known(v)) && h('dl', { class: 'in-kinds' }, kinds.map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: tokens(v) })))),
      priceNote(got), demoNote()];
  }

  /* ---------- lifecycle */

  function show(next) {
    if (next === view) return;
    view = next;
    picked = null;
    calendarScroll = null;
    asTable = false;
    allModels = false;
    scroller.scrollTop = 0;
    load();
  }

  /** view: 'recap' | 'heatmap' | 'models'; providerId: null or 'all' for every tool. Resolves when the figures are on the screen. */
  function open({ view: v, providerId: id, range: r } = {}) {
    const wasOpen = isOpen;
    if (RANGES[v]) view = v; else if (!wasOpen) view = 'recap';
    if (id !== undefined || !wasOpen) providerId = !id || id === 'all' ? null : id;
    if (RANGES[view].includes(r)) ranges[view] = r;
    picked = null;
    calendarScroll = null;
    asTable = false;
    allModels = false;
    data = null;
    isOpen = true;
    scroller.scrollTop = 0;
    const done = load({ asked: true });
    lastHeight = height();
    updateFade();
    return done;
  }

  function close() {
    round += 1;
    isOpen = false;
    for (const t of [slowTimer, staleTimer, refreshTimer]) clearTimeout(t);
    refreshTimer = 0;
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }
  function requestClose() { close(); onClose(); }

  const looks = () => JSON.stringify([settings().theme, providers().map((p) => [p.id, p.name, p.icon, p.color, p.enabled, p.plan])]);

  /** New figures are fetched at most every 15 seconds, and nothing moves when they come in. New colours show at once. */
  function update(snapshot) {
    snapMode = snapshot?.mode ?? snapMode;
    meet(snapshot);
    if (isOpen && (settings().mode ?? snapMode) !== mode) { load(); return; }
    if (isOpen && data && looks() !== drawn) render(data, { quiet: true });
    if (!isOpen || refreshTimer) return;
    const wait = Math.max(0, loadedAt + 15000 - now());
    refreshTimer = setTimeout(() => { refreshTimer = 0; if (isOpen) { for (const k of cache.keys()) if (k !== keyOf()) cache.delete(k); load({ quiet: true }); } }, wait);
  }

  root.classList.add('insights');
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    requestClose();
  });
  scroller.addEventListener('scroll', updateFade, { passive: true });
  root.replaceChildren(header, filters, scroller, live);
  const observer = new ResizeObserver(notifySize);
  for (const el of [root, content, filters]) observer.observe(el);

  return { open, close, update, height, focus: () => tabs.querySelector('[aria-selected=true]')?.focus({ preventScroll: true }), requestClose };
}
