// The settings panel. The sidebar draws the black silhouette; this file only fills it.
// Everything edits a draft; nothing reaches the main process before "Save changes",
// except API keys, which go straight to setSecret and are never part of the settings object.
import {
  CURRENCIES, MAX_PROVIDERS, MAX_RAIL, MONEYLESS_KINDS, PROVIDER_PRESETS, SECRET_KINDS, normalizeSettings,
} from '../../shared/defaults.js';
import { THEMES, applyTheme, contrast, normalizeTheme, themeVars, themed } from '../../shared/themes.js';
import { providerIcon } from '../parts/icons.js';

/* ------------------------------------------------------------------ pure logic */

export const RATE_FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
/** What a tool can be coloured in: the stock colours of themes.js, which every theme draws in its own way. */
export const SWATCHES = [
  ['Violet', '#a78bfa'], ['Coral', '#e8636f'], ['Mint', '#4ff0b7'], ['Blue', '#6cb6ff'],
  ['Orange', '#f0a35e'], ['Yellow', '#ffd166'], ['Silver', '#c4c4cc'],
];
/** What "Restore defaults" sets back. Providers, prices, currency and usage data are not a matter of taste and stay. */
const RESTORED = [
  'theme', 'place', 'edge', 'offsetY', 'displayId', 'notchWidth', 'collapse', 'ringLabel', 'period', 'click', 'gestures', 'codeStates',
  'hotkey', 'promptHotkey', 'boardHotkey', 'launchAtLogin', 'notifications', 'updates', 'warnAt', 'recap',
];
/** The one line on what is kept of projects. Said wherever they can be switched on. */
export const PROJECTS_KEPT = 'Kept, only on this Mac: folders, and tokens per day, tool and model, plus the names, colours and budgets you set. Never session titles or prompts.';
const SHORTCUTS = { hotkey: 'This one opens and closes EdgeMeter.', promptHotkey: 'This one opens the quick prompt.', boardHotkey: 'This one shows your projects.' };
const PERIOD_NAMES = { today: 'Today', '7d': '7 days', '30d': '30 days', month: 'Month' };
const PERIOD_IN_TEXT = { today: 'today', '7d': 'in the last 7 days', '30d': 'in the last 30 days', month: 'this month' };
const PERIOD_BUDGET = { today: 'today’s budget', '7d': 'the 7-day budget', '30d': 'the 30-day budget', month: 'this month’s budget' };
export const CLI_KINDS = ['claude-code', 'codex', 'gemini-cli'];
const TOOL_NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
/** Counts credits, not money: never in a sum, a table or a sentence about amounts. */
const moneyless = (x) => MONEYLESS_KINDS.includes(x.kind);

/** Valid settings; the theme also where defaults.js does not know it. */
export const readSettings = (raw, options) => ({ ...normalizeSettings(raw, options), theme: normalizeTheme(raw?.theme) });

export const clone = (v) => structuredClone(v);

export function isEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => Object.hasOwn(b, k) && isEqual(a[k], b[k]));
}

/** Three-way merge per top-level key: what the user changed stays, everything else follows `incoming`. */
export function rebase(base, draft, incoming) {
  const out = clone(incoming);
  for (const k of Object.keys(draft)) if (!isEqual(draft[k], base[k])) out[k] = clone(draft[k]);
  return out;
}

export function moveItem(list, from, to) {
  const out = list.slice();
  if (from < 0 || from >= out.length) return out;
  out.splice(Math.max(0, Math.min(out.length - 1, to)), 0, ...out.splice(from, 1));
  return out;
}

const separators = new Map();
function separatorsOf(locale) {
  if (!separators.has(locale)) {
    const parts = new Intl.NumberFormat(locale, { numberingSystem: 'latn' }).formatToParts(1234567.8);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    separators.set(locale, { group: get('group') ?? ',', decimal: get('decimal') ?? '.' });
  }
  return separators.get(locale);
}

/**
 * Reads what people type: "2,50", "2.50", "1.234,56", "1,234.56", "€ 3", "1.2M" (with suffix: true).
 * One separator is a decimal separator, unless it is the locale's own thousands separator followed by exactly
 * three digits ("1.250" is 1250 in German); with grouping: false it is always a decimal separator.
 * Returns null for blank text and NaN for anything that is not a number.
 */
export function parseNumber(text, { locale = 'en-US', grouping = true, suffix = false } = {}) {
  let s = String(text ?? '').replace(/[\s\u00a0\u202f'’]/g, '');
  if (s === '') return null;
  s = s.replace(/^(\p{Sc}|[A-Z]{3}(?=[\d.,]))/u, '').replace(/(\p{Sc}|%|(?<=\d)[A-Z]{3})$/u, '');
  let factor = 1;
  if (suffix) {
    const m = /^(.*\d)([kmb])$/i.exec(s);
    if (m) { s = m[1]; factor = { k: 1e3, m: 1e6, b: 1e9 }[m[2].toLowerCase()]; }
  }
  const negative = /^[-−]/.test(s);
  if (negative) s = s.slice(1);
  if (!/^(\d+([.,]\d*)*|[.,]\d+)$/.test(s)) return NaN;
  const marks = s.match(/[.,]/g) ?? [];
  const last = marks.at(-1);
  let decimal = null;
  if (marks.length === 1) {
    const [head, tail] = s.split(last);
    const thousands = grouping && factor === 1 && tail.length === 3 && /^[1-9]\d{0,2}$/.test(head)
      && separatorsOf(locale).group === last;
    decimal = thousands ? null : last;
  } else if (marks.length > 1) {
    const kinds = new Set(marks);
    if (kinds.size === 2) {
      if (marks.filter((m) => m === last).length > 1) return NaN;
      decimal = last;
    }
  }
  const [whole, fraction = ''] = decimal ? [s.slice(0, s.lastIndexOf(decimal)), s.slice(s.lastIndexOf(decimal) + 1)] : [s];
  if (/[.,]/.test(whole) && !/^\d{1,3}([.,]\d{2,3})*[.,]\d{3}$/.test(whole)) return NaN;
  const n = Number(`${whole.replace(/[.,]/g, '') || 0}.${fraction || 0}`) * factor;
  return negative ? -n : factor === 1 ? n : Math.round(n * 1e6) / 1e6;
}

/** A number as it stands in an input, in a form that parseNumber reads back in the same locale. */
export function formatInput(value, { locale = 'en-US', decimals = 2, grouping = false } = {}) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return new Intl.NumberFormat(locale, {
    useGrouping: grouping, numberingSystem: 'latn', maximumFractionDigits: decimals,
    minimumFractionDigits: decimals >= 2 && !Number.isInteger(value) ? 2 : 0,
  }).format(value);
}

export function currencySymbol(currency, locale) {
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency').value;
  } catch { return currency; }
}

export function formatMoney(value, currency, locale) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const opts = { style: 'currency', currency, currencyDisplay: 'narrowSymbol' };
  if (abs >= 9999.5) {
    // "€12.8K": a fixed K/M/B, because "compact" turns into words such as "12,8 Tsd. €" in some languages.
    const [div, unit] = abs >= 999.95e6 ? [1e9, 'B'] : abs >= 999.95e3 ? [1e6, 'M'] : [1e3, 'K'];
    const parts = new Intl.NumberFormat(locale, { ...opts, minimumFractionDigits: 0, maximumFractionDigits: 1 }).formatToParts(value / div);
    const last = parts.findLastIndex((x) => x.type === 'integer' || x.type === 'fraction');
    return parts.map((x, i) => (i === last ? x.value + unit : x.value)).join('');
  }
  if (abs >= 1000) Object.assign(opts, { minimumFractionDigits: 0, maximumFractionDigits: 0 });
  try {
    if (abs > 0 && abs < 0.01) return `<${new Intl.NumberFormat(locale, opts).format(0.01)}`;
    return new Intl.NumberFormat(locale, opts).format(value);
  } catch { return `${value.toFixed(2)} ${currency}`; }
}

export function formatTokens(value, locale) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const [div, unit] = value >= 999.5e6 ? [1e9, 'B'] : value >= 999.5e3 ? [1e6, 'M'] : value >= 1000 ? [1e3, 'K'] : [1, ''];
  const n = value / div;
  return new Intl.NumberFormat(locale, { maximumFractionDigits: unit && n < 99.95 ? 1 : 0 }).format(n) + unit;
}

export function formatPercent(value, locale) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  if (value > 0 && value < 1) return `<${new Intl.NumberFormat(locale, { style: 'percent' }).format(0.01)}`;
  const text = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 });
  return value >= 999.5 ? `>${text.format(9.99)}` : text.format(value / 100);
}

const usd = (value, locale) => (Number.isFinite(value)
  ? new Intl.NumberFormat(locale, {
    style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(value) : '–');

/* Physical key -> Electron key name. macOS registers global shortcuts by physical position, so `code`
   is right even on a German layout, and Option+E never turns into a dead accent. */
const KEY_NAMES = {
  Space: 'Space', Enter: 'Return', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab',
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown',
  Minus: '-', Equal: '=', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
  BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
  NumpadDecimal: 'numdec', NumpadAdd: 'numadd', NumpadSubtract: 'numsub', NumpadMultiply: 'nummult', NumpadDivide: 'numdiv',
};
const MOD_CODES = /^(Alt|Control|Shift|Meta|OS)(Left|Right)?$|^(CapsLock|Fn)$/;
const TAKEN = new Set([...'ACFHMNOPQSTVWXZ', ',', 'Space', 'Tab']);

/** -> { pending: symbols } while only modifiers are down, { error } or { accelerator }. */
export function acceleratorFromEvent(e, platform = 'darwin') {
  const meta = platform === 'darwin' ? 'Command' : 'Super';
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && meta].filter(Boolean);
  const code = e.code || '';
  if (!code || MOD_CODES.test(code)) return { pending: formatHotkey(mods.join('+')) };
  let key = KEY_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) key = code[3];
  else if (/^Digit\d$/.test(code)) key = code[5];
  else if (/^Numpad\d$/.test(code)) key = `num${code[6]}`;
  else if (/^F([1-9]|1\d|2[0-4])$/.test(code)) key = code;
  if (!key) return { error: 'That key can’t be used in a shortcut.' };
  const strong = mods.some((m) => m !== 'Shift');
  if (!strong && !/^F\d+$/.test(key)) return { error: 'Add ⌘, ⌥ or ⌃ to the key.' };
  if (mods.length === 1 && mods[0] === 'Command' && TAKEN.has(key)) {
    return { error: `${formatHotkey(`Command+${key}`)} is already used across macOS. Add ⌥ or ⌃.` };
  }
  return { accelerator: [...mods, key].join('+') };
}

const MOD_ORDER = ['Control', 'Alt', 'Shift', 'Command'];
const SYMBOLS = {
  Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘', Up: '↑', Down: '↓', Left: '←', Right: '→', Return: '↩',
  Backspace: '⌫', Delete: '⌦', Tab: '⇥', numdec: 'Num .', numadd: 'Num +', numsub: 'Num −', nummult: 'Num ×', numdiv: 'Num ÷',
};
const MOD_ALIASES = {
  cmd: 'Command', command: 'Command', commandorcontrol: 'Command', cmdorctrl: 'Command', super: 'Command', meta: 'Command',
  ctrl: 'Control', control: 'Control', alt: 'Alt', option: 'Alt', shift: 'Shift',
};
/** "Alt+Command+E" -> "⌥⌘E". `labels` maps US key names to what is printed on this keyboard (Y/Z on QWERTZ). */
export function formatHotkey(accelerator, labels = {}) {
  if (!accelerator) return '';
  const parts = accelerator.split('+').map((p) => MOD_ALIASES[p.toLowerCase()] ?? p);
  const mods = MOD_ORDER.filter((m) => parts.includes(m));
  const keys = parts.filter((p) => !MOD_ORDER.includes(p)).map((k) => SYMBOLS[k] ?? labels[k] ?? k.replace(/^num(\d)$/, 'Num $1'));
  return mods.map((m) => SYMBOLS[m]).join('') + keys.join('');
}

/** Why a feed address can't be used, or null. */
export function sourceProblem(text) {
  const s = (text ?? '').trim();
  if (!s) return 'Enter a web address or a file path.';
  if (s.startsWith('/')) return s.length > 1 ? null : 'Enter the full path to a JSON file.';
  let url;
  try { url = new URL(s); } catch { return 'Use https://… or a full path like /Users/me/usage.json.'; }
  if (url.protocol === 'https:' && url.hostname) return null;
  if (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return null;
  return url.protocol === 'http:' ? 'Use https:// so the feed can’t be read on the way.' : 'Use https://… or a full path starting with /.';
}

const listText = (items) => new Intl.ListFormat('en', { type: 'conjunction' }).format(items);

/** The sentence under the segmented controls: what the chosen combination really shows. */
export function explain(s) {
  const shown = s.providers.filter((p) => p.enabled).slice(0, MAX_RAIL);
  const on = shown.filter((p) => !moneyless(p));
  const credits = shown.find(moneyless);
  if (credits && !on.length) return `The ring of ${credits.name || 'Higgsfield'} shows the credits that are left.`;
  if (!on.length) return 'No provider is switched on, so there is nothing to show yet.';
  const kinds = new Set(on.map((p) => (CLI_KINDS.includes(p.kind) ? 'cli' : p.kind === 'feed' ? 'feed' : 'api')));
  const from = listText([
    kinds.has('cli') && 'the logs on this Mac', kinds.has('api') && 'your API accounts', kinds.has('feed') && 'your own feeds',
  ].filter(Boolean));
  const source = {
    live: `Real usage from ${from}`, manual: 'The amounts you enter for each provider', demo: 'Made-up sample numbers, not your usage',
  }[s.mode];
  // Demo numbers bring their own budgets, and a feed can name one.
  const plans = s.mode === 'live' ? on.filter((p) => p.ringSource === 'plan').length : 0;
  const open = s.mode === 'demo' ? 0
    : on.filter((p) => !p.budget && !(s.mode === 'live' && (p.ringSource === 'plan' || p.kind === 'feed'))).length;
  if (open === on.length && s.ringLabel !== 'tokens') {
    return `${source}. No budget is set, so each ring only shows the money spent ${PERIOD_IN_TEXT[s.period]}.`;
  }
  const share = plans + open === on.length ? 'the share of its plan limit used'
    : `the share of ${PERIOD_BUDGET[s.period]}${plans ? ' or plan limit' : ''} used`;
  const what = {
    percent: `Each ring shows ${share}.${open ? ' Without a budget it shows the amount.' : ''}`,
    money: `Each ring shows the money spent ${PERIOD_IN_TEXT[s.period]} and ${share}.`,
    tokens: `Each label shows the tokens used ${PERIOD_IN_TEXT[s.period]}.`,
  }[s.ringLabel];
  return `${source}. ${what}`;
}

const dateText = (iso, locale) => {
  const d = new Date(typeof iso === 'string' && iso.length === 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' }).format(d).replaceAll(' ', '\u00a0');
};

/** Paid by the month: what its tokens would cost at API prices is then neither spent nor left. */
export const isFlat = (provider) => !!provider && (!!provider.plan || provider.ringSource === 'plan');

/** The notes under the cost table: where the figures come from, then what they mean on a flat plan. */
export function costNotes(snap, locale) {
  if (!snap) return [];
  snap = { ...snap, items: snap.items.filter((i) => !moneyless(i)) };
  if (snap.mode === 'demo') return ['Sample numbers, not your usage.'];
  if (snap.mode === 'manual') return ['These are the amounts you entered by hand.'];
  const when = { today: 'Today', '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month' }[snap.period];
  const shown = snap.items.filter((i) => !['error', 'setup'].includes(i.status));
  if (!shown.length) return [`${when}. No provider could be read.`];
  const estimated = shown.filter((i) => i.estimated);
  const billed = shown.filter((i) => !i.estimated);
  const names = (list) => listText([...new Set(list.map((i) => i.name))]);
  const byTokens = `estimated from tokens at API prices${snap.pricesAsOf ? ` of ${dateText(snap.pricesAsOf, locale)}` : ''}`;
  let text = !billed.length ? `${when}, ${byTokens}.`
    : !estimated.length ? `${when}, as reported by ${billed.length > 1 ? 'the providers' : names(billed)}.`
      : `${when}. ${names(estimated)}: ${byTokens}. ${names(billed)}: as reported by the provider${billed.length > 1 ? 's' : ''}.`;
  if (snap.currency !== 'USD' && snap.fx?.rate) {
    const rate = new Intl.NumberFormat(locale, { maximumSignificantDigits: 4 }).format(snap.fx.rate);
    const src = snap.fx.source === 'override' ? 'your own rate'
      : `${snap.fx.source === 'ecb' ? 'ECB' : 'built-in rate'}${snap.fx.asOf ? `, ${dateText(snap.fx.asOf, locale)}` : ''}`;
    text += ` $1 = ${rate} ${snap.currency} (${src}).`;
  }
  return estimated.some((i) => CLI_KINDS.includes(i.kind))
    ? [text, 'On a flat plan you don’t pay this. It is what the same usage would cost through the API.'] : [text];
}

export const cleanError = (e) => String(e?.message ?? e ?? '').replace(/^Error invoking remote method '[^']*':\s*/, '').replace(/^(\w*Error):\s*/, '').slice(0, 160);

/** A name from outside in one line: characters nobody can see are written out, so that two names that look alike are not the same. */
export const legible = (text) => String(text ?? '').replace(/[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]/gu, (c) => `⟨${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`);

/* ------------------------------------------------------------------ DOM helpers */

let uid = 0;
export const nextId = (p = 'st') => `${p}-${++uid}`;

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'vars') for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

export const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

const SVG = 'http://www.w3.org/2000/svg';
const GLYPHS = {
  close: { d: ['M5 5l10 10M15 5L5 15'], w: 1.6 },
  check: { d: ['M4.5 10.5l3.7 3.7 7.3-8'], w: 1.9 },
  triangle: { fill: 'M6.5 4.6v10.8a.6.6 0 0 0 .93.5l8.1-5.4a.6.6 0 0 0 0-1L7.43 4.1a.6.6 0 0 0-.93.5z' },
  grip: { fill: 'M7 4.2h.01M13 4.2h.01M7 10h.01M13 10h.01M7 15.8h.01M13 15.8h.01', dots: true },
  chevron: { d: ['M7.5 5l5 5-5 5'], w: 1.6 },
  plus: { d: ['M10 4.5v11M4.5 10h11'], w: 1.6 },
  folder: { d: ['M3 6.2c0-.8.6-1.4 1.4-1.4h3l1.7 1.8h6.5c.8 0 1.4.6 1.4 1.4v6c0 .8-.6 1.4-1.4 1.4H4.4c-.8 0-1.4-.6-1.4-1.4z'], w: 1.4 },
  enter: { d: ['M10 15.6V4.8M5.4 9.2L10 4.6l4.6 4.6'], w: 1.8 },
};
export function svg(name) {
  const g = GLYPHS[name];
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', '0 0 20 20');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', `st-svg st-svg-${name}`);
  for (const d of g.d ?? [g.fill]) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', d);
    if (g.fill && !g.dots) p.setAttribute('fill', 'currentColor');
    else {
      p.setAttribute('fill', 'none');
      p.setAttribute('stroke', 'currentColor');
      p.setAttribute('stroke-width', g.dots ? 2.4 : g.w);
      p.setAttribute('stroke-linecap', 'round');
      p.setAttribute('stroke-linejoin', 'round');
    }
    el.append(p);
  }
  return el;
}

/** A tiny screen with the sidebar where it will be. */
function screenDrawing(where) {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', '0 0 34 22');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', 'st-screen');
  const parts = {
    frame: 'M4 .75h26A3.25 3.25 0 0 1 33.25 4v14A3.25 3.25 0 0 1 30 21.25H4A3.25 3.25 0 0 1 .75 18V4A3.25 3.25 0 0 1 4 .75z',
    shape: {
      right: 'M33.25 5h-3a2.5 2.5 0 0 0-2.5 2.5v7a2.5 2.5 0 0 0 2.5 2.5h3z',
      left: 'M.75 5h3a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5h-3z',
      notch: 'M10.5.75v3a2.5 2.5 0 0 0 2.5 2.5h8a2.5 2.5 0 0 0 2.5-2.5v-3z',
    }[where],
  };
  for (const [name, d] of Object.entries(parts)) {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('class', name);
    p.setAttribute('d', d);
    el.append(p);
  }
  return el;
}

/** Three rings in the colours of a theme. */
function miniRings(colors) {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', '0 0 50 14');
  el.setAttribute('aria-hidden', 'true');
  el.setAttribute('class', 'st-mini');
  [0.38, 0.74, 0.55].forEach((share, i) => {
    for (const [stroke, dash] of [['#2b2b2e', null], [colors[i], `${share} 1`]]) {
      const c = document.createElementNS(SVG, 'circle');
      const at = 7 + i * 18;
      for (const [k, v] of Object.entries({ cx: at, cy: 7, r: 5.6, fill: 'none', stroke, 'stroke-width': 2.3, 'stroke-linecap': 'round', pathLength: 1, transform: `rotate(-90 ${at} 7)` })) c.setAttribute(k, v);
      if (dash) c.setAttribute('stroke-dasharray', dash);
      el.append(c);
    }
  });
  return el;
}

/** Two lines of code with one word of most kinds. */
function codeSample() {
  const line = (...parts) => h('div', {}, parts.map(([kind, text]) => (kind ? h('span', { vars: { color: `var(--code-${kind})` }, text }) : document.createTextNode(text))));
  return h('div', { class: 'st-code', 'aria-hidden': 'true' },
    line(['command', 'git'], ['', ' commit '], ['flag', '-m'], ['', ' '], ['string', '"Tidy up"'], ['', ' '], ['path', 'src/app.js']),
    line(['keyword', 'const'], ['', ' '], ['variable', 'limit'], ['', ' '], ['operator', '='], ['', ' '], ['number', '80'], ['operator', ';'], ['', ' '], ['comment', '// percent']));
}

/** A colour of the user's own, lifted until a ring in it can be seen on black. */
export const visible = (color) => themeVars({ accent: color })['--accent'];

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
export const EASE = 'cubic-bezier(.22, 1, .36, 1)';

/** Arrow keys and clicks for a group of role=radio elements with a data-value each. */
export function radios(group, onPick) {
  const items = () => [...group.querySelectorAll('[role=radio]')];
  group.addEventListener('keydown', (e) => {
    const list = items();
    const at = list.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    const to = step ? (at + step + list.length) % list.length : e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : -1;
    if (at < 0 || to < 0) return;
    e.preventDefault();
    onPick(list[to].dataset.value);
    items()[to].focus();
  });
  group.addEventListener('click', (e) => {
    const b = e.target.closest('[role=radio]');
    if (b) onPick(b.dataset.value);
  });
}

/* ---------------------------------------------------------------------- panel */

/**
 * mountSettings(root, { edge, getSnapshot, onDirty, onClose, onWelcome?, onInsights?, onMcp?, onBoard?, onPreview?, locale? })
 *   -> { open(state), close(), update(snapshot), isDirty(), height(), requestClose(), focus(), destroy() }
 * Fires `settings:resize` ({ detail: { height } }) on root whenever the natural height changes.
 * onWelcome() / onInsights() are called instead of onClose() when the user asks for "Payment and plan" or "Open insights";
 * without them there is no such link. onPreview(settings) is called with the unsaved settings when another theme is tried out,
 * onPreview(null) when that is over (saved, discarded or closed) and the saved theme counts again. Without it only the panel recolours. Bridge functions and settings that came after 1.0 may be missing: what needs them is then not offered.
 */
export function mountSettings(root, {
  edge, getSnapshot = () => null, onDirty = () => {}, onClose = () => {}, onWelcome = null, onInsights = null, onMcp = null, onBoard = null, onPreview = null, locale = navigator.language || 'en-US',
}) {
  let base = readSettings({}, { locale });
  let draft = clone(base);
  let snap = null;
  let secrets = {};
  let secretProblems = {};
  let login = null;
  let toolFiles = {};              // settings files of tools that are not in the usual place: { [tool]: '~/work/settings.json' }
  let permissions = null;          // { [tool]: { state, message, note } }
  let openers = null;              // what a click on a ring can open: [{ type, target, label }], null = not asked yet
  let notch = null;                // { width, height, real }: the notch of the display, or the tab in its place
  let limits = null;               // Claude plan limits: 'off' | 'on' | 'broken', null = the bridge does not know them
  const standard = new Map();      // model -> standard prices seen so far, to show again after a reset
  let displays = [];
  let platform = 'darwin';
  let version = '';
  let newer = { state: 'none' }; // a new version of EdgeMeter
  let hotkeyOk = true;
  let promptHotkeyOk = true;
  let boardHotkeyOk = true;
  let higgsfield = null;           // { state, message, host } of the sign-in, null = the bridge does not know it
  let rules = null;                // what the tools always allow because EdgeMeter wrote it: [{ id, tool, text, where, file, at }], null = not asked yet
  let rulesProblem = '';
  let keyLabels = {};
  let isOpen = false;
  let saving = null;
  let wasDirty = false;
  let lastHeight = 0;
  let pendingAsk = null;
  let savedTimer = 0;
  let previewing = '';             // the theme the host was last asked to show, '' = the saved one
  let cancelRecording = () => {};
  const pendingKeys = new Map();   // provider id -> typed, unsaved key; never copied into the draft
  const fields = new Set();        // text fields that can hold something invalid
  const syncers = new Set();       // functions that show the draft and the snapshot in the DOM
  const regions = new Set();       // disclosure bodies, for the height calculation

  /* ---------- draft */

  const settingsDirty = () => !isEqual(draft, base);
  const isDirty = () => settingsDirty() || pendingKeys.size > 0 || [...fields].some((f) => f.stray());

  function edit(fn) {
    fn?.(draft);
    if (pendingAsk) hideAsk();
    setMessage('');
    sync();
  }

  let syncing = false;
  function sync(force = false) {
    if (syncing) return;
    syncing = true;
    try { for (const s of [...syncers]) s(force); } finally { syncing = false; }
    showTheme();
    const dirty = isDirty();
    if (dirty !== wasDirty) { wasDirty = dirty; onDirty(dirty); }
    showSaveState();
    notifySize();
  }

  /* ---------- colours */

  const paintOf = (color) => themed(color, draft.theme);

  function showTheme(show = isOpen && !isEqual(draft.theme, base.theme)) {
    const now = show ? JSON.stringify(draft.theme) : '';
    if (now === previewing) return;
    previewing = now;
    if (onPreview) onPreview(show ? clone(draft) : null); else applyTheme(root, show ? draft.theme : base.theme);
  }

  /** A round swatch that opens the system's colour picker. get() is null while no own colour is in use. */
  function colourInput({ label, get, set, start }) {
    const input = h('input', { type: 'color', 'aria-label': label });
    const el = h('span', { class: 'st-own', title: label }, svg('plus'), input);
    input.addEventListener('input', () => edit(() => set(input.value)));
    // The picker reports no change for the colour it already shows, but a click on it means it all the same.
    input.addEventListener('change', () => edit(() => set(input.value)));
    bind(() => {
      const own = get();
      el.classList.toggle('on', own !== null);
      el.style.setProperty('--swatch', own ?? 'transparent');
      const value = own ?? start();
      if (input.value !== value && document.activeElement !== input) input.value = value; // the open picker keeps what was picked
      input.setAttribute('aria-label', own === null ? label : `${label}, in use`);
    });
    return el;
  }

  /* ---------- height */

  function height() {
    if (!root.offsetWidth) return lastHeight;
    let total = header.offsetHeight + content.offsetHeight + footer.offsetHeight;
    for (const r of regions) {
      if (!r.animation || !r.el.offsetParent) continue;
      let up = r.parent;
      while (up && !(up.animation && !up.open)) up = up.parent;
      if (!up) total += (r.open ? r.inner.offsetHeight : 0) - r.el.offsetHeight;
    }
    return Math.ceil(total);
  }

  function notifySize() {
    if (!isOpen || !root.offsetWidth) return;
    updateFade();
    const now = height();
    if (now === lastHeight) return;
    lastHeight = now;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: now } }));
  }

  function updateFade() {
    const rest = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    scroller.classList.toggle('more-below', rest > 2);
    scroller.classList.toggle('more-above', scroller.scrollTop > 2);
  }

  /* ---------- building blocks */

  const live = h('div', { class: 'st-sr', role: 'status', 'aria-live': 'polite' });
  let announceTimer = 0;
  function announce(text) {
    clearTimeout(announceTimer);
    live.textContent = '';
    announceTimer = setTimeout(() => { live.textContent = text; }, 40);
  }

  /** Everything registered while `fn` runs is dropped again by the returned dispose(). */
  function scoped(fn) {
    const before = [fields, syncers, regions].map((s) => new Set(s));
    const value = fn();
    const mine = [fields, syncers, regions].map((s, i) => [...s].filter((x) => !before[i].has(x)));
    return { value, dispose: () => [fields, syncers, regions].forEach((s, i) => mine[i].forEach((x) => s.delete(x))) };
  }
  const bind = (fn) => { syncers.add(fn); fn(true); };

  function region(parent, inner) {
    const el = h('div', { class: 'st-region', hidden: true }, inner);
    const r = { el, inner, parent, open: false, animation: null };
    r.set = (open, animate = true) => {
      if (open === r.open) return;
      const from = el.hidden ? 0 : el.offsetHeight;
      r.animation?.cancel();
      r.animation = null;
      r.open = open;
      el.hidden = false;
      const to = open ? inner.offsetHeight : 0;
      const finish = () => {
        r.animation = null;
        el.classList.remove('moving');
        el.hidden = !r.open;
        notifySize();
      };
      if (!animate || reducedMotion() || !root.offsetWidth) finish();
      else {
        el.classList.add('moving');
        r.animation = el.animate(
          [{ height: `${from}px`, opacity: open ? 0.2 : 1 }, { height: `${to}px`, opacity: open ? 1 : 0 }],
          { duration: 300, easing: EASE },
        );
        const mine = r.animation;
        mine.onfinish = () => { if (r.animation === mine) finish(); };
      }
      notifySize();
    };
    regions.add(r);
    return r;
  }

  /** Scrolls just enough to show what was opened, keeping its header in view. */
  function showOpened(head, r) {
    setTimeout(() => {
      if (!r.open || !head.isConnected) return;
      const view = scroller.getBoundingClientRect();
      const scale = view.height / scroller.offsetHeight || 1;
      const top = (head.getBoundingClientRect().top - view.top) / scale;
      const bottom = (r.el.getBoundingClientRect().bottom - view.top) / scale + 12;
      const by = Math.min(bottom - scroller.clientHeight, top - 8);
      if (by > 4) scroller.scrollBy({ top: by, behavior: reducedMotion() ? 'auto' : 'smooth' });
    }, reducedMotion() ? 0 : 320);
  }

  function disclosure(title, build, { extra, onOpen } = {}) {
    const inner = h('div', { class: 'st-region-in' });
    const r = region(null, inner);
    const id = nextId();
    r.el.id = id;
    const button = h('button', { type: 'button', class: 'st-disclosure', 'aria-expanded': 'false', 'aria-controls': id },
      svg('triangle'), h('span', { class: 'st-disclosure-title', text: title }), extra);
    const toggle = (open = !r.open, animate = true) => {
      button.setAttribute('aria-expanded', String(open));
      if (open) onOpen?.();
      r.set(open, animate);
      if (open && animate) showOpened(button, r);
    };
    button.addEventListener('click', () => toggle());
    inner.append(...[build(r, () => toggle(true, false))].flat().filter(Boolean));
    return { el: h('section', { class: 'st-section' }, button, r.el), toggle };
  }

  function segmented({ label, options, get, set, small, hideLabel }) {
    const id = nextId();
    const group = h('div', {
      class: `st-seg${small ? ' small' : ''}`, role: 'radiogroup', 'aria-labelledby': id, vars: { '--n': options.length },
    }, h('span', { class: 'st-thumb', 'aria-hidden': 'true' }),
    options.map(([value, text]) => h('button', { type: 'button', role: 'radio', 'data-value': value, text })));
    const buttons = [...group.querySelectorAll('button')];
    radios(group, (v) => { if (v !== get()) edit(() => set(v)); });
    bind(() => {
      const at = Math.max(0, options.findIndex(([v]) => v === get()));
      group.style.setProperty('--i', at);
      buttons.forEach((b, i) => { b.setAttribute('aria-checked', String(i === at)); b.tabIndex = i === at ? 0 : -1; });
    });
    const labelEl = h('div', { class: hideLabel ? 'st-sr' : 'st-label', id, text: label });
    return { el: h('div', { class: 'st-group' }, labelEl, group), buttons, group, labelEl };
  }

  function toggleSwitch({ label, labelledby, get, set, color }) {
    const b = h('button', {
      type: 'button', role: 'switch', class: 'st-switch', 'aria-label': labelledby ? null : label, 'aria-labelledby': labelledby,
      onclick: () => edit(() => set(!get())),
    }, h('span', { class: 'st-knob' }));
    bind(() => {
      b.setAttribute('aria-checked', String(!!get()));
      if (color) b.style.setProperty('--on', color());
    });
    return b;
  }

  /**
   * A text or number input that writes valid values to the draft as you type and keeps invalid text where it is.
   * `problem(text)` returns a message or null; errors only show after blur or a save attempt.
   */
  function textField({
    label, hideLabel, get, set, read = (t) => t, write = (v) => v ?? '', problem = () => null, active = () => true,
    placeholder = () => '', suffix, hint, reveal = () => {}, attrs = {}, cls = '',
  }) {
    const id = nextId();
    const noteId = `${id}-note`;
    const input = h('input', { type: 'text', id, class: 'st-input', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': noteId, ...attrs });
    const note = h('div', { class: 'st-hint', id: noteId });
    const suffixEl = suffix && h('span', { class: 'st-suffix' });
    let touched = false;
    let error = null;
    const field = {
      input,
      problem: () => (active() ? problem(input.value) : null),
      stray: () => active() && problem(input.value) !== null && input.value !== write(get()),
      show() { touched = true; paint(); reveal(); input.focus(); },
    };
    function paint() {
      const found = active() ? problem(input.value) : null;
      if (!found) touched = false;
      error = touched ? found : null;
      input.toggleAttribute('aria-invalid', false);
      if (error) input.setAttribute('aria-invalid', 'true');
      const text = error ?? hint?.() ?? '';
      setText(note, text);
      note.classList.toggle('error', !!error);
      note.hidden = !text;
    }
    input.addEventListener('input', () => {
      const ok = problem(input.value) === null;
      edit(() => { if (ok) set(read(input.value)); });
    });
    input.addEventListener('blur', (e) => {
      // A message that pops up while "Save" is being pressed would push the button away from the pointer.
      touched ||= input.value !== '' && !footer.contains(e.relatedTarget);
      if (problem(input.value) === null) input.value = write(get());
      paint();
      notifySize();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } });
    fields.add(field);
    bind((force) => {
      if (force || (document.activeElement !== input && !field.stray())) {
        const text = write(get());
        if (input.value !== text) input.value = text;
      }
      const ph = placeholder();
      if (input.placeholder !== ph) input.placeholder = ph;
      if (suffixEl) setText(suffixEl, suffix());
      paint();
    });
    const box = h('div', { class: 'st-box' }, input, suffixEl);
    const el = h('div', { class: `st-field ${cls}` },
      h('label', { class: hideLabel ? 'st-sr' : 'st-label', for: id, text: label }), box, note);
    return { el, input, field, box, note };
  }

  function numberField({ decimals = 2, grouping = true, tokens = false, min = 0, max = 1e9, required = false, terse = false, get, set, ...rest }) {
    const opts = { locale, grouping, suffix: tokens };
    return textField({
      ...rest,
      get,
      set,
      read: (t) => { const n = parseNumber(t, opts); return n === null ? null : tokens ? Math.round(n) : n; },
      write: (v) => formatInput(v, { locale, decimals, grouping: tokens }),
      problem(t) {
        const n = parseNumber(t, opts);
        if (n === null) return (typeof required === 'function' ? required() : required ? 'Enter a number.' : null);
        if (Number.isNaN(n) && terse) return 'Not a number';
        if (Number.isNaN(n)) return tokens ? 'Enter a number, such as 250000 or 1.2M.' : `Enter a number, such as ${formatInput(2.5, { locale, decimals: 2 })}.`;
        if (n < min) return min === 0 ? 'Can’t be negative.' : `At least ${formatInput(min, { locale, decimals: 6 })}.`;
        return n > max ? `At most ${new Intl.NumberFormat(locale).format(max)}.` : null;
      },
      attrs: { inputmode: 'decimal', ...rest.attrs },
    });
  }

  const row = (label, control, note) => h('div', { class: 'st-row' },
    h('div', { class: 'st-row-main' }, typeof label === 'string' ? h('span', { class: 'st-row-label', text: label }) : label, control), note);

  function select({ label, options, get, set }) {
    const el = h('select', { class: 'st-select', 'aria-label': label });
    let have = null;
    el.addEventListener('change', () => edit(() => set(el.value)));
    bind(() => {
      const list = options();
      if (!isEqual(list, have)) {
        have = list;
        el.replaceChildren(...list.map(([value, text]) => h('option', { value, text })));
      }
      el.value = get();
    });
    return h('div', { class: 'st-select-box' }, el, svg('chevron'));
  }

  /* ---------- header, tabs, footer */

  const tabNames = [['sidebar', 'Sidebar'], ['costs', 'Token costs']];
  let tab = 'sidebar';
  const ids = Object.fromEntries(tabNames.map(([k]) => [k, { tab: nextId('st-tab'), panel: nextId('st-panel') }]));
  const tabButtons = tabNames.map(([key, text]) => h('button', {
    type: 'button', role: 'tab', id: ids[key].tab, class: 'st-tab', 'aria-controls': ids[key].panel, text, onclick: () => showTab(key),
  }));
  const tabList = h('div', {
    class: 'st-tabs', role: 'tablist', 'aria-label': 'Settings',
    onkeydown: (e) => {
      const at = tabNames.findIndex(([k]) => k === tab);
      const to = { ArrowRight: 1 - at, ArrowLeft: 1 - at, Home: 0, End: 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      showTab(tabNames[to][0]);
      tabButtons[to].focus();
    },
  }, tabButtons);
  const closeButton = h('button', { type: 'button', class: 'st-close', 'aria-label': 'Close settings', onclick: () => requestClose() }, svg('close'));
  const header = h('header', { class: 'st-header' }, tabList, closeButton);

  const panels = Object.fromEntries(tabNames.map(([k]) => [k, h('div', { class: 'st-panel', role: 'tabpanel', id: ids[k].panel, 'aria-labelledby': ids[k].tab })]));
  const content = h('div', { class: 'st-content' }, Object.values(panels));
  const scroller = h('div', { class: 'st-scroll' }, content);

  const message = h('div', { class: 'st-message', role: 'alert', hidden: true });
  const saveLabel = h('span', { text: 'Save changes' });
  const saveButton = h('button', { type: 'button', class: 'st-pill', onclick: () => save() }, svg('check'), saveLabel);
  const askText = h('div', { class: 'st-ask-text', id: nextId() });
  const askDiscard = h('button', { type: 'button', class: 'st-pill dark', text: 'Discard', onclick: () => answer(false) });
  const askSave = h('button', { type: 'button', class: 'st-pill', text: 'Save', onclick: () => answer(true) });
  const ask = h('div', { class: 'st-ask', role: 'alertdialog', 'aria-labelledby': askText.id, hidden: true }, askText, h('div', { class: 'st-ask-buttons' }, askDiscard, askSave));
  const footer = h('footer', { class: 'st-footer' }, message, saveButton, ask);

  function showTab(key, animate = true) {
    const changed = key !== tab;
    if (changed) cancelRecording();
    tab = key;
    tabNames.forEach(([k], i) => {
      tabButtons[i].setAttribute('aria-selected', String(k === key));
      tabButtons[i].tabIndex = k === key ? 0 : -1;
      panels[k].hidden = k !== key;
    });
    if (changed) {
      scroller.scrollTop = 0;
      if (animate && !reducedMotion()) {
        panels[key].animate([{ opacity: 0, filter: 'blur(3px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 240, easing: 'ease-out' });
      }
    }
    notifySize();
  }

  function setMessage(text, tone = 'error') {
    setText(message, text);
    message.hidden = !text;
    message.classList.toggle('note', tone === 'note');
    saveButton.classList.toggle('failed', !!text && tone === 'error');
  }

  function showSaveState() {
    const dirty = isDirty();
    if (dirty && saveButton.classList.contains('saved')) { clearTimeout(savedTimer); saveButton.classList.remove('saved'); }
    const saved = saveButton.classList.contains('saved');
    saveButton.setAttribute('aria-disabled', String(!!saving || (!dirty && !saved)));
    saveButton.classList.toggle('idle', !dirty && !saved && !saving);
    setText(saveLabel, saving ? 'Saving…' : saved ? 'Saved' : saveButton.classList.contains('failed') ? 'Try again' : 'Save changes');
  }

  /* ---------- save, close */

  function firstProblem() {
    const bad = [...fields].filter((f) => f.problem() !== null);
    bad.sort((a, b) => (a.input.compareDocumentPosition(b.input) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return bad[0];
  }

  async function storeKey(id, value) {
    const res = await edge.setSecret(id, value);
    if (!res?.ok) throw new Error(res?.message || 'The key could not be stored.');
    secrets[id] = value !== null;
    delete secretProblems[id];
    if (value === null || pendingKeys.get(id) === value) pendingKeys.delete(id);
  }

  function save() {
    if (saving) return saving;
    if (!isDirty()) return Promise.resolve(true);
    const bad = firstProblem();
    if (bad) {
      hideAsk();
      bad.show();
      notifySize();
      return Promise.resolve(false);
    }
    cancelRecording();
    saving = (async () => {
      try {
        const keys = [...pendingKeys];
        for (const [id, value] of keys) await storeKey(id, value);
        if (settingsDirty()) {
          const sent = clone(draft);
          const before = base;
          const res = await edge.saveSettings(clone(sent)).catch((e) => {
            base = before; // announced as applied, but not on the disk: still to be saved
            throw e;
          });
          base = readSettings(res?.settings ?? sent, { locale });
          draft = rebase(sent, draft, base);
          hotkeyOk = res?.hotkeyOk !== false;
          promptHotkeyOk = res?.promptHotkeyOk !== false;
          boardHotkeyOk = res?.boardHotkeyOk !== false;
          if (before.launchAtLogin !== sent.launchAtLogin) {
            const now = res?.login ? res : await Promise.resolve(edge.getState?.()).catch(() => null);
            login = now?.login ?? login;
          }
        } else if (keys.length) edge.refresh?.()?.catch?.(() => {});
        return true;
      } catch (e) {
        return cleanError(e) || 'Something went wrong.';
      }
    })().then((result) => {
      saving = null;
      const ok = result === true;
      if (ok) {
        hideAsk();
        if (!isDirty()) {
          saveButton.classList.add('saved');
          clearTimeout(savedTimer);
          savedTimer = setTimeout(() => { saveButton.classList.remove('saved'); showSaveState(); }, 1600);
        }
        const taken = [[draft.hotkey, hotkeyOk], [draft.promptHotkey, promptHotkeyOk], [draft.boardHotkey, boardHotkeyOk]].filter(([keys, ok]) => keys && !ok).map(([keys]) => formatHotkey(keys, keyLabels));
        setMessage(taken.length ? `Saved, but ${listText(taken)} ${taken.length > 1 ? 'are' : 'is'} taken by another app.` : '', 'note');
        announce('Saved');
      } else setMessage(`Not saved. ${result.replace(/[^.!?…]$/, '$&.')}`);
      sync();
      return ok;
    });
    showSaveState();
    return saving;
  }

  function showAsk(kind) {
    pendingAsk = kind;
    setText(askText, kind === 'quit' ? 'Save changes before quitting?' : 'You have unsaved changes.');
    ask.hidden = false;
    saveButton.hidden = true;
    askSave.focus();
    notifySize();
  }
  function hideAsk() {
    if (!pendingAsk) return;
    const hadFocus = ask.contains(document.activeElement);
    pendingAsk = null;
    ask.hidden = true;
    saveButton.hidden = false;
    if (hadFocus) saveButton.focus();
    notifySize();
  }
  async function answer(keep) {
    const kind = pendingAsk;
    if (keep) { if (!(await save())) { hideAsk(); return; } } else discard();
    hideAsk();
    if (kind === 'quit') edge.quit(); else if (kind === 'close') leave(); else goTo(kind);
  }
  function discard() {
    draft = clone(base);
    pendingKeys.clear();
    setMessage('');
    sync(true);
  }
  function requestClose() {
    cancelRecording();
    if (pendingAsk) { askSave.focus(); return; }
    if (isDirty()) showAsk('close'); else leave();
  }
  function leave() { close(); onClose(); }
  const others = { welcome: onWelcome, insights: onInsights, mcp: onMcp, board: onBoard };
  function goTo(name) { close(); others[name](); }
  /** A link to another panel, or nothing where the host has no such panel. */
  const linkTo = (name, text) => typeof others[name] === 'function' && h('button', {
    type: 'button', class: 'st-link', text, onclick: () => (isDirty() ? showAsk(name) : goTo(name)),
  });

  /* ---------- tab "Sidebar" */

  const item = (id) => snap?.items?.find((i) => i.id === id) ?? null;
  const symbol = () => currencySymbol(draft.currency, locale);

  function buildSidebar() {
    const place = segmented({
      label: 'Position',
      options: [['right', 'Right edge'], ['left', 'Left edge'], ...('place' in draft ? [['notch', 'Notch']] : [])],
      get: () => (draft.place === 'notch' ? 'notch' : draft.edge),
      set: (v) => {
        if ('place' in draft) draft.place = v === 'notch' ? 'notch' : 'edge';
        if (v !== 'notch') draft.edge = v;
      },
    });
    place.group.classList.add('st-place');
    for (const b of place.buttons) b.prepend(screenDrawing(b.dataset.value));
    const noNotch = h('div', { class: 'st-hint', text: 'This display has no notch, so a small black tab hangs from its top edge.' });
    place.el.append(noNotch);
    bind(() => { noNotch.hidden = !(draft.place === 'notch' && notch && notch.real === false); });
    const colours = buildColours();
    const rings = segmented({
      label: 'Show on the rings', options: [['percent', 'Percent'], ['money', ''], ['tokens', 'Tokens']],
      get: () => draft.ringLabel, set: (v) => { draft.ringLabel = v; },
    });
    bind(() => setText(rings.buttons[1], `${symbol()} and %`));
    const mode = segmented({
      label: 'Usage data', options: [['live', 'Live'], ['manual', 'Manual'], ['demo', 'Demo']],
      get: () => draft.mode, set: (v) => { draft.mode = v; },
    });
    const period = segmented({
      label: 'Period', options: Object.entries(PERIOD_NAMES), get: () => draft.period, set: (v) => { draft.period = v; },
    });
    const text = h('p', { class: 'st-explain' });
    bind(() => setText(text, explain(draft)));
    panels.sidebar.replaceChildren(
      updateRow(), place.el, colours, rings.el, mode.el, period.el, text,
      h('div', { class: 'st-sections' }, buildProviders().el, buildPermissions().el, 'projects' in draft && buildProjects().el, mcpRow(), buildBehaviour().el),
    );
  }

  /* ---------- a new version */

  function updateRow() {
    const title = h('b');
    const says = h('span', { class: 'st-hint', role: 'status' });
    const news = h('button', { type: 'button', class: 'st-link', text: 'What is new', onclick: () => edge.openExternal(newer.page) });
    const go = h('button', {
      type: 'button', class: 'st-pill', text: 'Update', onclick: () => {
        // The app is closed for a moment: what is typed here would be lost.
        if (isDirty()) { setText(says, 'Save or undo your changes first.'); return; }
        edge.installUpdate();
      },
    });
    const el = h('div', { class: 'st-update' }, h('div', {}, title, says, news), go);
    bind(() => {
      const { state, percent = 0 } = newer;
      const busy = state === 'loading' || state === 'installing';
      el.hidden = state === 'none' || typeof edge.installUpdate !== 'function';
      if (el.hidden) return;
      setText(title, `EdgeMeter ${newer.version} is ready`);
      setText(says, state === 'failed' ? newer.message : state === 'installing' ? 'EdgeMeter closes and opens again by itself.' : newer.self === false ? 'This copy cannot replace itself. Download it and run install.command.' : 'Your settings stay.');
      setText(go, state === 'loading' ? `${percent}%` : state === 'installing' ? 'Installing…' : state === 'failed' ? 'Try again' : newer.self === false ? 'Download' : 'Update');
      go.disabled = busy;
      el.style.setProperty('--done', busy ? String(percent / 100) : '0');
    });
    return el;
  }

  /* ---------- projects */

  function buildProjects() {
    let kept = false;      // something is on the disk although they are switched off
    let dropped = false;
    async function look() {
      if (typeof edge.getProjects !== 'function') return;
      try { const said = await edge.getProjects(); kept = said?.kept === true || Number.isFinite(said?.since); } catch { kept = false; }
      sync();
    }
    return disclosure('Projects', () => {
      const id = nextId();
      const flip = row(h('span', { class: 'st-row-label', id, text: 'Sessions and costs per project' }),
        toggleSwitch({ labelledby: id, get: () => draft.projects, set: (v) => { draft.projects = v; } }), h('p', { class: 'st-hint', text: PROJECTS_KEPT }));
      const link = linkTo('board', 'Show all projects');
      const keys = 'boardHotkey' in draft && hotkeyRow('boardHotkey', 'Shortcut for all projects', () => boardHotkeyOk);
      const stays = h('p', { class: 'st-hint', text: 'What was counted so far stays until you delete it.' });
      const drop = typeof edge.clearProjects === 'function' && twoStep({
        ask: 'Delete project data', sure: 'Press again to delete the project data', done: 'The project data is deleted.', failed: 'The project data could not be deleted.', run: () => edge.clearProjects(), after: () => { kept = false; dropped = true; },
      });
      const data = drop && h('div', { class: 'st-history' }, stays, drop);
      bind(() => {
        if (keys) keys.hidden = !draft.projects;
        if (link) link.hidden = !base.projects || !draft.projects;
        if (base.projects) kept = true;
        if (draft.projects) dropped = false;
        stays.hidden = draft.projects || dropped;
        if (data) data.hidden = !kept && !dropped;
      });
      return [flip, keys, link && h('div', { class: 'st-projects-link' }, link), data];
    }, { onOpen: look });
  }

  /** Looks like the sections around it, but leads to a panel of its own. */
  const mcpRow = () => typeof onMcp === 'function' && h('div', { class: 'st-section' }, h('button', {
    type: 'button', class: 'st-disclosure st-leads', onclick: () => (isDirty() ? showAsk('mcp') : goTo('mcp')),
  }, h('span', { class: 'st-disclosure-title', text: 'MCP servers' }), svg('chevron')));

  /* ---------- themes, accent, coloured code */

  function buildColours() {
    const labelId = nextId();
    const tiles = h('div', { class: 'st-themes', role: 'radiogroup', 'aria-labelledby': labelId },
      Object.entries(THEMES).map(([key, t]) => h('button', { type: 'button', role: 'radio', class: 'st-theme', 'data-value': key, vars: { '--own': t.accent } },
        miniRings(t.colors), h('span', { text: t.name }))));
    radios(tiles, (v) => { if (v !== draft.theme.name) edit(() => { draft.theme.name = v; }); });

    const accentId = nextId();
    const own = colourInput({
      label: 'Own accent', get: () => draft.theme.accent, set: (v) => { draft.theme.accent = v; }, start: () => THEMES[draft.theme.name].accent,
    });
    const standardAccent = h('button', {
      type: 'button', class: 'st-swatch', onclick: () => edit(() => { draft.theme.accent = null; }),
    });
    const accentNote = h('div', { class: 'st-hint', text: 'Shown a little lighter, so that it can be seen on black.' });
    const accent = row(h('span', { class: 'st-row-label', id: accentId, text: 'Accent' }),
      h('div', { class: 'st-accents', role: 'group', 'aria-labelledby': accentId }, standardAccent, own), accentNote);

    const codeId = nextId();
    const sample = codeSample();
    const code = row(h('span', { class: 'st-row-label', id: codeId, text: 'Coloured code' }),
      toggleSwitch({ labelledby: codeId, get: () => draft.theme.code, set: (v) => { draft.theme.code = v; } }), sample);

    const inner = h('div', { class: 'st-region-in' }, accent, code);
    const r = region(null, inner);
    r.el.id = nextId();
    const more = h('button', {
      type: 'button', class: 'st-theme st-more-colours', 'aria-expanded': 'false', 'aria-controls': r.el.id, 'aria-label': 'Accent and coloured code',
      onclick: () => { r.set(!r.open); more.setAttribute('aria-expanded', String(r.open)); if (r.open) showOpened(more, r); },
    }, svg('chevron'), h('span', { text: 'More' }));

    bind(() => {
      for (const b of tiles.children) {
        const on = b.dataset.value === draft.theme.name;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on ? 0 : -1;
      }
      const name = THEMES[draft.theme.name].name;
      const text = `Accent of ${name}`;
      standardAccent.style.setProperty('--swatch', THEMES[draft.theme.name].accent);
      standardAccent.setAttribute('aria-label', text);
      standardAccent.title = text;
      standardAccent.setAttribute('aria-pressed', String(!draft.theme.accent));
      accentNote.hidden = !draft.theme.accent || contrast(draft.theme.accent, '#000000') >= 4.5;
      applyTheme(sample, draft.theme);
    });
    return h('div', { class: 'st-group st-colours' }, h('div', { class: 'st-label', id: labelId, text: 'Colours' }), h('div', { class: 'st-theme-grid' }, tiles, more), r.el);
  }

  /* ---------- providers */

  function buildProviders() {
    const count = h('span', { class: 'st-disclosure-extra' });
    bind(() => setText(count, `${draft.providers.filter((p) => p.enabled).length} on`));
    return disclosure('Providers', (outer, revealOuter) => {
      const list = h('ul', { class: 'st-providers' });
      const rows = new Map();
      const tooMany = h('p', { class: 'st-hint st-over' });
      const add = h('button', {
        type: 'button', class: 'st-add',
        onclick: () => {
          const id = freeId('feed');
          const { name, icon, budget } = PROVIDER_PRESETS.feed;
          const used = new Set(draft.providers.map((p) => p.color));
          const color = (SWATCHES.find(([, c]) => !used.has(c)) ?? ['', PROVIDER_PRESETS.feed.color])[1];
          edit(() => draft.providers.push({
            id, kind: 'feed', name, icon, color, enabled: true, budget, ringSource: 'budget', options: { source: '' }, manual: { spent: 0, tokens: 0 },
          }));
          rows.get(id).toggle(true);
          (draft.mode === 'live' ? rows.get(id).source : rows.get(id).name).focus({ preventScroll: true });
        },
      }, svg('plus'), h('span', { text: 'Add a feed' }));

      bind(() => {
        const wanted = draft.providers.map((p) => p.id);
        for (const [id, r] of rows) if (!wanted.includes(id)) { r.dispose(); r.el.remove(); rows.delete(id); }
        for (const id of wanted) {
          if (rows.has(id)) continue;
          const { value, dispose } = scoped(() => providerRow(id, { outer, revealOuter, list, rows }));
          rows.set(id, Object.assign(value, { dispose }));
        }
        // Move only what is out of place, so that the focused row is not detached needlessly.
        const focused = document.activeElement;
        let moved = false;
        wanted.forEach((id, i) => {
          const el = rows.get(id).el;
          if (list.children[i] !== el) { list.insertBefore(el, list.children[i] ?? null); moved = true; }
        });
        if (moved && focused !== document.activeElement && list.contains(focused)) focused.focus({ preventScroll: true });
        const hidden = draft.providers.filter((p) => p.enabled).slice(MAX_RAIL).map((p) => p.name);
        setText(tooMany, hidden.length ? `The sidebar shows the first ${MAX_RAIL}. Not shown: ${listText(hidden)}.` : '');
        tooMany.hidden = !hidden.length;
        add.hidden = draft.providers.length >= MAX_PROVIDERS;
      });
      return [list, tooMany, h('div', { class: 'st-providers-foot' }, add, linkTo('welcome', 'Payment and plan'))];
    }, { extra: count });
  }

  function freeId(prefix) {
    const taken = new Set([...draft.providers, ...base.providers].map((p) => p.id));
    let n = 2;
    while (taken.has(`${prefix}-${n}`) || secrets[`${prefix}-${n}`]) n += 1;
    return `${prefix}-${n}`;
  }

  function statusOf(p) {
    const saved = base.providers.find((b) => b.id === p.id);
    if (moneyless(p) && higgsfield && higgsfield.state !== 'on') return p.enabled ? ['setup', higgsfield.message || 'Not connected'] : ['off', 'Switched off'];
    if (!p.enabled) return ['off', 'Switched off'];
    if (!saved || !saved.enabled || !isEqual(saved.options, p.options)) return ['off', 'Starts once you save'];
    const it = item(p.id);
    if (!it || snap.mode !== 'live') return ['off', 'Not read yet'];
    const text = {
      ok: 'Working', warn: 'Working, close to its limit', over: 'Working, over its limit',
      empty: 'No usage in this period', setup: SECRET_KINDS.includes(p.kind) ? 'Needs an API key' : 'Not set up', error: 'Can’t be read',
    }[it.status];
    if (!it.message) return [it.status, text];
    return [it.status, it.status === 'setup' && SECRET_KINDS.includes(p.kind) ? text : it.status === 'ok' ? `${text}. ${it.message}` : it.message];
  }

  function providerRow(id, { outer, revealOuter, list, rows }) {
    const p = () => draft.providers.find((x) => x.id === id) ?? gone;
    const gone = clone(draft.providers.find((x) => x.id === id));
    const { kind } = gone;
    const liveMode = () => draft.mode === 'live';
    const nameId = nextId();
    const nameText = h('span', { class: 'st-provider-name', id: nameId });
    const alertDot = h('span', { class: 'st-alert', role: 'img', 'aria-label': 'Needs attention' });
    const detail = h('div', { class: 'st-region-in st-detail' });
    const r = region(outer, detail);
    r.el.id = nextId();
    const icon = h('span', { class: 'st-icon' }, providerIcon(gone.icon));
    const main = h('button', { type: 'button', class: 'st-provider-main', 'aria-expanded': 'false', 'aria-controls': r.el.id, onclick: () => toggle() },
      icon, nameText, alertDot, svg('chevron'));
    const grip = h('button', { type: 'button', class: 'st-grip' }, svg('grip'));
    const el = h('li', { class: 'st-provider', 'data-id': id },
      h('div', { class: 'st-provider-head' }, grip, main, toggleSwitch({
        label: '', labelledby: nameId, get: () => p().enabled, color: () => paintOf(p().color),
        set: (v) => {
          p().enabled = v;
          const needsKey = SECRET_KINDS.includes(kind) && !secrets[id];
          const signIn = moneyless(p()) && higgsfield && higgsfield.state !== 'on';
          if (v && liveMode() && (needsKey || signIn || secretProblems[id] || (kind === 'feed' && !p().options.source))) toggle(true);
        },
      })), r.el);

    function toggle(open = !r.open, animate = true) {
      if (open) for (const other of rows.values()) if (other.el !== el) other.toggle(false, animate);
      main.setAttribute('aria-expanded', String(open));
      el.classList.toggle('open', open);
      if (open) askForOpeners();
      r.set(open, animate);
      if (open && animate) showOpened(main, r);
    }
    const reveal = () => { showTab('sidebar', false); revealOuter(); toggle(true, false); };

    bind(() => {
      const [status] = statusOf(p());
      setText(nameText, p().name || PROVIDER_PRESETS[kind].name);
      el.style.setProperty('--color', paintOf(p().color));
      el.classList.toggle('off', !p().enabled);
      alertDot.hidden = !(p().enabled && liveMode() && (secretProblems[id] || ['error', 'setup'].includes(status)));
      const at = draft.providers.findIndex((x) => x.id === id);
      grip.setAttribute('aria-label', `Move ${nameText.textContent}, position ${at + 1} of ${draft.providers.length}. Use the up and down arrow keys.`);
    });

    /* detail */
    const name = textField({
      label: 'Name', get: () => p().name, set: (v) => { p().name = v.trim(); }, attrs: { maxlength: 40 },
      placeholder: () => PROVIDER_PRESETS[kind].name, reveal,
    });

    const swatchLabel = nextId();
    const swatches = h('div', { class: 'st-swatches', role: 'radiogroup', 'aria-labelledby': swatchLabel });
    radios(swatches, (v) => edit(() => { p().color = v; }));
    swatches.append(...SWATCHES.map(([, c]) => h('button', { type: 'button', role: 'radio', class: 'st-swatch', 'data-value': c })));
    const own = colourInput({
      label: 'Own colour', get: () => (SWATCHES.some(([, c]) => c === p().color) ? null : p().color), set: (v) => { p().color = visible(v); }, start: () => paintOf(p().color),
    });
    bind(() => {
      const any = SWATCHES.some(([, c]) => c === p().color);
      [...swatches.children].forEach((b, i) => {
        const [text, c] = SWATCHES[i];
        const on = c === p().color;
        const name = draft.theme.name === 'original' ? text : `${THEMES[draft.theme.name].name} ${i + 1}`;
        b.style.setProperty('--swatch', paintOf(c));
        b.setAttribute('aria-label', name);
        b.title = name;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on || (!any && i === 0) ? 0 : -1;
      });
    });

    const budget = numberField({
      label: 'Budget per 30 days', get: () => p().budget, set: (v) => { p().budget = v || null; }, suffix: symbol,
      placeholder: () => 'None', reveal,
      hint: () => (p().budget ? `${formatMoney(p().budget / 30, draft.currency, locale)} a day` : p().ringSource === 'plan' ? '' : 'Without a budget the ring shows the amount.'),
    });

    const plan = CLI_KINDS.includes(kind) ? planFields(p, reveal) : null;

    const opens = row('Opens', select({
      label: 'Opens',
      options: () => {
        const list = [['', 'Automatic'], ...(openers ?? []).map((o) => [openerKey(o), o.label || o.target])];
        const own = p().open;
        if (own && !list.some(([k]) => k === openerKey(own))) list.push([openerKey(own), own.target.replace(/^https:\/\//, '').split('/').filter(Boolean).at(-1) || own.target]);
        return list;
      },
      get: () => openerKey(p().open),
      set: (v) => { const [type, target] = v ? JSON.parse(v) : []; p().open = v ? { type, target } : null; },
    }));
    opens.classList.add('st-opens');
    bind(() => { opens.hidden = !('open' in p()) || typeof edge.listOpeners !== 'function'; });

    const ring = segmented({
      label: 'Ring shows', small: true, options: [['budget', 'Budget'], ['plan', 'Plan limit']],
      get: () => p().ringSource, set: (v) => { p().ringSource = v; },
    });
    const ringHint = h('div', { class: 'st-hint' });
    ring.el.append(ringHint);
    bind(() => {
      const windows = (snap?.mode === 'live' && item(id)?.windows) || [];
      ring.el.hidden = !liveMode() || (!windows.length && !['claude-code', 'codex', 'feed'].includes(kind) && p().ringSource !== 'plan');
      const text = windows.length ? windows.map((w) => `${w.label} ${formatPercent(w.pct, locale)}`).join(' · ')
        : p().ringSource === 'plan' ? `No plan limit reported yet. Until then the ring shows the ${p().budget ? 'budget' : 'amount'}.` : '';
      setText(ringHint, text);
      ringHint.hidden = !text;
    });

    const planLimits = kind === 'claude-code' ? limitsField(() => p().ringSource) : null;

    let source = null;
    if (kind === 'feed') {
      // Only what was changed here can hold up a save, not a feed that was already incomplete.
      const touchedHere = () => {
        const was = base.providers.find((b) => b.id === id);
        return !was || was.enabled !== p().enabled || !isEqual(was.options, p().options);
      };
      source = textField({
        label: 'Address or file', get: () => p().options.source ?? '', set: () => {}, active: () => liveMode() && touchedHere(), reveal,
        problem: (t) => (!t.trim() && !p().enabled ? null : sourceProblem(t)), placeholder: () => 'https://… or /Users/me/usage.json',
        hint: () => 'A JSON file with what you spent. The README shows the format.', attrs: { inputmode: 'url' },
      });
      // The draft always follows the text, so that a half-typed address survives; saving still checks it.
      source.input.addEventListener('input', () => edit(() => { p().options.source = source.input.value.trim(); }));
    }

    const key = SECRET_KINDS.includes(kind) ? keyField(id, kind) : null;
    const credits = MONEYLESS_KINDS.includes(kind);
    const signIn = credits ? signInField(id) : null;
    const monthly = credits ? numberField({
      label: 'Credits per month', get: () => p().options.credits ?? null, set: (v) => { if (v) p().options.credits = v; else delete p().options.credits; }, decimals: 0, reveal,
      placeholder: () => 'Automatic', hint: () => (p().options.credits ? '' : 'The ring is full at the highest balance since your last top-up.'),
    }) : null;

    const statusText = h('span', { class: 'st-status-text' });
    const status = h('div', { class: 'st-status', role: 'status' }, h('span', { class: 'st-dot', 'aria-hidden': 'true' }), statusText);
    let result = null;
    let testing = false;
    const testButton = h('button', { type: 'button', class: 'st-small', text: 'Test', onclick: test });
    async function test() {
      if (testing) return;
      const saved = base.providers.find((b) => b.id === id);
      if (!saved || !isEqual(saved.options, p().options)) {
        result = { tone: 'off', text: 'Save your changes first, then test.', was: null };
        sync();
        return;
      }
      testing = true;
      result = null;
      sync();
      try {
        if (pendingKeys.has(id)) await storeKey(id, pendingKeys.get(id));
        const res = await edge.testProvider(id);
        result = { tone: res?.ok ? 'ok' : 'error', text: res?.message || (res?.ok ? 'Working' : 'The test failed.') };
      } catch (e) {
        result = { tone: 'error', text: cleanError(e) || 'The test failed.' };
      }
      testing = false;
      result.was = item(id)?.status;
      sync();
    }
    const statusRow = h('div', { class: 'st-status-row' }, status, testButton);
    let resultFor = '';
    bind(() => {
      const now = JSON.stringify([p().options, p().enabled, !!secrets[id], pendingKeys.has(id)]);
      if (result && !testing && resultFor && resultFor !== now) result = null;
      resultFor = result ? now : '';
      const [tone, text] = testing ? ['busy', 'Testing…'] : result ? [result.tone, result.text] : statusOf(p());
      status.dataset.tone = tone;
      setText(statusText, text);
      testButton.disabled = false;
      testButton.setAttribute('aria-disabled', String(testing));
      statusRow.hidden = !liveMode() || credits; // the sign-in says how it stands
    });

    const manual = h('div', { class: 'st-pair' },
      numberField({ label: 'Spent', get: () => p().manual.spent, set: (v) => { p().manual.spent = v ?? 0; }, suffix: symbol, active: () => draft.mode === 'manual' && !credits, reveal }).el,
      numberField({ label: 'Tokens used', tokens: true, decimals: 0, max: 1e15, get: () => p().manual.tokens, set: (v) => { p().manual.tokens = v ?? 0; }, active: () => draft.mode === 'manual' && !credits, reveal }).el);
    const manualNote = h('div', { class: 'st-hint' });
    const manualBox = h('div', { class: 'st-field st-manual' }, manual, manualNote);
    bind(() => { manualBox.hidden = draft.mode !== 'manual' || credits; setText(manualNote, `What you used ${PERIOD_IN_TEXT[draft.period]}.`); });

    const liveOnly = [source?.el, key].filter(Boolean);
    bind(() => { for (const x of liveOnly) x.hidden = !liveMode(); });

    const remove = kind === 'feed' && h('button', {
      type: 'button', class: 'st-link danger', text: 'Remove this feed',
      onclick: () => {
        const at = draft.providers.findIndex((x) => x.id === id);
        const label = nameText.textContent;
        edit(() => { draft.providers.splice(at, 1); });
        const next = rows.get(draft.providers[Math.min(at, draft.providers.length - 1)]?.id);
        next?.main.focus();
        announce(`${label} removed`);
      },
    });

    detail.append(...[
      statusRow, source?.el, key, signIn, manualBox, name.el,
      h('div', { class: 'st-field' }, h('div', { class: 'st-label', id: swatchLabel, text: 'Colour' }), h('div', { class: 'st-swatch-row' }, swatches, own)),
      plan, credits ? monthly.el : budget.el, !credits && ring.el, planLimits, opens, remove,
    ].filter(Boolean));

    /* reorder */
    grip.addEventListener('keydown', (e) => {
      const at = draft.providers.findIndex((x) => x.id === id);
      const to = { ArrowUp: at - 1, ArrowDown: at + 1, Home: 0, End: draft.providers.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      if (to < 0 || to >= draft.providers.length) return;
      edit(() => { draft.providers = moveItem(draft.providers, at, to); });
      grip.focus({ preventScroll: true });
      el.scrollIntoView({ block: 'nearest' });
      announce(`${nameText.textContent}, position ${to + 1} of ${draft.providers.length}`);
    });
    grip.addEventListener('pointerdown', (e) => startDrag(e, { id, el, grip, list, rows }));

    return { el, main, toggle, source: source?.input, name: name.input };
  }

  function startDrag(e, { id, el, grip, list, rows }) {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.focus({ preventScroll: true });
    for (const r of rows.values()) r.toggle(false, false);
    const els = [...list.children];
    const from = els.indexOf(el);
    const scale = el.getBoundingClientRect().height / el.offsetHeight || 1;
    const tops = els.map((x) => x.offsetTop);
    const size = el.offsetHeight;
    const own = grip.getBoundingClientRect();
    const startY = own.top + own.height / 2;   // collapsing an open row above may have moved this one
    const startScroll = scroller.scrollTop;
    let y = e.clientY;
    let to = from;
    let frame = 0;
    grip.setPointerCapture(e.pointerId);
    list.classList.add('dragging');
    el.classList.add('lifted');

    const move = () => {
      const limit = tops.at(-1) - tops[from];
      const dy = Math.max(tops[0] - tops[from], Math.min(limit, (y - startY) / scale + scroller.scrollTop - startScroll));
      el.style.transform = `translateY(${dy}px)`;
      to = Math.max(0, Math.min(els.length - 1, from + Math.round(dy / size)));
      els.forEach((x, i) => {
        if (x === el) return;
        const shift = i > from && i <= to ? -size : i < from && i >= to ? size : 0;
        x.style.transform = shift ? `translateY(${shift}px)` : '';
      });
    };
    const autoscroll = () => {
      const view = scroller.getBoundingClientRect();
      const speed = y < view.top + 28 ? -5 : y > view.bottom - 28 ? 5 : 0;
      if (speed) { scroller.scrollTop += speed; move(); }
      frame = requestAnimationFrame(autoscroll);
    };
    const stop = (commit) => {
      cancelAnimationFrame(frame);
      grip.removeEventListener('pointermove', onMove);
      grip.removeEventListener('pointerup', onUp);
      grip.removeEventListener('pointercancel', onCancel);
      grip.removeEventListener('lostpointercapture', onCancel);
      root.removeEventListener('keydown', onKey, true);
      const lifted = el.getBoundingClientRect().top;
      list.classList.remove('dragging');
      els.forEach((x) => { x.style.transform = ''; });
      el.classList.remove('lifted');
      if (commit && to !== from) {
        edit(() => { draft.providers = moveItem(draft.providers, from, to); });
        announce(`${el.querySelector('.st-provider-name').textContent}, position ${to + 1} of ${els.length}`);
      }
      const settle = (lifted - el.getBoundingClientRect().top) / scale;
      if (!reducedMotion() && Math.abs(settle) > 1) {
        el.animate([{ transform: `translateY(${settle}px)` }, { transform: 'none' }], { duration: 220, easing: EASE });
      }
      grip.focus({ preventScroll: true });
    };
    const onMove = (ev) => { y = ev.clientY; move(); };
    const onUp = () => stop(true);
    const onCancel = () => stop(false);
    const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); stop(false); } };
    grip.addEventListener('pointermove', onMove);
    grip.addEventListener('pointerup', onUp);
    grip.addEventListener('pointercancel', onCancel);
    grip.addEventListener('lostpointercapture', onCancel);
    root.addEventListener('keydown', onKey, true);
    frame = requestAnimationFrame(autoscroll);
  }

  /* ---------- what a tool costs per month, and what a click opens */

  function planFields(p, reveal) {
    const change = (part) => {
      const next = { name: '', price: 0, ...p().plan, ...part };
      p().plan = next.name || next.price > 0 ? next : null;
    };
    const name = textField({
      label: 'Flat plan', get: () => p().plan?.name ?? '', set: (v) => change({ name: v.trim() }), placeholder: () => 'None', reveal, attrs: { maxlength: 40 },
    });
    const price = numberField({
      label: 'Price per month', get: () => p().plan?.price || null, set: (v) => change({ price: v ?? 0 }), suffix: symbol, placeholder: () => 'None', reveal,
      required: () => (p().plan?.name ? 'Enter the price too.' : null),
    });
    // An emptied price is refused while the plan has a name, but it is gone all the same.
    price.input.addEventListener('input', () => { if (!price.input.value.trim()) edit(() => change({ price: 0 })); });
    const note = h('div', { class: 'st-hint', text: 'Amounts are compared with this price.' });
    const el = h('div', { class: 'st-field' }, h('div', { class: 'st-pair' }, name.el, price.el), note);
    bind(() => { el.hidden = !('plan' in p()); note.hidden = !p().plan; });
    return el;
  }

  const openerKey = (o) => (o ? JSON.stringify([o.type, o.target]) : '');
  async function askForOpeners() {
    if (openers !== null || typeof edge.listOpeners !== 'function') return;
    openers = [];
    try {
      const got = await edge.listOpeners();
      openers = Array.isArray(got) ? got.filter((o) => o?.type && typeof o.target === 'string') : [];
    } catch { /* "Automatic" is always there */ }
    sync();
  }

  /* ---------- permission requests: each switch takes effect at once, because it is a change outside EdgeMeter */

  const ASKING = [
    ['claude-code', 'Adds a hook to Claude Code’s settings file. You can undo it.', 'Requests appear at the edge of the screen.'],
    ['codex', 'Adds a hook to Codex’s hooks file. You can undo it.', 'Requests appear at the edge of the screen.'],
    ['gemini-cli', 'Alert only, you answer in the terminal. Adds a hook to Gemini CLI’s settings file.', 'You are told when it waits in the terminal.'],
  ];

  function buildPermissions() {
    const able = typeof edge.connectPermissions === 'function' && typeof edge.disconnectPermissions === 'function';
    const count = h('span', { class: 'st-disclosure-extra' });
    const part = disclosure('Permissions', () => [
      h('p', { class: 'st-hint', text: 'Answer a tool’s permission requests in the sidebar. EdgeMeter never decides: without your answer, the tool asks in the terminal as usual.' }),
      ...ASKING.map((x) => permissionRow(...x)),
      ruleList(),
    ], { extra: count });
    bind(() => {
      part.el.hidden = !able || !permissions || !ASKING.some(([tool]) => permissions[tool]);
      const states = Object.values(permissions ?? {}).map((x) => x?.state);
      const broken = states.includes('broken');
      const on = states.filter((x) => x === 'on').length;
      setText(count, broken ? 'Needs attention' : on ? `${on} on` : 'Off');
      count.classList.toggle('warn', broken);
    });
    return part;
  }

  /** What the tools no longer ask about because of "Always allow". Each rule can be taken back at once; the tool then asks again. */
  function ruleList() {
    const list = h('ul', { class: 'st-rules' });
    const problem = h('div', { class: 'st-hint error', role: 'status' });
    const titleId = nextId();
    const el = h('div', { class: 'st-rule-part', role: 'group', 'aria-labelledby': titleId }, h('div', { class: 'st-label', id: titleId, text: 'Always allowed' }), list, problem);
    const busy = new Set();
    async function remove(rule) {
      if (busy.has(rule.id)) return;
      busy.add(rule.id);
      rulesProblem = '';
      sync();
      let res;
      try { res = await edge.removeRule(rule.id); } catch (e) { res = { ok: false, message: cleanError(e) }; }
      busy.delete(rule.id);
      const at = rules?.findIndex((r) => r.id === rule.id) ?? -1;
      if (Array.isArray(res?.rules)) rules = rulesFrom(res.rules); else if (res?.ok) rules = rules.filter((r) => r.id !== rule.id);
      if (!res?.ok) rulesProblem = legible(res?.message || 'The rule could not be removed.');
      const had = list.contains(document.activeElement);
      sync();
      announce(rulesProblem || `${legible(rule.text)} removed. ${TOOL_NAMES[rule.tool]} asks again.`);
      if (had || document.activeElement === document.body) (list.children[Math.min(Math.max(0, at), list.children.length - 1)]?.querySelector('button') ?? null)?.focus({ preventScroll: true });
    }
    const draw = rendersOnChange(list, ([all, waiting]) => all.map((r) => {
      const textId = nextId();
      const buttonId = nextId();
      return h('li', { class: 'st-rule' },
        h('div', { class: 'st-rule-words' }, h('code', { id: textId, text: legible(r.text) }), h('div', { class: 'st-hint' }, 'in ', h('bdi', { text: legible(r.where) }), ` · ${TOOL_NAMES[r.tool]}`)),
        h('button', { type: 'button', class: 'st-small', id: buttonId, 'aria-labelledby': `${buttonId} ${textId}`, 'aria-disabled': String(waiting.includes(r.id)), text: waiting.includes(r.id) ? 'Removing…' : 'Remove', title: legible(r.file), onclick: () => remove(r) }));
    }));
    bind(() => {
      el.hidden = !rules?.length && !rulesProblem;
      draw([rules ?? [], [...busy]]);
      list.hidden = !rules?.length;
      setText(problem, rulesProblem);
      problem.hidden = !rulesProblem;
    });
    return el;
  }
  const rulesFrom = (all) => all.filter((r) => typeof r?.id === 'string' && typeof r.text === 'string' && Object.hasOwn(TOOL_NAMES, r.tool))
    .map((r) => ({ id: r.id, tool: r.tool, text: r.text, where: String(r.where ?? ''), file: String(r.file ?? '') }));
  async function askForRules() {
    if (typeof edge.getRules !== 'function' || typeof edge.removeRule !== 'function') return;
    try {
      const got = await edge.getRules();
      rules = rulesFrom(Array.isArray(got) ? got : []);
      rulesProblem = '';
    } catch { rulesProblem = 'The list of what is always allowed could not be read.'; }
    if (isOpen) sync();
  }

  function permissionRow(tool, changes, works) {
    const nameId = nextId();
    const noteId = nextId();
    const { name, icon, color } = PROVIDER_PRESETS[tool];
    const status = () => permissions?.[tool] ?? { state: 'missing' };
    let busy = false;
    let error = '';
    let failedIn = '';   // the state the error is about: it goes once the state changes by itself
    const button = h('button', {
      type: 'button', role: 'switch', class: 'st-switch', 'aria-labelledby': nameId, 'aria-describedby': noteId, onclick: change,
    }, h('span', { class: 'st-knob' }));
    const note = h('div', { class: 'st-hint', id: noteId, role: 'status' });
    const toolIcon = h('span', { class: 'st-icon' }, providerIcon(icon));
    bind(() => { toolIcon.style.setProperty('--color', paintOf(color)); button.style.setProperty('--on', paintOf(color)); });
    async function change() {
      if (busy || status().state === 'missing') return;
      const on = status().state === 'on';
      busy = true;
      error = '';
      sync();
      try {
        const res = await (on ? edge.disconnectPermissions(tool) : edge.connectPermissions(tool));
        if (!res?.ok) error = res?.message || 'That did not work.';
        const next = res?.status?.state ? res.status : res?.status?.[tool];
        if (next) permissions = { ...permissions, [tool]: next };
        else if (res?.ok) permissions = { ...permissions, [tool]: { state: on ? 'off' : 'on', message: '', note: '' } };
      } catch (e) { error = cleanError(e) || 'That did not work.'; }
      failedIn = status().state;
      busy = false;
      sync();
    }
    const el = row(h('span', { class: 'st-tool' }, toolIcon, h('span', { id: nameId, text: name })), button, note);
    bind(() => {
      const { state, message: said = '', note: more = '' } = status();
      el.hidden = !permissions?.[tool];
      if (!busy && state !== failedIn) error = '';
      button.setAttribute('aria-checked', String(state === 'on'));
      button.setAttribute('aria-disabled', String(busy || state === 'missing'));
      const text = error || (busy ? (state === 'on' ? 'Switching off…' : 'Switching on…') : {
        on: more || said || works,
        off: changes,
        broken: `${said || 'The hook was changed, so no requests arrive.'} Switch it on to set it again.`,
        missing: said || 'Not found on this Mac.',
      }[state] || said);
      setText(note, toolFiles[tool] && !error && !busy && state !== 'missing' ? `${text} File: ${toolFiles[tool]}` : text);
      note.classList.toggle('error', !!error);
      note.classList.toggle('warn', !error && !busy && (state === 'broken' || (state === 'on' && !!more)));
    });
    return el;
  }

  /* ---------- Claude plan limits: takes effect at once, like a key */

  function limitsField(ringSource) {
    const labelId = nextId();
    const noteId = nextId();
    const state = h('span', { class: 'st-limits-state' });
    const tick = svg('check');
    const button = h('button', { type: 'button', class: 'st-small', 'aria-describedby': noteId, onclick: change });
    const note = h('div', { class: 'st-hint', id: noteId, role: 'status' });
    let busy = false;
    let error = '';
    async function change() {
      if (busy) return;
      const off = limits === 'on';
      busy = true;
      error = '';
      sync();
      try {
        const res = await (off ? edge.disconnectClaudeLimits() : edge.connectClaudeLimits());
        if (!res?.ok) error = res?.message || 'That did not work.';
        limits = res?.state ?? (res?.ok ? (off ? 'off' : 'on') : limits);
      } catch (e) { error = cleanError(e) || 'That did not work.'; }
      busy = false;
      sync();
    }
    const el = h('div', { class: 'st-field st-limits', role: 'group', 'aria-labelledby': labelId },
      h('div', { class: 'st-label', id: labelId, text: 'Plan limits from Claude Code' }),
      h('div', { class: 'st-saved-key' }, tick, state, button), note);
    bind(() => {
      const able = typeof edge.connectClaudeLimits === 'function' && typeof edge.disconnectClaudeLimits === 'function';
      el.hidden = draft.mode !== 'live' || !able || limits === null;
      const on = limits === 'on';
      tick.toggleAttribute('hidden', !on);
      setText(state, { on: 'Connected', broken: 'Disconnected', off: 'Not connected' }[limits] ?? '');
      button.setAttribute('aria-disabled', String(busy));
      setText(button, busy ? (on ? 'Disconnecting…' : 'Connecting…') : on ? 'Disconnect' : limits === 'broken' ? 'Connect again' : 'Connect');
      setText(note, error || {
        on: ringSource() === 'plan' ? 'The figures arrive with your next message in Claude Code.' : 'Choose “Plan limit” above to see them on the ring.',
        broken: 'The status line in Claude Code’s settings was changed, so no limits arrive.',
        off: 'Changes the status line in Claude Code’s settings file. A backup is kept, and you can undo it.',
      }[limits] || '');
      if (on && !error && ringSource() === 'plan' && item('claude-code')?.windows?.length) setText(note, 'Disconnecting puts your former status line back.');
      if (toolFiles['claude-code'] && !error) setText(note, `${note.textContent} File: ${toolFiles['claude-code']}`);
      note.hidden = !note.textContent;
      note.classList.toggle('error', !!error);
    });
    return el;
  }

  /* ---------- Higgsfield: the sign-in happens in the browser, and only after a click here */

  function signInField(id) {
    const noteId = nextId();
    const tick = svg('check');
    const state = h('span');
    const button = h('button', { type: 'button', class: 'st-small', 'aria-describedby': noteId, onclick: () => change(true) });
    const leave = h('button', { type: 'button', class: 'st-small', text: 'Disconnect', onclick: () => change(false) });
    const note = h('div', { class: 'st-hint', id: noteId, role: 'status' });
    const reads = h('div', { class: 'st-hint', text: 'EdgeMeter only reads: credits, running jobs, finished files. It never starts anything that costs credits.' });
    let busy = '';     // 'in' while the browser is open, which can take minutes; 'out'
    let error = '';
    let turn = 0;      // a sign-in that was given up has nothing more to say
    async function change(connect) {
      if (busy === 'out' || (busy === 'in' && connect)) return;
      const mine = turn += 1;
      const had = document.activeElement;
      busy = connect ? 'in' : 'out';
      error = '';
      sync();
      let res;
      try { res = await (connect ? edge.connectHiggsfield() : edge.disconnectHiggsfield()); } catch (e) { res = { ok: false, message: cleanError(e) }; }
      if (mine !== turn) return;
      busy = '';
      if (!res?.ok) error = res?.message || 'That did not work.';
      if (res?.status?.state) higgsfield = res.status; else if (res?.ok) higgsfield = { state: connect ? 'on' : 'off', message: '', host: higgsfield?.host ?? null };
      sync();
      if ([button, leave].includes(had) && had.hidden) [button, leave].find((b) => !b.hidden)?.focus({ preventScroll: true });
    }
    bind(() => {
      const now = higgsfield?.state ?? 'off';
      const connecting = busy === 'in' || (now === 'connecting' && busy !== 'out');
      const on = now === 'on' && !connecting;
      const host = higgsfield?.host ? legible(higgsfield.host) : '';
      const left = item(id)?.credits?.left;
      tick.toggleAttribute('hidden', !on);
      setText(state, connecting ? 'Connecting…' : { on: 'Connected', broken: 'Signed out' }[now] ?? 'Not connected');
      button.hidden = connecting || on;
      setText(button, now === 'broken' ? 'Sign in again' : 'Connect');
      button.setAttribute('aria-disabled', String(Boolean(busy)));
      leave.hidden = !(connecting || on || now === 'broken');
      setText(leave, busy === 'out' ? 'Disconnecting…' : connecting ? 'Cancel' : 'Disconnect');
      leave.setAttribute('aria-disabled', String(busy === 'out'));
      const said = legible(higgsfield?.message ?? '');
      const where = host ? `You sign in at ${host}.` : '';
      setText(note, error ? legible(error) : connecting ? `Go on in your browser. ${where}`.trim()
        : on ? [Number.isFinite(left) && `${new Intl.NumberFormat(locale).format(left)} credits left.`, said, host && `Signed in at ${host}.`].filter(Boolean).join(' ')
          : now === 'broken' ? [said || 'Higgsfield asks you to sign in again.', where].filter(Boolean).join(' ') : `Opens your browser. ${where}`.trim());
      note.classList.toggle('error', !!error);
      note.classList.toggle('warn', !error && now === 'broken' && !connecting);
    });
    const el = h('div', { class: 'st-field st-sign-in', role: 'group', 'aria-label': 'Higgsfield account' }, h('div', { class: 'st-saved-key' }, tick, state, button, leave), note, reads);
    bind(() => { el.hidden = typeof edge.connectHiggsfield !== 'function' || typeof edge.disconnectHiggsfield !== 'function'; });
    return el;
  }

  /* ---------- API key: write-only, straight to setSecret */

  const KEY_HELP = {
    'anthropic-api': 'Needs an admin key (sk-ant-admin…) from the Claude Console. A normal API key can’t read costs.',
    'openai-api': 'Needs an admin key (sk-admin-…) from the OpenAI dashboard. A normal API key can’t read costs.',
    openrouter: 'A normal key covers today and this month. A management key also covers 7 and 30 days.',
  };

  function keyField(id, kind) {
    const inputId = nextId();
    const helpId = nextId();
    const input = h('input', {
      type: 'password', id: inputId, class: 'st-input', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-describedby': helpId,
    });
    const saveKey = h('button', { type: 'button', class: 'st-small', text: 'Save key', onclick: () => store() });
    const removeKey = h('button', { type: 'button', class: 'st-small', text: 'Remove', onclick: () => drop() });
    const saved = h('div', { class: 'st-saved-key' }, svg('check'), h('span'), removeKey);
    const [savedTick, savedText] = saved.children;
    const box = h('div', { class: 'st-box-row' }, h('div', { class: 'st-box' }, input), saveKey);
    const help = h('div', { class: 'st-hint', id: helpId });
    const label = h('label', { class: 'st-label', for: inputId, text: 'API key' });
    let error = '';
    let busy = false;
    let sure = false;

    input.addEventListener('input', () => {
      error = '';
      const v = input.value.trim();
      edit(() => { if (v) pendingKeys.set(id, v); else pendingKeys.delete(id); });
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); store(); } });
    removeKey.addEventListener('blur', () => { if (sure && !busy) { sure = false; sync(); } });

    async function run(value, done) {
      if (busy) return;
      busy = true;
      error = '';
      sync();
      try { await storeKey(id, value); announce(done); } catch (e) { error = cleanError(e) || 'The key could not be stored.'; }
      busy = false;
      sure = false;
      sync();
    }
    async function store() {
      const value = input.value.trim();
      if (!value) { input.focus(); return; }
      await run(value, 'Key saved');
      if (!error) removeKey.focus({ preventScroll: true }); else input.focus();
    }
    async function drop() {
      if (!sure) { sure = true; sync(); announce('Press again to remove the key'); return; }
      await run(null, 'Key removed');
      if (!error) input.focus({ preventScroll: true });
    }
    bind(() => {
      const has = !!secrets[id];
      const broken = has && !!secretProblems[id];   // stored, but of no use any more: ask for it again
      if (!pendingKeys.has(id) && input.value.trim()) input.value = '';
      box.hidden = has && !broken;
      saved.hidden = !has;
      savedTick.toggleAttribute('hidden', broken);
      setText(savedText, broken ? 'The saved key can’t be read' : 'Key saved');
      setText(removeKey, sure ? 'Really remove?' : 'Remove');
      removeKey.classList.toggle('danger', sure);
      saveKey.setAttribute('aria-disabled', String(busy || !pendingKeys.has(id)));
      setText(help, error || (broken ? secretProblems[id] : has ? 'Stored encrypted on this Mac.' : KEY_HELP[kind]));
      help.classList.toggle('error', !!error || broken);
    });
    return h('div', { class: 'st-field' }, label, saved, box, help);
  }

  /* ---------- behaviour */

  function buildBehaviour() {
    return disclosure('Behaviour', (outer, revealOuter) => {
      const reveal = () => { showTab('sidebar', false); revealOuter(); };
      const flip = (label, get, set) => {
        const id = nextId();
        return row(h('span', { class: 'st-row-label', id, text: label }), toggleSwitch({ labelledby: id, get, set }));
      };
      const atLogin = flip('Open at login', () => draft.launchAtLogin, (v) => { draft.launchAtLogin = v; });
      const approval = h('div', { class: 'st-hint', role: 'status', text: 'Allow EdgeMeter in System Settings > General > Login Items.' });
      atLogin.append(approval);
      bind(() => {
        approval.hidden = !(login?.needsApproval && (draft.launchAtLogin || (login.wanted && !base.launchAtLogin)));
      });
      const sessions = flip('Show what your sessions are doing', () => draft.codeStates, (v) => { draft.codeStates = v; });
      bind(() => { sessions.hidden = !('codeStates' in draft); });
      const click = segmented({
        label: 'Click on a ring', small: true, options: [['open', 'Opens it'], ['pin', 'Pins it']], get: () => draft.click, set: (v) => { draft.click = v; },
      });
      click.labelEl.className = 'st-row-label';
      const clickRow = h('div', { class: 'st-row-main' }, click.labelEl, click.group);
      const gestures = flip('Trackpad gestures', () => draft.gestures, (v) => { draft.gestures = v; });
      const gestureList = gestureHelp(outer);
      gestures.append(gestureList);
      bind(() => {
        clickRow.hidden = !('click' in draft);
        gestures.hidden = !('gestures' in draft);
        gestureList.hidden = !draft.gestures;
      });

      const displayRow = row('Display', select({
        label: 'Display',
        options: () => {
          const list = [['', 'Main display'], ...displays.map((d) => [String(d.id), d.label || `Display ${d.id}`])];
          if (draft.displayId !== null && !displays.some((d) => d.id === draft.displayId)) list.push([String(draft.displayId), 'Not connected']);
          return list;
        },
        get: () => (draft.displayId === null ? '' : String(draft.displayId)),
        set: (v) => { draft.displayId = v === '' ? null : displays.find((d) => String(d.id) === v)?.id ?? base.displayId; },
      }));
      bind(() => { displayRow.hidden = displays.length < 2 && draft.displayId === null; });

      const notchWidth = numberField({
        label: 'Notch width', get: () => draft.notchWidth, set: (v) => { draft.notchWidth = v === null ? null : Math.round(v); }, decimals: 0, grouping: false, min: 80, max: 400,
        suffix: () => 'px', reveal, cls: 'inline', active: () => draft.place === 'notch',
        placeholder: () => (notch?.width && !base.notchWidth ? formatInput(Math.round(notch.width), { locale, decimals: 0 }) : 'Auto'),
        hint: () => 'Only if the black shape doesn’t meet the notch.',
      });
      bind(() => { notchWidth.el.hidden = draft.place !== 'notch' || !('notchWidth' in draft); });

      const warn = numberField({
        label: 'Warn at', get: () => draft.warnAt, set: (v) => { draft.warnAt = Math.round(v); }, decimals: 0, min: 1, max: 100, required: true, suffix: () => '%', reveal, cls: 'inline',
      });

      let names;
      try { names = new Intl.DisplayNames('en', { type: 'currency' }); } catch { names = { of: (c) => c }; }
      const currency = row('Currency', select({
        label: 'Currency',
        options: () => [...new Set([...CURRENCIES, base.currency, draft.currency])].map((c) => [c, `${c} – ${names.of(c)}`]),
        get: () => draft.currency,
        // An exchange rate typed in for one currency is meaningless for the next.
        set: (v) => { if (v !== draft.currency) { draft.currency = v; draft.fxOverride = v === base.currency ? base.fxOverride : null; } },
      }), h('div', { class: 'st-hint' }));
      const currencyNote = currency.lastChild;
      bind(() => {
        currencyNote.hidden = draft.currency === base.currency;
        setText(currencyNote, 'Budgets and plan prices keep their numbers. Check them after switching.');
      });
      const fx = numberField({
        label: '$1 equals', get: () => draft.fxOverride, set: (v) => { draft.fxOverride = v; }, decimals: 6, grouping: false, min: 0.000001, max: 1e6,
        suffix: () => draft.currency, reveal, cls: 'inline',
        placeholder: () => (snap?.currency === draft.currency && snap.fx?.rate && snap.fx.source !== 'override' ? formatInput(snap.fx.rate, { locale, decimals: 4 }) : 'Auto'),
      });
      bind(() => { fx.el.hidden = draft.currency === 'USD'; });

      const versionText = h('span', { class: 'st-hint' });
      bind(() => setText(versionText, version ? `EdgeMeter ${version}` : 'EdgeMeter'));
      const quit = h('button', { type: 'button', class: 'st-link quiet', text: 'Quit', 'aria-label': 'Quit EdgeMeter', onclick: () => (isDirty() ? showAsk('quit') : edge.quit()) });

      return [
        displayRow, notchWidth.el,
        flip('Always show the rings', () => !draft.collapse, (v) => { draft.collapse = !v; }),
        clickRow, gestures, sessions, atLogin,
        hotkeyRow('hotkey', 'Shortcut', () => hotkeyOk),
        'promptHotkey' in draft && hotkeyRow('promptHotkey', 'Quick prompt shortcut', () => promptHotkeyOk),
        flip('Notifications', () => draft.notifications, (v) => { draft.notifications = v; }),
        'updates' in draft && flip('Look for updates once a day', () => draft.updates, (v) => { draft.updates = v; }),
        warn.el, currency, fx.el,
        h('div', { class: 'st-row-main st-quit' }, versionText, h('button', { type: 'button', class: 'st-link quiet', text: 'Restore defaults', onclick: restore }), quit),
      ];
    });
  }

  const GESTURES = [
    ['Swipe away from the edge, on the dot', 'Open'], ['Swipe towards the edge', 'Close'], ['Swipe up or down', 'Next ring'],
    ['Swipe away from the edge, on a card', 'Next period'], ['Pinch out, pinch in', 'Insights, back'],
  ];
  function gestureHelp(outer) {
    const inner = h('div', { class: 'st-region-in' }, h('dl', { class: 'st-gestures' },
      GESTURES.map(([how, what]) => h('div', {}, h('dt', { text: how }), h('dd', { text: what })))));
    const r = region(outer, inner);
    r.el.id = nextId();
    const button = h('button', {
      type: 'button', class: 'st-link', 'aria-expanded': 'false', 'aria-controls': r.el.id, text: 'Show the gestures',
      onclick: () => {
        r.set(!r.open);
        button.setAttribute('aria-expanded', String(r.open));
        setText(button, r.open ? 'Hide the gestures' : 'Show the gestures');
        if (r.open) showOpened(button, r);
      },
    });
    return h('div', { class: 'st-gesture-help' }, button, r.el);
  }

  function hotkeyRow(field, labelText, registered) {
    const labelId = nextId();
    const noteId = nextId();
    const keys = h('span', { class: 'st-keys', id: nextId() });
    const recorder = h('button', { type: 'button', class: 'st-recorder', 'aria-labelledby': `${labelId} ${keys.id}`, 'aria-describedby': noteId }, keys);
    const clear = h('button', { type: 'button', class: 'st-clear', 'aria-label': `Remove ${labelText.toLowerCase()}` }, svg('close'));
    const note = h('div', { class: 'st-hint', id: noteId, role: 'status' });
    let recording = false;
    let lingering = false;
    let hint = '';
    let error = '';

    function setRecording(on) {
      if (recording === on) return;
      recording = on;
      // While it listens, the present shortcut must reach this window instead of opening or closing the sidebar.
      try { edge.setHotkeySuspended?.(on); } catch { /* it then stays active */ }
      if (on) recorder.focus({ preventScroll: true });
      hint = '';
      error = '';
      cancelRecording = on ? () => setRecording(false) : () => {};
      sync();
    }
    recorder.addEventListener('click', () => setRecording(!recording));
    // The line below it goes only after a press that took the focus away has ended: or what was pressed would move from under the pointer.
    recorder.addEventListener('blur', () => {
      if (!recording) return;
      lingering = true;
      setRecording(false);
      const end = () => { clearTimeout(timer); window.removeEventListener('pointerup', up); lingering = false; sync(); };
      const up = () => setTimeout(end, 0);
      const timer = setTimeout(end, 600);
      window.addEventListener('pointerup', up);
    });
    recorder.addEventListener('keydown', (e) => {
      if (!recording) return;
      const bare = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (bare && e.code === 'Tab') { setRecording(false); return; }
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (bare && e.code === 'Escape') { setRecording(false); return; }
      if (bare && (e.code === 'Backspace' || e.code === 'Delete')) { setRecording(false); edit(() => { draft[field] = ''; }); return; }
      const got = acceleratorFromEvent(e, platform);
      const other = got.accelerator && Object.keys(SHORTCUTS).find((k) => k !== field && draft[k] === got.accelerator);
      if (other) {
        hint = '';
        error = SHORTCUTS[other];
        sync();
        return;
      }
      if (got.accelerator) {
        setRecording(false);
        edit(() => { draft[field] = got.accelerator; });
        announce(`Shortcut ${formatHotkey(got.accelerator, keyLabels)}`);
        return;
      }
      hint = got.pending ?? '';
      error = got.error ?? '';
      sync();
    });
    recorder.addEventListener('keyup', (e) => {
      if (!recording) return;
      e.preventDefault();
      const got = acceleratorFromEvent({ code: 'ShiftLeft', ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey, metaKey: e.metaKey }, platform);
      hint = got.pending;
      sync();
    });
    clear.addEventListener('click', () => { edit(() => { draft[field] = ''; }); recorder.focus(); });
    bind(() => {
      recorder.classList.toggle('recording', recording);
      setText(keys, recording ? hint || 'Press keys…' : formatHotkey(draft[field], keyLabels) || 'Off');
      clear.hidden = recording || !draft[field];
      const conflict = !recording && draft[field] && draft[field] === base[field] && !registered();
      const text = error || (recording ? 'Esc to cancel, ⌫ to switch it off' : conflict ? 'Another app already uses this shortcut. Choose a different one.' : '');
      if (lingering) return;
      setText(note, text);
      note.hidden = !text;
      note.classList.toggle('error', !!(error || conflict));
    });
    return row(h('span', { class: 'st-row-label', id: labelId, text: labelText }), h('div', { class: 'st-recorder-box' }, clear, recorder), note);
  }

  /* ---------- tab "Token costs" */

  function restore() {
    const fresh = readSettings({}, { locale });
    edit((d) => { for (const k of RESTORED) if (k in d && k in fresh) d[k] = clone(fresh[k]); });
    sync(true);
    const text = isDirty() ? 'Defaults are filled in, save to keep them. Providers and prices stay as they are.' : 'Everything is at its default already.';
    setMessage(text, 'note');
    announce(text);
    notifySize();
  }

  /** Rebuilds `el` only when `data` changed, so VoiceOver keeps its place and nothing flickers. */
  function rendersOnChange(el, build) {
    let last;
    return (data) => {
      const sig = JSON.stringify(data);
      if (sig === last) return;
      last = sig;
      el.replaceChildren(...build(data).flat().filter(Boolean));
    };
  }

  const num = (text, cls = '') => h('td', { class: `st-num ${cls}`, text });

  function buildCosts() {
    const tables = h('div', { class: 'st-costs' });
    // Tokens without any known price must not read as "free".
    const noPrice = (i) => !i.spent && i.breakdown?.length > 0 && i.breakdown.every((b) => b.priced === false);

    const modelHead = (i) => {
      const more = (i.breakdown?.length ?? 0) - 1;
      const title = i.title || i.name;
      return h('th', { scope: 'row', title: title === i.name ? title : `${title} (${i.name})` },
        h('span', { class: 'st-model', vars: { '--color': i.color } },
          h('span', { class: 'st-icon' }, providerIcon(i.icon)), h('span', { class: 'st-model-name', text: title }),
          more > 0 && h('span', { class: 'st-more', text: `+${more}`, title: `${more} more ${more === 1 ? 'model' : 'models'}` })));
    };

    /** On a flat plan the amount is not spent, so it has a table without "Spent" and "Left". */
    function costTable(items, totals, currency, plan) {
      const amount = (v, cls = '') => {
        const cell = num(v, cls);
        if (plan) cell.setAttribute('colspan', '2');
        return cell;
      };
      return h('table', { class: 'st-table' },
        h('caption', { class: 'st-sr', text: plan ? 'Flat plans' : 'Costs per provider' }),
        h('thead', {}, h('tr', {}, (plan ? ['Model', 'Used', 'At API prices'] : ['Model', 'Used', 'Spent', 'Left'])
          .map((t, i) => h('th', { scope: 'col', class: i ? 'st-num' : '', colspan: plan && i === 2 ? 2 : null, text: t })))),
        h('tbody', {}, items.map((i) => {
          if (i.status === 'error' || i.status === 'setup') {
            const text = i.status === 'error' ? 'Can’t be read' : SECRET_KINDS.includes(i.kind) ? 'Needs an API key' : 'Not set up';
            return h('tr', {}, modelHead(i), h('td', { colspan: 3, class: 'st-num st-dim', text, title: i.message || null }));
          }
          return h('tr', {}, modelHead(i), num(formatPercent(i.pct, locale), i.pct >= 100 ? 'st-bad' : ''), amount(noPrice(i) ? '–' : formatMoney(i.spent, currency, locale)),
            !plan && num(formatMoney(i.left, currency, locale), i.left < 0 ? 'st-bad' : ''));
        })),
        (!plan || items.length > 1) && h('tfoot', {}, h('tr', {}, h('th', { scope: 'row', text: 'Total' }), num(plan ? '' : formatPercent(totals?.pct, locale)),
          amount(formatMoney(totals?.spent, currency, locale)), !plan && num(formatMoney(totals?.left, currency, locale), totals?.left < 0 ? 'st-bad' : ''))));
    }
    const sum = (items) => items.reduce((n, i) => n + (i.spent || 0), 0);
    const drawTables = rendersOnChange(tables, ([items, plans, totals, currency]) => {
      const flat = items.filter((i) => plans.includes(i.id));
      const paid = items.filter((i) => !plans.includes(i.id));
      const parts = [
        flat.length > 0 && costTable(flat, { spent: sum(flat) }, currency, true),
        paid.length > 0 && costTable(paid, flat.length ? { ...totals, spent: sum(paid) } : totals, currency, false),
      ].filter(Boolean);
      return flat.length && paid.length && !plans.includes(items[0].id) ? parts.reverse() : parts;
    });
    const empty = h('p', { class: 'st-explain' });
    const stale = h('p', { class: 'st-note st-strong' });
    const notes = h('div', { class: 'st-notes' });
    const drawNotes = rendersOnChange(notes, (list) => list.map((text) => h('p', { class: 'st-note', text })));
    bind(() => {
      const items = (snap?.items ?? []).filter((i) => !moneyless(i));
      tables.hidden = !items.length;
      empty.hidden = !!items.length;
      setText(empty, snap ? 'No provider is switched on. Switch one on under Sidebar, Providers.' : 'Usage hasn’t been read yet.');
      const onPlan = (i) => i.flat ?? (!!i.plan || (snap.mode === 'live' && isFlat(base.providers.find((p) => p.id === i.id))));
      if (items.length) {
        drawTables([items.map(({ history, windows, forecast, ...i }) => ({ ...i, color: paintOf(i.color) })), items.filter(onPlan).map((i) => i.id), snap.totals, snap.currency]);
      }
      const waiting = snap && ((snap.period !== draft.period && draft.mode !== 'manual') || snap.mode !== draft.mode || snap.currency !== draft.currency);
      const shown = snap ? { live: PERIOD_NAMES[snap.period], manual: 'Manual', demo: 'Demo' }[snap.mode] : '';
      setText(stale, waiting && items.length ? `Still showing ${shown} in ${snap.currency}. Save to update.` : '');
      stale.hidden = !stale.textContent;
      drawNotes(items.length ? costNotes(snap, locale) : []);
    });
    const insights = linkTo('insights', 'Open insights');
    panels.costs.replaceChildren(...[tables, empty, stale, notes, insights && h('div', { class: 'st-insights' }, insights),
      h('div', { class: 'st-sections' }, buildUsage().el, buildRates().el, buildHistory().el)].filter(Boolean));
  }

  /* ---------- recap, and the totals EdgeMeter keeps */

  /** A button that deletes something only when it is pressed a second time, with a way back and what came of it. */
  function twoStep({ ask, sure: sureText, done, failed: failedText, run, after = () => {} }) {
    let sure = false;
    let busy = false;
    let result = '';
    let failed = false;
    const clear = h('button', { type: 'button', class: 'st-small', onclick: drop });
    const cancel = h('button', { type: 'button', class: 'st-small', text: 'Keep it', onclick: () => { sure = false; sync(); clear.focus({ preventScroll: true }); } });
    const outcome = h('div', { class: 'st-hint', role: 'status' });
    async function drop() {
      if (busy) return;
      if (!sure) { sure = true; result = ''; sync(); announce(sureText); return; }
      busy = true;
      sync();
      try {
        const res = await run();
        failed = !res?.ok;
        result = res?.message || (failed ? failedText : done);
        if (!failed) after();
      } catch (e) { failed = true; result = cleanError(e) || failedText; }
      busy = false;
      sure = false;
      sync();
    }
    bind(() => {
      setText(clear, busy ? 'Deleting…' : sure ? 'Really delete?' : ask);
      clear.classList.toggle('danger', sure);
      clear.setAttribute('aria-disabled', String(busy));
      cancel.hidden = !sure || busy;
      setText(outcome, result);
      outcome.hidden = !result;
      outcome.classList.toggle('error', failed);
    });
    return [h('div', { class: 'st-history-buttons' }, clear, cancel), outcome];
  }

  function buildHistory() {
    const canClear = typeof edge.clearHistory === 'function';
    const recap = segmented({
      label: 'Recap', small: true, options: [['off', 'Off'], ['daily', 'Daily'], ['weekly', 'Weekly']], get: () => draft.recap, set: (v) => { draft.recap = v; },
    });
    const recapNote = h('div', { class: 'st-hint' });
    recap.el.classList.add('st-recap');
    recap.el.append(recapNote);
    bind(() => {
      recap.el.hidden = !('recap' in draft);
      const text = { daily: 'A notification every morning about the day before.', weekly: 'A notification on Monday about the week before.' }[draft.recap] ?? '';
      setText(recapNote, text);
      recapNote.hidden = !text;
    });

    let since = null;
    let asked = false;
    async function askSince() {
      if (asked || typeof edge.getInsights !== 'function') return;
      asked = true;
      try { since = (await edge.getInsights({ range: 'year', providerId: null }))?.since ?? null; } catch { /* the text does without */ }
      sync();
    }
    const kept = h('p', { class: 'st-hint' });
    const keeps = h('div', { class: 'st-history' }, kept, canClear && twoStep({
      ask: 'Delete history', sure: 'Press again to delete the history', done: 'The history is deleted.', failed: 'The history could not be deleted.', run: () => edge.clearHistory(), after: () => { since = null; },
    }));
    bind(() => {
      keeps.hidden = !canClear;
      setText(kept, `EdgeMeter keeps hourly token totals, because Claude Code deletes its logs after about 30 days. Only numbers, only on this Mac${since ? `, since ${dateText(since, locale)}` : ''}.`);
    });
    const part = disclosure('Recap and history', () => [recap.el, keeps], { onOpen: askSince });
    bind(() => { part.el.hidden = !('recap' in draft) && !canClear; });
    return part;
  }

  function buildUsage() {
    return disclosure('Token usage and unit prices', () => {
      const wrap = h('div', { class: 'st-usage-wrap' });
      const draw = rendersOnChange(wrap, ([groups, rates, currency]) => {
        if (!groups.length) return [h('p', { class: 'st-hint', text: 'No tokens were used in this period.' })];
        return [
          h('table', { class: 'st-usage' },
            h('caption', { class: 'st-hint', text: 'Tokens, with the price in $ per 1M below' }),
            h('thead', {}, h('tr', {}, ['Input', 'Output', 'Cache read', 'Cache write'].map((t) => h('th', { scope: 'col', text: t })))),
            groups.map((g) => {
              const rate = rates.find((r) => r.model === g.model);
              return h('tbody', { vars: { '--color': g.color } },
                h('tr', { class: 'st-usage-head' }, h('th', { scope: 'rowgroup', colspan: 4 }, h('span', { class: 'st-model' },
                  h('span', { class: 'st-icon' }, providerIcon(g.icon)), h('span', { class: 'st-model-name', text: g.title || g.model, title: `${g.title || g.model} (${g.provider})` }),
                  h('span', { class: 'st-model-cost', text: g.priced === false ? 'No price' : formatMoney(g.spent, currency, locale) })))),
                h('tr', {}, RATE_FIELDS.map((f) => h('td', { text: formatTokens(g[f], locale) }))),
                h('tr', { class: 'st-usage-price' }, RATE_FIELDS.map((f) => h('td', { text: rate?.known || rate?.overridden ? usd(rate[f], locale) : '–' }))));
            })),
        ];
      });
      bind(() => draw([
        (snap?.items ?? []).filter((i) => !moneyless(i)).flatMap((i) => (i.breakdown ?? []).map((b) => ({ ...b, color: paintOf(i.color), icon: i.icon, provider: i.name }))),
        snap?.rates ?? [], snap?.currency ?? draft.currency,
      ]));
      return wrap;
    });
  }

  function buildRates() {
    const missing = h('span', { class: 'st-disclosure-extra warn' });
    const known = standard;
    const isMissing = (r) => !r.known && !r.overridden;
    bind(() => {
      const n = (snap?.rates ?? []).filter((r) => isMissing(r) && !draft.rates[r.model]).length;
      setText(missing, n ? `${n} without a price` : '');
      missing.hidden = !n;
    });
    return disclosure('Edit rates', (outer, revealOuter) => {
      const wrap = h('div', { class: 'st-rates' });
      const intro = h('p', { class: 'st-hint' });
      const rows = new Map();
      const reveal = () => { showTab('costs', false); revealOuter(); };
      const current = (model) => (snap?.rates ?? []).find((r) => r.model === model);
      bind(() => {
        const models = [...(snap?.rates ?? []).map((r) => [r.model, isMissing(r)])];
        for (const m of Object.keys({ ...base.rates, ...draft.rates })) if (!models.some(([x]) => x === m)) models.push([m, false]);
        // Once a row stands, it keeps its place while the panel is open: nothing jumps under the pointer.
        const order = models.sort((a, b) => b[1] - a[1]).map(([m]) => m);
        for (const [m, r] of rows) {
          if (order.includes(m) || r.el.contains(document.activeElement)) continue;
          r.dispose(); r.el.remove(); rows.delete(m);
        }
        for (const m of order) {
          if (rows.has(m)) continue;
          const { value, dispose } = scoped(() => rateRow(m, { current, known, isMissing, reveal }));
          rows.set(m, { el: value, dispose });
          const before = isMissing(current(m) ?? { known: true }) ? wrap.firstElementChild : null;
          wrap.insertBefore(value, before);
        }
        setText(intro, order.length ? 'US dollars per 1M tokens. Leave a box empty to use the standard price.' : 'Models appear here once they have been used.');
      });
      return [intro, wrap];
    }, { extra: missing });
  }

  function rateRow(model, { current, known, isMissing, reveal }) {
    const title = h('span', { class: 'st-model-name', title: model });
    const flag = h('span', { class: 'st-flag', text: 'No price, counted as 0' });
    const reset = h('button', { type: 'button', class: 'st-link', text: 'Reset', onclick: () => {
      for (const f of mine) f.input.value = '';
      edit(() => { delete draft.rates[model]; });
      mine[0].input.focus();
    } });
    const titleText = () => current(model)?.title || known.get(model)?.title || model;
    const labels = { input: 'Input', output: 'Output', cacheRead: 'Cache read', cacheWrite: 'Cache write' };
    const mine = RATE_FIELDS.map((f) => {
      const t = numberField({
        label: labels[f], grouping: false, decimals: 6, max: 1e5, terse: true, reveal,
        get: () => draft.rates[model]?.[f] ?? null,
        set: (v) => {
          const next = { ...draft.rates[model] };
          if (v === null) delete next[f]; else next[f] = v;
          if (Object.keys(next).length) draft.rates[model] = next; else delete draft.rates[model];
        },
        placeholder: () => {
          const now = current(model);
          const price = known.get(model)?.[f];
          if (price !== undefined) return formatInput(price, { locale, decimals: 4 }) || '–';
          return now?.known ? 'Auto' : '–';
        },
      });
      return t;
    });
    bind(() => {
      const name = titleText();
      setText(title, name);
      mine.forEach((m, i) => m.input.setAttribute('aria-label', `${name}, ${labels[RATE_FIELDS[i]]}, dollars per 1M tokens`));
      reset.setAttribute('aria-label', `Reset ${name} to standard prices`);
      const now = current(model);
      flag.hidden = !(now && isMissing(now) && !draft.rates[model]);
      reset.hidden = !draft.rates[model] && !mine.some((m) => m.field.stray());
    });
    return h('div', { class: 'st-rate', role: 'group' }, h('div', { class: 'st-rate-head' }, title, flag, reset), h('div', { class: 'st-rate-grid' }, mine.map((m) => m.el)));
  }

  /* ---------- lifecycle */

  /**
   * Remembers the standard prices in a new snapshot. Of an overridden model they are only visible
   * in the fields that `overrides`, the saved rates, leave alone.
   */
  function learnRates(overrides) {
    for (const r of snap?.rates ?? []) {
      if (!r.known) continue;
      if (!r.overridden) { standard.set(r.model, r); continue; }
      const next = { ...standard.get(r.model), ...r.standard, title: r.title };
      for (const f of RATE_FIELDS) if (overrides[r.model] && overrides[r.model][f] === undefined) next[f] = r[f];
      standard.set(r.model, next);
    }
  }

  function render() {
    for (const r of regions) r.animation?.cancel();
    for (const s of [fields, syncers, regions]) s.clear();
    buildSidebar();
    buildCosts();
  }

  function applyState(state = {}) {
    const incoming = readSettings(state.settings ?? base, { locale });
    if (state.secrets) secrets = { ...state.secrets };
    secretProblems = { ...(state.secretProblems ?? (state.secrets ? {} : secretProblems)) };
    login = state.login ?? login;
    permissions = state.permissions ?? permissions;
    toolFiles = state.toolFiles ?? toolFiles;
    notch = state.notch ?? notch;
    openers = null;
    limits = state.claudeLimits ?? null;
    if (state.displays) displays = state.displays;
    if (state.platform) platform = state.platform;
    if (state.version) version = state.version;
    if (state.update) newer = state.update;
    if (state.hotkeyOk !== undefined) hotkeyOk = state.hotkeyOk;
    if (state.promptHotkeyOk !== undefined) promptHotkeyOk = state.promptHotkeyOk;
    if (state.boardHotkeyOk !== undefined) boardHotkeyOk = state.boardHotkeyOk;
    if (state.higgsfield) higgsfield = state.higgsfield;
    snap = state.snapshot ?? getSnapshot() ?? snap;
    learnRates(incoming.rates);
    return incoming;
  }

  /** `state` is what edge.getState() returned. Unsaved edits from last time survive. */
  function open(state) {
    cancelRecording();
    const keep = isDirty();
    const incoming = applyState(state);
    draft = keep ? rebase(base, draft, incoming) : clone(incoming);
    base = incoming;
    isOpen = false;   // no resize events while the panel is being put together
    if (!keep) {
      setMessage('');
      saveButton.classList.remove('saved');
      render();
      showTab('sidebar', false);
      scroller.scrollTop = 0;
    }
    sync();
    isOpen = true;
    showTheme();
    updateFade();
    lastHeight = height();
    askForRules();
  }

  function close() {
    isOpen = false;
    showTheme(false);
    cancelRecording();
    hideAsk();
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }

  function update(snapshot) {
    if (!snapshot) return;
    snap = snapshot;
    learnRates(base.rates);
    if (isOpen) sync();
  }

  function onExternalSettings(payload) {
    const incoming = readSettings(payload?.settings ?? payload, { locale });
    if (payload?.hotkeyOk !== undefined) hotkeyOk = payload.hotkeyOk;
    if (payload?.promptHotkeyOk !== undefined) promptHotkeyOk = payload.promptHotkeyOk;
    if (payload?.boardHotkeyOk !== undefined) boardHotkeyOk = payload.boardHotkeyOk;
    if (payload?.higgsfield) higgsfield = payload.higgsfield;
    if (payload?.login) login = payload.login;
    if (payload?.notch) notch = payload.notch;
    // The status changes by itself too, for example once Codex trusts the hook. Empty: not read yet, says nothing.
    if (Object.keys(payload?.permissions ?? {}).length) permissions = payload.permissions;
    if (payload?.toolFiles) toolFiles = payload.toolFiles;
    if (payload?.update) newer = payload.update;
    draft = rebase(base, draft, incoming);
    base = incoming;
    if (isOpen) sync();
  }

  root.classList.add('settings');
  root.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyS') { e.preventDefault(); save(); return; }
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    if (pendingAsk) hideAsk(); else requestClose();
  });
  scroller.addEventListener('scroll', updateFade, { passive: true });
  root.replaceChildren(header, scroller, footer, live);
  render();
  showTab('sidebar', false);
  const observer = new ResizeObserver(notifySize);
  for (const el of [root, content, footer]) observer.observe(el);
  const unsubscribe = edge.onSettings?.(onExternalSettings);
  navigator.keyboard?.getLayoutMap?.().then((map) => {
    for (const [code, label] of map) if (/^Key[A-Z]$/.test(code) && /^\p{L}$/u.test(label)) keyLabels[code[3]] = label.toUpperCase();
    if (isOpen) sync();
  }).catch(() => {});

  /** For a host that goes away, as when the sidebar moves into the notch. */
  function destroy() {
    close();
    unsubscribe?.();
    observer.disconnect();
    clearTimeout(savedTimer);
    clearTimeout(announceTimer);
    root.replaceChildren();
  }

  return { open, close, update, isDirty, height, requestClose, destroy, focus: () => tabButtons.find((b) => b.tabIndex === 0).focus({ preventScroll: true }) };
}
