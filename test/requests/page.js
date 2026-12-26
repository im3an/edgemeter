// Mounts the request panel alone, with a bridge stub that records every answer. ?case=short|huge|… (see fixtures.js) & max=300 & theme=neon & code=0
import { mountRequests } from '/src/renderer/panels/requests.js';
import { PROVIDER_PRESETS } from '/src/shared/defaults.js';
import { applyTheme, themed } from '/src/shared/themes.js';
import { cases, make } from './fixtures.js';

const q = new URLSearchParams(location.search);
const max = Number(q.get('max')) || 712;
const root = document.getElementById('root');
const hull = document.getElementById('hull');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (q.has('theme')) applyTheme(hull, { name: q.get('theme'), code: q.get('code') !== '0' });
document.getElementById('elsewhere').focus();
window.t = {
  answers: [], empty: 0, back: 0, heights: [], delay: 30, result: { ok: true, confirmed: true, message: '' }, list: [], make, cases,
  set(list) { t.list = list; t.panel.set(structuredClone(list)); },
};
const edge = {
  async answerRequest(id, answer) {
    t.answers.push([id, answer]);
    await wait(t.delay);
    if (t.result === 'throw') throw new Error("Error invoking remote method 'edge:answer': Error: gone");
    if (t.result.ok) t.set(t.list.filter((r) => r.id !== id));
    return t.result;
  },
};
const fit = () => { root.style.height = `${Math.min(max, t.panel.height())}px`; };
root.addEventListener('settings:resize', (e) => { t.heights.push(e.detail.height); fit(); });
t.panel = mountRequests(root, { edge, ...(q.has('theme') ? { getColor: (tool) => t.color ?? q.get('color') ?? themed(PROVIDER_PRESETS[tool]?.color ?? '#c4c4cc', { name: q.get('theme') }) } : {}), onEmpty: () => { t.empty += 1; }, ...(q.has('noback') ? {} : { onBack: () => { t.back += 1; } }) });
if (q.has('case')) t.set(cases[q.get('case')]());
document.documentElement.dataset.ready = '1';
