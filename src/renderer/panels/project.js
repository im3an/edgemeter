// One project: continue where you left off, what it costs, its budget, and a few ways to open it.
// Names and titles come from outside: they are only ever set as text, and what cannot be seen in them is written out.
import { cleanError, currencySymbol, formatInput, formatMoney, h, legible, nextId, parseNumber, radios, setText, svg } from './settings.js';
import { PROJECT_ICONS, TOOLS, createHold, detailOf, doing, drawn, lastDays, listOf, loadingPage, message, offer, orbState, projectMark, sinceText, sparkline, summaryOf, toolIcon, whenText } from './project-parts.js';
import { wakeOrbs } from '../parts/orb.js';
import { STOCK, themed } from '../../shared/themes.js';

const ASKING_MS = 4000;        // some terminals ask the user first; after that it says so
const SEEN_MS = 1100;          // "Opened in Terminal" stays this long
const AGAIN_MS = 3000;         // the sessions are read again at most this often
const FEW = 3;                 // older sessions that are always there
const COLOURS = ['Violet', 'Coral', 'Mint', 'Orange', 'Blue', 'Silver', 'Yellow', 'Lime']; // as in STOCK
const PLACES = [['folder', 'Folder', 'M3 6.2c0-.8.6-1.4 1.4-1.4h3l1.7 1.8h6.5c.8 0 1.4.6 1.4 1.4v6c0 .8-.6 1.4-1.4 1.4H4.4c-.8 0-1.4-.6-1.4-1.4z'],
  ['editor', 'Editor', 'M12.6 4.3l3.1 3.1L7.3 15.8l-3.9.8.8-3.9zM10.8 6.1l3.1 3.1'], ['terminal', 'Terminal', 'M4 6l4 4-4 4M10.5 14.2H16']];

/** Sessions that are being opened, until main has answered: beyond one panel, so that none is ever opened twice. */
const opening = new Set();

/**
 * The one to continue with, large, and the others: the newest that can be continued or is still open; if there is none, the newest.
 * -> { star, older }
 */
export function starOf(resume) {
  const star = resume.find((s) => s.running || s.resumable) ?? resume[0] ?? null;
  return { star, older: resume.filter((s) => s !== star) };
}

/**
 * mountProject(root, { edge, onClose, onBack?, onPrompt?(id), onBoard?(), onRequest?(id), getSettings?, getColor? })
 *   -> { open(id), close(), update(list), height(), focus() }
 * Needs settings.css and project.css. open() resolves when the project has been read; what is known from an earlier list is there at once.
 * update(list): what onProjects said. Without one of the functions that button is not there. Esc closes an open edit field first;
 * otherwise it is left to the host if there is one (the event goes on), which goes one step back.
 * Fires `settings:resize` on root with detail.height when height() changes.
 */
export function mountProject(root, { edge, onClose = () => {}, onBack = null, onPrompt = null, onBoard = null, onRequest = null, getSettings = () => null, getColor = null }) {
  const locale = navigator.language;
  let isOpen = false;
  let round = 0;
  let id = null;
  let data = null;             // a summary at first, then the detail
  let known = { enabled: null, since: null, projects: [] };
  let settings = null;
  let phase = 'loading';       // loading | ready | off | missing | failed
  let problem = '';
  let edit = null;             // look | budget
  let all = false;             // all older sessions
  let wish = {};               // changes that main has not confirmed yet
  let asked = 0;               // setProject calls
  let readAt = 0;
  let readTimer = 0;
  let closeTimer = 0;
  let clock = 0;
  let speak = 0;
  let lastHeight = 0;
  let refit = false;
  const said = { continue: null, look: null, budget: null, places: null }; // { ok, text }

  const now = () => ({ ...data, ...Object.fromEntries(Object.entries(wish).filter(([k, v]) => v !== null || ['icon', 'budget'].includes(k))) });
  const theme = () => settings?.theme;
  const money = (v) => formatMoney(v, settings?.currency ?? 'EUR', locale);
  const tint = () => themed(now().color, theme());

  /* ---------- what stands there all the time */

  const lookId = nextId('pj');
  const mark = h('span', { class: 'pj-mark' });
  const name = h('h2', { class: 'pj-name', tabindex: '-1', id: nextId('pj') });
  const hint = h('span', { class: 'pj-hint' });
  const title = h('button', { type: 'button', class: 'pj-title', 'data-key': 'look', 'aria-expanded': 'false', 'aria-controls': lookId, onclick: () => (edit === 'look' ? shut() : show('look')) },
    mark, h('span', { class: 'pj-title-words' }, h('span', { class: 'pj-title-name' }, name, svg('chevron')), hint));
  const header = h('header', { class: 'st-header pj-header' },
    typeof onBack === 'function' && h('button', { type: 'button', class: 'st-close pj-back', 'aria-label': 'Back', onclick: () => onBack() }, svg('chevron')),
    title, h('button', { type: 'button', class: 'st-close', 'aria-label': 'Close', onclick: () => onClose() }, svg('close')));
  const look = h('section', { class: 'pj-look', id: lookId, hidden: true, 'aria-label': 'Name, colour and icon' });
  const alerts = h('div', { class: 'pj-alerts' });
  const carry = h('section', { class: 'pj-continue' });
  const costs = h('section', { class: 'pj-costs' });
  const ways = h('section', { class: 'pj-ways', 'aria-label': 'Open' });
  const page = h('div', {});
  const body = h('div', {}, look, alerts, carry, costs, ways);
  const content = h('div', { class: 'st-content' }, page, body);
  const scroller = h('div', { class: 'st-scroll' }, content);
  const live = h('div', { class: 'st-sr', role: 'status', 'aria-live': 'polite' });
  root.classList.add('project');
  root.setAttribute('aria-labelledby', name.id);

  /* ---------- small things */

  const say = (words) => { clearTimeout(speak); live.textContent = ''; speak = setTimeout(() => { live.textContent = words; }, 60); };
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
  /** Draws a part anew only when something in it is different; the control that had the focus has it again. */
  const seen = new Map();
  function part(el, value, build) {
    const key = JSON.stringify(value);
    if (seen.get(el) === key) return false;
    seen.set(el, key);
    const had = el.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    el.replaceChildren(...[build()].flat().filter(Boolean));
    if (had) ([...el.querySelectorAll('[data-key]')].find((e) => e.dataset.key === had) ?? name).focus({ preventScroll: true });
    return true;
  }
  const note = (of, cls = '') => said[of] && h('p', { class: `st-hint pj-said ${cls} ${said[of].ok ? '' : 'error'}`, text: legible(said[of].text) });
  function tell(of, ok, words) {
    said[of] = words ? { ok, text: words } : null;
    if (words) say(legible(words));
  }

  /* ---------- drawing */

  function draw() {
    if (!isOpen) return;
    const p = data ? now() : null;
    header.classList.toggle('bare', !p);
    setText(name, p ? legible(p.name) : 'Project');
    title.disabled = phase !== 'ready' || typeof edge.setProject !== 'function';
    title.setAttribute('aria-label', p ? `${legible(p.name)}${p.hint ? `, in ${legible(p.hint)}` : ''}. Change name, colour and icon` : 'Project');
    setText(hint, p?.hint ? `in ${legible(p.hint)}` : '');
    hint.hidden = !p?.hint;
    const state = p && (opening.size ? 'loading' : orbState(p));
    part(mark, p && [p.name, p.icon, p.color, theme(), state], () => p && projectMark(p, { size: 38, theme: theme(), state }));
    wakeOrbs(root);
    const ready = phase === 'ready' || (phase === 'loading' && data);
    body.hidden = !ready;
    page.hidden = Boolean(ready);
    if (!ready) part(page, [phase, problem], pageOf);
    else {
      root.style.setProperty('--project', tint());
      drawAlerts(p);
      drawContinue(p);
      drawCosts(p);
      drawWays(p);
      if (edit === 'look') drawLook(p);
      if (refit) fit(); // when everything else has its height
      refit = false;
    }
    resized();
  }

  function pageOf() {
    if (phase === 'off') return offer({ edge, done: () => { phase = 'loading'; draw(); read(round); }, resized });
    if (phase === 'missing') return message('This project is not there any more. Its folder was moved, renamed or deleted.', typeof onBoard === 'function' ? ['All projects', () => onBoard()] : null);
    if (phase === 'failed') return message(problem, ['Try again', () => { phase = 'loading'; draw(); read(round); }]);
    return loadingPage('Looking…', theme());
  }

  /** Only what needs somebody. What is merely working is seen on the session itself. */
  function drawAlerts(p) {
    const waiting = p.sessions.filter((s) => ['waiting', 'error'].includes(s.state));
    const lines = waiting.map((s) => doing({ ...p, sessions: [s] }, settings));
    alerts.hidden = !lines.length;
    part(alerts, [lines, p.requestId], () => lines.map((d, i) => h('div', { class: 'pj-alert', 'data-state': d.state },
      toolIcon(d.kind, { getColor, settings, id: d.id }), h('div', { class: 'pj-alert-words' }, h('b', { text: d.text }), h('span', { text: `${legible(d.tool)} · ${d.age}` })),
      i === 0 && p.requestId && typeof onRequest === 'function' && h('button', { type: 'button', class: 'st-small pj-answer', 'data-key': 'answer', text: 'Answer', onclick: () => onRequest(p.requestId) }))));
  }

  const rowText = (s) => (s.running ? 'open now' : whenText(s.at, Date.now(), locale));
  const nameOf = (s) => legible(s.title) || 'Untitled session';

  function drawContinue(p) {
    // What the pointer rests on, or is being pressed, stays what it is.
    if (hold.held() && seen.has(carry)) return;
    const list = p.resume;
    if (!part(carry, [list?.map((s) => [s, rowText(s), opening.has(s.id)]), said.continue, all, opening.size, settings?.theme], () => {
      const heading = h('h3', { class: 'pj-head', text: 'Continue where you left off' });
      if (!list) return [heading, h('p', { class: 'st-hint', text: 'Looking for your sessions…' })];
      const { star, older } = starOf(list);
      if (!star) return h('p', { class: 'pj-none', text: 'No session to continue yet.' });
      const able = (star.running || star.resumable) && typeof edge.resumeSession === 'function';
      const busy = opening.has(star.id);
      return [heading, h('div', { class: 'pj-star' },
        h('p', { class: 'pj-star-title', text: nameOf(star), title: nameOf(star).length > 120 ? nameOf(star) : null }),
        h('p', { class: 'pj-star-meta' }, toolIcon(star.tool, { getColor, settings }), h('span', { text: `${TOOLS[star.tool]} · ${rowText(star)}` })),
        able ? h('button', { type: 'button', class: 'st-pill pj-go', 'data-key': `go ${star.id}`, 'aria-disabled': String(opening.size > 0), 'aria-label': `${star.running ? 'Show' : 'Continue'} ${nameOf(star)}`,
          text: busy ? 'Opening…' : star.running ? 'Show session' : 'Continue', onclick: () => resume(star) }) : star.why && h('p', { class: 'st-hint', text: legible(star.why) })),
      note('continue'),
      older.length > 0 && h('ul', { class: 'pj-older', 'aria-label': 'Older sessions' }, older.map(olderRow)),
      older.length > FEW && h('button', { type: 'button', class: 'st-link quiet pj-more', 'data-key': 'more', hidden: true, onclick: () => { all = true; draw(); } })];
    })) return;
    refit = true;
  }

  function olderRow(s) {
    const able = (s.running || s.resumable) && typeof edge.resumeSession === 'function';
    const inside = [toolIcon(s.tool, { getColor, settings }), h('span', { class: 'pj-old-title' }, nameOf(s), !able && s.why && h('span', { class: 'pj-old-why', text: legible(s.why) })),
      h('span', { class: 'pj-old-when', text: opening.has(s.id) ? 'opening…' : rowText(s) })];
    return h('li', {}, able
      ? h('button', { type: 'button', class: 'pj-old', 'data-key': `go ${s.id}`, 'aria-disabled': String(opening.size > 0), 'aria-label': `${s.running ? 'Show' : 'Continue'} ${nameOf(s)}, ${TOOLS[s.tool]}, ${rowText(s)}`, onclick: () => resume(s) }, inside)
      : h('div', { class: 'pj-old' }, inside));
  }

  /** All older sessions if there is room for them. Otherwise as many as fit, and a button that says how many more there are. */
  function fit() {
    const rows = [...carry.querySelectorAll('.pj-older > li')];
    const more = carry.querySelector('.pj-more');
    for (const r of rows) r.hidden = false;
    if (!more) return;
    more.hidden = true;
    if (all) return;
    const room = (root.closest('.edge-stage, .notch-stage')?.clientHeight ?? innerHeight) - 72;
    let shown = rows.length;
    while (shown > FEW && height() > room) {
      shown -= 1;
      rows[shown].hidden = true;
      more.hidden = false;
    }
    if (shown === rows.length) return;
    if (shown === rows.length - 1) { rows[shown].hidden = false; more.hidden = true; return; }
    setText(more, `${rows.length - shown} older sessions`);
  }

  function drawCosts(p) {
    const days = lastDays(p.days ?? [], known.since);
    const editing = edit === 'budget';
    const form = editing ? costs.querySelector('form') : null;
    const over = p.budget && p.month.spent > p.budget;
    const canEdit = typeof edge.setProject === 'function';
    // A line that is being written in is not taken away: only the rest around it changes.
    part(costs, [p.today, p.month, p.flat, p.budget, p.pct, p.status, days, known.since, known.reading, editing, said.budget, settings?.currency, tint()], () => {
      const figure = (label, v) => h('div', { class: 'pj-figure' }, h('b', { text: money(v.spent) }), h('span', { text: label }));
      const line = sparkline(days);
      const pct = p.budget ? p.pct ?? (100 * (p.month.spent ?? 0)) / p.budget : 0;
      const facts = [p.flat && 'At API prices.', sinceText(known)].filter(Boolean).join(' ');
      return [h('div', { class: 'pj-figures' }, figure('today', p.today), figure('this month', p.month), line && h('div', { class: 'pj-line', role: 'img', 'aria-label': `Cost per day, last ${days.length} days, most ${money(Math.max(...days))}` }, line)),
        editing ? form ?? budgetForm(p) : p.budget ? h('div', { class: 'pj-budget', 'data-status': p.status },
          h('div', { class: 'pj-bar', role: 'progressbar', 'aria-label': 'Monthly budget', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.min(100, Math.round(pct))), 'aria-valuetext': `${money(p.month.spent)} of ${money(p.budget)}` }, h('i', { vars: { transform: `scaleX(${Math.min(1, Math.max(0, pct / 100))})` } })),
          h('div', { class: 'pj-budget-words' }, h('span', { text: over ? `${money(p.month.spent - p.budget)} over the budget of ${money(p.budget)}` : `${money(p.budget - (p.month.spent ?? 0))} left of ${money(p.budget)}` }),
            canEdit && h('button', { type: 'button', class: 'st-link', 'data-key': 'budget', text: 'Change', 'aria-label': 'Change the monthly budget', onclick: () => show('budget') })))
          : canEdit && h('div', { class: 'pj-budget-words' }, h('button', { type: 'button', class: 'st-link', 'data-key': 'budget', text: 'Set a budget', 'aria-label': 'Set a monthly budget', onclick: () => show('budget') }), facts && h('span', { class: 'st-hint', text: facts })),
        note('budget'), facts && (editing || p.budget || !canEdit) && h('p', { class: 'st-hint pj-facts', text: facts })];
    });
  }

  function budgetForm(p) {
    const field = nextId('pj');
    const input = h('input', { type: 'text', id: field, class: 'st-input', inputmode: 'decimal', autocomplete: 'off', placeholder: 'None', 'data-key': 'budget-field', 'aria-describedby': `${field}-note` });
    input.value = formatInput(p.budget, { locale });
    const wrong = h('p', { class: 'st-hint error', id: `${field}-note`, hidden: true });
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); if (!wrong.hidden) { wrong.hidden = true; resized(); } });
    return h('form', { class: 'pj-form', novalidate: true, onsubmit: (e) => {
      e.preventDefault();
      const n = parseNumber(input.value, { locale });
      const bad = Number.isNaN(n) ? `Enter a number, such as ${formatInput(50, { locale })}.` : n !== null && n < 0 ? 'Can’t be negative.' : n > 1e9 ? 'That is too much.' : '';
      if (bad) { setText(wrong, bad); wrong.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); resized(); return; }
      const budget = n || null;
      if (budget === data.budget) { shut(); return; }
      change('budget', { budget }).then((ok) => { if (ok && edit === 'budget') shut(); });
    } }, h('label', { class: 'st-label', for: field, text: 'Budget per month' }),
    h('div', { class: 'st-box-row' }, h('div', { class: 'st-box' }, input, h('span', { class: 'st-suffix', text: currencySymbol(settings?.currency ?? 'EUR', locale) })), h('button', { type: 'submit', class: 'st-small', text: 'Save' }), h('button', { type: 'button', class: 'st-link quiet', text: 'Cancel', onclick: () => shut() })), wrong);
  }

  function drawWays(p) {
    const can = typeof edge.openProject === 'function';
    part(ways, [p.id, said.places], () => [
      typeof onPrompt === 'function' && h('button', { type: 'button', class: 'st-pill dark pj-prompt', 'data-key': 'prompt', text: 'New prompt here', onclick: () => onPrompt(id) }),
      can && h('div', { class: 'pj-places' }, PLACES.map(([how, label, d]) => h('button', { type: 'button', class: 'pj-place', 'data-key': how, 'aria-label': `Open in ${label === 'Folder' ? 'Finder' : label.toLowerCase()}`, onclick: () => openIn(how) }, drawn(d, 18, 1.5), h('span', { text: label })))),
      note('places'),
      typeof onBoard === 'function' && h('button', { type: 'button', class: 'st-link quiet pj-all', 'data-key': 'board', text: 'All projects', onclick: () => onBoard() }),
    ]);
  }

  /* ---------- name, colour, icon */

  const nameId = nextId('pj');
  const nameField = h('input', { type: 'text', id: nameId, class: 'st-input', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: '60', placeholder: 'Name of the folder', 'data-key': 'name' });
  const swatches = h('div', { class: 'pj-swatches', role: 'radiogroup', 'aria-label': 'Colour' });
  const icons = h('div', { class: 'pj-icons', role: 'radiogroup', 'aria-label': 'Icon' });
  const lookNote = h('p', { class: 'st-hint error pj-said', hidden: true });
  look.append(h('div', { class: 'st-box' }, nameField), swatches, icons, lookNote);
  nameField.setAttribute('aria-label', 'Name');
  const putName = () => {
    if (edit !== 'look') return; // hidden by now, perhaps with another project behind it
    const wanted = nameField.value.trim();
    if (!data || wanted === now().name || (!wanted && data.own?.name === false)) { nameField.value = data ? now().name : ''; return; }
    change('look', { name: wanted || null }).then(() => { if (data && document.activeElement !== nameField) nameField.value = now().name; });
  };
  nameField.addEventListener('blur', putName);
  nameField.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); putName(); } });
  radios(swatches, (v) => change('look', { color: v || null }));
  radios(icons, (v) => change('look', { icon: v || null }));

  function drawLook(p) {
    if (document.activeElement !== nameField) nameField.value = p.name;
    const autoColour = 'color' in wish ? wish.color === null : p.own?.color === false;
    const colour = autoColour ? '' : p.color.toLowerCase();
    const check = (el, on) => { el.setAttribute('aria-checked', String(on)); el.tabIndex = on ? 0 : -1; };
    const radio = (value, words, cls, ...inside) => h('button', { type: 'button', role: 'radio', 'data-value': value, class: cls, 'aria-label': words, 'data-key': `${cls} ${value}` }, ...inside);
    part(swatches, [theme()], () => [radio('', 'Automatic colour', 'pj-swatch auto', 'Auto'), ...STOCK.map((c, i) => { const b = radio(c, COLOURS[i], 'pj-swatch'); b.style.setProperty('--swatch', themed(c, theme())); return b; })]);
    part(icons, [p.name, tint()], () => ['', ...PROJECT_ICONS].map((v) => radio(v, v ? v[0].toUpperCase() + v.slice(1) : 'Orb', 'pj-icon', projectMark({ ...p, icon: v }, { size: 28, theme: theme() }))));
    for (const el of swatches.children) check(el, el.dataset.value === colour);
    for (const el of icons.children) check(el, el.dataset.value === (PROJECT_ICONS.includes(p.icon) ? p.icon : ''));
    for (const group of [swatches, icons]) if (![...group.children].some((el) => el.tabIndex === 0)) group.firstChild.tabIndex = 0;
    setText(lookNote, said.look?.ok === false ? legible(said.look.text) : '');
    lookNote.hidden = !lookNote.textContent;
  }

  function show(what) {
    if (edit === what || phase !== 'ready') return;
    if (edit) shut(false);
    edit = what;
    tell(what, true, '');
    look.hidden = what !== 'look';
    title.setAttribute('aria-expanded', String(what === 'look'));
    if (what === 'look') scroller.scrollTop = 0;
    draw();
    const first = what === 'look' ? nameField : costs.querySelector('input');
    first?.focus({ preventScroll: what === 'look' });
    first?.select();
  }

  function shut(back = true) {
    const was = edit;
    edit = null;
    look.hidden = true;
    title.setAttribute('aria-expanded', 'false');
    if (was) tell(was, true, '');
    draw();
    if (back && was) (was === 'look' ? title : costs.querySelector('[data-key=budget]'))?.focus({ preventScroll: true });
  }

  /* ---------- what goes out */

  /** Shown at once; when main says no, it is as before and the reason stands there. */
  async function change(of, what) {
    const mine = asked += 1;
    const target = id;
    wish = { ...wish, ...what };
    said[of] = null;
    draw();
    let res;
    try { res = await edge.setProject(target, what); } catch (e) { res = { ok: false, message: cleanError(e) }; }
    if (target !== id) return false;
    if (mine === asked) wish = {};
    const ok = res?.ok === true;
    if (ok || res?.project) take(res.project ?? { ...data, ...Object.fromEntries(Object.entries(what).filter(([k, v]) => v !== null || k === 'icon' || k === 'budget')) });
    if (!ok) tell(of, false, res?.message || 'It could not be saved.');
    else if ('budget' in what) say(what.budget ? 'Budget saved' : 'Budget removed');
    draw();
    return ok;
  }

  async function resume(s) {
    if (opening.size || !data) return;
    opening.add(s.id);
    clearTimeout(closeTimer);
    const mine = round;
    const project = id;
    tell('continue', true, '');
    redrawContinue();
    say('Opening');
    const slow = setTimeout(() => { if (mine === round) { tell('continue', true, 'Your terminal may be asking you first.'); redrawContinue(); } }, ASKING_MS);
    let res;
    try { res = await edge.resumeSession({ project, session: s.id }); } catch (e) { res = { ok: false, message: cleanError(e) }; }
    clearTimeout(slow);
    opening.delete(s.id);
    if (project !== id) return;
    const ok = res?.ok === true;
    const words = res?.message || (ok ? 'Opened in Terminal' : 'It could not be opened.');
    tell('continue', ok, words);
    redrawContinue();
    if (ok) closeTimer = setTimeout(() => { tell('continue', true, ''); if (isOpen && mine === round && !edit) onClose(); else draw(); }, SEEN_MS + Math.max(0, words.length - 20) * 25);
  }
  /** After a click of one's own nothing has to wait for the pointer. */
  function redrawContinue() {
    if (!isOpen || !data) return;
    const was = hold.held;
    hold.held = () => false;
    draw();
    hold.held = was;
  }

  let placing = false;
  async function openIn(how) {
    if (placing) return;
    placing = true;
    const target = id;
    tell('places', true, '');
    draw();
    let res;
    try { res = await edge.openProject(target, how); } catch (e) { res = { ok: false, message: cleanError(e) }; }
    placing = false;
    if (target !== id) return;
    if (res?.ok !== true) tell('places', false, res?.message || 'It could not be opened.');
    else if (res.message) tell('places', true, res.message);
    else say('Opened');
    draw();
  }

  /* ---------- what comes in */

  const hold = createHold(carry, '.pj-old, .pj-go', () => draw());

  function take(raw) {
    const full = Array.isArray(raw?.resume) ? detailOf(raw) : null;
    const brief = full ?? summaryOf(raw);
    if (brief && brief.id === id) data = full ?? { ...data, ...brief };
  }

  async function read(mine) {
    readAt = Date.now();
    clearTimeout(readTimer);
    readTimer = 0;
    let raw = null;
    let failed = '';
    try {
      const [detail, everything] = await Promise.all([edge.getProject(id), known.enabled ? null : edge.getProjects(), getSettings() || settings ? null : edge.getState?.().then((s) => { settings = s?.settings ?? null; })]);
      raw = detail;
      if (everything) known = listOf(everything);
    } catch (e) { failed = `The project could not be read. ${cleanError(e)}`.trim(); }
    if (mine !== round) return;
    if (failed) { if (phase !== 'ready') { phase = 'failed'; problem = legible(failed); } } else if (!known.enabled) phase = 'off';
    else if (!detailOf(raw)) phase = 'missing';
    else { take({ resume: [], ...raw }); phase = 'ready'; }
    draw();
  }

  function open(next) {
    if (root.contains(document.activeElement)) nameField.blur(); // what was typed belongs to the project it was typed for
    round += 1;
    isOpen = true;
    settings = getSettings() ?? settings;
    clearTimeout(closeTimer);
    if (next !== id) {
      id = next;
      all = false;
      data = null;
      wish = {};
    }
    for (const k of Object.keys(said)) said[k] = null;
    edit = null;
    look.hidden = true;
    title.setAttribute('aria-expanded', 'false');
    hold.reset();
    const brief = known.projects.find((p) => p.id === id);
    if (brief) data = { ...data, ...brief };
    phase = data?.resume ? 'ready' : 'loading';
    lastHeight = 0;
    scroller.scrollTop = 0;
    seen.clear();
    draw();
    clearInterval(clock);
    clock = setInterval(draw, 20_000);
    return read(round);
  }

  function close() {
    if (root.contains(document.activeElement)) document.activeElement.blur(); // a name that is being typed is kept
    isOpen = false;
    round += 1;
    clearInterval(clock);
    clearTimeout(readTimer);
    clearTimeout(closeTimer);
  }

  function update(raw) {
    known = listOf(raw);
    settings = getSettings() ?? settings;
    if (!id || !isOpen) return;
    const brief = known.projects.find((p) => p.id === id);
    if (!known.enabled) { phase = 'off'; draw(); return; }
    if (!brief) { if (phase === 'ready') { phase = 'missing'; draw(); } return; }
    const news = JSON.stringify([data?.lastUsed, data?.sessions, data?.month]) !== JSON.stringify([brief.lastUsed, brief.sessions, brief.month]);
    data = { ...data, ...brief };
    draw();
    if ((news || phase !== 'ready') && !readTimer) readTimer = setTimeout(() => { readTimer = 0; read(round); }, Math.max(0, readAt + AGAIN_MS - Date.now()));
  }

  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || !edit) return;
    e.preventDefault();
    e.stopPropagation();
    if (document.activeElement === nameField) nameField.value = now().name;
    shut();
  });
  scroller.addEventListener('scroll', shade, { passive: true });
  root.replaceChildren(header, scroller, live);
  new ResizeObserver(resized).observe(content);

  const focus = () => { if (!root.contains(document.activeElement)) (title.disabled ? name : title).focus({ preventScroll: true }); };
  return { open, close, update, height, focus };
}
