// The panel alone, with a bridge stub that records every call.
// ?fixture=…&view=…&range=…&provider=…&locale=de-DE&delay=ms&fail=1&bare=1&theme=neon
import { mountInsights } from '/src/renderer/panels/insights.js';
import { applyTheme } from '/src/shared/themes.js';
import { NOW, makeSettings, makeSource } from './fixtures.js';

const q = new URLSearchParams(location.search);
const name = q.get('fixture') || 'rich';
const calls = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
window.t = { calls, delay: Number(q.get('delay') || 5), fail: q.has('fail'), heights: [], closed: 0, asked: [], copied: [], settings: makeSettings(name), source: makeSource(name), now: NOW };
if (q.has('theme')) t.settings.theme = { name: q.get('theme'), accent: null, code: true };
applyTheme(document.getElementById('hull'), t.settings.theme);
const edge = {
  getInsights: async (o) => {
    calls.push(['getInsights', o]);
    await wait(t.delay);
    if (t.fail) throw new Error("Error invoking remote method 'edge:insights': Error: The history file is damaged.");
    return t.source(o);
  },
  copyText: (s) => { t.copied.push(s); },
};
if (!q.has('bare')) edge.getRecap = async (r) => { calls.push(['getRecap', r]); return { title: 'x', lines: [], text: `recap of the ${r}` }; };
if (q.has('old')) delete edge.getInsights;
t.edge = edge;
const root = document.getElementById('root');
const panel = mountInsights(root, {
  edge, locale: q.get('locale') || 'en-US', getSettings: () => t.settings, now: () => t.now,
  onClose: () => { t.closed += 1; }, onPlanPrice: q.has('noask') ? null : (id) => t.asked.push(id),
});
t.panel = panel;
const fit = () => { document.getElementById('hull').style.height = `${Math.min(innerHeight - 40, panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
const done = panel.open({ view: q.get('view') || undefined, range: q.get('range') || undefined, providerId: q.get('provider') || null });
fit();
if (!q.has('nowait')) await done;
fit();
document.documentElement.dataset.ready = '1';
