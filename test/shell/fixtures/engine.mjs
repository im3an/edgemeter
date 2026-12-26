// Stand-in for src/data/engine.js, driven from the test through globalThis.fakeEngine.

export function createEngine({ home, cacheDir, getSettings, getSecret, getCredits, fetch, now }) {
  const calls = [];
  let cb = null;
  let last = null;
  let pct = 20;
  const build = () => {
    const s = getSettings();
    return {
      generatedAt: now(), mode: s.mode, period: s.period, currency: s.currency,
      fx: { rate: 1, source: 'fallback', asOf: '2026-01-01' }, pricesAsOf: '2026-01-01',
      items: s.providers.filter((p) => p.enabled).map((p) => ({
        id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color, title: p.name, status: 'ok', message: '',
        pct, spent: pct / 10, budget: 10, left: 10 - pct / 10, tokens: { total: 1 }, estimated: true, history: [], windows: [], breakdown: [],
      })),
      totals: { spent: pct / 10, budget: 10, left: 10 - pct / 10, pct, tokens: 1 }, rates: [],
    };
  };
  const engine = {
    calls, home, cacheDir, fetch,
    setPct(v) { pct = v; last = build(); cb?.(last); },
    push(changes) { last = { ...build(), ...changes }; cb?.(last); },
    secret: (id) => getSecret(id),
    credits: () => getCredits(),
    async refresh({ force } = {}) { calls.push(force ? 'refresh!' : 'refresh'); last = build(); return last; },
    start(fn) { calls.push('start'); cb = fn; last = build(); fn(last); },
    stop() { calls.push('stop'); cb = null; },
    last: () => last,
    async welcome() { calls.push('welcome'); return { currency: 'EUR', tools: [] }; },
    async insights(query) { calls.push(`insights ${JSON.stringify(query)}`); return { range: query.range }; },
    async recap(span, options) { calls.push(`recap ${span}`); engine.recapAt = options?.at; return { title: 'Yesterday', lines: [{ label: 'Tokens', value: '1.2M' }], text: `recap of a ${span}` }; },
    async clearHistory() { calls.push('clear'); return { ok: true, message: '' }; },
    async limitsChanged() { calls.push('limits'); },
    changed() { calls.push('changed'); },
    answer(question, args) { calls.push(`answer ${question}`); engine.asked = args; return question === 'budget' ? { snapshot: last } : null; },
    async test(id) { calls.push(`test ${id}`); return { ok: true, message: `key is ${getSecret(id)}` }; },
  };
  globalThis.fakeEngine = engine;
  return engine;
}
