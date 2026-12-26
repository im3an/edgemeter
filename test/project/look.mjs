// Two checks for a whole panel: can all of its text be read, and can a finger hit all of its controls.

/** Texts with less than 4.5:1 against what is behind them. */
export const contrastProblems = (page) => page.evaluate(async () => {
  const { contrast } = await import('/src/shared/themes.js');
  const canvas = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const rgba = (c) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = c; canvas.fillRect(0, 0, 1, 1); return [...canvas.getImageData(0, 0, 1, 1).data]; };
  const hex = (c) => `#${c.slice(0, 3).map((n) => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
  const over = (top, under, a) => top.map((n, i) => n * a + under[i] * (1 - a));
  const out = [];
  const walk = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const el = n.parentElement;
    if (!n.textContent.trim() || !el.checkVisibility() || el.closest('.st-sr')) continue;
    const chain = [];
    for (let e = el; e; e = e.parentElement) chain.unshift(e);
    let ground = [0, 0, 0];
    let alpha = 1;
    for (const e of chain) { const s = getComputedStyle(e); const c = rgba(s.backgroundColor); ground = over(c.slice(0, 3), ground, c[3] / 255); alpha *= Number(s.opacity); }
    const text = over(rgba(getComputedStyle(el).color).slice(0, 3), ground, alpha);
    const ratio = contrast(hex(text), hex(ground));
    if (ratio < 4.5) out.push(`${n.textContent.trim().slice(0, 30)} ${ratio.toFixed(2)}`);
  }
  return out;
});

/** Controls whose own area or enlarged hit area is lower or narrower than a finger needs (44 px; neighbours in a row may share the width). */
export const small = (page) => page.evaluate(() => [...document.querySelectorAll('#root :is(button, input, [role=radio])')].filter((e) => e.checkVisibility()).map((e) => {
  const b = e.getBoundingClientRect();
  const s = getComputedStyle(e, '::after');
  const grow = s.content === 'none' || s.position !== 'absolute' ? 0 : -(parseFloat(s.top) + parseFloat(s.bottom));
  return [e.getAttribute('aria-label') || e.textContent, Math.round(b.height + grow)];
}).filter(([, height]) => height < 44));
