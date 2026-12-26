// A stand-in for the app's bridge, for a plain browser: index.html?mock=1[&scenario=over][&edge=left][&anchor=300]
// or createMock() inside another page. Everything here is made up. It is never loaded inside the app.
import { defaultSettings, normalizeSettings } from '../../shared/defaults.js';
import { CLIPS, PICTURES } from './mock-media.js';
import { RUNNING, detailsOf, projectsOf, summaryOf } from './mock-projects.js';

const HOUR = 3600e3;

function hourly(now, total, seed, points = 24) {
  let x = seed;
  const raw = Array.from({ length: points }, (_, i) => {
    x = (x * 16807) % 2147483647;
    const day = Math.max(0, Math.sin(((i - 5) / 19) * Math.PI));
    return day * (0.25 + (x % 1000) / 1000);
  });
  const sum = raw.reduce((a, b) => a + b, 0) || 1;
  return raw.map((v, i) => ({ t: now - (points - 1 - i) * HOUR, spent: (v / sum) * total }));
}

function item(now, id, over) {
  const base = {
    id, kind: id, status: 'ok', message: '', estimated: true, forecast: null, tokensLeft: null, windows: [], breakdown: [],
    ...over,
  };
  const budget = base.budget ?? null;
  const total = base.total ?? Math.round(base.spent * 1.9e6);
  return {
    ...base,
    budget,
    pct: base.pct !== undefined ? base.pct : budget ? (base.spent / budget) * 100 : null,
    left: budget === null ? null : budget - base.spent,
    tokens: { input: total * 0.06, output: total * 0.04, cacheRead: total * 0.82, cacheWrite: total * 0.08, total },
    history: base.history ?? hourly(now, base.spent, 7 + id.length * 31),
  };
}

const CODEX = { name: 'Codex', icon: 'openai', color: '#a78bfa', title: 'GPT-6.3 Astra', spent: 0.58, budget: 2.77 };
const CLAUDE = { name: 'Claude Code', icon: 'claude', color: '#e8636f', title: 'Claude Sonnet 5.5', spent: 2.44, budget: 3.33 };
const THIRD = { name: 'Perplexity', icon: 'perplexity', color: '#4ff0b7', title: 'Decider v1.3', spent: 2.6, budget: 4.99 };

/** Higgsfield: credits instead of money. `results` = how many finished pictures there are already. */
let nextMedia = 1;
function finished(kind, at) {
  const list = kind === 'video' ? CLIPS : PICTURES;
  const n = nextMedia++;
  const { draw, ...rest } = list[(n - 1) % list.length];
  return { id: `media-${n}`, ...rest, at, state: 'done', message: '', thumb: draw(), ready: true, bytes: kind === 'video' ? 8.4e6 : 1.9e6 };
}
function higgsfield(now, results = 5) {
  const list = Array.from({ length: results }, (_, i) => finished(i === 2 ? 'video' : 'image', now - (i * 47 + 26) * 60e3));
  if (results > 4) Object.assign(list[3], { state: 'failed', message: 'It could not be made. The credits were given back.', thumb: null, ready: false, bytes: 0 });
  return {
    id: 'higgsfield', kind: 'higgsfield', name: 'Higgsfield', title: 'Higgsfield', icon: 'higgsfield', color: '#d4f24a', status: 'ok', message: '',
    spent: null, estimated: false, budget: null, left: null, pct: (1 - 1840 / 4000) * 100, tokens: null, windows: [], history: [], breakdown: [], forecast: null, tokensLeft: null,
    credits: { left: 1840, of: 4000, plan: 'ultra', asOf: now }, making: [], results: list,
  };
}
const moneyless = (i) => i.kind === 'higgsfield';

const UNUSED = { spent: 0, total: 0, status: 'empty', message: 'Nothing used today' };
const UNREADY = { spent: 0, total: 0, pct: null, budget: null, status: 'setup' };

const SCENARIOS = {
  demo: (now) => [
    item(now, 'codex', { ...CODEX, forecast: 0.9 }),
    item(now, 'claude-code', { ...CLAUDE, windows: [{ label: '5h', pct: 62, resetsAt: now + 1.6 * HOUR }, { label: 'Week', pct: 31, resetsAt: now + 80 * HOUR }] }),
    item(now, 'gemini-cli', { ...THIRD, forecast: 4.1 }),
  ],
  warn: (now) => [
    item(now, 'codex', { ...CODEX }),
    item(now, 'claude-code', { ...CLAUDE, spent: 2.93, status: 'warn', message: '88% of the budget is used.', forecast: 4.2, windows: [{ label: '5h', pct: 71, resetsAt: now + 1.6 * HOUR }] }),
    item(now, 'gemini-cli', { ...THIRD, spent: 4.11, status: 'warn', message: '82% of the budget is used.' }),
  ],
  over: (now) => [
    item(now, 'codex', { ...CODEX, spent: 2.35, status: 'warn', message: '85% of the budget is used.', forecast: 4.1 }),
    item(now, 'claude-code', { ...CLAUDE, spent: 3.73, status: 'over', message: 'Over budget.', windows: [{ label: '5h', pct: 91, resetsAt: now + 1.6 * HOUR }] }),
    item(now, 'gemini-cli', { ...THIRD, spent: 7.4, status: 'over', message: 'Over budget.' }),
  ],
  error: (now) => [
    item(now, 'codex', { ...CODEX, spent: 0, total: 0, pct: null, budget: null, title: 'Codex', status: 'setup', message: 'No Codex logs on this Mac yet. Run codex once and it shows up here.' }),
    item(now, 'claude-code', { ...CLAUDE, status: 'error', message: 'Could not reach the server. Showing the last known numbers.' }),
    item(now, 'gemini-cli', { ...THIRD, spent: 0, total: 0, pct: null, budget: null, title: 'OpenAI API', icon: 'openai', status: 'error', message: 'The key was rejected. Use an admin key with permission to read usage.' }),
  ],
  nobudget: (now) => [
    item(now, 'codex', { ...CODEX, budget: null }),
    item(now, 'claude-code', { ...CLAUDE, budget: null, spent: 184.2 }),
    item(now, 'gemini-cli', { ...THIRD, spent: 0, total: 0, budget: 1.67, pct: 0, status: 'empty', message: 'Nothing used today', title: 'Gemini CLI', icon: 'gemini' }),
  ],
  empty: (now) => [
    item(now, 'codex', { ...CODEX, title: 'Codex', ...UNUSED }),
    item(now, 'claude-code', { ...CLAUDE, title: 'Claude Code', ...UNUSED }),
    item(now, 'gemini-cli', { ...THIRD, title: 'Perplexity', ...UNUSED }),
  ],
  setup: (now) => [
    item(now, 'codex', { ...CODEX, title: 'Codex', ...UNREADY, message: 'No Codex logs on this Mac yet. Run codex once and it shows up here.' }),
    item(now, 'claude-code', { ...CLAUDE, title: 'Claude Code', ...UNREADY, message: 'No Claude Code logs on this Mac yet. Run claude once and it shows up here.' }),
    item(now, 'gemini-cli', { ...THIRD, title: 'Perplexity', ...UNREADY, message: 'Add a key in settings to read your usage.' }),
  ],
  // The first start: rings still show plain amounts, because nobody has set a budget.
  first: (now) => [
    item(now, 'codex', { ...CODEX, budget: null }),
    item(now, 'claude-code', { ...CLAUDE, budget: null }),
    item(now, 'gemini-cli', { ...THIRD, name: 'Gemini CLI', icon: 'gemini', title: 'Gemini CLI', budget: null, ...UNREADY, message: 'No Gemini CLI logs on this Mac yet. Run gemini once and it shows up here.' }),
  ],
  // Two tools on a flat plan: their limits count, the money is only what it would have cost.
  plan: (now) => [
    item(now, 'codex', { ...CODEX, flat: true, plan: { name: 'Plus', price: 23 }, spent: 2.9, budget: null, pct: 34, windows: [{ label: '5h', pct: 34, resetsAt: now + 3.1 * HOUR }, { label: 'Week', pct: 18, resetsAt: now + 100 * HOUR }] }),
    item(now, 'claude-code', { ...CLAUDE, flat: true, plan: { name: 'Max', price: 100 }, title: 'Claude Opus 5.6', spent: 18.4, budget: null, pct: 62, windows: [{ label: '5h', pct: 62, resetsAt: now + 1.6 * HOUR }, { label: 'Week', pct: 31, resetsAt: now + 80 * HOUR }, { label: 'Opus', pct: 44, resetsAt: now + 80 * HOUR }] }),
    item(now, 'gemini-cli', { ...THIRD, forecast: 4.1 }),
  ],
  // At this pace the 5 hour limit is used up before it starts again.
  runsout: (now) => [
    item(now, 'codex', { ...CODEX, flat: true, plan: { name: 'Plus', price: 23 }, spent: 2.9, budget: null, pct: 34, windows: [{ label: '5h', pct: 34, resetsAt: now + 3.1 * HOUR, runsOutAt: null, pace: 'steady' }, { label: 'Week', pct: 18, resetsAt: now + 100 * HOUR, runsOutAt: null, pace: null }] }),
    item(now, 'claude-code', { ...CLAUDE, flat: true, plan: { name: 'Max', price: 100 }, title: 'Claude Opus 5.6', spent: 31.2, budget: null, pct: 74, windows: [{ label: '5h', pct: 74, resetsAt: now + 2.4 * HOUR, runsOutAt: now + 0.8 * HOUR, pace: 'fast' }, { label: 'Week', pct: 38, resetsAt: now + 80 * HOUR, runsOutAt: null, pace: 'steady' }] }),
    item(now, 'gemini-cli', { ...THIRD, forecast: 4.1 }),
  ],
  higgsfield: (now) => [...SCENARIOS.demo(now), higgsfield(now)],
  signin: (now) => [...SCENARIOS.demo(now).slice(0, 2), { ...higgsfield(now, 0), pct: null, credits: null, status: 'setup', message: 'Sign in to Higgsfield in settings to see your credits and pictures.' }],
  none: () => [],
  loading: () => null,
  one: (now) => [item(now, 'claude-code', { ...CLAUDE, title: 'Claude Opus 5.6', windows: [{ label: '5h', pct: 62, resetsAt: now + 1.6 * HOUR }] })],
  six: (now) => [
    ...SCENARIOS.demo(now).slice(0, 2),
    item(now, 'gemini-cli', { ...THIRD, name: 'Gemini CLI', icon: 'gemini', title: 'Gemini 3.5 Pro' }),
    item(now, 'openrouter', { name: 'OpenRouter', icon: 'openrouter', color: '#6cb6ff', title: 'A model with quite a long name (preview)', spent: 1284.4, budget: 1500, status: 'warn', message: '86% used' }),
    item(now, 'perplexity', { name: 'Perplexity', icon: 'perplexity', color: '#f0a35e', title: 'Sonar', spent: 0.02, budget: 3 }),
    item(now, 'feed', { name: 'Team feed', icon: 'generic', color: '#ffd166', title: 'Team feed', spent: 4.2, budget: null }),
  ],
  twelve: (now) => [
    ...SCENARIOS.six(now),
    item(now, 'anthropic-api', { ...CLAUDE, name: 'Anthropic API', color: '#f0a35e', title: 'Claude Haiku 5.5', spent: 1.1, budget: 3 }),
    item(now, 'openai-api', { ...CODEX, name: 'OpenAI API', color: '#6cb6ff', title: 'GPT-6.3 Terra', spent: 2.9, budget: 4 }),
    ...[['Build server', '#4ff0b7', 0.4, 2], ['Research', '#ff8fb1', 1.9, 2], ['Support bot', '#c4c4cc', 5.2, 5], ['Playground', '#a78bfa', 0.1, 1]].map(([name, color, spent, budget], i) => item(now, `feed-${i + 2}`, { name, icon: 'generic', color, title: name, spent, budget, status: spent > budget ? 'over' : spent > budget * 0.8 ? 'warn' : 'ok' })),
  ],
};

/* What getWelcome() says. `first` is a new user's Mac: two tools found, one not. */
const TOOLS = [
  { id: 'claude-code', kind: 'claude-code', name: 'Claude Code', icon: 'claude', color: '#e8636f', found: true, spent30: 214.6, tokens30: 407e6, suggested: 220, hasLimits: false },
  { id: 'codex', kind: 'codex', name: 'Codex', icon: 'openai', color: '#a78bfa', found: true, spent30: 38.2, tokens30: 61e6, suggested: 40, hasLimits: true },
  { id: 'gemini-cli', kind: 'gemini-cli', name: 'Gemini CLI', icon: 'gemini', color: '#4ff0b7', found: false, spent30: 0, tokens30: 0, suggested: null, hasLimits: false },
];
const FOUND = { two: 2, one: 1, none: 0, all: 3 };

/* Permission requests, as src/permissions reports them. Codex waits for an answer, so it gives up after a minute. */
const WAIT_MS = 60e3;
// What the tools send, field names included. The panel leaves out of `json` what it already shows, so the values match.
const META = { serverFrom: null, subagent: null };
const EDIT = {
  path: '/Users/me/edgemeter/src/alerts.js',
  before: "const limit = 80;\nif (used > limit) warn('Almost used up');\n",
  after: "const limit = settings.warnAt;\nif (used >= limit) warn(`${used}% used`);\n",
};
const ask = (command, description, more) => ({ detail: { command, json: { command, description, ...more }, meta: META }, says: description });
const REQUESTS = {
  command: { tool: 'claude-code', kind: 'command', title: 'Run a command', ...ask('npm install --save-dev vitest && npm test', 'Install the test runner and run all tests') },
  codex: { tool: 'codex', kind: 'command', project: 'shop-api', session: 'c7d8', title: 'Run a command', ...ask('git push origin main', 'Push the finished change', { sandbox_permissions: 'require_escalated' }) },
  edit: { tool: 'claude-code', kind: 'edit', title: 'Change a file', detail: { ...EDIT, json: { file_path: EDIT.path, old_string: EDIT.before, new_string: EDIT.after }, meta: META }, says: null },
  web: { tool: 'claude-code', kind: 'web', project: 'shop-api', session: 'c7d8', title: 'Open a web page', detail: { url: 'https://nodejs.org/api/net.html', json: { url: 'https://nodejs.org/api/net.html' }, meta: META }, says: null },
  rule: { tool: 'claude-code', kind: 'command', title: 'Run a command', ...ask('npm test', 'Run the tests'), rule: { text: 'npm test', where: 'edgemeter', file: 'edgemeter/.claude/settings.local.json' } },
  question: { tool: 'gemini-cli', kind: 'question', title: 'Waiting in the terminal', detail: {}, says: null, answerable: false },
};

/* What the MCP panel shows: names and hosts only, like the real thing. */
const server = (id, name, kind, target, scope, state, more) => ({ id, name, kind, target, scope, state, message: '', seenAt: Date.now() - 12 * 60e3, switchable: true, why: '', ...more });
const mcpDemo = () => ({
  tools: [
    {
      tool: 'claude-code', found: true,
      servers: [server('m1', 'higgsfield', 'web', 'mcp.higgsfield.ai', 'user', 'on'), server('m2', 'browser', 'local', 'npx', 'user', 'on'), server('m3', 'calendar', 'web', 'mcp.calendar.example', 'plugin', 'signin', { message: 'Sign in again in Claude Code' })],
      projects: [
        { id: 'p1', name: 'edgemeter', servers: [server('m4', 'browser', 'local', 'npx', 'user', 'on'), server('m5', 'design-files', 'web', 'files.example.com', 'project', 'trouble', { message: 'Could not connect' })] },
        { id: 'p2', name: 'shop-api', servers: [server('m6', 'database', 'local', 'uvx', 'shared', 'unapproved', { message: '', switchable: false, why: 'Claude Code asks you about it when you start it in this project.' }), server('m7', 'browser', 'local', 'npx', 'user', 'off')] },
      ],
    },
    { tool: 'codex', found: true, servers: [server('m8', 'docs', 'local', 'node', 'user', 'on'), server('m9', 'tickets', 'web', 'tickets.example.com', 'user', 'unknown', { seenAt: null })], projects: [] },
    { tool: 'gemini-cli', found: false, servers: [], projects: [] },
  ],
});

const has = (scenario) => Object.hasOwn(SCENARIOS, scenario ?? '');

/**
 * Returns { edge, mock } and touches nothing outside itself.
 * edge: same methods as window.edge in the app. mock: { calls, scenarios, set(), command(), spend(), cross(), reset(), request(), withdraw() }.
 * `height` limits how far a drag can go. `found` = tools on this Mac: 'two' | 'one' | 'none' | 'all'.
 * `projects`: 'off' | 'demo' | 'many' | 'empty', see mock.projects().
 */
export function createMock({ scenario = 'demo', settings = {}, anchorY = 320, height = Infinity, found = 'two', projects = 'off' } = {}) {
  const listeners = { snapshot: new Set(), settings: new Set(), command: new Set(), requests: new Set(), projects: new Set() };
  // Works before and after the defaults know these two.
  const normal = (x) => ({ ...normalizeSettings(x), projects: x.projects === true, boardHotkey: typeof x.boardHotkey === 'string' ? x.boardHotkey : '' });
  const on = (key) => (cb) => { listeners[key].add(cb); return () => listeners[key].delete(cb); };
  const emit = (key, value) => { for (const cb of listeners[key]) cb(value); };
  const calls = [];
  const log = (name, ...args) => calls.push([name, ...args]);

  const state = {
    settings: normal({ ...defaultSettings({ locale: 'de-DE' }), mode: 'demo', welcomed: scenario !== 'first', ...settings }),
    anchorY,
    secrets: {},
    found,
    claudeLimits: 'off',
    notch: { width: 200, height: 37, real: true },
    requests: [],
    permissions: Object.fromEntries(['claude-code', 'codex', 'gemini-cli'].map((id) => [id, { state: 'off', message: '', note: '' }])),
    higgsfield: { state: 'on', message: '', host: 'higgsfield.ai' },
    mcp: mcpDemo(),
    mcpServer: { 'claude-code': { state: 'off', message: '', lastAsked: null }, codex: { state: 'off', message: '', lastAsked: null }, 'gemini-cli': { state: 'missing', message: 'Not on this Mac', lastAsked: null } },
    rules: [],
    projects: projectsOf(projects === 'off' ? 'demo' : projects),
    running: false, // the sessions of the demo are in the rings
    since: Date.now() - 41 * 24 * HOUR,
    items: null,
    snapshot: undefined, // set from outside, used as it is
    update: { state: 'none' },
  };
  const load = (name) => { state.items = SCENARIOS[has(name) ? name : 'demo'](Date.now()); state.snapshot = undefined; if (state.running) run(); };

  function build() {
    if (state.snapshot !== undefined) return state.snapshot;
    const now = Date.now();
    const { items } = state;
    if (!items) return null;
    const priced = items.filter((i) => !moneyless(i));
    const sum = (f) => priced.reduce((a, i) => a + (f(i) ?? 0), 0);
    const budget = sum((i) => i.budget);
    const spent = sum((i) => (budget && i.budget === null ? 0 : i.spent)); // a flat plan has no part in the budgets
    return structuredClone({
      generatedAt: now, mode: state.settings.mode, period: state.settings.period, currency: state.settings.currency,
      fx: { rate: 0.86, source: 'ecb', asOf: '2026-12-24' }, pricesAsOf: '2026-12-26', items,
      totals: { spent, budget: budget || null, left: budget ? budget - spent : null, pct: budget ? (spent / budget) * 100 : null, tokens: sum((i) => i.tokens.total) },
      rates: priced.map((i) => ({ model: i.title.toLowerCase().replace(/\s+/g, '-'), title: i.title, input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, overridden: false, known: true })),
    });
  }
  const settingsEvent = () => ({
    settings: structuredClone(state.settings), anchorY: state.anchorY, notch: { ...state.notch }, naturalScroll: true, permissions: structuredClone(state.permissions),
    higgsfield: { ...state.higgsfield }, mcpServer: structuredClone(state.mcpServer), promptHotkeyOk: true, boardHotkeyOk: true,
    update: { ...state.update },
  });
  /** The past, worked out when somebody asks for it. */
  async function history() {
    const { mockInsights, mockRecap } = await import('./mock-history.js');
    return { get: mockInsights((state.items ?? []).filter((i) => !moneyless(i)), { currency: state.settings.currency }), recap: mockRecap };
  }
  const emitSnapshot = () => { emit('snapshot', build()); emitProjects(); };

  /** Sets what one provider has spent and works out everything that follows from it. */
  function setSpent(i, spent) {
    const it = state.items[i];
    const factor = it.spent > 0 ? spent / it.spent : 0;
    for (const k of Object.keys(it.tokens)) it.tokens[k] = factor ? Math.round(it.tokens[k] * factor) : Math.round(spent * 1.9e6 * (k === 'total' ? 1 : 0.25));
    if (factor) it.history.at(-1).spent += spent - it.spent;
    else it.history = hourly(Date.now(), spent, 7);
    it.spent = spent;
    if (it.budget !== null) {
      it.pct = (spent / it.budget) * 100;
      it.left = it.budget - spent;
    }
    grade(it);
  }
  function grade(it) {
    const { warnAt } = state.settings;
    if (it.pct !== null && it.pct >= 100) { it.status = 'over'; it.message = 'Over budget.'; }
    else if (it.pct !== null && it.pct >= warnAt) { it.status = 'warn'; it.message = `${Math.round(it.pct)}% of the budget is used.`; }
    else if (it.spent === 0) { it.status = 'empty'; it.message = 'Nothing used today'; }
    else { it.status = 'ok'; it.message = ''; }
  }
  const pick = (index) => (state.items?.length ? Math.max(0, Math.min(state.items.length - 1, index ?? 0)) : -1);

  const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });
  const emitRequests = () => emit('requests', structuredClone(state.requests));
  let nextRequest = 1;
  let nextSession = 1;
  const URGENT = ['waiting', 'error', 'done', 'working'];
  /** Item `it` now has these coding sessions. */
  function setSessions(it, list) {
    it.sessions = list;
    it.activity = [...list].sort((a, b) => URGENT.indexOf(a.state) - URGENT.indexOf(b.state) || b.since - a.since)[0] ?? null;
  }
  /** While a tool asks, its session waits. */
  function markAsking(kind, asking) {
    const it = state.items?.find((i) => i.kind === kind);
    if (!it) return;
    const others = (it.sessions ?? []).filter((x) => x.detail !== 'permission');
    setSessions(it, asking ? [...others, { id: `ask-${kind}`, providerId: kind, project: kind === 'codex' ? 'shop-api' : 'edgemeter', state: 'waiting', since: Date.now(), detail: 'permission' }] : others);
    emitSnapshot();
  }
  const answered = (r) => { if (!state.requests.some((x) => x.tool === r.tool)) markAsking(r.tool, false); };

  const each = (fn) => { for (const t of state.mcp.tools) for (const x of [...t.servers, ...t.projects.flatMap((p) => p.servers)]) fn(x, t); };
  function setServer(tool, status, message) {
    state.mcpServer[tool] = status;
    emit('settings', settingsEvent());
    return { ok: true, message, status: structuredClone(state.mcpServer) };
  }
  function setHiggsfield(status) {
    state.higgsfield = status;
    emit('settings', settingsEvent());
  }
  const maker = () => state.items?.find(moneyless) ?? null;
  /** The ring for Higgsfield is there and switched on. */
  function ensureHiggsfield() {
    if (!state.settings.providers.find((p) => p.kind === 'higgsfield')?.enabled) {
      state.settings = normal({ ...state.settings, providers: state.settings.providers.map((p) => (p.kind === 'higgsfield' ? { ...p, enabled: true } : p)) });
      emit('settings', settingsEvent());
    }
    const it = maker();
    if (it?.credits) return it;
    const next = higgsfield(Date.now());
    if (it) state.items[state.items.indexOf(it)] = next; else (state.items ??= []).push(next);
    return next;
  }

  let dragFrom = null;
  /* ---- projects ---- */

  let nextRun = 1;
  /** The sessions of the demo, in the rings of their tools. */
  function run() {
    for (const it of state.items ?? []) {
      const mine = RUNNING.filter(([tool]) => tool === it.kind);
      if (mine.length) setSessions(it, mine.map(([tool, project, how, ago]) => ({ id: `run-${nextRun++}`, providerId: tool, project, state: how, since: Date.now() - ago, detail: how === 'waiting' ? 'question' : null })));
    }
  }
  /** Of two with the same name, the first one is meant. */
  const byName = (name) => state.projects.find((p) => p.auto.name === name);
  function summary(p) {
    const { name } = p.auto;
    const here = byName(name) === p;
    return summaryOf(p, {
      sessions: here ? (state.items ?? []).flatMap((i) => i.sessions ?? []).filter((x) => x.project === name) : [],
      requestId: (here && state.requests.find((r) => r.project === name)?.id) || null, warnAt: state.settings.warnAt,
    });
  }
  const allProjects = () => structuredClone(!state.settings.projects ? { enabled: false, since: null, projects: [] }
    : { enabled: true, since: state.since, projects: state.projects.map(summary).sort((a, b) => b.lastUsed - a.lastUsed) });
  let saidProjects = '';
  let saidAt = -Infinity;
  let sayLater = null;
  /** Like the real one: only when something is new, and at most once a second. */
  function emitProjects() {
    if (!listeners.projects.size || sayLater !== null) return;
    const now = allProjects();
    const text = JSON.stringify(now);
    if (text === saidProjects) return;
    const pause = saidAt + 1000 - Date.now();
    if (pause > 0) { sayLater = setTimeout(() => { sayLater = null; emitProjects(); }, pause); return; }
    [saidProjects, saidAt] = [text, Date.now()];
    emit('projects', now);
  }
  const projectOf = (id) => (state.settings.projects ? state.projects.find((p) => p.id === id) : undefined);
  const whole = (p) => structuredClone({ ...summary(p), ...detailsOf(p) });
  const GONE = { ok: false, message: 'This project is not there any more.' };

  const edge = {
    getState: async () => ({
      ...settingsEvent(), snapshot: build(), secrets: { ...state.secrets }, platform: 'darwin', version: '1.0.0',
      requests: structuredClone(state.requests), claudeLimits: state.claudeLimits, secretProblems: {},
      login: { wanted: state.settings.launchAtLogin, active: state.settings.launchAtLogin, needsApproval: false },
      hotkeyOk: true, displays: [{ id: 1, label: 'Built-in display' }, { id: 2, label: 'Studio Display' }],
    }),
    saveSettings: async (next) => {
      log('saveSettings', next);
      state.settings = normal(next);
      emit('settings', settingsEvent());
      emitSnapshot();
      return { settings: structuredClone(state.settings), hotkeyOk: true, promptHotkeyOk: true, boardHotkeyOk: true };
    },
    installUpdate: async () => {
      log('installUpdate');
      for (const percent of [0, 18, 37, 61, 84, 100]) {
        mock.set({ update: { ...state.update, state: percent < 100 ? 'loading' : 'installing', percent } });
        await wait(350);
      }
      return { ...state.update };
    },
    refresh: async () => { const s = build(); emit('snapshot', s); return s; },
    setSecret: async (id, value) => { state.secrets[id] = value !== null; return { ok: true, message: value === null ? 'Key removed' : 'Key saved' }; },
    testProvider: async () => ({ ok: true, message: 'Works' }),
    getWelcome: async () => {
      await wait(450);
      const n = FOUND[state.found] ?? 2;
      return structuredClone({
        currency: state.settings.currency, claudeLimits: state.claudeLimits,
        tools: TOOLS.map((t, i) => ({ ...t, found: i < n, hasLimits: t.hasLimits || (t.kind === 'claude-code' && state.claudeLimits === 'on') })),
      });
    },
    connectClaudeLimits: async () => { log('connectClaudeLimits'); await wait(700); state.claudeLimits = 'on'; return { ok: true, message: 'Connected', state: 'on' }; },
    disconnectClaudeLimits: async () => { log('disconnectClaudeLimits'); await wait(300); state.claudeLimits = 'off'; return { ok: true, message: 'Disconnected', state: 'off' }; },
    setHotkeySuspended: (v) => log('setHotkeySuspended', v),
    answerRequest: async (id, answer) => {
      log('answerRequest', id, answer);
      const i = state.requests.findIndex((r) => r.id === id);
      if (i < 0) return { ok: false, message: 'This request is no longer open.' };
      await wait(60);
      const [r] = state.requests.splice(i, 1);
      emitRequests();
      answered(r);
      if (answer === 'always' && r.rule) {
        state.rules.unshift({ id: `rule-${id}`, tool: r.tool, ...r.rule, at: Date.now() });
        return { ok: true, confirmed: true, message: `${r.rule.text} is allowed in ${r.rule.where} from now on` };
      }
      if (answer === 'terminal') return { ok: true, message: `Answer it in the terminal of ${r.tool === 'codex' ? 'Codex' : 'Claude Code'}.` };
      if (r.tool !== 'codex') return { ok: true, confirmed: true, message: '' };
      // Codex does not say whether it took the answer.
      return { ok: true, confirmed: false, message: answer === 'allow' ? 'Sent. If Codex asks again in the terminal, it needs your answer there.' : 'Sent to Codex.' };
    },
    connectPermissions: async (tool) => { log('connectPermissions', tool); await wait(500); state.permissions[tool] = { state: 'on', message: '', note: tool === 'codex' ? 'Open Codex once and trust the hook under /hooks' : '' }; emit('settings', settingsEvent()); return { ok: true, message: 'Switched on', status: structuredClone(state.permissions) }; },
    disconnectPermissions: async (tool) => { log('disconnectPermissions', tool); await wait(300); state.permissions[tool] = { state: 'off', message: '', note: '' }; emit('settings', settingsEvent()); return { ok: true, message: 'Switched off', status: structuredClone(state.permissions) }; },
    getRules: async () => structuredClone(state.rules),
    removeRule: async (id) => { log('removeRule', id); state.rules = state.rules.filter((r) => r.id !== id); return { ok: true, message: 'Rule removed', rules: structuredClone(state.rules) }; },
    connectHiggsfield: async () => {
      log('connectHiggsfield');
      setHiggsfield({ state: 'connecting', message: 'Finish signing in in your browser', host: 'higgsfield.ai' });
      await wait(1400);
      setHiggsfield({ state: 'on', message: '', host: 'higgsfield.ai' });
      ensureHiggsfield();
      return { ok: true, message: 'Signed in', status: { ...state.higgsfield } };
    },
    disconnectHiggsfield: async () => {
      log('disconnectHiggsfield');
      await wait(200);
      setHiggsfield({ state: 'off', message: '', host: null });
      return { ok: true, message: 'Signed out', status: { ...state.higgsfield } };
    },
    // A page cannot hand a file to the desktop. It drags the picture itself instead, see media.js.
    dragsInPage: true,
    dragMedia: (id) => log('dragMedia', id),
    openMedia: async (id, how = 'file') => {
      log('openMedia', id, how);
      await wait(120);
      const what = { file: 'opens it', folder: 'shows the file in the Finder', copy: 'copies it', web: 'opens it on Higgsfield' }[how];
      return { ok: false, message: `On your Mac, this ${what ?? 'opens it'}.` };
    },
    getMcp: async () => { await wait(60); return structuredClone(state.mcp); },
    checkMcp: async (tool) => {
      log('checkMcp', tool);
      await wait(1500);
      each((x, t) => { if (t.tool === tool && x.state === 'unknown') Object.assign(x, { state: 'on', seenAt: Date.now() }); });
      return { ok: true, message: 'Checked', mcp: structuredClone(state.mcp) };
    },
    setMcp: async (change) => {
      log('setMcp', change);
      await wait(260);
      let found = null;
      each((x) => { if (x.id === change.server) found = x; });
      if (!found) return { ok: false, message: 'This server is no longer there.', mcp: structuredClone(state.mcp) };
      found.state = change.enabled ? 'on' : 'off';
      return { ok: true, message: change.enabled ? 'On in new sessions' : 'Off in new sessions', mcp: structuredClone(state.mcp) };
    },
    connectMcp: async (tool) => { log('connectMcp', tool); await wait(600); return setServer(tool, { state: 'on', message: '', lastAsked: null }, 'Connected'); },
    disconnectMcp: async (tool) => { log('disconnectMcp', tool); await wait(300); return setServer(tool, { state: 'off', message: '', lastAsked: null }, 'Disconnected'); },
    getPromptTargets: async () => {
      await wait(30);
      return { projects: state.projects.map(({ id, name, hint, lastUsed }) => ({ id, name, hint, lastUsed })), tools: ['claude-code', 'codex'] };
    },
    startPrompt: async (what) => {
      log('startPrompt', what);
      await wait(250);
      const project = state.projects.find((p) => p.id === what?.project)?.name ?? 'your folder';
      return { ok: true, message: `On your Mac, ${what?.tool === 'codex' ? 'Codex' : 'Claude Code'} starts in ${project} now.` };
    },
    getProjects: async () => { await wait(20); return allProjects(); },
    getProject: async (id) => {
      await wait(60);
      const p = projectOf(id);
      return p ? whole(p) : null;
    },
    resumeSession: async (what) => {
      log('resumeSession', what);
      await wait(300);
      const found = projectOf(what?.project)?.resume.find((r) => r.id === what.session);
      if (!found) return { ok: false, message: 'This session is not there any more.' };
      if (found.running) return { ok: true, message: 'It is still open. On your Mac, its window comes to the front.' };
      if (!found.resumable) return { ok: false, message: found.why };
      return { ok: true, message: 'On your Mac, it goes on in Terminal now.' };
    },
    setProject: async (id, change) => {
      log('setProject', id, change);
      await wait(80);
      const p = projectOf(id);
      if (!p) return GONE;
      for (const key of ['name', 'color', 'icon']) if (key in change) { p[key] = change[key] ?? p.auto[key]; p.own[key] = change[key] !== null; }
      if ('budget' in change) p.budget = change.budget > 0 ? change.budget : null;
      emitProjects();
      return { ok: true, message: '', project: whole(p) };
    },
    openProject: async (id, where) => {
      log('openProject', id, where);
      await wait(160);
      if (!projectOf(id)) return GONE;
      const what = { folder: 'shows the folder in the Finder', editor: 'opens the folder in your editor', terminal: 'opens Terminal in this folder' }[where];
      return { ok: true, message: `On your Mac, this ${what ?? 'opens it'}.` };
    },
    clearProjects: async () => {
      log('clearProjects');
      await wait(200);
      for (const p of state.projects) Object.assign(p, p.auto, { own: { name: false, color: false, icon: false }, budget: null, month: 0, today: 0 });
      state.since = Date.now();
      emitProjects();
      return { ok: true, message: 'Project data deleted' };
    },
    getInsights: async (query) => { const h = await history(); const out = h.get(query); await wait(40); return out; },
    getRecap: async (span) => { const h = await history(); return h.recap(h.get, span); },
    clearHistory: async () => { log('clearHistory'); return { ok: true, message: 'History deleted' }; },
    copyText: (text) => { log('copyText', text); globalThis.navigator?.clipboard?.writeText?.(text).catch(() => {}); },
    openTool: async (id) => {
      log('openTool', id);
      await wait(200);
      const it = state.items?.find((x) => x.id === id);
      return { ok: false, message: `On your Mac, this opens ${it?.name ?? 'the tool'}.` };
    },
    // There is no native menu here, so it closes at once.
    showMenu: (target) => { log('showMenu', target); setTimeout(() => emit('command', 'menu:closed'), 0); },
    listOpeners: async () => [{ type: 'app', target: '/Applications/Claude.app', label: 'Claude' }, { type: 'app', target: '/Applications/Codex.app', label: 'Codex' }, { type: 'terminal', target: 'com.apple.Terminal', label: 'Terminal' }],
    seenSession: (id) => {
      log('seenSession', id);
      for (const it of state.items ?? []) if (it.sessions?.some((x) => x.id === id)) setSessions(it, it.sessions.filter((x) => x.id !== id));
      emitSnapshot();
    },
    setInteractive: (v) => log('setInteractive', v),
    setKeyboard: (v) => log('setKeyboard', v),
    drag: (phase, y) => {
      log('drag', phase, y);
      if (phase === 'start') dragFrom = { y, anchor: state.anchorY };
      if (!dragFrom) return;
      // There is no window to move here, so the anchor moves instead.
      state.anchorY = Math.max(30, Math.min(height - 30, dragFrom.anchor + y - dragFrom.y));
      emit('settings', settingsEvent());
      if (phase === 'end') dragFrom = null;
    },
    openExternal: (url) => log('openExternal', url),
    quit: () => log('quit'),
    onSnapshot: on('snapshot'),
    onSettings: on('settings'),
    onCommand: on('command'),
    onRequests: on('requests'),
    onProjects: on('projects'),
  };

  const mock = {
    calls,
    scenarios: Object.keys(SCENARIOS),
    /** { scenario, settings: {partial}, snapshot, anchorY, notch, found, claudeLimits } */
    set(change = {}) {
      if (change.notch) state.notch = change.notch;
      if (change.found) state.found = change.found;
      if (change.claudeLimits) state.claudeLimits = change.claudeLimits;
      if (change.update) state.update = change.update;
      if (change.scenario) load(change.scenario);
      if ('snapshot' in change) state.snapshot = change.snapshot;
      if (change.anchorY !== undefined) state.anchorY = change.anchorY;
      if (change.settings) state.settings = normal({ ...state.settings, ...change.settings });
      if (change.settings || change.notch || change.update || change.anchorY !== undefined) emit('settings', settingsEvent());
      if (change.scenario || change.settings || 'snapshot' in change) emitSnapshot();
    },
    /** 'demo' (six), 'many' (forty), 'empty': these projects, switched on. 'off': switched off. `running`: with the sessions of the demo in the rings. */
    projects(kind = 'demo', { running = kind === 'demo' || kind === 'many' } = {}) {
      if (kind !== 'off') state.projects = projectsOf(kind);
      if (running) run();
      else if (state.running) for (const it of state.items ?? []) setSessions(it, []);
      state.running = running;
      mock.set({ settings: { projects: kind !== 'off' } });
    },
    /** This project uses some more money. */
    projectSpend(id, amount = 1) {
      const p = state.projects.find((x) => x.id === id);
      if (!p) return;
      p.month += amount;
      p.today += amount;
      emitProjects();
    },
    command: (name) => emit('command', name),
    /** A tool asks for permission. kind: 'command' | 'codex' | 'edit' | 'web' | 'question', or an object with fields of a request. */
    request(kind = 'command') {
      const now = Date.now();
      const given = typeof kind === 'object' ? { ...REQUESTS.command, ...kind } : REQUESTS[kind] ?? REQUESTS.command;
      const id = `mock-${nextRequest}`;
      nextRequest += 1;
      const project = given.project ?? 'edgemeter';
      const waits = given.tool === 'codex';
      state.requests.push(structuredClone({
        id, project, cwd: `/Users/me/${project}`, session: 'a1b2', since: now, expiresAt: waits ? now + WAIT_MS : null, answerable: true, ...given,
      }));
      if (waits) setTimeout(() => { if (state.requests.some((r) => r.id === id)) mock.withdraw(id); }, WAIT_MS);
      emitRequests();
      markAsking(given.tool, true);
      return id;
    },
    /** The question is over without an answer from here: answered in the terminal, or timed out. */
    withdraw(id) {
      const left = id === undefined ? [] : state.requests.filter((r) => r.id !== id);
      if (left.length === state.requests.length) return;
      const gone = state.requests.filter((r) => !left.includes(r));
      state.requests = left;
      emitRequests();
      gone.forEach(answered);
    },
    /** Provider `index` has coding sessions in these states: 'working' | 'waiting' | 'done' | 'error'. None = no session. */
    sessions(index, ...states) {
      const i = pick(index);
      if (i < 0) return;
      const names = ['edgemeter', 'shop-api', 'website', 'notes', 'infra'];
      const detail = { waiting: 'question', error: 'limit' };
      setSessions(state.items[i], states.map((name, n) => ({
        id: `s${nextSession++}`, providerId: state.items[i].kind, project: names[n % names.length], state: name, since: Date.now() - n * 7 * 60e3 - 65e3, detail: detail[name] ?? null,
      })));
      emitSnapshot();
    },
    /**
     * Higgsfield makes something. type: 'image' | 'video' | 'audio' | '3d'. expect: ms it usually takes, null = nobody knows;
     * since: ms it has been at it. Returns its id. It takes finish() or fail() to end it.
     */
    make(type = 'image', { expect = type === 'video' ? 60e3 : 20e3, since = 0, state: how = 'making', title } = {}) {
      const it = ensureHiggsfield();
      const list = type === 'video' ? CLIPS : PICTURES;
      const { model, title: own } = list[(nextMedia - 1 + it.making.length) % list.length];
      const id = `job-${nextRequest++}`;
      it.making = [...it.making, { id, type, model, title: title ?? own, since: Date.now() - since, state: how, expect }];
      emitSnapshot();
      return id;
    },
    /** What is being made is finished: all of it, or the one with this id. `more` goes into the result. */
    finish(id, more = {}) {
      const it = maker();
      if (!it) return [];
      const done = it.making.filter((x) => id === undefined || x.id === id);
      it.making = it.making.filter((x) => !done.includes(x));
      const made = done.map((x) => ({ ...finished(x.type, Date.now()), id: x.id, type: x.type, model: x.model, live: true, ...more }));
      it.results = [...made.toReversed(), ...it.results].slice(0, 12);
      if (it.credits && more.state === undefined) {
        it.credits.left -= done.reduce((sum, x) => sum + (x.type === 'video' ? 45 : 2), 0);
        it.pct = it.credits.of ? (1 - it.credits.left / it.credits.of) * 100 : null;
      }
      emitSnapshot();
      return made.map((x) => x.id);
    },
    /** The file of a result that was finished with { ready: false, thumb: null } has arrived. */
    arrive(id) {
      const r = maker()?.results.find((x) => x.id === id);
      if (!r) return;
      Object.assign(r, { ready: true, thumb: finished(r.type, Date.now()).thumb });
      emitSnapshot();
    },
    fail: (id, how = 'failed') => mock.finish(id, { state: how, message: how === 'blocked' ? 'Higgsfield did not allow this one.' : 'It could not be made. The credits were given back.', thumb: null, ready: false, bytes: 0 }),
    /** Provider `index` uses some more money. */
    spend(index, amount = 0.2) {
      const i = pick(index);
      if (i < 0) return;
      setSpent(i, state.items[i].spent + amount);
      emitSnapshot();
    },
    /** Provider `index` passes its next limit: first the warning level, then the budget, then from the start again. */
    cross(index) {
      const i = pick(index);
      if (i < 0) return;
      const it = state.items[i];
      const { warnAt } = state.settings;
      const limit = it.budget;
      const to = (pct) => {
        if (limit !== null) setSpent(i, (limit * pct) / 100);
        else {
          it.pct = pct;
          it.windows = [{ label: '5h', pct, resetsAt: Date.now() + 1.6 * HOUR }];
          if (it.spent === 0) it.spent = 1;
          grade(it);
        }
      };
      if (it.status === 'over') { to(warnAt / 2); emitSnapshot(); }
      to(it.status === 'warn' ? 104 : Math.min(99, warnAt + 1));
      emitSnapshot();
    },
    /** A new period starts for provider `index`. */
    reset(index) {
      const i = pick(index);
      if (i < 0) return;
      setSpent(i, 0);
      if (state.items[i].budget === null) state.items[i].pct = null;
      state.items[i].forecast = null;
      state.items[i].windows = [];
      emitSnapshot();
    },
  };
  load(scenario);
  if (projects !== 'off') mock.projects(projects);
  return { edge, mock };
}

/** The same for the app's own page: options from the address, results on window. */
export function installMock() {
  const query = new URLSearchParams(location.search);
  const { edge, mock } = createMock({
    scenario: query.get('scenario') ?? 'demo',
    settings: { edge: query.get('edge') === 'left' ? 'left' : 'right', place: query.get('place') === 'notch' ? 'notch' : 'edge', ringLabel: query.get('label') ?? 'percent', collapse: query.get('collapse') !== '0' },
    anchorY: query.has('anchor') ? Number(query.get('anchor')) : Math.round(window.innerHeight * 0.42),
    height: window.innerHeight,
    found: query.get('found') ?? 'two',
    projects: query.get('projects') ?? 'off',
  });
  window.edge = edge;
  window.mock = mock;
  document.body.classList.add('mock');
}
