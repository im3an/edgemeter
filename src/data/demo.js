// Demo mode: three rings with made-up amounts. The amounts for today are fixed, everything else is made to fit.
import { bucketIndex, periodRange } from './periods.js';

const HOUR = 3600000;

const RINGS = [
  {
    id: 'demo-astra', kind: 'codex', name: 'Codex', icon: 'openai', color: '#a78bfa', title: 'GPT-6.3 Astra', model: 'gpt-6.3-astra',
    spent: 0.58, budget: 2.77, average: 0.72, windows: [['5h', 34, 2.2], ['Week', 41, 76]],
    rate: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 }, known: true,
  },
  {
    id: 'demo-sonnet', kind: 'claude-code', name: 'Claude Code', icon: 'claude', color: '#e8636f', title: 'Claude Sonnet 5.5', model: 'claude-sonnet-5-5',
    spent: 2.44, budget: 3.33, average: 0.83, windows: [['5h', 62, 1.4, 0.9], ['Week', 48, 101]],
    rate: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }, known: true,
  },
  {
    id: 'demo-decider', kind: 'feed', name: 'Decider', icon: 'perplexity', color: '#4ff0b7', title: 'Decider v1.3', model: 'decider-v1.3',
    spent: 2.6, budget: 4.99, average: 0.61, windows: [],
    rate: { input: 1.5, output: 9, cacheRead: 0.15, cacheWrite: 1.5 }, known: false,
  },
];
const MIX = { input: 0.16, output: 0.44, cacheRead: 0.22, cacheWrite: 0.18 }; // shares of the cost

/** Repeatable noise in 0..1. */
const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
const cents = (n) => Math.round(n * 100) / 100;

function historyOf(ring, seed, range, now) {
  const count = range.bounds.length - 1;
  const at = bucketIndex(range.bounds, now);
  const spent = new Array(count).fill(0);
  if (range.hourly) {
    const weights = spent.map((_, i) => {
      if (i > at) return 0;
      const hour = new Date(range.bounds[i]).getHours();
      return (hour >= 8 && hour <= 23 ? 1 : 0.03) * (0.15 + noise(seed + i));
    });
    const sum = weights.reduce((a, b) => a + b, 0);
    return weights.map((w) => (w / sum) * ring.spent);
  }
  return spent.map((_, i) => {
    if (i === at) return ring.spent;
    const d = new Date(range.bounds[i]);
    const weekend = d.getDay() === 0 || d.getDay() === 6 ? 0.35 : 1;
    const day = d.getFullYear() * 400 + d.getMonth() * 31 + d.getDate();
    return cents(ring.budget * ring.average * weekend * (0.55 + 0.9 * noise(seed + day)));
  });
}

/** Parts the engine turns into ordinary snapshot items. Money is in the display currency. */
export function demoParts({ period, now, rate }) {
  const range = periodRange(period, now);
  const items = RINGS.map((ring, n) => {
    const spentPer = historyOf(ring, (n + 1) * 1000, range, now);
    const spent = cents(spentPer.reduce((a, b) => a + b, 0));
    const tokens = {};
    for (const f of Object.keys(MIX)) tokens[f] = Math.round(((spent / rate) * MIX[f] * 1e6) / ring.rate[f]);
    return {
      provider: { id: ring.id, kind: ring.kind, name: ring.name, icon: ring.icon, color: ring.color, budget: ring.budget * 30, ringSource: 'budget' },
      budget: cents(period === 'today' ? ring.budget : ring.budget * 30 * range.share),
      title: ring.title,
      spent,
      tokens,
      estimated: ring.kind !== 'feed',
      history: spentPer.map((s, i) => ({ t: range.bounds[i], spent: s })),
      windows: ring.windows.map(([label, pct, hours, out]) => ({
        label, pct, resetsAt: Math.ceil((now + hours * HOUR) / 600000) * 600000,
        ...(out ? { runsOutAt: Math.round((now + out * HOUR) / 300000) * 300000, pace: 'fast' } : {}),
      })),
      breakdown: [{ model: ring.model, title: ring.title, ...tokens, spent, priced: true }],
    };
  });
  const rates = RINGS.map((r) => ({ model: r.model, title: r.title, ...r.rate, overridden: false, known: r.known }));
  return { items, rates };
}
