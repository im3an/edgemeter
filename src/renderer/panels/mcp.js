// MCP servers: "Let Claude ask EdgeMeter" on top, then which servers the coding tools use in which project, what is wrong with them,
// and a switch where the tool has one. The page knows names and hosts only. It starts nothing but `Check now`, after saying what that does.
import { PROVIDER_PRESETS } from '../../shared/defaults.js';
import { themed } from '../../shared/themes.js';
import { providerIcon } from '../parts/icons.js';
import { cleanError, h, legible, nextId, setText, svg } from './settings.js';

const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const KINDS = Object.keys(NAMES);
/** Trouble first, then what needs a decision, then the rest as it stands in the tool. */
const RANK = { trouble: 0, signin: 1, unapproved: 2, on: 3, unknown: 3, off: 4 };
// What the check of each tool really does. Measured, see src/mcp/config-*.js.
const CHECKS = {
  'claude-code': 'Claude Code starts your own servers once, to see whether they answer. It looks at up to 5 folders you trust.',
  codex: 'Codex starts nothing. It only shows where you must sign in.',
  'gemini-cli': 'Gemini CLI starts your own servers once, to see whether they answer. It looks at up to 5 folders you trust.',
};
const WORDS = { trouble: 'Does not work', signin: 'Needs you to sign in', unapproved: 'Not approved yet', on: 'On', unknown: 'On, not checked', off: 'Off' };
const NEEDS = ['trouble', 'signin', 'unapproved'];

/* ------------------------------------------------------------------ pure logic */

const text = (v) => (typeof v === 'string' ? v : '');
const list = (v) => (Array.isArray(v) ? v : []);

/** What getMcp() said, with everything in its place: { tools: [{ tool, message, servers, projects: [{ id, name, servers }] }] }, only tools that were found. */
export function overviewOf(raw) {
  const servers = (all) => list(all).filter((s) => text(s?.id) && text(s.name)).map((s) => ({
    id: s.id, name: s.name, web: s.kind === 'web', target: text(s.target), scope: text(s.scope), state: Object.hasOwn(WORDS, s.state) ? s.state : 'unknown',
    message: text(s.message), seenAt: Number.isFinite(s.seenAt) && s.seenAt > 0 ? s.seenAt : null, switchable: s.switchable === true, why: text(s.why),
  }));
  return { tools: list(raw?.tools).filter((t) => KINDS.includes(t?.tool) && t.found === true).map((t) => ({
    tool: t.tool, message: text(t.message), servers: servers(t.servers), projects: list(t.projects).filter((p) => text(p?.id) && text(p.name)).map((p) => ({ id: p.id, name: p.name, servers: servers(p.servers) })),
  })) };
}

/**
 * The choices of "Project": one per folder name; the same name in two tools is one choice. Two folders of one tool with one name stay two:
 * the second is called "shop-api (2)". -> [{ key, name, ids: { [tool]: project id } }]
 */
export function projectsOf({ tools }) {
  const out = new Map();
  for (const t of tools) {
    const count = new Map();
    for (const p of t.projects) {
      const n = (count.get(p.name) ?? 0) + 1;
      count.set(p.name, n);
      const name = n > 1 ? `${p.name} (${n})` : p.name;
      if (!out.has(name)) out.set(name, { key: name, name, ids: {} });
      out.get(name).ids[t.tool] = p.id;
    }
  }
  return [...out.values()];
}

const byRank = (rows) => rows.map((r, i) => [RANK[r.server.state], i, r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, , r]) => r);

/**
 * The rows for one choice ('' = all projects): [{ tool, message, why, elsewhere, rows: [{ server, project, everywhere, places }] }].
 * In a project: its own list, and those of all projects that are not in it. For all projects: the general ones, and whatever has trouble anywhere, once.
 * why: the reason why several of them cannot be switched here: it is said once.
 */
export function rowsOf(overview, key) {
  const choice = projectsOf(overview).find((p) => p.key === key) ?? null;
  return overview.tools.map((t) => {
    let rows;
    if (choice) {
      const project = t.projects.find((p) => p.id === choice.ids[t.tool]);
      const own = project?.servers ?? [];
      rows = [...own.map((server) => ({ server, project: project.id, everywhere: false, places: [] })),
        ...t.servers.filter((s) => !own.some((o) => o.name === s.name)).map((server) => ({ server, project: null, everywhere: true, places: [] }))];
    } else {
      const troubled = new Map();
      for (const p of t.projects) {
        for (const server of p.servers.filter((s) => NEEDS.includes(s.state))) {
          const what = JSON.stringify([server.name, server.state, server.message, server.target]);
          if (!troubled.has(what)) troubled.set(what, { server, project: p.id, everywhere: false, places: [] });
          troubled.get(what).places.push(p.name);
        }
      }
      const general = t.servers.filter((s) => ![...troubled.values()].some((r) => r.server.name === s.name && r.server.state === s.state));
      rows = [...[...troubled.values()], ...general.map((server) => ({ server, project: null, everywhere: true, places: [] }))];
    }
    const whys = rows.filter((r) => !r.server.switchable && r.server.why).map((r) => r.server.why);
    const why = whys.find((w) => whys.filter((x) => x === w).length > 1) ?? '';
    return { tool: t.tool, message: t.message, why, elsewhere: !choice && t.projects.some((p) => p.servers.length > 0), rows: byRank(rows) };
  });
}

export function agoText(ms, now = Date.now()) {
  const min = Math.floor(Math.max(0, now - ms) / 60e3);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h ago`;
  return `${Math.floor(min / 1440)} days ago`;
}

/* ---------------------------------------------------------------------- panel */

/**
 * mountMcp(root, { edge, onClose, getSettings?, getColor? }) -> { open(state?), close(), update(payload), height(), focus() }
 * Needs settings.css and mcp.css. open() reads the state of the answers (getState().mcpServer) and the servers (getMcp()) again.
 * update(payload): what onSettings said; its `mcpServer` is taken. Without connectMcp or getMcp in the bridge that part is not offered.
 * Fires `settings:resize` on root with detail.height when height() changes.
 */
export function mountMcp(root, { edge, onClose = () => {}, getSettings = () => null, getColor = null }) {
  const canAsk = typeof edge.connectMcp === 'function' && typeof edge.disconnectMcp === 'function';
  const canList = typeof edge.getMcp === 'function';
  let isOpen = false;
  let round = 0;
  let asking = null;           // status() of the server that answers
  let overview = null;         // null: not read yet
  let failed = '';
  let key = '';                // the chosen project
  let order = [];              // ids of the rows as they stood when they were sorted; a switch moves nothing
  let checking = null;         // the tool that is being checked
  let checked = null;          // { tool, ok, text }
  const busy = new Set();      // tools and server ids with something on its way
  const said = new Map();      // the same -> { ok, text }
  let lastHeight = 0;
  let announceTimer = 0;

  const colourOf = (kind) => getColor?.(kind) ?? themed(PROVIDER_PRESETS[kind].color, getSettings()?.theme);
  const icon = (kind) => h('span', { class: 'st-icon', vars: { '--color': colourOf(kind) } }, providerIcon(PROVIDER_PRESETS[kind].icon));
  const title = h('h2', { class: 'mc-title', id: nextId('mc'), tabindex: '-1', text: 'MCP servers' });
  const header = h('header', { class: 'st-header' }, title, h('button', { type: 'button', class: 'st-close', 'aria-label': 'Close', onclick: () => onClose() }, svg('close')));
  const ask = h('section', { class: 'mc-ask', hidden: !canAsk });
  const pick = h('select', { class: 'st-select', 'aria-label': 'Project' });
  const listTitle = h('div', { class: 'mc-list-head' }, h('h3', { class: 'mc-head', text: 'Servers' }), h('div', { class: 'st-select-box' }, pick, svg('chevron')));
  const body = h('div', { class: 'mc-body' });
  const servers = h('section', { hidden: !canList }, listTitle, body);
  const content = h('div', { class: 'st-content' }, ask, servers);
  const scroller = h('div', { class: 'st-scroll' }, content);
  const live = h('div', { class: 'st-sr', role: 'status', 'aria-live': 'polite' });
  root.classList.add('mcp');
  root.setAttribute('aria-labelledby', title.id);

  /* ---------- small things */

  const height = () => header.offsetHeight + content.offsetHeight;
  function look() {
    const rest = scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop;
    scroller.classList.toggle('more-below', rest > 2);
    scroller.classList.toggle('more-above', scroller.scrollTop > 2);
  }
  function resized() {
    if (!isOpen) return;
    look();
    const now = height();
    if (!now || now === lastHeight) return;
    lastHeight = now;
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: now } }));
  }
  function announce(words) {
    clearTimeout(announceTimer);
    live.textContent = '';
    announceTimer = setTimeout(() => { live.textContent = words; }, 60);
  }
  /** Everything is drawn anew; the control that had the focus has it again. */
  function keepFocus(draw) {
    const had = root.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    draw();
    if (had && document.activeElement?.dataset?.key !== had) [...root.querySelectorAll('[data-key]')].find((e) => e.dataset.key === had)?.focus({ preventScroll: true });
    resized();
  }
  const toggle = (id, on, colour, labelledby, describedby, act) => h('button', {
    type: 'button', role: 'switch', class: 'st-switch', 'data-key': id, 'aria-checked': String(on), 'aria-disabled': String(busy.has(id)), 'aria-labelledby': labelledby, 'aria-describedby': describedby,
    vars: { '--on': colour }, onclick: () => { if (!busy.has(id)) act(); },
  }, h('span', { class: 'st-knob' }));
  /** Runs one change after a click. `act` returns what the bridge said, `took` takes over the new state. */
  async function change(id, act, took, done = '') {
    busy.add(id);
    said.clear();
    keepFocus(draw);
    let result;
    try { result = await act(); } catch (e) { result = { ok: false, message: cleanError(e) }; }
    busy.delete(id);
    const ok = result?.ok === true;
    const words = text(result?.message) || (ok ? done : 'That did not work.');
    if (words) { said.set(id, { ok, text: words }); announce(legible(words)); }
    took(result, ok);
    keepFocus(draw);
  }

  /* ---------- "Let Claude ask EdgeMeter" */

  function drawAsk() {
    if (!canAsk) return;
    const there = KINDS.filter((k) => asking?.[k] && asking[k].state !== 'missing');
    const rows = there.map((kind) => {
      const { state, message, lastAsked } = asking[kind];
      const id = `ask ${kind}`;
      const [nameId, noteId] = [nextId('mc'), nextId('mc')];
      const on = state === 'on' || state === 'broken';
      const result = said.get(id);
      const note = busy.has(id) ? (on ? 'Switching off…' : 'Switching on…') : result?.text || text(message) || (on ? (lastAsked ? `Last asked ${agoText(lastAsked)}` : 'On. Not asked yet.') : '');
      const reconnect = () => change(id, () => edge.connectMcp(kind), took);
      const took = (res, ok) => {
        const next = res?.status?.state ? res.status : res?.status?.[kind];
        if (next) asking = { ...asking, [kind]: next };
        else if (ok) asking = { ...asking, [kind]: { state: on ? 'off' : 'on', message: '', lastAsked: null } };
      };
      return h('div', { class: 'mc-row', role: 'group', 'aria-labelledby': nameId },
        h('div', { class: 'mc-line' }, h('span', { class: 'st-tool' }, icon(kind), h('span', { id: nameId, text: NAMES[kind] })),
          toggle(id, on, colourOf(kind), nameId, noteId, () => change(id, () => (on ? edge.disconnectMcp(kind) : edge.connectMcp(kind)), took))),
        h('div', { class: `st-hint mc-note ${result && !result.ok ? 'error' : state === 'broken' && !busy.has(id) ? 'warn' : ''}`, id: noteId, text: legible(note), hidden: !note }),
        state === 'broken' && !busy.has(id) && h('button', { type: 'button', class: 'st-link mc-again', 'data-key': `again ${kind}`, text: 'Connect again', onclick: reconnect }));
    });
    ask.replaceChildren(h('h3', { class: 'mc-head', text: 'Let Claude ask EdgeMeter' }),
      h('p', { class: 'st-hint', text: 'Then it can check what is left before it starts something big. It can read limits, budgets and usage by model, nothing else.' }),
      ...(rows.length ? rows : [h('p', { class: 'st-hint mc-gap', text: asking ? 'Claude Code, Codex or Gemini CLI was not found on this Mac.' : 'Looking…' })]));
  }

  /* ---------- the servers */

  function serverRow(tool, { server, project, everywhere, places }, shared) {
    const { id, name, state } = server;
    const [nameId, noteId] = [nextId('mc'), nextId('mc')];
    const result = said.get(id);
    const bad = NEEDS.includes(state);
    const where = places.length ? ` · ${places.slice(0, 2).map(legible).join(', ')}${places.length > 2 ? ` and ${places.length - 2} more` : ''}` : everywhere && key ? ' in all projects' : '';
    const seen = server.seenAt && state === 'on' ? `, worked ${agoText(server.seenAt)}` : server.seenAt && state === 'trouble' ? `, tried ${agoText(server.seenAt)}` : '';
    const on = state !== 'off' && state !== 'unapproved';
    // Of several projects with the same trouble only one could be switched here: choose the project first.
    const able = server.switchable && typeof edge.setMcp === 'function' && places.length < 2;
    const why = !able && server.why && server.why !== shared ? server.why : '';
    const kind = server.web ? 'web address' : 'local program';
    const words = busy.has(id) ? (on ? 'Switching off…' : 'Switching on…') : `${WORDS[state]}${where}${seen}`;
    return h('div', { class: 'mc-row mc-server', 'data-state': state, role: 'group', 'aria-labelledby': nameId },
      h('div', { class: 'mc-line' }, h('span', { class: 'mc-name' }, h('i', { class: 'mc-dot', 'aria-hidden': 'true' }), h('bdi', { id: nameId, text: legible(name), title: legible(name) })),
        able && toggle(id, on, colourOf(tool), nameId, noteId, () => change(id, () => edge.setMcp({ project, server: id, enabled: !on }), (res, ok) => {
          if (res?.mcp) take(res.mcp); else if (ok) server.state = on ? 'off' : 'on';
        }, 'Sessions that are already running stay as they are until you restart them.'))),
      h('div', { class: 'mc-about', id: noteId },
        h('div', {}, h('span', { class: `mc-state ${bad && !busy.has(id) ? 'bad' : ''}`, text: words }), !bad && [` · ${kind} `, h('bdi', { text: legible(server.target) })]),
        bad && server.message && h('div', { text: legible(server.message) }),
        bad && h('div', {}, `${kind[0].toUpperCase()}${kind.slice(1)} `, h('bdi', { text: legible(server.target) })),
        why && h('div', { text: legible(why) }),
        result && h('div', { class: `st-hint mc-said ${result.ok ? '' : 'error'}`, text: legible(result.text) })));
  }

  const idsNow = () => rowsOf(overview, key).flatMap((g) => g.rows.map((r) => r.server.id));

  function drawServers() {
    if (!canList) return;
    const none = (words, ...more) => body.replaceChildren(h('p', { class: 'st-hint mc-gap', text: words }), ...more);
    const choices = overview ? projectsOf(overview) : [];
    listTitle.lastChild.hidden = !choices.length;
    const wanted = [['', 'All projects'], ...choices.map((p) => [p.key, legible(p.name)])];
    if (JSON.stringify(wanted) !== pick.dataset.has) { pick.dataset.has = JSON.stringify(wanted); pick.replaceChildren(...wanted.map(([value, words]) => h('option', { value, text: words }))); }
    pick.value = key;
    if (!overview) {
      if (failed) none(failed, h('button', { type: 'button', class: 'st-small mc-gap', 'data-key': 'retry', text: 'Try again', onclick: () => { failed = ''; keepFocus(draw); read(round); } }));
      else none('Looking…');
      return;
    }
    servers.hidden = !overview.tools.length && canAsk; // the part above says that there is no tool
    if (!overview.tools.length) { none('Claude Code, Codex or Gemini CLI was not found on this Mac.'); return; }
    const groups = rowsOf(overview, key);
    const at = (r) => { const i = order.indexOf(r.server.id); return i < 0 ? Infinity : i; };
    for (const g of groups) g.rows.sort((a, b) => at(a) - at(b));
    if (groups.every((g) => !g.rows.length && !g.message && !g.elsewhere)) {
      none(key ? 'No MCP servers in this project.' : 'No MCP servers yet. Add one in your coding tool, then it is listed here.', notListed());
      return;
    }
    body.replaceChildren(...groups.map((g) => h('div', { class: 'mc-group', role: 'group', 'aria-label': NAMES[g.tool] },
      h('div', { class: 'mc-tool' }, icon(g.tool), h('h4', { text: NAMES[g.tool] })),
      g.message && h('p', { class: 'st-hint warn', text: legible(g.message) }),
      g.why && h('p', { class: 'st-hint', text: legible(g.why) }),
      !g.rows.length && !g.message && h('p', { class: 'st-hint', text: g.elsewhere ? 'Only in single projects. Choose one above.' : 'None' }),
      g.rows.map((r) => serverRow(g.tool, r, g.why)))), checks(), notListed());
  }

  /** What EdgeMeter cannot see is not kept quiet. */
  const notListed = () => h('p', { class: 'st-hint mc-end', text: `Not listed: ${overview.tools.some((t) => t.tool === 'claude-code') ? 'your connectors from claude.ai, and ' : ''}servers set by your company.` });

  function checks() {
    if (typeof edge.checkMcp !== 'function') return '';
    const several = overview.tools.length > 1;
    return h('div', { class: 'mc-check' },
      h('div', { class: 'mc-check-words' }, h('span', { class: 'st-row-label', text: 'Check the servers' }), overview.tools.map(({ tool }) => h('p', { class: 'st-hint', id: `mc-check-${tool}`, text: CHECKS[tool] }))),
      h('div', { class: 'mc-check-buttons' }, overview.tools.map(({ tool }) => h('button', {
        type: 'button', class: 'st-small', 'data-key': `check ${tool}`, 'aria-disabled': String(Boolean(checking)), 'aria-describedby': `mc-check-${tool}`, 'aria-label': `Check now, ${NAMES[tool]}`,
        text: checking === tool ? 'Checking…' : several ? `Check ${NAMES[tool]}` : 'Check now', onclick: () => check(tool),
      }))),
      checking ? h('p', { class: 'st-hint', text: 'This can take a minute.' }) : checked && h('p', { class: `st-hint ${checked.ok ? '' : 'error'}`, text: legible(checked.text) }));
  }

  async function check(tool) {
    if (checking) return;
    checking = tool;
    checked = null;
    said.clear();
    keepFocus(draw);
    announce('Checking. This can take a minute.');
    let result;
    try { result = await edge.checkMcp(tool); } catch (e) { result = { ok: false, message: cleanError(e) }; }
    checking = null;
    checked = { tool, ok: result?.ok === true, text: text(result?.message) || (result?.ok ? 'Checked.' : 'That did not work.') };
    if (result?.mcp) { take(result.mcp); order = idsNow(); }
    announce(legible(checked.text));
    keepFocus(draw);
  }

  function take(raw) {
    overview = overviewOf(raw);
    if (key && !projectsOf(overview).some((p) => p.key === key)) key = '';
  }

  const draw = () => { drawAsk(); drawServers(); };

  pick.addEventListener('change', () => { key = pick.value; said.clear(); order = idsNow(); scroller.scrollTop = Math.min(scroller.scrollTop, servers.offsetTop); keepFocus(draw); });
  pick.dataset.key = 'project';
  scroller.addEventListener('scroll', look, { passive: true });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    onClose();
  });
  root.replaceChildren(header, scroller, live);
  new ResizeObserver(resized).observe(content);

  /* ---------- outside */

  async function read(mine) {
    if (!canList) return;
    let raw = null;
    try { raw = await edge.getMcp(); } catch (e) { failed = `The servers could not be read. ${cleanError(e)}`; }
    if (mine !== round) return;
    if (raw) { failed = ''; take(raw); order = idsNow(); } else { failed ||= 'The servers could not be read.'; if (overview) failed = ''; }
    keepFocus(draw);
  }

  async function open(state) {
    round += 1;
    const mine = round;
    isOpen = true;
    lastHeight = 0;
    said.clear();
    if (!checking) checked = null;
    if (state?.mcpServer) asking = state.mcpServer;
    scroller.scrollTop = 0;
    draw();
    resized();
    const status = canAsk && !state?.mcpServer ? Promise.resolve().then(() => edge.getState?.()).then((s) => { if (mine === round) { asking = s?.mcpServer ?? asking ?? {}; keepFocus(drawAsk); } }).catch(() => { asking ??= {}; keepFocus(drawAsk); }) : null;
    await Promise.all([status, read(mine)]);
  }

  function close() {
    isOpen = false;
    round += 1;
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }

  function update(payload) {
    if (!payload?.mcpServer) return;
    asking = payload.mcpServer;
    if (isOpen) keepFocus(drawAsk);
  }

  const focus = () => { if (!root.contains(document.activeElement)) title.focus({ preventScroll: true }); };

  draw();
  return { open, close, update, height, focus };
}
