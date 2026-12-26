// Made-up projects for the mock bridge: what src/projects would say about somebody who works on six things at once.

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const MIN = 60e3;

const talk = (tool, title, ago, more) => ({ tool, title, ago, running: false, resumable: true, why: '', ...more });

/* What the user has not set is automatic: `own` lists the rest. `month` and `today` are what was spent, `ago` when it was last used. */
const DEMO = [
  {
    name: 'edgemeter', hint: 'Developer', color: '#6cb6ff', icon: null, own: ['color'], budget: 60, month: 41.8, today: 3.9, ago: 2 * MIN, tools: ['claude-code', 'codex'],
    talks: [
      talk('claude-code', 'Make the rings move like liquid', 2 * MIN, { running: true, resumable: false, why: 'Still open in Terminal' }),
      talk('claude-code', 'Limit forecast for the five hour window', 3 * HOUR),
      talk('codex', 'Release notes for version 1.7', 22 * HOUR),
      talk('claude-code', 'Why does the card jump when a session ends, and can it be tested without waiting?', 2 * DAY),
      talk('claude-code', 'Permission rules', 4 * DAY),
    ],
    models: [['Claude Opus 5.6', 0.71], ['Claude Haiku 5.5', 0.08], ['GPT-6.3 Astra', 0.21]],
  },
  {
    name: 'shop-api', hint: 'Developer', color: '#f0a35e', icon: null, own: [], budget: 40, month: 30.6, today: 5.2, ago: 1 * MIN, tools: ['codex', 'claude-code'],
    talks: [
      talk('codex', 'Move the checkout to the new payment service', 1 * MIN, { running: true, resumable: false, why: 'Still open in Terminal' }),
      talk('claude-code', 'Orders are counted twice after a refund', 5 * HOUR),
      talk('claude-code', 'Faster product search', 3 * DAY),
    ],
    models: [['GPT-6.3 Astra', 0.62], ['Claude Sonnet 5.6', 0.38]],
  },
  {
    name: 'website', hint: 'Sites', color: '#4ff0b7', icon: null, own: [], budget: null, month: 12.4, today: 1.1, ago: 6 * MIN, tools: ['claude-code'],
    talks: [talk('claude-code', 'New start page with the three plans', 6 * MIN), talk('claude-code', 'Pictures load too slowly on phones', 1.2 * DAY)],
    models: [['Claude Sonnet 5.6', 1]],
  },
  {
    name: 'notes', hint: 'Documents', color: '#e8636f', icon: null, own: [], budget: 10, month: 12.9, today: 0, ago: 26 * HOUR, tools: ['claude-code', 'gemini-cli'],
    talks: [talk('gemini-cli', 'Sort the meeting notes by customer', 26 * HOUR, { resumable: false, why: 'Gemini CLI has no record of it any more' }), talk('claude-code', 'Summary of the workshop', 6 * DAY)],
    models: [['Claude Opus 5.6', 0.8], ['Gemini 3.5 Pro', 0.2]],
  },
  {
    name: 'shop-api', hint: 'Archive', color: '#c4c4cc', icon: null, own: [], budget: null, month: 0.6, today: 0, ago: 8 * DAY, tools: ['codex'],
    talks: [talk('codex', 'What did the old price list look like?', 8 * DAY)],
    models: [['GPT-6.3 Astra', 1]],
  },
  {
    name: 'infra', hint: 'Developer', color: '#a78bfa', icon: null, own: [], budget: 25, month: 4.3, today: 0, ago: 13 * DAY, tools: ['claude-code'],
    talks: [talk('claude-code', 'Backups every night', 13 * DAY)],
    models: [['Claude Sonnet 5.6', 1]],
  },
];
/** What runs in the demo: [tool, project, state, for how long]. It goes into the rings' sessions; the projects read it from there. */
export const RUNNING = [
  ['claude-code', 'edgemeter', 'waiting', 2 * MIN], ['codex', 'shop-api', 'working', 11 * MIN], ['claude-code', 'website', 'done', 6 * MIN],
];
const MORE = ['invoice-bot', 'weather-map', 'recipes', 'thesis', 'photo-sort', 'game-jam', 'customer-portal', 'data-pipeline', 'handbook', 'landing-page', 'cli-tools', 'translation', 'home-lab', 'budget-sheet',
  'podcast', 'icon-set', 'mail-filter', 'test-farm', 'search-index', 'release-train', 'a-project-with-quite-a-long-name-that-has-to-be-cut', 'maps', 'login', 'reports', 'archive-2024', 'chat-widget', 'design-tokens',
  'price-watch', 'school', 'calendar-sync', 'pdf-export', 'speech', 'onboarding', 'metrics'];
const COLORS = ['#6cb6ff', '#f0a35e', '#4ff0b7', '#e8636f', '#a78bfa', '#ffd166', '#c4c4cc'];

/** kind: 'demo' (six) | 'many' (forty) | 'empty' */
export function projectsOf(kind, now = Date.now()) {
  const more = kind !== 'many' ? [] : MORE.map((name, i) => {
    const tool = i % 3 ? 'claude-code' : 'codex';
    const ago = (i + 1) * 9 * HOUR;
    return {
      name, hint: ['Developer', 'Work', 'Documents'][i % 3], color: COLORS[i % COLORS.length], icon: null, own: [], budget: i % 4 ? null : 20, month: ((i * 37) % 23) + 0.4, today: i < 3 ? (i * 7 % 5) / 2 : 0,
      ago, tools: [tool], talks: [talk(tool, `Continue with ${name.replaceAll('-', ' ')}`, ago)], models: [['Claude Sonnet 5.6', 1]],
    };
  });
  return (kind === 'empty' ? [] : [...DEMO, ...more]).map(({ ago, talks, own, ...p }, i) => ({
    ...p, id: `project-${i}`, lastUsed: now - ago, auto: { name: p.name, color: COLORS[i % COLORS.length], icon: null },
    own: { name: own.includes('name'), color: own.includes('color'), icon: own.includes('icon') },
    resume: talks.map(({ ago: then, ...t }, n) => ({ id: `talk-${i}-${n}`, ...t, at: now - then })),
  }));
}

const RANK = ['waiting', 'error', 'working', 'done'];
const figures = (spent) => ({ spent, tokens: Math.round(spent * 1.9e6) });

/** One entry of list(). `sessions` = the coding sessions that run in it now. */
export function summaryOf(p, { sessions, requestId, warnAt }) {
  const pct = p.budget ? (p.month / p.budget) * 100 : null;
  return {
    id: p.id, name: p.name, hint: p.hint, color: p.color, icon: p.icon, own: { ...p.own }, lastUsed: Math.max(p.lastUsed, ...sessions.map((s) => s.since)),
    activity: sessions.map((s) => s.state).sort((a, b) => RANK.indexOf(a) - RANK.indexOf(b))[0] ?? null,
    sessions: sessions.map(({ id, providerId, state, since, detail }) => ({ id, providerId, state, since, detail })),
    requestId, today: figures(p.today), month: figures(p.month), flat: false,
    budget: p.budget, pct, status: pct === null ? null : pct >= 100 ? 'over' : pct >= warnAt ? 'warn' : 'ok',
  };
}

/** What get(id) adds to the summary. */
export function detailsOf(p, now = Date.now()) {
  const weights = Array.from({ length: 29 }, (_, i) => ((i * 7919 + p.name.length * 104729) % 97) * ((i + p.name.length) % 7 < 5 ? 1 : 0.05));
  const sum = weights.reduce((a, b) => a + b, 0) || 1;
  const day = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const spent = [...weights.map((w) => (w / sum) * (p.month - p.today)), p.today];
  return {
    resume: p.resume.map((r) => ({ ...r })), tools: [...p.tools],
    byModel: p.models.map(([title, part]) => ({ title, ...figures(p.month * part) })),
    days: spent.map((x, i) => ({ date: day(now - (29 - i) * DAY), spent: x })),
  };
}
