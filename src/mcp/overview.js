// Which MCP servers the coding tools use in which project, which have trouble, and a switch for each.
//
//   config-claude.js, config-codex.js, config-gemini.js   what was measured about each tool, reading and switching
//   config-toml.js, config-files.js                       TOML; what may be shown at all
//
// read() starts nothing and contacts nobody. Only check(), for a click, runs the tool's own command, which starts servers.
// Pages get ids that are random for each run of the app. Paths, arguments, variables, headers and addresses stay in here.

import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { Refusal } from '../main/claude-settings.js';
import { createClaude } from './config-claude.js';
import { createCodex } from './config-codex.js';
import { label } from './config-files.js';
import { createGemini } from './config-gemini.js';

const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };

/**
 * env: CLAUDE_CONFIG_DIR, CODEX_HOME, GEMINI_CLI_HOME. Pass {} for another home than the real one.
 * run(command, args, { cwd, timeoutMs }) -> Promise<{ code, stdout, stderr }>: finds the tool as the user's terminal would, starts
 * it without a shell; code is null if there is none or it took too long.
 */
export function createMcpOverview({ home = os.homedir(), env = {}, run, log = () => {}, now = Date.now, platform = process.platform, wait } = {}) {
  const tools = [createClaude, createCodex, createGemini].map((create) => create({ home, env, run, now, platform, wait }));
  const ids = new Map();         // what it is -> id
  const refs = new Map();        // id -> { tool, project, key, name }
  const checks = new Map();      // tool -> Promise
  let queue = Promise.resolve(); // one change after the other
  let stopped = false;

  function idFor(ref) {
    const what = JSON.stringify([ref.tool, ref.project, ref.key]);
    if (!ids.has(what)) ids.set(what, crypto.randomUUID());
    refs.set(ids.get(what), ref);
    return ids.get(what);
  }
  const failure = (err, what) => {
    if (err instanceof Refusal) return err.message;
    log(`mcp overview: ${what} (${err?.code ?? err?.name})`); // never the message: it can quote a file
    return 'That did not work.';
  };
  function look(t) {
    try {
      return t.read();
    } catch (err) {
      return { problem: failure(err, `read ${t.tool}`) };
    }
  }

  function read() {
    return {
      tools: tools.map((t) => {
        const found = t.found();
        const { projects = [], servers = [], problem = null } = found ? look(t) : {};
        const show = (project) => ({ key, name, kind, target, scope, state, message, seenAt, switchable, why }) => (
          { id: idFor({ tool: t.tool, project, key, name: label(name) }), name: label(name), kind, target, scope, state, message, seenAt, switchable, why });
        return {
          tool: t.tool,
          found,
          message: problem,
          projects: projects.map((p) => ({
            id: idFor({ tool: t.tool, project: p.path, key: null }), name: p.path === home ? 'Home folder' : label(path.basename(p.path)), servers: p.servers.map(show(p.path)),
          })),
          servers: servers.map(show(null)),
        };
      }),
    };
  }

  /** tool may be left out: the ids say it. project: null for a server of all projects. */
  async function change({ project = null, server, enabled } = {}) {
    const ref = refs.get(server);
    const place = project === null ? null : refs.get(project);
    if (!ref || ref.key === null || typeof enabled !== 'boolean' || (project !== null && place?.key !== null) || (place?.project ?? null) !== ref.project || (place && place.tool !== ref.tool)) {
      return { ok: false, message: 'This server is not there any more.' };
    }
    const t = tools.find((x) => x.tool === ref.tool);
    const current = look(t); // as it is now, not as the page has seen it
    const list = ref.project === null ? current.servers : current.projects?.find((p) => p.path === ref.project)?.servers;
    const present = list?.find((s) => s.key === ref.key);
    if (!present) return { ok: false, message: current.problem ?? 'This server is not there any more.' };
    if (!present.switchable) return { ok: false, message: present.why };
    try {
      await t.set({ project: ref.project, key: ref.key, enabled });
    } catch (err) {
      return { ok: false, message: failure(err, `switch ${ref.tool}`) };
    }
    const where = ref.tool === 'claude-code' ? ` in ${label(path.basename(ref.project))}` : ' in all projects';
    return { ok: true, message: `${ref.name} is ${enabled ? 'on' : 'off'}${where}. Sessions of ${NAMES[ref.tool]} that are already running stay as they are.` };
  }

  return {
    read,

    /** Starts the servers of the user's own configuration: only for a click, after saying so. */
    async check(tool) {
      const t = tools.find((x) => x.tool === tool);
      if (!t || stopped || !t.found()) return { ok: false, message: 'This tool was not found.', mcp: read() };
      if (!checks.has(tool)) {
        checks.set(tool, (async () => {
          try {
            return { ok: true, message: await t.check() };
          } catch (err) {
            return { ok: false, message: failure(err, `check ${tool}`) };
          } finally {
            checks.delete(tool);
          }
        })());
      }
      return { ...await checks.get(tool), mcp: read() };
    },

    set(wanted) {
      const result = queue.then(() => (stopped ? { ok: false, message: 'EdgeMeter is closing.' } : change(wanted ?? {})));
      queue = result.catch(() => {});
      return result.then((r) => ({ ...r, mcp: read() }));
    },

    stop() {
      stopped = true;
    },
  };
}
