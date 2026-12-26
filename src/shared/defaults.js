// Default settings and validation. Shared by the main process and the renderer: no node imports here.

import { DEFAULT_THEME, normalizeTheme } from './themes.js';

export const SETTINGS_VERSION = 1;
export const MODES = ['live', 'manual', 'demo'];
export const PERIODS = ['today', '7d', '30d', 'month'];
export const RING_LABELS = ['percent', 'money', 'tokens'];
export const KINDS = ['claude-code', 'codex', 'gemini-cli', 'anthropic-api', 'openai-api', 'openrouter', 'higgsfield', 'feed'];
export const ICONS = ['claude', 'openai', 'gemini', 'openrouter', 'perplexity', 'higgsfield', 'generic'];
export const CLICKS = ['open', 'pin'];
export const PLACES = ['edge', 'notch'];
export const RECAPS = ['off', 'daily', 'weekly'];
export const OPENERS = ['app', 'terminal', 'url'];
export const RING_SOURCES = ['budget', 'plan'];
/** Kinds that need a key stored through window.edge.setSecret. */
export const SECRET_KINDS = ['anthropic-api', 'openai-api', 'openrouter'];
/** Kinds that count something else than money: never part of totals, history or anything with a currency. */
export const MONEYLESS_KINDS = ['higgsfield'];
/** Tools a quick prompt can start. */
export const PROMPT_TOOLS = ['claude-code', 'codex', 'gemini-cli'];
/** The rail shows at most this many enabled providers. */
export const MAX_RAIL = 12;
export const MAX_PROVIDERS = 24;

/** No budgets: how much somebody wants to spend is asked in the welcome panel, not guessed. */
export const PROVIDER_PRESETS = {
  codex: { name: 'Codex', icon: 'openai', color: '#a78bfa', enabled: true, budget: null },
  'claude-code': { name: 'Claude Code', icon: 'claude', color: '#e8636f', enabled: true, budget: null },
  'gemini-cli': { name: 'Gemini CLI', icon: 'gemini', color: '#4ff0b7', enabled: true, budget: null },
  'anthropic-api': { name: 'Anthropic API', icon: 'claude', color: '#f0a35e', enabled: false, budget: null },
  'openai-api': { name: 'OpenAI API', icon: 'openai', color: '#6cb6ff', enabled: false, budget: null },
  openrouter: { name: 'OpenRouter', icon: 'openrouter', color: '#c4c4cc', enabled: false, budget: null },
  higgsfield: { name: 'Higgsfield', icon: 'higgsfield', color: '#d4f24a', enabled: false, budget: null },
  feed: { name: 'Custom feed', icon: 'generic', color: '#ffd166', enabled: false, budget: null },
};

const REGION_CURRENCY = {
  US: 'USD', GB: 'GBP', CH: 'CHF', LI: 'CHF', JP: 'JPY', CA: 'CAD', AU: 'AUD', NZ: 'NZD', SE: 'SEK', NO: 'NOK',
  DK: 'DKK', PL: 'PLN', CZ: 'CZK', HU: 'HUF', RO: 'RON', TR: 'TRY', BR: 'BRL', MX: 'MXN', IN: 'INR',
  CN: 'CNY', HK: 'HKD', SG: 'SGD', KR: 'KRW', ZA: 'ZAR', IL: 'ILS', ID: 'IDR', MY: 'MYR', PH: 'PHP', TH: 'THB',
  IS: 'ISK',
};
/** Currencies with an automatic exchange rate (the ECB list). Others work with an fxOverride. */
export const CURRENCIES = ['EUR', ...new Set(Object.values(REGION_CURRENCY))];

export function currencyForLocale(locale) {
  const m = /^[a-z]{2,3}(?:[-_][a-z]{4})?[-_]([a-z]{2})\b/i.exec(typeof locale === 'string' ? locale : '');
  return (m && REGION_CURRENCY[m[1].toUpperCase()]) || 'EUR';
}

function presetProvider(kind) {
  const p = PROVIDER_PRESETS[kind];
  return {
    id: kind, kind, name: p.name, icon: p.icon, color: p.color, enabled: p.enabled, budget: p.budget,
    ringSource: 'budget', plan: null, open: null, options: kind === 'feed' ? { source: '' } : {}, manual: { spent: 0, tokens: 0 },
  };
}

export function defaultSettings({ locale } = {}) {
  return {
    version: SETTINGS_VERSION,
    welcomed: false,
    mode: 'live',
    period: 'today',
    ringLabel: 'percent',
    currency: currencyForLocale(locale),
    fxOverride: null,
    place: 'edge',
    edge: 'right',
    offsetY: 0.4,
    displayId: null,
    notchWidth: null,
    collapse: true,
    hotkey: 'Alt+Command+E',
    promptHotkey: 'Alt+Command+K',
    promptTool: PROMPT_TOOLS[0],
    projects: false,
    boardHotkey: '',
    launchAtLogin: false,
    notifications: true,
    updates: true, // look for a new version once a day
    warnAt: 80,
    click: 'open',
    recap: 'off',
    gestures: true,
    codeStates: true,
    theme: { ...DEFAULT_THEME },
    floating: [],
    providers: Object.keys(PROVIDER_PRESETS).map(presetProvider),
    rates: {},
  };
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const bool = (v, dflt) => (typeof v === 'boolean' ? v : dflt);
/** Finite number (numeric strings accepted), clamped; anything else gives dflt. */
function num(v, min, max, dflt) {
  if (typeof v === 'string' && v.trim() !== '') v = Number(v);
  if (typeof v !== 'number' || !Number.isFinite(v)) return dflt;
  return Math.min(max, Math.max(min, v));
}
function str(v, max, dflt) {
  if (typeof v !== 'string') return dflt;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max).trim();
  return s;
}
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** A subscription: what it is called and what it costs per month in the display currency. Without a price there is none. */
function normalizePlan(raw) {
  if (!isObj(raw)) return null;
  const price = num(raw.price, 0, 1e6, 0);
  return price > 0 ? { name: str(raw.name, 40, ''), price } : null;
}

/** What a click opens. It is handed to the system, so only plain names, absolute paths and https addresses pass. */
export function normalizeOpener(raw) {
  if (!isObj(raw) || !OPENERS.includes(raw.type) || typeof raw.target !== 'string') return null;
  const target = raw.target.trim();
  // eslint-disable-next-line no-control-regex
  if (!target || target.length > 1024 || /[\u0000-\u001f\u007f]/.test(target)) return null;
  if (raw.type === 'url') {
    try {
      const url = new URL(target);
      return url.protocol === 'https:' && !url.username && !url.password ? { type: 'url', target: url.href } : null;
    } catch {
      return null;
    }
  }
  const segments = target.split('/');
  if (target.startsWith('-') || segments.includes('..') || (segments.length > 1 && !target.startsWith('/'))) return null;
  return { type: raw.type, target };
}

function normalizeProvider(raw, usedIds) {
  if (!isObj(raw)) return null;
  const kind = KINDS.includes(raw.kind) ? raw.kind : KINDS.includes(raw.id) && raw.kind === undefined ? raw.id : null;
  if (!kind) return null;
  const base = presetProvider(kind);
  let id = str(raw.id, 64, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!id || FORBIDDEN_KEYS.has(id)) id = kind;
  if (usedIds.has(id)) {
    let n = 2;
    while (usedIds.has(`${id}-${n}`)) n += 1;
    id = `${id}-${n}`;
  }
  usedIds.add(id);
  const options = {};
  if (isObj(raw.options)) {
    for (const [k, v] of Object.entries(raw.options).slice(0, 32)) {
      if (FORBIDDEN_KEYS.has(k)) continue;
      if (typeof v === 'string') options[k] = v.trim().slice(0, 2048);
      else if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) options[k] = v;
    }
  }
  if (kind === 'feed' && typeof options.source !== 'string') options.source = '';
  if (kind === 'higgsfield') {
    // How many credits there are when it is full, if the user says so; otherwise found out.
    const credits = num(options.credits, 0, 1e9, 0);
    delete options.credits;
    if (credits > 0) options.credits = credits;
  }
  const manual = isObj(raw.manual) ? raw.manual : {};
  let budget = base.budget;
  if (raw.budget === null) budget = null;
  else if (raw.budget !== undefined) budget = num(raw.budget, 0, 1e9, base.budget);
  if (budget === 0 || MONEYLESS_KINDS.includes(kind)) budget = null;
  return {
    id,
    kind,
    name: str(raw.name, 40, '') || base.name,
    icon: oneOf(raw.icon, ICONS, base.icon),
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color.toLowerCase() : base.color,
    enabled: bool(raw.enabled, base.enabled),
    budget,
    ringSource: oneOf(raw.ringSource, RING_SOURCES, 'budget'),
    plan: MONEYLESS_KINDS.includes(kind) ? null : normalizePlan(raw.plan),
    open: normalizeOpener(raw.open),
    options,
    manual: { spent: num(manual.spent, 0, 1e9, 0), tokens: Math.round(num(manual.tokens, 0, 1e15, 0)) },
  };
}

const displayOf = (v) => ((typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v !== '' && v.length <= 64) ? v : null);

/** Rings that float on the desktop: where their centre is, in screen points. A ring that is not shown cannot float. */
function normalizeFloating(raw, providers) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const f of raw.slice(0, 200)) {
    if (!isObj(f) || out.some((x) => x.id === f.id) || !providers.some((p) => p.enabled && p.id === f.id)) continue;
    const x = num(f.x, -1e6, 1e6, null);
    const y = num(f.y, -1e6, 1e6, null);
    if (x !== null && y !== null) out.push({ id: f.id, x: Math.round(x), y: Math.round(y), displayId: displayOf(f.displayId) });
  }
  return out;
}

function normalizeRates(raw) {
  const out = {};
  if (!isObj(raw)) return out;
  for (const [model, r] of Object.entries(raw).slice(0, 500)) {
    const key = model.trim().slice(0, 200);
    if (!key || FORBIDDEN_KEYS.has(key) || !isObj(r)) continue;
    const rate = {};
    for (const f of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      const n = r[f] === null ? null : num(r[f], 0, 1e5, null);
      if (n !== null) rate[f] = n;
    }
    if (Object.keys(rate).length) out[key] = rate;
  }
  return out;
}

/** Turns anything into valid settings. Never throws; unknown top-level keys are dropped. */
export function normalizeSettings(input, { locale } = {}) {
  const d = defaultSettings({ locale });
  try {
    if (typeof input === 'string') input = JSON.parse(input);
  } catch {
    return d;
  }
  if (!isObj(input)) return d;
  try {
    const s = input;
    let providers = d.providers;
    if (Array.isArray(s.providers)) {
      const used = new Set();
      providers = [];
      for (const raw of s.providers.slice(0, 200)) {
        if (providers.length >= MAX_PROVIDERS) break;
        const p = normalizeProvider(raw, used);
        if (p) providers.push(p);
      }
      // Built-in kinds an older file does not know yet are offered, switched off.
      for (const kind of KINDS) {
        if (kind === 'feed' || providers.some((p) => p.kind === kind)) continue;
        providers.push(normalizeProvider({ ...presetProvider(kind), enabled: false }, used));
      }
    }
    const currency = typeof s.currency === 'string' && /^[a-z]{3}$/i.test(s.currency.trim())
      ? s.currency.trim().toUpperCase() : d.currency;
    const fx = num(s.fxOverride, 1e-6, 1e6, null);
    const displayId = displayOf(s.displayId);
    const notchWidth = Number(s.notchWidth) > 0 ? num(s.notchWidth, 80, 400, null) : null;
    const shortcut = (v, dflt) => {
      const wish = str(v, 64, dflt);
      return /^[\x20-\x7e]*$/.test(wish) ? wish : dflt;
    };
    return {
      version: SETTINGS_VERSION,
      welcomed: s.welcomed === true, // missing in a file of 1.0: those users are asked once, too
      mode: oneOf(s.mode, MODES, d.mode),
      period: oneOf(s.period, PERIODS, d.period),
      ringLabel: oneOf(s.ringLabel, RING_LABELS, d.ringLabel),
      currency,
      fxOverride: s.fxOverride === null || Number(s.fxOverride) <= 0 ? null : fx,
      place: oneOf(s.place, PLACES, d.place),
      edge: oneOf(s.edge, ['right', 'left'], d.edge),
      offsetY: num(s.offsetY, 0, 1, d.offsetY),
      displayId,
      notchWidth: notchWidth && Math.round(notchWidth),
      collapse: bool(s.collapse, d.collapse),
      hotkey: shortcut(s.hotkey, d.hotkey),
      promptHotkey: shortcut(s.promptHotkey, d.promptHotkey),
      promptTool: oneOf(s.promptTool, PROMPT_TOOLS, d.promptTool),
      projects: s.projects === true, // names of folders are kept only for whoever asked for it
      boardHotkey: shortcut(s.boardHotkey, d.boardHotkey),
      launchAtLogin: bool(s.launchAtLogin, d.launchAtLogin),
      notifications: bool(s.notifications, d.notifications),
      updates: bool(s.updates, d.updates),
      warnAt: Math.round(num(s.warnAt, 1, 100, d.warnAt)),
      click: oneOf(s.click, CLICKS, d.click),
      recap: oneOf(s.recap, RECAPS, d.recap),
      gestures: bool(s.gestures, d.gestures),
      codeStates: bool(s.codeStates, d.codeStates),
      theme: normalizeTheme(s.theme),
      floating: normalizeFloating(s.floating, providers),
      providers,
      rates: normalizeRates(s.rates),
    };
  } catch {
    return d;
  }
}
