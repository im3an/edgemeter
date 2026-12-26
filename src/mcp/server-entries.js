// The entry "edgemeter" in the MCP servers of Claude Code, Codex and Gemini CLI: looking, adding, removing.
//
// Measured with Claude Code 2.1.358, Codex 0.180.0 and Gemini CLI 0.74.1:
//   Claude Code  `claude mcp add --scope user`. Its file ~/.claude.json is written by every running session all the
//                time, so only Claude Code itself can change it safely. Refuses a name that is taken.
//   Codex        `codex mcp add`. Keeps comments and formatting of config.toml; add and remove leave it as it was, byte
//                for byte. But add silently REPLACES an entry of the same name, so we ask `codex mcp get` before.
//   Gemini CLI   NOT its command: `gemini mcp add` writes the whole file anew and puts the values of environment
//                variables in place of "${GITHUB_TOKEN}" and the like, for all servers: secrets of the user would
//                stand in the file from then on. So settings.json is edited here, like all our edits.
//
// An entry is ours if it runs our script. Any other of that name belongs to the user and is never touched.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { removePath, setPath } from '../main/json-edit.js';
import { writeFileAtomic } from '../main/store.js';
import { SCRIPT } from './server-script.js';

export const NAME = 'edgemeter';
export const SHELL = '/bin/sh';
export const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const COMMAND = { 'claude-code': 'claude', codex: 'codex' };
const RUN_MS = 20_000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A string or an array of strings of TOML, as far as it is written the way JSON would; undefined: something else. */
function plain(text) {
  const t = text.trim().replace(/,\s*\]$/, ']');
  if (/^'[^'\n]*'$/.test(t)) return t.slice(1, -1);
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}
/**
 * The entry in the text of config.toml: null | { command, args, enabled }. Only looks at tables with a header of their
 * own, as Codex writes them; { command: undefined } for anything written differently. Good enough to show a state;
 * before something is changed Codex itself is asked.
 */
export function codexEntry(text) {
  const lines = text.split(/\r?\n/);
  const word = `(?:${NAME}|"${NAME}"|'${NAME}')`;
  const servers = '(?:mcp_servers|"mcp_servers")';
  const at = lines.findIndex((l) => new RegExp(`^\\s*\\[\\s*${servers}\\s*\\.\\s*${word}\\s*\\]\\s*(#.*)?$`).test(l));
  if (at < 0) {
    const other = new RegExp(`^\\s*(\\[\\s*)?${servers}\\s*\\.\\s*${word}\\s*[.\\]=]|^\\s*${servers}\\s*=.*\\b${NAME}\\b`);
    let inServers = false;
    const found = lines.some((l) => {
      if (/^\s*\[/.test(l)) inServers = new RegExp(`^\\s*\\[\\s*${servers}\\s*\\]`).test(l);
      return other.test(l) || (inServers && new RegExp(`^\\s*${word}\\s*[.=]`).test(l));
    });
    return found ? { command: undefined, args: undefined, enabled: true } : null;
  }
  const next = lines.findIndex((l, i) => i > at && /^\s*\[/.test(l));
  const table = lines.slice(at + 1, next < 0 ? undefined : next).join('\n');
  const value = (key) => plain((new RegExp(`^\\s*${key}\\s*=\\s*("(?:[^"\\\\\\n]|\\\\.)*"|'[^'\\n]*'|\\[(?:[^\\]"']|"(?:[^"\\\\]|\\\\.)*"|'[^']*')*\\])`, 'm').exec(table) ?? [])[1] ?? '');
  return { command: value('command'), args: value('args'), enabled: !/^\s*enabled\s*=\s*false/m.test(table) };
}

/**
 * run(command, args, { timeoutMs }) -> Promise<{ code, stdout, stderr }>: starts 'claude' or 'codex' as the user's
 * terminal would find it, without a shell, in the home folder; code is null if there is none or it took too long.
 */
export function createEntries({ home, env = {}, dir, run, now = Date.now }) {
  const settings = createClaudeSettings({ home, env, now });
  const { nice } = settings;
  const script = path.join(dir, SCRIPT);
  const at = (value, otherwise) => (value?.trim() && path.isAbsolute(value.trim()) ? value.trim() : otherwise);
  const folders = {
    'claude-code': at(env.CLAUDE_CONFIG_DIR, path.join(home, '.claude')),
    codex: at(env.CODEX_HOME, path.join(home, '.codex')),
    'gemini-cli': path.join(at(env.GEMINI_CLI_HOME, home), '.gemini'),
  };
  const files = {
    'claude-code': path.join(at(env.CLAUDE_CONFIG_DIR, home), '.claude.json'),
    codex: path.join(folders.codex, 'config.toml'),
    'gemini-cli': path.join(folders['gemini-cli'], 'settings.json'),
  };
  const argsFor = (tool) => [script, tool];

  const installed = (tool) => {
    try {
      return fs.statSync(folders[tool]).isDirectory();
    } catch {
      return tool === 'claude-code' && fs.existsSync(files[tool]);
    }
  };

  /** 'none' | 'ours' | 'damaged' (runs our script, but not as we wrote it) | 'off' (ours, switched off) | 'other' */
  function judge(tool, entry) {
    if (entry === null || entry === undefined) return 'none';
    const args = Array.isArray(entry.args) ? entry.args : [];
    // Also that of another home folder: settings move from Mac to Mac.
    const runsUs = entry.command === SHELL && typeof args[0] === 'string' && (args[0] === script || args[0].endsWith(`/.edgemeter/${SCRIPT}`));
    if (!runsUs) return 'other';
    if (args.length !== 2 || args[0] !== script || args[1] !== tool) return 'damaged';
    return entry.enabled === false ? 'off' : 'ours';
  }

  const memory = new Map(); // tool -> { stamp, kind }: ~/.claude.json can be megabytes, and it holds more than our business
  function look(tool) {
    const file = files[tool];
    let stamp;
    try {
      const s = fs.statSync(file);
      stamp = `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}`;
    } catch (err) {
      return err.code === 'ENOENT' ? 'none' : 'unreadable';
    }
    const old = memory.get(tool);
    if (old?.stamp === stamp) return old.kind;
    let kind;
    try {
      const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      if (tool === 'codex') kind = judge(tool, codexEntry(text));
      else {
        const servers = text.trim() ? JSON.parse(text)?.mcpServers : undefined;
        kind = judge(tool, isObj(servers) && Object.hasOwn(servers, NAME) ? servers[NAME] ?? {} : null);
      }
    } catch {
      kind = 'unreadable';
    }
    memory.set(tool, { stamp, kind });
    return kind;
  }

  const taken = (tool) => new Refusal(`${NAMES[tool]} already has an MCP server called "${NAME}" that is not from EdgeMeter, so nothing was changed.`);
  const unreadable = (tool) => new Refusal(`${nice(files[tool])} cannot be read or has a mistake in it, so nothing was changed.`);

  async function call(tool, args) {
    const answer = await run(COMMAND[tool], args, { timeoutMs: RUN_MS });
    if (typeof answer?.code !== 'number') throw new Refusal(`The command "${COMMAND[tool]}" was not found or did not answer, so nothing was changed.`);
    return answer;
  }

  /** What is there right now, from the best source: before every change. */
  async function lookClosely(tool) {
    memory.delete(tool);
    if (tool !== 'codex') return look(tool);
    const { code, stdout, stderr } = await call(tool, ['mcp', 'get', NAME, '--json']);
    if (code !== 0) {
      if (/No MCP server named/.test(`${stderr}${stdout}`)) return 'none';
      throw unreadable(tool);
    }
    try {
      const { transport, enabled } = JSON.parse(stdout);
      return judge(tool, { command: transport?.command, args: transport?.args, enabled });
    } catch {
      throw unreadable(tool);
    }
  }

  /** Gemini CLI only: one member of settings.json, the rest stays as written. */
  function edit(tool, change) {
    const was = settings.read(files[tool]);
    const servers = was.value.mcpServers;
    if (servers !== undefined && !isObj(servers)) throw unreadable(tool);
    const value = structuredClone(was.value);
    const text = change(was.empty ? '{}\n' : was.text, value);
    settings.verify(was, text, value);
    if (was.text !== null) {
      settings.prepareFolder();
      const stem = path.join(settings.dir, `gemini-settings.backup-${new Date(now()).toISOString().replace(/\.\d+Z$/, '').replace(/\D/g, '-')}`);
      try {
        let copy = `${stem}.json`;
        for (let n = 2; fs.existsSync(copy); n += 1) copy = `${stem}-${n}.json`;
        writeFileAtomic(copy, was.text, { mode: 0o600 });
      } catch (err) {
        throw new Refusal(`A copy of ${nice(was.file)} could not be made (${err.code}), so nothing was changed.`);
      }
    }
    settings.write(was, text);
  }

  const add = (tool) => {
    if (tool === 'claude-code') return call(tool, ['mcp', 'add', '--scope', 'user', NAME, '--', SHELL, ...argsFor(tool)]);
    if (tool === 'codex') return call(tool, ['mcp', 'add', NAME, '--', SHELL, ...argsFor(tool)]);
    return edit(tool, (text, value) => {
      const entry = { command: SHELL, args: argsFor(tool) };
      value.mcpServers = { ...value.mcpServers, [NAME]: entry };
      return setPath(text, ['mcpServers', NAME], entry);
    });
  };
  const remove = (tool) => {
    if (tool === 'claude-code') return call(tool, ['mcp', 'remove', '--scope', 'user', NAME]);
    if (tool === 'codex') return call(tool, ['mcp', 'remove', NAME]);
    return edit(tool, (text, value) => {
      delete value.mcpServers[NAME];
      if (!Object.keys(value.mcpServers).length) delete value.mcpServers;
      return removePath(text, ['mcpServers', NAME]);
    });
  };

  return {
    files, installed, look,
    async connect(tool) {
      if (!installed(tool)) throw new Refusal(`${NAMES[tool]} was not found on this Mac. Use it once, then try again.`);
      const there = await lookClosely(tool);
      if (there === 'ours') return;
      if (there === 'other') throw taken(tool);
      if (there === 'unreadable') throw unreadable(tool);
      if (there !== 'none') await remove(tool); // our own entry, of an earlier time
      await add(tool);
      if (await lookClosely(tool) !== 'ours') throw new Refusal(`${NAMES[tool]} did not accept the entry.`);
    },
    /** false: there was nothing of ours. */
    async disconnect(tool) {
      if (!installed(tool)) return false;
      const there = await lookClosely(tool);
      if (there === 'unreadable') throw unreadable(tool);
      if (there === 'none' || there === 'other') return false;
      await remove(tool);
      const left = await lookClosely(tool);
      if (left !== 'none' && left !== 'other') throw new Refusal(`${NAMES[tool]} did not remove the entry.`);
      return true;
    },
  };
}
