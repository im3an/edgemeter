// Realistic made-up history, in the shapes the app uses. Everything follows from hourly records per model.
const pad = (n) => String(n).padStart(2, '0');
export const label = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const NOW = new Date(2026, 11, 26, 16, 20).getTime();

function random(seed) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

const MODELS = {
  'claude-code': [['claude-opus-5-6', 'Claude Opus 5.6', 0.62, 1.45], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 0.3, 0.62], ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.08, 0.16]],
  codex: [['gpt-6.3-astra', 'GPT-6.3 Astra', 0.8, 0.9], ['gpt-6.3-mini', 'GPT-6.3 Mini', 0.2, 0.2]],
  'gemini-cli': [['gemini-3.5-pro', 'Gemini 3.5 Pro', 1, 0.7]],
};
const HOURS = [0, 0, 0, 0, 0, 0, 0.1, 0.3, 0.7, 1.2, 1.6, 1.4, 0.6, 1, 1.7, 1.9, 1.5, 1.1, 0.5, 0.4, 0.8, 1.2, 0.6, 0.2];
const DAYS = [1.1, 1.3, 1.2, 1.25, 0.9, 0.22, 0.3];

const base = (over = {}) => ({
  mode: 'live', currency: 'EUR', history: 400, perDay: 9e6, tools: ['claude-code', 'codex', 'gemini-cli'], weights: { 'claude-code': 1, codex: 0.28, 'gemini-cli': 0.1 },
  plans: { 'claude-code': ['Max', 100], codex: ['Plus', 23] }, models: MODELS, cost: 1, ...over,
});
const extra = Array.from({ length: 11 }, (_, i) => [`vendor/some-model-${i}`, i === 3 ? 'anthropic/claude-opus-5-6-20261104-extended-thinking-preview (via Bedrock eu-central-1)' : `Experimental Model ${i + 1}`, 0.09 / (i + 1), i % 4 === 2 ? null : 0.5]);
export const FIXTURES = {
  rich: base(),
  one: base({ tools: ['claude-code'], plans: { 'claude-code': ['Max', 100] } }),
  short: base({ history: 30 }),
  week: base({ history: 5 }),
  first: base({ history: 1 }),
  idle: base({ history: 60, perDay: 0 }),
  none: base({ history: 0 }),
  noplan: base({ plans: {} }),
  pay: base({ plans: {}, budget: 100 }),
  below: base({ perDay: 0.5e6 }),
  big: base({ perDay: 900e6 }),
  huge: base({ perDay: 4.2e11 }),
  yen: base({ currency: 'JPY', cost: 160, plans: { 'claude-code': ['Max', 16000] } }),
  unpriced: base({ models: { ...MODELS, 'claude-code': [MODELS['claude-code'][0], ['claude-nova-6-preview', 'claude-nova-6-preview', 0.3, null]] } }),
  noprice: base({ tools: ['claude-code'], models: { 'claude-code': [['claude-nova-6-preview', 'claude-nova-6-preview', 1, null]] } }),
  many: base({ models: { ...MODELS, 'claude-code': [...MODELS['claude-code'], ...extra] } }),
  outlier: base({ outlier: 60 }),
  demo: base({ mode: 'demo' }),
};
const LOOK = { 'claude-code': ['Claude Code', 'claude', '#e8636f'], codex: ['Codex', 'openai', '#a78bfa'], 'gemini-cli': ['Gemini CLI', 'gemini', '#4ff0b7'] };

export function makeSettings(name) {
  const f = FIXTURES[name] ?? FIXTURES.rich;
  return {
    mode: f.mode, currency: f.currency,
    providers: ['codex', 'claude-code', 'gemini-cli'].filter((id) => f.tools.includes(id)).map((id) => ({
      id, kind: id, name: LOOK[id][0], icon: LOOK[id][1], color: LOOK[id][2], enabled: true, budget: f.budget ?? null, ringSource: f.budget ? 'budget' : 'plan',
      plan: f.plans[id] ? { name: f.plans[id][0], price: f.plans[id][1] } : null, options: {},
    })),
  };
}

export function makeSource(name, now = NOW) {
  const f = FIXTURES[name] ?? FIXTURES.rich;
  const rnd = random(7);
  const midnight = (back) => { const d = new Date(now); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back); };
  const records = [];                  // { date, wd, hour, id, model, title, tokens, spent }
  for (let back = f.history - 1; back >= 0; back -= 1) {
    const d = midnight(back);
    const wd = (d.getDay() + 6) % 7;
    const off = back > 0 && (rnd() < (wd > 4 ? 0.5 : 0.06) || (back > 150 && back < 163));
    const swell = 0.6 + 0.9 * rnd() * rnd() * 2 + (400 - back) / 700;
    const factor = f.outlier && back === 40 ? f.outlier : 1;
    for (const id of f.tools) {
      if (off || (id === 'gemini-cli' && rnd() < 0.6)) continue;
      for (let hour = 0; hour < 24; hour += 1) {
        if (back === 0 && hour > new Date(now).getHours()) continue;
        const amount = f.perDay * DAYS[wd] * swell * factor * f.weights[id] * (HOURS[hour] / 17) * (0.4 + 1.2 * rnd());
        if (!(amount > 0)) continue;
        for (const [model, title, part, price] of f.models[id]) {
          const tokens = Math.round(amount * part);
          if (tokens) records.push({ date: label(d), wd, hour, id, model, title, tokens, spent: price === null ? null : (tokens / 1e6) * price * f.cost });
        }
      }
    }
  }
  const add = (list) => list.reduce((t, r) => ({ spent: t.spent + (r.spent ?? 0), tokens: t.tokens + r.tokens }), { spent: 0, tokens: 0 });
  return function getInsights({ range, providerId }) {
    const span = { week: 7, month: 30, year: 365 }[range];
    const mine = records.filter((r) => !providerId || r.id === providerId);
    const byDate = new Map();
    for (const r of mine) { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); }
    const days = [];
    for (let back = span - 1; back >= 0; back -= 1) {
      const date = label(midnight(back));
      const list = byDate.get(date) ?? [];
      const by = {};
      for (const id of f.tools) { const l = list.filter((r) => r.id === id); if (l.length) by[id] = add(l); }
      days.push({ date, known: back < f.history, ...add(list), by });
    }
    const inside = mine.filter((r) => r.date >= days[0].date);
    const hours = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ spent: 0, tokens: 0 })));
    for (const r of inside) { const c = hours[r.wd][r.hour]; c.tokens += r.tokens; c.spent += r.spent ?? 0; }
    const totals = add(inside);
    const models = [];
    for (const r of inside) { let m = models.find((x) => x.model === r.model); if (!m) models.push(m = { model: r.model, title: r.title, providerId: r.id, spent: r.spent === null ? null : 0, tokens: 0, priced: r.spent !== null }); m.tokens += r.tokens; if (r.spent !== null) m.spent += r.spent; }
    for (const m of models) m.share = m.tokens / totals.tokens;
    models.sort((a, b) => b.tokens - a.tokens);
    const before = mine.filter((r) => r.date < days[0].date && r.date >= label(midnight(2 * span - 1)));
    const covered = Math.min(span, f.history);
    let streak = 0; let longest = 0; let run = 0;
    for (const d of days) { run = d.tokens > 0 ? run + 1 : 0; longest = Math.max(longest, run); }
    streak = run;
    const busiest = days.reduce((b, d) => (d.tokens > (b?.tokens ?? 0) ? d : b), null);
    const perHour = Array.from({ length: 24 }, (_, i) => hours.reduce((t, r) => t + r[i].tokens, 0));
    return {
      range, from: midnight(span - 1).getTime(), to: now, currency: f.currency, since: f.history ? midnight(f.history - 1).getTime() + 9 * 3600e3 : null,
      days, hours,
      totals: { ...totals, input: totals.tokens * 0.05, output: totals.tokens * 0.018, cacheRead: totals.tokens * 0.9, cacheWrite: totals.tokens * 0.032 },
      previous: f.history >= span * 2 ? add(before) : null,
      models,
      plans: Object.entries(f.plans).filter(([id]) => f.tools.includes(id) && (!providerId || id === providerId)).map(([id, [planName, price]]) => {
        const l = inside.filter((r) => r.id === id);
        const api = l.length && l.every((r) => r.spent === null) ? null : add(l).spent;
        const days = covered - 1 + 16.33 / 24;              // of today only what has passed
        const cost = (price * days) / 30;
        return { id, name: LOOK[id][0], planName: `${id === 'codex' ? 'ChatGPT' : 'Claude'} ${planName}`, price, apiEquivalent: api, factor: api === null || days < 3 ? null : api / cost, days, proratedPrice: cost };
      }),
      facts: { activeDays: days.filter((d) => d.tokens > 0).length, streak, longestStreak: longest, busiestDay: busiest && { date: busiest.date, tokens: busiest.tokens }, busiestHour: totals.tokens ? perHour.indexOf(Math.max(...perHour)) : null, cacheSaved: totals.spent * 3.4 || null },
    };
  };
}
