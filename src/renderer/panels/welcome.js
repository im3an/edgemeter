// The first thing a new user sees: how is each tool paid for? One screen, no wizard, no guesses.
// Nothing is saved before "Start". Only "Show my plan limits" takes effect at once, because it is a change outside EdgeMeter.
import { themed } from '../../shared/themes.js';
import { providerIcon } from '../parts/icons.js';
import {
  CLI_KINDS, EASE, cleanError, clone, currencySymbol, formatInput, formatMoney, formatPercent, formatTokens, h, isFlat, nextId, parseNumber,
  radios, readSettings, reducedMotion, setText, svg,
} from './settings.js';

/* ------------------------------------------------------------------ pure logic */

/** Version 1.0 filled in these budgets by itself. As an answer of the user they count for less than a reported plan limit. */
const INVENTED = { codex: 100, 'claude-code': 100, 'gemini-cli': 50 };
const TOOL_NAMES = ['Claude Code', 'Codex', 'Gemini CLI'];

/** "€2.44", "€412", "€12,480", "€1.2M": no cents where they say nothing. */
export function roughMoney(value, currency, locale) {
  if (!(value >= 100 && value < 999500)) return formatMoney(value, currency, locale);
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency, currencyDisplay: 'narrowSymbol', minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(value);
}

/**
 * What to preselect: { choice: 'flat' | 'pay' | null, budget, price }. Present settings come first, then what the tool reports.
 * Without evidence nothing is chosen, and a tool that is switched off is never switched on by a guess.
 */
export function firstAnswer(tool, provider, { welcomed = false, limits = 'off' } = {}) {
  const suggested = tool.suggested > 0 ? tool.suggested : null;
  const reports = tool.hasLimits === true || (tool.kind === 'claude-code' && limits !== 'off');
  if (!provider) return { choice: reports ? 'flat' : null, budget: suggested, price: null };
  const stored = provider.budget > 0 ? provider.budget : null;
  const invented = !welcomed && reports && stored === INVENTED[provider.kind];
  const budget = (invented ? null : stored) ?? suggested;
  const price = provider.plan?.price > 0 ? provider.plan.price : null;
  const choose = () => {
    if (!provider.enabled) return null;
    if (isFlat(provider)) return 'flat';
    if (stored && !invented) return 'pay';
    return !welcomed && reports ? 'flat' : null;
  };
  return { choice: choose(), budget, price };
}

/** The line under a tool's name. */
export function usageLine(tool, choice, currency, locale) {
  if (tool.spent30 === undefined && tool.tokens30 === undefined) return '';
  if (!(tool.spent30 > 0) && !(tool.tokens30 > 0)) return 'Not used in the last 30 days.';
  if (tool.spent30 === null || tool.spent30 === undefined) return `${formatTokens(tool.tokens30, locale)} tokens in 30 days. Their price is not known.`;
  const text = `${roughMoney(tool.spent30, currency, locale)} in 30 days at API prices`;
  return choice === 'flat' ? `${text}, not what you pay` : text;
}

/** The same beside "What do you pay per month?", where it must not read as money spent. */
export function worthLine(tool, currency, locale) {
  if (!(tool.spent30 > 0)) return usageLine(tool, 'flat', currency, locale);
  return `Would be ${roughMoney(tool.spent30, currency, locale)} at API prices`;
}

export const windowsText = (windows, locale) => (windows ?? [])
  .filter((w) => Number.isFinite(w?.pct)).slice(0, 2).map((w) => `${w.label} ${formatPercent(w.pct, locale)}`).join(' · ');

/**
 * The settings after "Start". answers: Map(tool id -> { choice, budget, price }) for the tools that were found; `missing`: ids of the others.
 * An unanswered tool keeps its switch and has no budget. Tools that were not found go off, unless their numbers are typed in by hand,
 * or nothing at all was found: then they stay on, so that the first use of one shows up by itself.
 */
export function applyAnswers(settings, answers, missing = []) {
  const out = clone(settings);
  for (const p of out.providers) {
    const a = answers.get(p.id);
    if (a) {
      if (a.choice) p.enabled = true;
      if (!p.enabled) continue;
      p.budget = a.choice === 'pay' && a.budget > 0 ? a.budget : null;
      p.ringSource = a.choice === 'flat' ? 'plan' : 'budget';
      p.plan = a.choice === 'flat' && a.price > 0 ? { name: p.plan?.name ?? '', price: a.price } : null;
    } else if (answers.size && missing.includes(p.id) && out.mode !== 'manual') p.enabled = false;
  }
  out.welcomed = true;
  return out;
}

const listText = (items, type = 'conjunction') => new Intl.ListFormat('en', { type }).format(items);

/* ---------------------------------------------------------------------- panel */

/**
 * mountWelcome(root, { edge, getSettings, onDone(settings), onClose?, onSettings?, getSnapshot?, locale? })
 *   -> { open(), close(), height(), focus(), requestClose(), isDirty(), update(snapshot), destroy() }
 * root must be an element of its own, not the one of the settings panel. Fires `settings:resize` like that panel.
 * "Not now" and Esc call onClose(), or onDone(null) where onClose is missing. onSettings() opens the settings, for API keys and feeds.
 */
export function mountWelcome(root, {
  edge, getSettings = () => null, onDone = () => {}, onClose = () => onDone(null), onSettings = null, getSnapshot = () => null,
  locale = navigator.language || 'en-US',
}) {
  let isOpen = false;
  let round = 0;              // answers to an earlier open() are ignored
  let data = null;            // what getWelcome() said
  let limits = 'off';
  let welcomed = false;
  let snap = null;
  let rows = [];
  let saving = false;
  let failed = false;
  let touched = false;
  let lastHeight = 0;
  let unsubscribe = null;
  let slowTimer = 0;
  let announceTimer = 0;

  const title = h('h2', { class: 'wl-title', tabindex: '-1' });
  const lede = h('p', { class: 'wl-lede' });
  const body = h('div', { class: 'wl-body' });
  const content = h('div', { class: 'wl-content' }, title, lede, body);
  const scroller = h('div', { class: 'st-scroll' }, content);
  const message = h('div', { class: 'st-message', role: 'alert', hidden: true });
  const later = h('button', { type: 'button', class: 'wl-later', onclick: () => requestClose() });
  const startLabel = h('span');
  const startButton = h('button', { type: 'button', class: 'st-pill', onclick: () => start() }, startLabel);
  const footer = h('footer', { class: 'st-footer' }, message, h('div', { class: 'wl-buttons' }, later, startButton));
  const live = h('div', { class: 'st-sr', role: 'status', 'aria-live': 'polite' });

  function announce(text) {
    clearTimeout(announceTimer);
    live.textContent = '';
    announceTimer = setTimeout(() => { live.textContent = text; }, 40);
  }

  /* ---------- height */

  const height = () => (root.offsetWidth ? Math.ceil(content.offsetHeight + footer.offsetHeight) : lastHeight);

  function notifySize() {
    if (!isOpen || !root.offsetWidth) return;
    updateFade();
    const now = height();
    if (now === lastHeight) return;
    lastHeight = now;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: now } }));
  }

  function updateFade() {
    scroller.classList.toggle('more-below', scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop > 2);
    scroller.classList.toggle('more-above', scroller.scrollTop > 2);
  }

  /** Runs `change`, then lets everything below what changed glide from where it was. */
  function glide(change) {
    const parts = reducedMotion() ? [] : [...body.querySelectorAll('.wl-tool, .wl-foot')];
    const before = parts.map((el) => el.offsetTop);
    change();
    parts.forEach((el, i) => {
      const by = before[i] - el.offsetTop;
      if (by && el.isConnected) el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }], { duration: 320, easing: EASE });
    });
    notifySize();
  }
  const appear = (el) => {
    if (!reducedMotion()) el.animate([{ opacity: 0, filter: 'blur(3px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 260, easing: 'ease-out' });
  };

  /* ---------- reading */

  const settings = () => readSettings(getSettings() ?? {}, { locale });
  const windowsOf = (id) => (snap?.mode === 'live' ? snap.items?.find((i) => i.id === id)?.windows ?? [] : []);

  /** Without getWelcome(), or if it fails: the same tools with what the last snapshot tells, and no figures. */
  async function readAnyway() {
    if (!snap) snap = await Promise.resolve(edge.getState?.()).then((s) => s?.snapshot ?? null, () => null);
    const s = settings();
    return {
      currency: s.currency,
      tools: s.providers.filter((p) => CLI_KINDS.includes(p.kind)).map((p) => {
        const item = snap?.items?.find((i) => i.id === p.id);
        return { id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color, found: item ? item.status !== 'setup' : p.enabled, suggested: null, hasLimits: windowsOf(p.id).length > 0 };
      }),
    };
  }

  async function read() {
    let problem = '';
    if (typeof edge.getWelcome === 'function') {
      try {
        const got = await edge.getWelcome();
        if (Array.isArray(got?.tools)) return { ...got, problem };
        problem = 'Your usage could not be read.';
      } catch (e) {
        const why = cleanError(e).replace(/[.\s]+$/, '');
        problem = `Your usage could not be read${why ? `: ${why}` : ''}.`;
      }
    }
    return { ...await readAnyway(), problem };
  }

  /* ---------- one tool */

  function toolRow(tool, provider) {
    const nameId = nextId('wl');
    const answer = firstAnswer(tool, provider, { welcomed, limits });
    const name = provider?.name || tool.name;
    const usage = h('div', { class: 'wl-usage', id: nextId('wl') });
    const detail = h('div', { class: 'wl-detail' });
    const seg = h('div', { class: 'st-seg small', role: 'radiogroup', 'aria-labelledby': nameId, 'aria-describedby': usage.id, vars: { '--n': 2 } },
      h('span', { class: 'st-thumb', 'aria-hidden': 'true' }),
      [['flat', 'Flat plan'], ['pay', 'Pay per use']].map(([value, text]) => h('button', { type: 'button', role: 'radio', 'data-value': value, text })));
    const el = h('section', { class: 'wl-tool', 'data-id': tool.id, 'aria-labelledby': nameId },
      h('div', { class: 'wl-row' },
        h('div', { class: 'wl-name' }, h('span', { class: 'st-icon', vars: { '--color': themed(provider?.color ?? tool.color, settings().theme) } }, providerIcon(provider?.icon ?? tool.icon)), h('span', { id: nameId, text: name, title: name })),
        seg),
      usage, detail);
    const row = { el, id: provider?.id ?? tool.id, answer, off: provider?.enabled === false };
    const pay = amountField({
      label: 'Budget per 30 days', forWhom: name, get: () => answer.budget, set: (v) => { answer.budget = v; }, placeholder: 'None',
      sub: () => (answer.budget ? `${formatMoney(answer.budget / 30, data.currency, locale)} a day` : 'The ring shows the amount.'),
    });
    const shown = tool.kind === 'claude-code' ? claudeLimits(row) : limitState(row, tool, name);
    const price = provider && 'plan' in provider ? amountField({
      label: 'What do you pay per month?', forWhom: name, get: () => answer.price, set: (v) => { answer.price = v; }, placeholder: 'Optional',
      sub: () => worthLine(tool, data.currency, locale),
    }) : null;
    const flat = {
      el: h('div', { class: 'wl-flat' }, price?.el, shown.el),
      paint() { price?.paint(); shown.paint(); },
      problem: () => price?.problem() ?? null,
      show: () => price.show(),
    };
    const part = () => ({ pay, flat })[answer.choice] ?? null;

    radios(seg, (v) => {
      if (v === answer.choice) return;
      touched = true;
      setMessage('');
      glide(() => { answer.choice = v; paint(); });
      appear(detail);
    });
    row.paintChoice = () => {
      seg.style.setProperty('--i', answer.choice === 'pay' ? 1 : 0);
      if (answer.choice) seg.offsetWidth; // the first choice lights up in its place instead of sliding in from the other one
      seg.classList.toggle('open', !answer.choice);
      [...seg.querySelectorAll('button')].forEach((b, i) => {
        const on = b.dataset.value === answer.choice;
        b.setAttribute('aria-checked', String(on));
        b.tabIndex = on || (!answer.choice && i === 0) ? 0 : -1;
      });
      const line = usageLine(tool, answer.choice, data.currency, locale);
      const text = row.off && !answer.choice ? `${line}${line && !line.endsWith('.') ? '. ' : line ? ' ' : ''}Off until you choose.` : line;
      setText(usage, text);
      usage.hidden = !text || (answer.choice === 'flat' && !!price);
      const now = part();
      detail.hidden = !now;
      if (now && detail.firstChild !== now.el) detail.replaceChildren(now.el);
      now?.paint();
    };
    row.problem = () => part()?.problem() ?? null;
    row.showProblem = () => part().show();
    return row;
  }

  /** An optional amount of money: label and a changing line on the left, the box on the right. */
  function amountField({ label, forWhom, get, set, placeholder, sub }) {
    const id = nextId('wl');
    const noteId = nextId('wl');
    const input = h('input', {
      type: 'text', id, class: 'st-input', inputmode: 'decimal', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false', placeholder, 'aria-describedby': noteId,
      'aria-label': `${label} (${forWhom})`,
    });
    input.value = formatInput(get(), { locale });
    const line = h('div', { class: 'wl-sub', id: noteId });
    const error = h('div', { class: 'st-hint error', role: 'alert', hidden: true });
    const value = () => parseNumber(input.value, { locale });
    const problem = () => {
      const n = value();
      if (n === null) return null;
      if (Number.isNaN(n)) return `Enter a number, such as ${formatInput(20, { locale })} or ${formatInput(12.5, { locale })}.`;
      return n < 0 ? 'Can’t be negative.' : n > 1e9 ? 'That is too much.' : null;
    };
    let shown = false;
    function paint() {
      const bad = problem();
      if (!bad) shown = false;
      setText(line, bad ? '' : sub());
      if (shown) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
      setText(error, shown ? bad : '');
      error.hidden = !shown;
      notifySize();
    }
    input.addEventListener('input', () => {
      touched = true;
      setMessage('');
      if (!problem()) set(value() || null);
      paint();
    });
    input.addEventListener('blur', (e) => {
      // A message that pops up while a button is being pressed would push the button away from the pointer.
      if (problem()) shown ||= !footer.contains(e.relatedTarget); else input.value = formatInput(get(), { locale });
      paint();
    });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); start(); } });
    const el = h('div', { class: 'wl-amount' },
      h('div', {}, h('label', { for: id, text: label }), line),
      h('div', { class: 'st-box' }, input, h('span', { class: 'st-suffix', text: currencySymbol(data.currency, locale) })), error);
    return { el, paint, problem, show() { shown = true; paint(); input.focus(); } };
  }

  const stateLine = () => {
    const tick = svg('check');
    const text = h('span');
    return { el: h('div', { class: 'wl-state', role: 'status' }, tick, text), set(words, done) { setText(text, words); tick.toggleAttribute('hidden', !done); } };
  };

  /** Codex and Gemini CLI: nothing to connect, only to say what the ring will show. */
  function limitState(row, tool, name) {
    const line = stateLine();
    return {
      el: line.el,
      paint() {
        const now = windowsText(windowsOf(row.id), locale);
        if (now || tool.hasLimits) line.set(now ? `Your limits now: ${now}` : 'Your plan limit is reported.', true);
        else if (tool.kind === 'codex') line.set(`The ring shows your limit once ${name} reports it.`, false);
        else line.set('No limit is reported: the ring shows the amount.', false);
      },
    };
  }

  /** Claude Code hands its limits only to a status line command, so this takes a click and says what it changes. */
  function claudeLimits(row) {
    const line = stateLine();
    const noteId = nextId('wl');
    const button = h('button', { type: 'button', class: 'st-small', 'aria-describedby': noteId, onclick: connect });
    const note = h('div', { class: 'st-hint', id: noteId });
    const el = h('div', { class: 'wl-limits' }, line.el, button, note);
    const tool = data.tools.find((t) => t.kind === 'claude-code');
    let busy = false;
    let error = '';
    async function connect() {
      if (busy) return;
      busy = true;
      error = '';
      glide(paint);
      const mine = round;
      try {
        const res = await edge.connectClaudeLimits();
        if (!res?.ok) error = res?.message || 'That did not work.';
        limits = res?.state ?? (res?.ok ? 'on' : limits);
      } catch (e) { error = cleanError(e) || 'That did not work.'; }
      busy = false;
      if (mine !== round) return;
      const focused = document.activeElement === button;
      glide(paint);
      if (focused && button.hidden) startButton.focus({ preventScroll: true });
      announce(error || line.el.textContent);
    }
    function paint() {
      const now = windowsText(windowsOf(row.id), locale);
      const able = typeof edge.connectClaudeLimits === 'function';
      const arriving = now || tool?.hasLimits;
      const on = limits === 'on' || (limits === 'off' && arriving);
      if (on) line.set(now ? `Connected: ${now}` : tool?.hasLimits ? 'Connected' : 'Connected. Your limits show after your next message in Claude Code.', true);
      else if (!able) line.set('The ring shows your limit once Claude Code reports it.', false);
      else if (limits === 'broken') line.set('Your plan limits stopped arriving.', false);
      line.el.hidden = !on && able && limits !== 'broken';
      button.hidden = on || !able;
      note.hidden = on || !able;
      button.style.marginTop = line.el.hidden ? '' : '8px';
      button.setAttribute('aria-disabled', String(busy));
      setText(button, busy ? 'Connecting…' : error ? 'Try again' : limits === 'broken' ? 'Connect again' : 'Show my plan limits');
      setText(note, error || 'Changes Claude Code’s status line. You can undo it.');
      note.classList.toggle('error', !!error);
    }
    return { el, paint };
  }

  /* ---------- the screen */

  const foot = h('div', { class: 'wl-foot' });

  function paint() {
    for (const r of rows) r.paintChoice();
    paintFoot();
    paintFooter();
  }

  function paintFoot() {
    const missing = data.tools.filter((t) => !t.found).map((t) => t.name);
    const mode = settings().mode;
    const lines = [
      data.problem,
      rows.some((r) => !r.answer.choice && !r.off) && 'Not sure? Skip it: the ring then shows the amount.',
      missing.length && `Not found on this Mac${mode === 'manual' ? '' : ' and switched off'}: ${listText(missing)}.`,
      mode === 'demo' && 'Demo is on, so the rings show sample numbers. You can change that in the settings.',
    ].filter(Boolean);
    if (foot.dataset.text !== lines.join('\n')) {
      foot.dataset.text = lines.join('\n');
      foot.replaceChildren(...lines.map((text) => h('p', { text })));
    }
    foot.hidden = !lines.length;
  }

  function setMessage(text) {
    failed = !!text;
    setText(message, text);
    message.hidden = !text;
    paintFooter();
  }

  function paintFooter() {
    setText(later, welcomed ? 'Cancel' : 'Not now');
    setText(startLabel, saving ? 'Saving…' : failed ? 'Try again' : welcomed ? 'Save' : 'Start');
    startButton.setAttribute('aria-disabled', String(saving || !data));
    notifySize();
  }

  function showLoading() {
    data = null;
    rows = [];
    setText(title, welcomed ? 'Payment and plan' : 'Welcome to EdgeMeter');
    setText(lede, 'Looking for AI tools on this Mac and what you used in the last 30 days…');
    const bone = () => h('div', { class: 'wl-tool' }, h('div', { class: 'wl-row' }, h('i'), h('i')), h('i', { class: 'wl-line' }));
    body.replaceChildren(h('div', { class: 'wl-tools wl-skeleton', 'aria-hidden': 'true' }, bone(), bone()));
    root.setAttribute('aria-busy', 'true');
    clearTimeout(slowTimer);
    slowTimer = setTimeout(() => {
      setText(lede, 'Still reading. The first time this can take a moment, because there are many files to go through.');
      notifySize();
    }, 5000);
  }

  function showTools() {
    clearTimeout(slowTimer);
    root.removeAttribute('aria-busy');
    const { providers } = settings();
    const found = data.tools.filter((t) => t.found);
    rows = found.map((t) => toolRow(t, providers.find((p) => p.id === t.id) ?? providers.find((p) => p.kind === t.kind)));
    if (rows.length) {
      setText(lede, 'How do you pay for each tool? Its ring then shows your plan limit or your budget.');
      body.replaceChildren(h('div', { class: 'wl-tools' }, rows.map((r) => r.el)), foot);
      paint();
      announce(`Found: ${listText(rows.map((r) => r.el.querySelector('.wl-name').textContent))}`);
    } else {
      setText(lede, 'It shows on the edge of your screen how much of your AI budget is used.');
      const names = data.tools.length ? data.tools.map((t) => t.name) : TOOL_NAMES;
      const text = [
        data.problem || `No usage of ${listText(names, 'disjunction')} was found on this Mac.`,
        'Use one of them once and its ring fills by itself.',
        `API accounts and your own feeds can be added in the settings${typeof onSettings === 'function' ? '.' : ', with the gear under the rings.'}`,
      ];
      body.replaceChildren(h('div', { class: 'wl-none' }, text.map((t) => h('p', { text: t })),
        typeof onSettings === 'function' && h('button', { type: 'button', class: 'st-small', text: 'Open settings', onclick: () => { close(); onSettings(); } })));
      paintFooter();
      announce(text[0]);
    }
    if (isOpen) appear(body);
  }

  /* ---------- start, not now */

  async function start() {
    if (saving || !data) return;
    const bad = rows.find((r) => r.problem());
    if (bad) { bad.showProblem(); return; }
    saving = true;
    setMessage('');
    const mine = round;
    const next = applyAnswers(settings(), new Map(rows.map((r) => [r.id, r.answer])), data.tools.filter((t) => !t.found).map((t) => t.id));
    let saved = null;
    let error = '';
    try { saved = await edge.saveSettings(next); } catch (e) { error = cleanError(e) || 'Something went wrong.'; }
    saving = false;
    if (error) {
      if (mine === round) setMessage(`Not saved. ${error.replace(/[^.!?…]$/, '$&.')}`);
      return;
    }
    touched = false;
    if (mine !== round) return;       // closed meanwhile: saved all the same
    close();
    onDone(saved?.settings ?? next);
  }

  function requestClose() { close(); onClose(); }

  /* ---------- lifecycle */

  /** Resolves when the tools are on the screen. */
  async function open() {
    const mine = (round += 1);
    isOpen = false;                   // no resize events while the panel is being put together
    welcomed = getSettings()?.welcomed === true;
    snap = getSnapshot() ?? snap;
    touched = false;
    saving = false;
    setMessage('');
    showLoading();
    paintFooter();
    scroller.scrollTop = 0;
    unsubscribe ??= edge.onSnapshot?.(update) ?? (() => {});
    isOpen = true;
    lastHeight = height();
    updateFade();
    const [got] = await Promise.all([read(), snap ? null : Promise.resolve(edge.getState?.()).then((s) => { snap ??= s?.snapshot ?? null; }, () => {})]);
    if (mine !== round) return;
    data = got;
    limits = ['on', 'broken'].includes(got.claudeLimits) ? got.claudeLimits : 'off';
    showTools();
    notifySize();
  }

  function close() {
    round += 1;
    isOpen = false;
    clearTimeout(slowTimer);
    unsubscribe?.();
    unsubscribe = null;
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }

  function update(snapshot) {
    if (!snapshot) return;
    snap = snapshot;
    if (isOpen && rows.length) glide(paint);
  }

  root.classList.add('welcome');
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    requestClose();
  });
  scroller.addEventListener('scroll', updateFade, { passive: true });
  root.replaceChildren(scroller, footer, live);
  const observer = new ResizeObserver(notifySize);
  for (const el of [root, content, footer]) observer.observe(el);

  function destroy() {
    close();
    observer.disconnect();
    clearTimeout(announceTimer);
    root.replaceChildren();
  }

  return { open, close, destroy, height, focus: () => title.focus({ preventScroll: true }), requestClose, isDirty: () => isOpen && touched, update };
}
