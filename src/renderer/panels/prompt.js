// The quick prompt: type, pick a project, and Claude Code or Codex starts in the terminal.
// One field that has the focus at once, and two quiet chips below it. What was typed is only ever cleared after it was started.
import { PROVIDER_PRESETS } from '../../shared/defaults.js';
import { themed } from '../../shared/themes.js';
import { providerIcon } from '../parts/icons.js';
import { cleanError, h, legible, nextId, setText, svg } from './settings.js';

export const TOOLS = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const REPLY_MS = 65_000;       // main waits up to a minute: some terminals ask the user first
const ASKING_MS = 4000;        // after that it says so

// Beyond one panel: the one at the edge and the one at the notch are different, and both can be closed and opened again.
let running = null;            // what is being started, until main has answered: { what, reply, since }. Never two at a time.
let kept = '';                 // what was typed and not started yet
const SEEN_MS = 1000;          // "Opened in Terminal" stays this long, longer texts a little longer

/* ------------------------------------------------------------------ pure logic */

const fold = (text) => String(text ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Projects that have every word of the query in their name or hint; those whose name starts with it come first, then the usual order. */
export function matching(projects, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [...projects];
  const rank = (p) => {
    const name = fold(p.name);
    if (!words.every((w) => name.includes(w) || fold(p.hint).includes(w))) return null;
    if (name.startsWith(words[0])) return 0;
    if (name.split(/[^\p{L}\p{N}]+/u).some((part) => part.startsWith(words[0]))) return 1;
    return name.includes(words[0]) ? 2 : 3;
  };
  return projects.map((p) => [rank(p), p]).filter(([r]) => r !== null).sort((a, b) => a[0] - b[0]).map(([, p]) => p);
}

/** What getPromptTargets() said, without what cannot be used: { projects, tools }, the last used project first. */
export function targetsOf(raw) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const seen = new Set();
  const projects = list(raw?.projects).filter((p) => typeof p?.id === 'string' && p.id && typeof p.name === 'string' && p.name && !seen.has(p.id) && seen.add(p.id))
    .map((p) => ({ id: p.id, name: p.name, hint: typeof p.hint === 'string' ? p.hint : '', lastUsed: Number(p.lastUsed) || 0 }))
    .sort((a, b) => b.lastUsed - a.lastUsed);
  return { projects, tools: Object.keys(TOOLS).filter((t) => list(raw?.tools).includes(t)) };
}

/* ---------------------------------------------------------------------- panel */

/**
 * mountPrompt(root, { edge, onClose, onProject?(id), getSettings?, getColor? }) -> { open(state?), close(), height(), focus() }
 * open(): the field has the focus at once; the projects are read meanwhile. close(): the text stays for the next time.
 * open({ project: id }): with that project chosen, whatever was chosen before. onProject(id): shows the card of a project; without it there is no such link.
 * onClose(): Esc, or it was started and the confirmation was seen. getSettings(): for `promptTool` and the colours; else edge.getState() is asked.
 * getColor(tool): the colour of a tool as the user has it. Fires `settings:resize` on root with detail.height when height() changes.
 */
export function mountPrompt(root, { edge, onClose = () => {}, onProject = null, getSettings = null, getColor = null }) {
  let isOpen = false;
  let round = 0;               // one per open(); what belongs to an earlier one is ignored
  let settings = null;
  let targets = null;          // null: not read yet
  let project = null;          // ids; remembered until the app quits
  let tool = null;
  let phase = 'write';         // write | starting | started
  let error = '';
  let list = null;             // the open list: { of: 'project' | 'tool', items, at }
  let composing = false;
  let lastHeight = 0;
  let closeTimer = 0;
  let speak = 0;
  let hint = '';               // why starting takes long
  let wanted = null;           // the project it was opened for, until the projects have been read
  let lost = false;            // that one is not among them

  const statusId = nextId('pr');
  const field = h('textarea', { class: 'pr-text', rows: '1', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'sentences', spellcheck: 'false', 'aria-label': 'What should be done', 'aria-describedby': statusId });
  const mirror = h('div', { class: 'pr-mirror', 'aria-hidden': 'true' });
  const chip = (of, label) => {
    const icon = h('span', { class: 'pr-chip-icon' });
    const name = h('bdi', { class: 'pr-chip-name' });
    const el = h('button', {
      type: 'button', class: `pr-chip pr-chip-${of}`, 'aria-haspopup': 'listbox', 'aria-expanded': 'false',
      onclick: () => (list?.of === of ? shut(true) : show(of)),
    }, h('span', { class: 'pr-chip-in' }, icon, name, svg('chevron')));
    return { el, set(text, glyph, color, why) {
      setText(name, text);
      if (icon.dataset.of !== `${glyph}`) { icon.dataset.of = `${glyph}`; icon.replaceChildren(glyph === 'folder' ? svg('folder') : providerIcon(glyph)); }
      icon.style.color = color ?? '';
      el.setAttribute('aria-label', `${label}: ${text}`);
      el.disabled = Boolean(why);
    } };
  };
  const projectChip = chip('project', 'Project');
  const toolChip = chip('tool', 'Tool');
  const start = h('button', { type: 'submit', class: 'pr-start', 'aria-label': 'Start', title: 'Start (Enter)' }, h('span', {}, svg('enter')));
  const status = h('div', { class: 'pr-status', id: statusId });
  const done = h('div', { class: 'pr-done', hidden: true }, svg('check'), h('span'));
  const filter = h('input', { type: 'text', class: 'pr-filter', role: 'combobox', placeholder: 'Type to filter', autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Project', 'aria-expanded': 'true', 'aria-autocomplete': 'list' });
  const options = h('div', { class: 'pr-options', id: nextId('pr'), role: 'listbox', tabindex: '-1' });
  const showProject = h('button', { type: 'button', class: 'pr-show', hidden: true, text: 'Show project', onclick: () => onProject(project) });
  const picker = h('div', { class: 'pr-picker', hidden: true }, filter, options, showProject);
  filter.setAttribute('aria-controls', options.id);
  for (const c of [projectChip, toolChip]) c.el.setAttribute('aria-controls', options.id);
  const live = h('div', { class: 'pr-sr', role: 'status' });
  const form = h('form', { class: 'pr-form', novalidate: true, onsubmit: (e) => { e.preventDefault(); go(); } },
    h('div', { class: 'pr-grow' }, mirror, field), h('div', { class: 'pr-row' }, projectChip.el, toolChip.el, start), status, done);
  const inner = h('div', { class: 'pr-in' }, form, picker);
  root.classList.add('prompt');
  root.replaceChildren(inner, live);

  /* ---------- small things */

  const say = (text) => { clearTimeout(speak); live.textContent = ''; speak = setTimeout(() => { live.textContent = text; }, 60); };
  const height = () => inner.offsetHeight;
  function resized() {
    if (!isOpen) return;
    const now = height();
    if (now === lastHeight) return;
    lastHeight = now;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: now } }));
  }
  const colourOf = (kind) => getColor?.(kind) ?? themed(settings?.providers?.find((p) => p.kind === kind)?.color ?? PROVIDER_PRESETS[kind].color, settings?.theme);
  const chosen = () => targets?.projects.find((p) => p.id === project) ?? null;
  const twins = (p) => targets.projects.some((x) => x !== p && x.name === p.name);

  /** What stands in the way of starting, in words; '' if nothing does. */
  function obstacle() {
    if (!targets) return '';
    if (!targets.tools.length) return 'Claude Code, Codex or Gemini CLI has to be installed on this Mac first.';
    if (!targets.projects.length) return `No project found. Use ${TOOLS[tool]} in a folder once, then it is listed here.`;
    if (lost && !project) return 'This project’s folder was not found. Choose another one.';
    return '';
  }

  function render() {
    const p = chosen();
    root.dataset.phase = phase;
    setText(mirror, `${field.value}\u200b`);
    field.placeholder = tool ? `Ask ${TOOLS[tool]} to…` : 'What should be done?';
    field.readOnly = phase !== 'write';
    projectChip.set(!targets ? 'Looking…' : !p ? 'No project' : `${legible(p.name)}${twins(p) && p.hint ? ` · ${legible(p.hint)}` : ''}`, 'folder', null, !targets?.projects.length || phase !== 'write');
    toolChip.set(tool ? TOOLS[tool] : 'No tool', tool ? PROVIDER_PRESETS[tool].icon : 'generic', tool && colourOf(tool), !targets?.tools.length || phase !== 'write');
    toolChip.el.hidden = !targets;
    const text = error || hint || obstacle();
    setText(status, text);
    status.classList.toggle('error', Boolean(error));
    status.hidden = !text;
    start.setAttribute('aria-disabled', String(phase !== 'write' || Boolean(running) || !field.value.trim() || !p || !tool));
    start.setAttribute('aria-label', phase === 'starting' ? 'Starting…' : 'Start');
    resized();
  }

  /* ---------- the lists */

  function show(of) {
    if (phase !== 'write' || !targets) return;
    list = { of, items: [], at: 0 };
    filter.value = '';
    // With few of them there is nothing to search through; the field is still there for whoever just types.
    filter.hidden = of === 'tool';
    showProject.hidden = of === 'tool' || typeof onProject !== 'function' || !settings?.projects || !chosen();
    if (!showProject.hidden) setText(showProject, `Show project ${legible(chosen().name)}`);
    options.tabIndex = of === 'tool' ? 0 : -1;
    options.setAttribute('aria-label', of === 'tool' ? 'Tools' : 'Projects');
    picker.hidden = false;
    for (const [name, c] of [['project', projectChip], ['tool', toolChip]]) c.el.setAttribute('aria-expanded', String(name === of));
    fill();
    list.at = Math.max(0, list.items.findIndex((i) => i.id === (of === 'tool' ? tool : project)));
    mark();
    options.scrollTop = 0;
    options.children[list.at]?.scrollIntoView({ block: 'nearest' });
    (of === 'tool' ? options : filter).focus({ preventScroll: true });
    resized();
  }

  function shut(back) {
    if (!list) return;
    const { of } = list;
    list = null;
    picker.hidden = true;
    for (const c of [projectChip, toolChip]) c.el.setAttribute('aria-expanded', 'false');
    if (back === true) field.focus({ preventScroll: true });
    else if (back === 'chip') (of === 'tool' ? toolChip : projectChip).el.focus({ preventScroll: true });
    resized();
  }

  function fill() {
    const now = list.of === 'tool' ? tool : project;
    list.items = list.of === 'tool'
      ? Object.keys(TOOLS).map((id) => ({ id, name: TOOLS[id], hint: targets.tools.includes(id) ? '' : 'Not on this Mac', off: !targets.tools.includes(id) }))
      : matching(targets.projects, filter.value);
    const made = list.items.map((item, i) => h('div', {
      class: 'pr-option', role: 'option', id: `${options.id}-${i}`, 'aria-selected': String(item.id === now), 'aria-disabled': item.off ? 'true' : null,
      onpointermove: () => { if (list && list.at !== i && !item.off) { list.at = i; mark(false); } },
      onclick: () => pick(i),
    }, list.of === 'tool' && h('span', { class: 'pr-option-icon', vars: { '--color': colourOf(item.id) } }, providerIcon(PROVIDER_PRESETS[item.id].icon)),
    h('bdi', { class: 'pr-option-name', text: legible(item.name) }), h('bdi', { class: 'pr-option-hint', text: legible(item.hint) }), item.id === now && svg('check')));
    options.replaceChildren(...(made.length ? made : [h('div', { class: 'pr-none', text: `No project matches “${legible(filter.value.trim())}”` })]));
    list.at = Math.min(list.at, Math.max(0, list.items.length - 1));
  }

  function mark(scroll = true) {
    [...options.children].forEach((el, i) => el.classList.toggle('at', i === list.at && list.items.length > 0));
    const el = list.items.length ? options.children[list.at] : null;
    for (const c of [filter, options]) if (el) c.setAttribute('aria-activedescendant', el.id); else c.removeAttribute('aria-activedescendant');
    if (scroll) el?.scrollIntoView({ block: 'nearest' });
  }

  function pick(i) {
    const item = list?.items[i];
    if (!item || item.off) return;
    if (list.of === 'tool') tool = item.id; else project = item.id;
    error = '';
    say(`${list.of === 'tool' ? 'Tool' : 'Project'}: ${legible(item.name)}`);
    shut(true);
    render();
  }

  filter.addEventListener('input', () => { list.at = 0; fill(); mark(); resized(); if (!composing) say(list.items.length === 1 ? '1 project' : `${list.items.length} projects`); });
  picker.addEventListener('keydown', (e) => {
    if (e.target === showProject) return;
    if (!list || composing || e.isComposing || e.keyCode === 229) return;
    const n = list.items.length;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step && n) {
      do list.at = (list.at + step + n) % n; while (list.items[list.at].off);
      mark();
    } else if (e.key === 'Enter' || (e.key === ' ' && list.of === 'tool')) { if (!e.repeat) pick(list.at); } else if (e.key === 'Tab' && !e.shiftKey && !showProject.hidden) showProject.focus(); else if (e.key === 'Tab') shut('chip');
    else if (list.of === 'tool' && /^\p{L}$/u.test(e.key) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const i = list.items.findIndex((x) => !x.off && x.name.toLowerCase().startsWith(e.key.toLowerCase()));
      if (i >= 0) { list.at = i; mark(); }
    } else return;
    e.preventDefault();
  });
  options.addEventListener('pointerdown', (e) => e.preventDefault()); // the filter keeps the focus
  picker.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (list && to && !picker.contains(to) && !to.closest?.('.pr-chip')) shut();
  });

  /* ---------- the field */

  for (const el of [field, filter]) {
    el.addEventListener('compositionstart', () => { composing = true; });
    // The Enter that ends a composition arrives as a key press after it in some browsers.
    el.addEventListener('compositionend', () => { setTimeout(() => { composing = false; }, 0); });
  }
  field.addEventListener('input', () => { kept = field.value; error = ''; render(); });
  field.addEventListener('focus', () => { if (list) shut(); });
  field.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || composing || e.keyCode === 229) return;
    e.preventDefault();
    if (!e.repeat) go();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing || composing || e.keyCode === 229) return;
    e.preventDefault();
    e.stopPropagation();
    if (list) shut(true); else onClose();
  });
  // Anywhere in the free space of the panel is the field.
  inner.addEventListener('pointerdown', (e) => { if (!e.target.closest('textarea, button, input, .pr-picker')) { e.preventDefault(); field.focus({ preventScroll: true }); } });

  function go() {
    const text = field.value;
    if (phase !== 'write' || !text.trim()) return;
    if (running) { error = 'The last one has not been answered yet. Have a look at your terminal.'; render(); say(error); return; }
    if (!targets) { say('Still looking for your projects'); return; }
    if (obstacle() || !chosen() || !tool) { say(obstacle()); return; }
    const what = { tool, project, text };
    const mine = { what, since: Date.now(), reply: null };
    running = mine;
    mine.reply = Promise.resolve().then(() => edge.startPrompt(what)).catch((e) => ({ ok: false, message: cleanError(e) })).then((result) => {
      running = null;
      if (result?.ok === true && kept === text) kept = '';
      return result;
    });
    shut();
    say(`Starting ${TOOLS[tool]}`);
    follow(mine);
  }

  /** Shows how a start goes on: one from here, or one that was still on its way when this panel was made. */
  async function follow(run) {
    const { what } = run;
    const passed = Date.now() - run.since;
    phase = 'starting';
    error = '';
    render();
    const asking = setTimeout(() => {
      hint = 'Your terminal may be asking you first.';
      render();
      say(hint);
    }, Math.max(0, ASKING_MS - passed));
    let late = 0;
    const first = await Promise.race([run.reply, new Promise((r) => { late = setTimeout(r, Math.max(0, REPLY_MS - passed), null); })]);
    clearTimeout(asking);
    clearTimeout(late);
    hint = '';
    if (first === null && running === run) {
      // It may still open. The text can be changed again, but nothing else starts before this one is answered.
      failed('No answer yet. Have a look whether your terminal opened.');
      const result = await run.reply;
      if (result?.ok === true && phase === 'write' && field.value === what.text) started(result);
      else { error = ''; render(); }
      return;
    }
    if (first?.ok === true) started(first); else failed(first?.message || 'It could not be started.');
  }

  function failed(why) {
    phase = 'write';
    error = legible(why);
    render();
    say(running ? error : `Not started. ${error}`);
    if (isOpen) field.focus({ preventScroll: true });
  }

  function started(result) {
    phase = 'started';
    field.value = '';
    const words = legible(result.message || 'Opened in Terminal');
    setText(done.lastChild, words);
    done.hidden = false;
    render();
    say(words);
    const mine = round;
    clearTimeout(closeTimer);
    closeTimer = setTimeout(() => { reset(); if (isOpen && mine === round) onClose(); }, SEEN_MS + Math.max(0, words.length - 20) * 25);
  }

  function reset() {
    phase = 'write';
    done.hidden = true;
    render();
  }

  /* ---------- outside */

  async function read(mine) {
    let said = null;
    let state = null;
    try { [said, state] = await Promise.all([edge.getPromptTargets(), getSettings || settings ? null : edge.getState?.()]); } catch { /* the same as nothing found */ }
    if (mine !== round || phase !== 'write') return;
    settings = getSettings?.() ?? state?.settings ?? settings;
    targets = targetsOf(said);
    const there = (id) => targets.projects.some((p) => p.id === id);
    if (wanted) { project = there(wanted) ? wanted : null; lost = !project; wanted = null; } else if (!there(project) && !(lost && project === null)) project = targets.projects[0]?.id ?? null;
    if (!targets.tools.includes(tool)) tool = targets.tools.includes(settings?.promptTool) ? settings.promptTool : targets.tools[0] ?? null;
    if (list) { const id = list.items[list.at]?.id; fill(); list.at = Math.max(0, list.items.findIndex((i) => i.id === id)); mark(false); }
    render();
  }

  function open(state) {
    round += 1;
    isOpen = true;
    settings = getSettings?.() ?? state?.settings ?? settings;
    lost = false;
    wanted = phase === 'starting' ? null : state?.project ?? null;
    if (wanted && targets?.projects.some((p) => p.id === wanted)) project = wanted;
    if (phase === 'started') { clearTimeout(closeTimer); reset(); }
    lastHeight = 0;
    render();
    focus();
    return read(round);
  }

  function close() {
    isOpen = false;
    shut();
    if (phase === 'started') { clearTimeout(closeTimer); reset(); }
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }

  function focus() {
    if (root.contains(document.activeElement) && document.activeElement !== document.body) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(field.value.length, field.value.length);
  }

  field.value = running?.what.text ?? kept;
  if (running) follow(running); else render();
  return { open, close, height, focus };
}
