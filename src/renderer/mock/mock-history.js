// Made-up history for the mock bridge: a year of hourly amounts per model, always the same for the same input.
const pad = (n) => String(n).padStart(2, '0');
const label = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function random(seed) { let a = seed; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }


const MODELS = {
  'claude-code': [['claude-opus-5-6', 'Claude Opus 5.6', 0.62, 1.45], ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 0.3, 0.62], ['claude-haiku-5-5', 'Claude Haiku 5.5', 0.08, 0.16]],
  codex: [['gpt-6.3-astra', 'GPT-6.3 Astra', 0.8, 0.9], ['gpt-6.3-mini', 'GPT-6.3 Mini', 0.2, 0.2]],
};
const HOURS = [0, 0, 0, 0, 0, 0, 0.1, 0.3, 0.7, 1.2, 1.6, 1.4, 0.6, 1, 1.7, 1.9, 1.5, 1.1, 0.5, 0.4, 0.8, 1.2, 0.6, 0.2];
const DAYS = [1.1, 1.3, 1.2, 1.25, 0.9, 0.22, 0.3];

/** items = those of the snapshot. Returns getInsights({ range, providerId }) of the bridge, but synchronous. */
export function mockInsights(items, { now = Date.now(), currency = 'EUR' } = {}) {
  const tools = items.filter((i) => !['setup', 'add', 'loading'].includes(i.status)).map((i) => i.id);
  const plans = Object.fromEntries(items.filter((i) => i.flat && i.plan).map((i) => [i.id, [i.plan.name, i.plan.price]]));
  const f = {
    history: items.length ? 400 : 0, perDay: Object.keys(plans).length ? 9e6 : 2.6e6, cost: 1, currency, tools, plans,
    names: Object.fromEntries(items.map((i) => [i.id, i.name])),
    weights: Object.fromEntries(tools.map((id, n) => [id, { 'claude-code': 1, codex: 0.28 }[id] ?? 0.22 / (n + 1)])),
    models: Object.fromEntries(items.map((i) => [i.id, MODELS[i.id] ?? [[`${i.id}-model`, i.title, 1, 0.7]]])),
  };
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
        const amount = f.perDay * DAYS[wd] * swell * factor * f.weights[id] * ((back ? HOURS[hour] : 1.2) / 17) * (0.4 + 1.2 * rnd());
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
        return { id, name: f.names[id], planName: `${id === 'codex' ? 'ChatGPT' : 'Claude'} ${planName}`, price, apiEquivalent: api, factor: api === null || days < 3 ? null : api / cost, days, proratedPrice: cost };
      }),
      facts: { activeDays: days.filter((d) => d.tokens > 0).length, streak, longestStreak: longest, busiestDay: busiest && { date: busiest.date, tokens: busiest.tokens }, busiestHour: totals.tokens ? perHour.indexOf(Math.max(...perHour)) : null, cacheSaved: totals.spent * 3.4 || null },
    };
  };
}

/** getRecap(span) from the same numbers. */
export function mockRecap(getInsights, span) {
  const d = getInsights({ range: span === 'month' ? 'month' : 'week', providerId: null });
  const days = span === 'day' ? d.days.slice(-1) : d.days;
  const sum = (key) => days.reduce((t, x) => t + x[key], 0);
  const money = new Intl.NumberFormat(undefined, { style: 'currency', currency: d.currency }).format(sum('spent'));
  const tokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(sum('tokens'));
  const title = { day: 'Today', week: 'Last 7 days', month: 'Last 30 days' }[span];
  const lines = [{ label: 'At API prices', value: money, note: '' }, { label: 'Tokens', value: tokens, note: '' }, { label: 'Most used', value: d.models[0]?.title ?? 'Nothing yet', note: '' }];
  return { title, from: d.from, to: d.to, lines, text: [`EdgeMeter, ${title.toLowerCase()}`, ...lines.map((l) => `${l.label}: ${l.value}`)].join('\n') };
}
