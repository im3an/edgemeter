// All projects at once, the most urgent first: who works where, for how long, and what it cost today.
// Names come from outside: they are only ever set as text, and what cannot be seen in them is written out.
import { cleanError, formatMoney, h, legible, nextId, reducedMotion, setText, svg } from './settings.js';
import { createHold, doing, listOf, loadingPage, message, offer, orbState, projectMark, sinceText, toolIcon, whenText } from './project-parts.js';
import { wakeOrbs } from '../parts/orb.js';
import { Spring, Ticker } from '../motion/spring.js';

export const GROUPS = [['waiting', 'Waiting for you'], ['working', 'Working'], ['done', 'Finished'], ['quiet', 'Quiet']];
const SEARCH_FROM = 13;   // with fewer projects looking is quicker than typing

/** Where a project stands: what waits for somebody counts most, whatever else its sessions do. */
export function groupOf(p) {
  const state = p.requestId ? 'waiting' : p.sessions[0]?.state ?? p.activity;
  return state === 'error' ? 'waiting' : GROUPS.some(([g]) => g === state) ? state : 'quiet';
}

/** [[group, projects]] in the order of the board. Who has waited or worked longest is first; of the others the latest. */
export function ordered(projects) {
  const since = (p) => p.sessions[0]?.since ?? p.lastUsed;
  const ranks = { waiting: (a, b) => Number(b.requestId !== null) - Number(a.requestId !== null) || (a.sessions[0]?.state === 'error') - (b.sessions[0]?.state === 'error') || since(a) - since(b),
    working: (a, b) => since(a) - since(b), done: (a, b) => since(b) - since(a), quiet: (a, b) => b.lastUsed - a.lastUsed };
  return GROUPS.map(([g]) => [g, projects.filter((p) => groupOf(p) === g).sort((a, b) => ranks[g](a, b) || (a.id < b.id ? -1 : 1))]);
}

/**
 * mountBoard(root, { edge, onClose, onBack?, onProject(id), onRequest?(id), getSettings?, getColor? }) -> { open(), close(), update(list), height(), focus() }
 * Needs settings.css, project.css and board.css. Two columns when root is at least 420 px wide. Fires `settings:resize` on root when height() changes.
 */
export function mountBoard(root, { edge, onClose = () => {}, onBack = null, onProject = () => {}, onRequest = null, getSettings = () => null, getColor = null }) {
  const locale = navigator.language;
  let isOpen = false;
  let round = 0;
  let phase = 'loading';     // loading | ready | off | failed
  let problem = '';
  let pageKey = '';
  let data = { enabled: null, since: null, projects: [] };
  let late = false;          // cards want to move, but the pointer is on one
  let clock = 0;
  let lastHeight = 0;
  let settings = null;
  let lastPlaces = '';
  const rows = new Map();    // id -> row

  const money = (v) => formatMoney(v, settings?.currency ?? 'EUR', locale);
  const title = h('h2', { class: 'bd-title', id: nextId('bd'), tabindex: '-1', text: 'Projects' });
  const total = h('span', { class: 'bd-total' });
  const header = h('header', { class: 'st-header bd-header' },
    typeof onBack === 'function' && h('button', { type: 'button', class: 'st-close bd-back', 'aria-label': 'Back', onclick: () => onBack() }, svg('chevron')),
    title, total, h('button', { type: 'button', class: 'st-close', 'aria-label': 'Close', onclick: () => onClose() }, svg('close')));
  const search = h('input', { type: 'search', class: 'st-input', placeholder: 'Find a project', 'aria-label': 'Find a project', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false' });
  const searchBox = h('div', { class: 'st-box bd-search', hidden: true }, search);
  const page = h('div', {});
  const groups = GROUPS.map(([key, words]) => {
    const head = h('h3', { class: 'bd-head', id: nextId('bd') }, h('span', { text: words }), h('span', { class: 'bd-count' }));
    const list = h('ul', { class: 'bd-list', role: 'list' });
    const node = h('section', { class: 'bd-group', 'data-group': key, 'aria-labelledby': head.id, hidden: true }, head, list);
    return { key, node, list, head, count: head.lastChild };
  });
  const nobody = h('p', { class: 'pj-lead bd-nobody', role: 'status', hidden: true });
  const foot = h('p', { class: 'st-hint bd-foot' });
  const board = h('div', { class: 'bd-board', hidden: true }, searchBox, nobody, groups.map((g) => g.node), foot);
  const content = h('div', { class: 'st-content' }, page, board);
  const scroller = h('div', { class: 'st-scroll' }, content);
  root.classList.add('board');
  root.setAttribute('aria-labelledby', title.id);

  const height = () => header.offsetHeight + content.offsetHeight;
  function shade() {
    const rest = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    scroller.classList.toggle('more-below', rest > 2);
    scroller.classList.toggle('more-above', scroller.scrollTop > 2);
  }
  function resized() {
    if (!isOpen) return;
    const next = height();
    shade();
    if (next === lastHeight) return;
    lastHeight = next;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: next } }));
  }

  /* ---------- one card */

  function makeRow(p) {
    const r = { id: p.id, p, key: '', x: new Spring(0, { response: 0.52, damping: 0.82, rest: 0.1 }), y: new Spring(0, { response: 0.52, damping: 0.82, rest: 0.1 }), group: null };
    r.main = h('button', { type: 'button', class: 'bd-main', onclick: () => onProject(r.id) });
    r.answer = h('button', { type: 'button', class: 'st-small bd-answer', text: 'Answer', hidden: true, onclick: () => (r.p.requestId ? onRequest(r.p.requestId) : onProject(r.id)) });
    r.node = h('li', { class: 'bd-row' }, r.main, r.answer);
    rows.set(p.id, r);
    return r;
  }

  /** What a card says. While the pointer is on one, no button comes or goes under it. */
  function fill(r, still) {
    const p = r.p;
    const d = doing(p, settings);
    const quiet = !d;
    const name = legible(p.name);
    const cost = p.today.spent > 0 ? money(p.today.spent) : '';
    const when = d ? '' : whenText(p.lastUsed, Date.now(), locale);
    const twin = r.twin && p.hint ? legible(p.hint) : '';
    const answer = Boolean(p.requestId) && typeof onRequest === 'function';
    if (!still || r.key === '') { r.answer.hidden = !answer; r.node.classList.toggle('asks', answer); }
    const asks = !r.answer.hidden;
    // Short, so that the time after it is never cut off. The label has the whole words.
    const brief = asks ? 'Needs you' : d?.state === 'working' ? 'Working' : d?.text;
    r.answer.setAttribute('aria-label', `Answer the request in ${name}`);
    const key = JSON.stringify([d, asks, name, cost, when, twin, p.color, p.icon, p.status, settings?.theme, settings?.currency, settings?.providers?.map((x) => [x.id, x.color])]);
    if (r.key === key) return;
    r.key = key;
    const line = d ? [toolIcon(d.kind, { getColor, settings, id: d.id }), h('span', { class: 'bd-what' }, h('span', { class: 'bd-state', 'data-state': d.state, text: brief }), h('span', { text: ` · ${d.age}${d.more && !asks ? ` · +${d.more}` : ''}` }))] : [];
    r.main.replaceChildren(projectMark(p, { size: quiet ? 24 : 34, theme: settings?.theme, state: orbState(p), place: 'board' }),
      h('span', { class: 'bd-words' }, h('span', { class: 'bd-name' }, h('bdi', { text: name }), twin && h('span', { class: 'bd-twin', text: twin })), d && h('span', { class: 'bd-line' }, line)),
      h('span', { class: 'bd-side' }, cost && h('span', { class: 'bd-cost', text: cost }), when && h('span', { class: 'bd-when', text: when })));
    r.node.classList.toggle('quiet', quiet);
    r.main.setAttribute('aria-label', [name, twin && `in ${twin}`, d && `${legible(d.tool)}: ${d.text}, ${d.age}`, d?.more && `${d.more} more`, when && `last used ${when}`, cost && `${cost} today`].filter(Boolean).join(', '));
    r.main.title = name.length > 26 || twin ? `${name}${twin ? ` in ${twin}` : ''}` : '';
  }

  /* ---------- where the cards are */

  const ticker = new Ticker((dt) => {
    let going = false;
    for (const r of rows.values()) {
      if (r.x.done && r.y.done) continue;
      const more = [r.x.step(dt), r.y.step(dt)].some(Boolean);
      r.node.style.transform = more ? `translate3d(${r.x.x.toFixed(2)}px, ${r.y.x.toFixed(2)}px, 0)` : '';
      if (!more) r.node.classList.remove('moving');
      going ||= more;
    }
    scroller.classList.toggle('moves', going);
    return going;
  });
  const settle = () => { for (const r of rows.values()) { r.x.jump(0); r.y.jump(0); r.node.style.transform = ''; r.node.classList.remove('moving', 'new'); } };

  function draw() {
    if (!isOpen) return;
    const ready = phase === 'ready' && data.projects.length > 0;
    page.hidden = ready;
    board.hidden = !ready;
    if (!ready) {
      const key = `${phase}|${problem}|${data.reading}`;
      if (key !== pageKey) page.replaceChildren(pageOf());
      pageKey = key;
      setText(total, '');
      resized();
      return;
    }
    pageKey = '';
    const still = hold.held() && rows.size > 0;
    const names = new Map();
    for (const p of data.projects) names.set(p.name, (names.get(p.name) ?? 0) + 1);
    for (const p of data.projects) {
      const r = rows.get(p.id) ?? (still ? null : makeRow(p));
      if (!r) continue; // a new project waits as well
      r.p = p;
      r.twin = names.get(p.name) > 1;
    }
    const spent = data.projects.reduce((sum, p) => sum + (p.today.spent ?? 0), 0);
    setText(total, spent > 0 ? `${money(spent)} today` : '');
    const flat = data.projects.some((p) => p.flat);
    setText(foot, [flat && 'Flat plans at API prices.', sinceText(data)].filter(Boolean).join(' '));
    foot.hidden = !foot.textContent;
    searchBox.hidden = data.projects.length < SEARCH_FROM && !search.value;
    if (still) { late = true; for (const r of rows.values()) fill(r, true); } else arrange();
    wakeOrbs(root);
    resized();
  }

  function pageOf() {
    if (phase === 'off') return offer({ edge, done: () => { phase = 'loading'; draw(); read(round); }, resized });
    if (phase === 'failed') return message(problem, ['Try again', () => { phase = 'loading'; draw(); read(round); }]);
    if (phase === 'ready' && data.reading) return loadingPage('Reading the logs of your tools…', settings?.theme);
    if (phase === 'ready') return message('No projects yet. As soon as Claude Code, Codex or Gemini CLI works in a folder, it appears here.');
    return loadingPage('Looking…', settings?.theme);
  }

  /** Puts every card in its place. The ones that can be seen glide there from where they are now, moving or not. */
  function arrange({ glide = true } = {}) {
    late = false;
    const wanted = search.value.trim().toLocaleLowerCase();
    const ids = new Set(data.projects.map((p) => p.id));
    const shown = wanted ? data.projects.filter((p) => `${legible(p.name)} ${legible(p.hint)}`.toLocaleLowerCase().includes(wanted)) : data.projects;
    const order = ordered(shown).map(([, list]) => list.map((p) => rows.get(p.id) ?? makeRow(p)));
    // Mostly nothing but an amount or a time has changed: then no place has to be looked up.
    const places = JSON.stringify([wanted, order.map((list) => list.map((r) => [r.id, r.p.requestId !== null, r.twin]))]);
    if (places === lastPlaces) { for (const r of order.flat()) fill(r, false); return; }
    lastPlaces = places;
    const animate = glide && !reducedMotion() && lastHeight > 0;
    const before = new Map();
    const from = scroller.scrollTop - 40;
    const to = scroller.scrollTop + scroller.clientHeight + 40;
    // Relative to the content, so that scrolling is not taken for a movement.
    const base = animate ? content.getBoundingClientRect() : null;
    const placeOf = (r) => { const b = r.node.getBoundingClientRect(); return { x: b.left - base.left - r.x.x, y: b.top - base.top - r.y.x, h: b.height }; };
    if (animate) for (const r of rows.values()) if (r.node.isConnected) before.set(r, placeOf(r));
    const had = root.contains(document.activeElement) ? document.activeElement : null;

    for (const [id, r] of rows) if (!ids.has(id)) { r.node.remove(); rows.delete(id); }
    const visible = new Set(order.flat());
    for (const r of rows.values()) if (!visible.has(r) && r.node.isConnected) r.node.remove();
    order.forEach((list, i) => {
      const g = groups[i];
      g.node.hidden = !list.length;
      setText(g.count, String(list.length));
      // In two columns: a card that needs more words, and one without a neighbour, has the whole line.
      const alone = list.filter((r) => !r.twin);
      list.forEach((r, n) => {
        r.node.classList.toggle('full', r.twin || (alone.length % 2 === 1 && r === alone.at(-1)));
        fill(r, false);
        if (g.list.children[n] !== r.node) g.list.insertBefore(r.node, g.list.children[n] ?? null);
        r.changed = r.group !== null && r.group !== g.key;
        r.group = g.key;
      });
    });
    nobody.hidden = shown.length > 0;
    if (!shown.length) setText(nobody, `No project called “${legible(search.value.trim())}”.`);
    if (had && had !== document.activeElement && had.isConnected) had.focus({ preventScroll: true });
    if (!animate) { settle(); return; }

    const after = new Map(order.flat().map((r) => [r, placeOf(r)]));
    const seen = (b) => b.y < to && b.y + b.h > from;
    for (const [r, b] of after) {
      const a = before.get(r);
      if (!a) { r.x.jump(0); r.y.jump(0); r.node.style.transform = ''; if (seen(b)) { r.node.classList.add('new'); r.node.addEventListener('animationend', () => r.node.classList.remove('new'), { once: true }); } continue; }
      if (!seen(a) && !seen(b)) { r.x.jump(0); r.y.jump(0); r.node.style.transform = ''; continue; }
      const dx = a.x - b.x;
      const dy = a.y - b.y;
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      // From far away it comes in from the edge of what can be seen, not across the whole list.
      const far = Math.max(120, scroller.clientHeight);
      r.x.x += dx;
      r.y.x = Math.max(-far, Math.min(far, r.y.x + dy));
      r.node.style.transform = `translate3d(${r.x.x.toFixed(2)}px, ${r.y.x.toFixed(2)}px, 0)`;
      if (r.changed) r.node.classList.add('moving'); // passes above the others
    }
    scroller.classList.add('moves');
    ticker.wake();
  }

  /* ---------- what comes in */

  const hold = createHold(board, '.bd-row', () => { if (late) draw(); });

  async function read(mine) {
    let raw = null;
    let failed = '';
    try {
      [raw] = await Promise.all([edge.getProjects(), getSettings() || settings ? null : edge.getState?.().then((s) => { settings = s?.settings ?? null; })]);
    } catch (e) { failed = `The projects could not be read. ${cleanError(e)}`.trim(); }
    if (mine !== round) return;
    if (!failed) take(raw);
    else if (phase !== 'ready') { phase = 'failed'; problem = legible(failed); }
    draw();
  }
  function take(raw) {
    data = listOf(raw);
    phase = data.enabled ? 'ready' : 'off';
  }

  function open() {
    round += 1;
    isOpen = true;
    settings = getSettings() ?? settings;
    hold.reset();
    search.value = '';
    lastHeight = 0;
    scroller.scrollTop = 0;
    if (phase !== 'ready') phase = 'loading';
    settle();
    draw();
    clearInterval(clock);
    clock = setInterval(() => { for (const r of rows.values()) if (r.node.isConnected) fill(r, true); }, 20_000);
    return read(round);
  }

  function close() {
    isOpen = false;
    round += 1;
    clearInterval(clock);
    settle();
  }

  /** What onProjects said. Before the panel is opened for the first time it is only remembered. */
  function update(raw) {
    settings = getSettings() ?? settings;
    take(raw);
    draw();
  }

  search.addEventListener('input', () => { scroller.scrollTop = 0; arrange({ glide: false }); resized(); });
  root.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && search.value) {
      e.preventDefault();
      e.stopPropagation();
      search.value = '';
      arrange({ glide: false });
      resized();
      return;
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!step || e.metaKey || e.ctrlKey || e.altKey) return;
    const all = [...board.querySelectorAll('.bd-main')];
    const row = document.activeElement?.closest('.bd-row');
    const next = all[row ? all.indexOf(row.firstChild) + step : step > 0 ? 0 : -1];
    if (!next || !board.contains(document.activeElement)) return;
    e.preventDefault();
    next.focus();
  });
  scroller.addEventListener('scroll', shade, { passive: true });
  root.replaceChildren(header, scroller);
  new ResizeObserver(resized).observe(content);

  const focus = () => { if (!root.contains(document.activeElement)) (searchBox.hidden || board.hidden ? title : search).focus({ preventScroll: true }); };
  return { open, close, update, height, focus };
}
