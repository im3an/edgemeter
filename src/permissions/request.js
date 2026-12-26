// Turns what a tool sends to its hook into the request the user sees.
//
// `detail.json` always holds the complete input as it came; `detail.command`, `path`, `before`, … are the same values
// taken out for a better look. `detail.meta` is what we know from elsewhere; nothing in the input can get there. Nothing is cut, cleaned or left out here: the renderer makes odd characters visible.

import path from 'node:path';

const MAX_DEPTH = 200;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' && v !== '' ? v : null);

export const INEXACT = 'Contains a number EdgeMeter cannot show exactly.';
export const TWICE = 'Names a field twice, so it is not clear which value counts.';

/** A decimal number as sign, digits without zeros around them, and power of ten: the same for 1.0, 1 and 10e-1. */
function decimal(written) {
  const [, sign, whole, part = '', power = '0'] = /^(-?)(\d+)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(written);
  const digits = (whole + part).replace(/^0+/, '');
  const short = digits.replace(/0+$/, '');
  return short ? `${sign}${short}e${Number(power) - part.length + digits.length - short.length}` : `${sign}0`;
}
/** Is what JavaScript makes of a number, and shows, the number that was written? */
export function isExact(written) {
  const v = Number(written);
  return Number.isFinite(v) && written.length <= 400 && decimal(written) === decimal(Object.is(v, -0) ? '0' : String(v));
}

/** What JSON.parse passes over in silence, in text that it has accepted: [INEXACT, TWICE], or less. */
function silent(source) {
  const found = new Set();
  const names = [];             // of the objects around the place; null for a list
  const word = /[^\s,\]}]+/y;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (c === '{') names.push(new Set());
    else if (c === '[') names.push(null);
    else if (c === '}' || c === ']') names.pop();
    else if (c === '"') {
      const from = i;
      for (let escaped = true; escaped;) {
        i = source.indexOf('"', i + 1);
        let back = i;
        while (source[back - 1] === '\\') back -= 1;
        escaped = (i - back) % 2 === 1;
      }
      let next = i + 1;
      while (' \t\r\n'.includes(source[next])) next += 1;
      if (source[next] === ':') {
        const name = JSON.parse(source.slice(from, i + 1)); // "a" and "\u0061" are the same
        if (names.at(-1).has(name)) found.add(TWICE);
        names.at(-1).add(name);
      }
    } else if (c === '-' || (c >= '0' && c <= '9')) {
      word.lastIndex = i;
      const [written] = word.exec(source);
      if (!isExact(written)) found.add(INEXACT);
      i += written.length - 1;
    }
  }
  return [...found];
}

/**
 * Strict: whole, valid UTF-8, an object, not nested beyond reason. Throws.
 * payload: what was sent; a number that cannot be shown exactly stands there as text, the way it was written.
 * plain: the same as JSON.parse has it, as the tools' own logs do. doubts: why it is not to be answered here.
 */
export function parse(body) {
  const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body);
  const plain = JSON.parse(source);
  if (!isObj(plain)) throw new TypeError('not an object');
  const deep = (v, n) => v !== null && typeof v === 'object' && (n > MAX_DEPTH || Object.values(v).some((x) => deep(x, n + 1)));
  if (deep(plain, 0)) throw new RangeError('nested too deeply');
  const doubts = silent(source);
  const payload = !doubts.includes(INEXACT) ? plain
    : JSON.parse(source, (_key, v, context) => (typeof v === 'number' && context?.source && !isExact(context.source) ? context.source : v));
  return { payload, plain, doubts };
}

/** `mcp__<server>__<tool>`; the server's name may contain the separator itself, then `known` settles it. */
function mcpName(name, known) {
  const rest = name.slice('mcp__'.length);
  if (text(known) && rest.startsWith(`${known}__`)) return { server: known, toolName: rest.slice(known.length + 2) || name };
  const cut = rest.indexOf('__');
  // Not clear where the name ends: the whole name is shown, so that nothing passes for another server's tool.
  if (cut < 1 || rest.indexOf('__', cut + 1) !== -1 || cut + 2 >= rest.length) return { server: rest.slice(0, cut < 1 ? undefined : cut), toolName: name };
  return { server: rest.slice(0, cut), toolName: rest.slice(cut + 2) };
}

const base = (file) => path.basename(file) || file;

/** Each entry: input -> { kind, title, detail, says } or null if the input does not look as expected. */
const command = (title) => (i) => text(i.command) && { kind: 'command', title, detail: { command: i.command }, says: text(i.description) };
const CLAUDE = {
  Bash: command('Run a command'),
  PowerShell: command('Run a PowerShell command'),
  Monitor: command('Run a command and watch its output'),
  Edit: (i) => text(i.file_path) && typeof i.old_string === 'string' && typeof i.new_string === 'string'
    && { kind: 'edit', title: `Change ${base(i.file_path)}`, detail: { path: i.file_path, before: i.old_string, after: i.new_string } },
  MultiEdit: (i) => text(i.file_path) && { kind: 'edit', title: `Change ${base(i.file_path)}`, detail: { path: i.file_path } },
  Write: (i) => text(i.file_path) && typeof i.content === 'string'
    && { kind: 'write', title: `Write ${base(i.file_path)}`, detail: { path: i.file_path, after: i.content } },
  NotebookEdit: (i) => text(i.notebook_path) && {
    kind: 'edit',
    title: i.edit_mode === 'delete' ? `Delete a cell in ${base(i.notebook_path)}` : `Change ${base(i.notebook_path)}`,
    detail: { path: i.notebook_path, ...(typeof i.new_source === 'string' && i.edit_mode !== 'delete' ? { after: i.new_source } : {}) },
  },
  Read: (i) => text(i.file_path) && { kind: 'read', title: `Read ${base(i.file_path)}`, detail: { path: i.file_path } },
  Glob: (i) => ({ kind: 'read', title: 'Look for files', detail: text(i.path) ? { path: i.path } : {} }),
  Grep: (i) => ({ kind: 'read', title: 'Search in files', detail: text(i.path) ? { path: i.path } : {} }),
  WebFetch: (i) => text(i.url) && { kind: 'web', title: 'Open a web page', detail: { url: i.url } },
  WebSearch: () => ({ kind: 'web', title: 'Search the web', detail: {} }),
  AskUserQuestion: () => ({ kind: 'question', title: 'Has a question for you', detail: {} }),
  ExitPlanMode: () => ({ kind: 'plan', title: 'Has a plan for you to check', detail: {} }),
};

function patchTarget(patch) {
  const heads = [...patch.matchAll(/^\s*\*\*\* (Add File|Update File|Delete File|Move to|Environment ID): (.*?)\s*$/gm)];
  if (heads.length !== 1 || !heads[0][2]) return null;
  const word = { 'Add File': 'Create', 'Update File': 'Change', 'Delete File': 'Delete' }[heads[0][1]];
  return word ? { word, file: heads[0][2] } : null;
}
const CODEX = {
  // Codex asks about network access of a command in the same way as about the command, with a description of its own.
  // A model can write the same words as its reason, so the title covers both.
  Bash: (i) => command(!i.sandbox_permissions && /^network-access /.test(i.description ?? '') ? 'Run a command or let it use the network' : 'Run a command')(i),
  apply_patch: (i) => {
    if (!text(i.command)) return null;
    const one = patchTarget(i.command);
    return { kind: 'edit', title: one ? `${one.word} ${base(one.file)}` : 'Change several files', detail: { command: i.command, ...(one ? { path: one.file } : {}) } };
  },
  write_stdin: () => ({ kind: 'other', title: 'Type into a running command', detail: {} }),
  request_permissions: () => ({ kind: 'other', title: 'Get more permissions', detail: {} }),
};

const other = (name) => ({ kind: 'other', title: `Use the tool ${name}`, detail: { toolName: name } });

function describe(tool, name, input, mcp) {
  if (name.startsWith('mcp__')) {
    const { server, toolName } = mcpName(name, mcp?.name);
    return { kind: 'mcp', title: `Use the tool ${toolName} of ${server}`, detail: { server, toolName } };
  }
  const table = tool === 'codex' ? CODEX : CLAUDE;
  return (isObj(input) && Object.hasOwn(table, name) && table[name](input)) || other(name);
}

function gemini(p) {
  const d = isObj(p.details) ? p.details : {};
  const title = text(d.title);
  const by = {
    exec: () => text(d.command) && { kind: 'command', title: 'Run a command', detail: { command: d.command } },
    edit: () => text(d.filePath) && {
      kind: 'edit', title: `Change ${base(d.filePath)}`,
      detail: { path: d.filePath, ...(typeof d.originalContent === 'string' && typeof d.newContent === 'string' ? { before: d.originalContent, after: d.newContent } : {}) },
    },
    mcp: () => text(d.serverName) && text(d.toolName) && { kind: 'mcp', title: `Use the tool ${d.toolName} of ${d.serverName}`, detail: { server: d.serverName, toolName: d.toolName } },
    info: () => ({ kind: 'web', title: 'Look something up', detail: {} }),
  };
  const found = (Object.hasOwn(by, d.type) && by[d.type]()) || { kind: 'other', title: title ?? 'Needs your permission', detail: {} };
  return { ...found, input: Object.keys(d).length ? d : { message: p.message ?? null } };
}

/**
 * p: the payload; plain, doubts: the rest of what parse() gives. The request without id and times, or null if it is not one. `source` is for finding out later what became of it.
 * Throws on anything malformed.
 */
export function toRequest(tool, p, { plain = p, doubts = [] } = {}) {
  let found;
  let input;
  if (tool === 'gemini-cli') {
    if (p.hook_event_name !== 'Notification' || p.notification_type !== 'ToolPermission') return null;
    ({ input, ...found } = gemini(p));
  } else {
    if (p.hook_event_name !== 'PermissionRequest') return null;
    if (!text(p.tool_name) || p.tool_name.length > 1024 || !Object.hasOwn(p, 'tool_input')) throw new TypeError('no tool');
    input = p.tool_input;
    found = describe(tool, p.tool_name, input, p.mcp_server);
  }
  const cwd = text(p.cwd) && path.isAbsolute(p.cwd) ? p.cwd : null;
  const agent = text(p.agent_type) ?? (text(p.agent_id) ? 'yes' : null);
  // Claude Code says where the definition of an MCP server comes from; a name alone can be anybody's.
  const from = found.kind === 'mcp' ? text(p.mcp_server?.source) : null;
  // A question or a plan is not permission for an action; Gemini CLI takes no answer.
  const alert = tool === 'gemini-cli' || found.kind === 'question' || found.kind === 'plan';
  const reason = doubts[0] ?? (tool === 'codex' && p.tool_name === 'write_stdin' ? 'Codex does not say which running command this goes to.' : null);
  return {
    request: {
      tool,
      project: cwd ? base(cwd) : '',
      cwd,
      session: text(p.session_id)?.slice(0, 4) ?? '',
      answerable: !alert && !reason,
      kind: found.kind,
      title: found.title,
      detail: { ...found.detail, json: input, meta: { serverFrom: from, subagent: agent, ...(reason && !alert ? { reason } : {}) } },
      says: found.says || null,
    },
    source: {
      name: p.tool_name, input: plain.tool_input, mode: p.permission_mode,
      transcript: p.transcript_path, session: p.session_id, agent: text(p.agent_id),
      loose: found.kind === 'question' || found.kind === 'plan',
    },
  };
}
