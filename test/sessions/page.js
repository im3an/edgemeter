// All states x sizes x colours, over rings drawn like those of the sidebar.
import { createActivityMark } from '/renderer/parts/activity-mark.js';
import { providerIcon, svg } from '/renderer/parts/icons.js';

const LENGTH = 2 * Math.PI * 20;
export function ring({ size, color, pct, icon, status }) {
  const box = document.createElement('div');
  box.className = 'ring';
  box.style.cssText = `width:${size}px;height:${size}px;--color:${color}`;
  const c = { cx: 22, cy: 22, r: 20, fill: 'none', 'stroke-width': 4 };
  const value = svg('circle', { ...c, stroke: color, 'stroke-linecap': 'round', 'stroke-dasharray': pct >= 100 ? 'none' : `${(LENGTH * pct) / 100} ${LENGTH}`, transform: 'rotate(-90 22 22)' });
  const glyph = document.createElement('span');
  glyph.append(providerIcon(icon));
  glyph.style.transform = `scale(${size / 44})`;
  const mark = svg('svg', { viewBox: '0 0 44 44', 'aria-hidden': 'true' });
  box.append(svg('svg', { viewBox: '0 0 44 44' }, svg('circle', { ...c, stroke: 'var(--track)' }), value), glyph, mark);
  if (status) {
    const b = document.createElement('i');
    b.className = `warn ${status}`;
    b.textContent = '!';
    b.style.transform = `scale(${size / 44})`;
    b.style.transformOrigin = '3px 12px';
    box.append(b);
  }
  return { box, mark };
}

const q = new URLSearchParams(location.search);
const all = document.getElementById('all');
window.marks = [];
window.seen = [];
const RINGS = [
  { color: '#e8636f', pct: 21, icon: 'claude' }, { color: '#a78bfa', pct: 73, icon: 'openai' }, { color: '#4ff0b7', pct: 46, icon: 'gemini' },
  { color: '#ffffff', pct: 88, icon: 'claude' }, { color: '#ffb340', pct: 84, icon: 'openai', status: 'warn' }, { color: '#ff5a52', pct: 100, icon: 'claude', status: 'over' },
];
if (q.has('one')) {
  const { box, mark } = ring({ size: Number(q.get('size') ?? 44), ...RINGS[0] });
  all.style.display = 'block';
  all.append(box);
  window.mark = createActivityMark(mark, { size: Number(q.get('size') ?? 44), onSeen: (a) => window.seen.push(a) });
} else {
  if (q.has('gray')) all.className = 'gray';
  for (const [state, count] of [['working', 1], ['working', 3], ['waiting', 1], ['waiting', 2], ['done', 1], ['done', 2], ['error', 1], ['error', 2], [null, 0]]) {
    all.append(Object.assign(document.createElement('b'), { textContent: state ? `${state}${count > 1 ? ` ${count}` : ''}` : 'nothing' }));
    for (const r of RINGS) {
      const cell = Object.assign(document.createElement('div'), { className: 'cell' });
      for (const size of [20, 44, 64]) {
        const { box, mark } = ring({ size, ...r });
        const m = createActivityMark(mark, { size });
        m.set(state && { id: 'a', state, since: 1 }, count);
        window.marks.push(m);
        cell.append(box);
      }
      all.append(cell);
    }
  }
}
document.documentElement.dataset.ready = '1';
