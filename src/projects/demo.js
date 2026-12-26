// Sample projects for the demo mode. They go with the sample sessions of src/main/code-states.js, use no log and no file,
// and what is changed on them is forgotten when the app quits.
import { dayStart, localLabel } from '../data/periods.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;
/** Amounts in USD. talks: [tool, title, how long ago, is it running?] */
const SAMPLES = [
  { name: 'edgemeter', hint: 'Developer', icon: 'bolt', month: 41.8, today: 3.9, budget: 60, ago: HOUR / 60, models: [['Claude Opus 5.6', 0.8], ['Claude Haiku 5.5', 0.2]], tools: ['claude-code'], talks: [
    ['claude-code', 'Make the rings move like liquid', HOUR / 60, true], ['claude-code', 'Forecast for the five hour limit', 3 * HOUR], ['claude-code', 'Permission rules', 4 * DAY]] },
  { name: 'shop-api', hint: 'Developer', icon: 'box', month: 33.1, today: 5.2, budget: 40, ago: HOUR / 20, models: [['GPT-6.3 Astra', 1]], tools: ['codex'], talks: [
    ['codex', 'Move the checkout to the new payment service', HOUR / 20, true], ['codex', 'Orders are counted twice after a refund', 5 * HOUR]] },
  { name: 'landing-page', hint: 'Sites', icon: 'globe', month: 12.4, today: 1.1, budget: null, ago: HOUR / 10, models: [['Claude Sonnet 5.6', 1]], tools: ['claude-code'], talks: [
    ['claude-code', 'New start page with the three plans', HOUR / 10, true], ['claude-code', 'Pictures load too slowly on phones', 30 * HOUR]] },
  { name: 'notes', hint: 'Documents', icon: null, month: 10.9, today: 0, budget: 10, ago: 26 * HOUR, models: [['Claude Sonnet 5.6', 1]], tools: ['claude-code'], talks: [
    ['claude-code', 'Summary of the workshop', 26 * HOUR]] },
];
const NO = { ok: false, message: 'This is a sample. Switch to live in the settings to use it.' };

/** now(), summarize(p, more): index.js fills in what all summaries have in common. */
export function createDemo({ now, idOf, colorOf }) {
  const all = SAMPLES.map((s, i) => ({ ...s, key: i + 1, id: idOf(`demo:${s.name}`), own: { name: null, color: null, icon: null }, usd: s.budget }));
  const spread = (p, t) => {
    const weights = Array.from({ length: 29 }, (_, i) => ((i * 37 + p.name.length * 11) % 23) * ((i + p.key) % 7 < 5 ? 1 : 0.1));
    const sum = weights.reduce((a, b) => a + b, 0);
    return [...weights.map((w) => (w / sum) * (p.month - p.today)), p.today].map((usd, i) => ({ date: localLabel(dayStart(t, i - 29)), usd }));
  };
  return {
    projects: () => all.map((p) => ({
      key: p.key, id: p.id, name: p.own.name ?? p.name, hint: p.hint, color: p.own.color ?? colorOf(`demo:${p.name}`), icon: p.own.icon ?? p.icon,
      own: { name: p.own.name !== null, color: p.own.color !== null, icon: p.own.icon !== null }, folderName: p.name,
      lastUsed: Math.round(now() - p.ago), usd: { today: p.today, month: p.month, budget: p.usd },
    })),
    details(id) {
      const p = all.find((x) => x.id === id);
      const t = now();
      return {
        resume: p.talks.map(([tool, title, ago, running = false], i) => ({
          id: `${p.id}-${i}`, tool, title, at: Math.round(t - ago), running, resumable: !running, why: running ? 'Still open in Terminal' : '',
        })),
        tools: [...p.tools], byModel: p.models.map(([title, part]) => ({ title, usd: p.month * part })), days: spread(p, t),
      };
    },
    /** change: checked already; budget in USD */
    set(id, { budget, ...own }) {
      const p = all.find((x) => x.id === id);
      Object.assign(p.own, own);
      if (budget !== undefined) p.usd = budget;
    },
    refused: () => ({ ...NO }),
  };
}
