// The MCP servers of Claude Code. Measured with 2.1.358 (Linux):
//   - ~/.claude.json: `mcpServers` for all projects, projects[folder].mcpServers for one, <folder>/.mcp.json shared with others,
//     and those of plugins, called "plugin:<plugin>:<server>".
//   - Its own switch ("Disable in this project" in /mcp) is projects[folder].disabledMcpServers, a list of names. The same names
//     in a settings file do nothing. folder: the root of the main checkout, also for subfolders and worktrees; without git the
//     folder in which it was started. There is no switch for all projects at once.
//   - Claude Code writes the file all the time, a new one by renaming, each time while it holds the folder ~/.claude.json.lock
//     (that name also if the file is a link).
//     It reads the file again before it changes something: a running session kept what was written from outside. It waits for
//     the lock of somebody else. A running session does not start or stop servers because of the file; the next one does.
//   - Each attempt to connect is in <cache>/claude-cli-nodejs/<folder>/mcp-logs-<server>/<time>.jsonl. They can contain what a
//     server printed, so only the kind of event is taken from there.
//   - `claude mcp list` starts the servers, but none of .mcp.json that the user has not approved, and none in a folder
//     that is not trusted.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { getPath, raw, setPath } from '../main/json-edit.js';
import { addElement, removeElement } from '../permissions/json-array.js';
import { rootOf } from '../permissions/rules.js';
import { isFolder, isObj, keepCopy, own, readJson, serversIn, strings, whatIs } from './config-files.js';

const PROJECTS = 40;
const CHECKS = 5;
const CHECK_MS = 60_000;
const LOCK_TRIES = 25;
const LOCK_MS = 100;
const TAIL = 256 * 1024;
const FAILED = [
  [/^ENOENT$/, 'Its program was not found.'],
  [/^(?:ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNRESET|ETIMEDOUT)$/, 'The address cannot be reached.'],
  [/^CONNECTION_CLOSED$/, 'It ended right after it was started.'],
  [/^ENDPOINT_NOT_FOUND$/, 'There is no MCP server at this address.'],
  [/^E?ACCES$/, 'Its program may not be started.'],
];
const dashed = (s) => s.replace(/[^A-Za-z0-9]/g, '-');

/** The last thing that a log says about connecting: { state, message, seenAt } | null */
export function lastEvent(text, folder) {
  for (const line of text.split('\n').reverse()) {
    if (!/Successfully connected|dial_failed|Authentication required for|cached needs-auth/.test(line)) continue;
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    // Different folders can have the same name with dashes.
    if (typeof e?.cwd !== 'string' || (e.cwd !== folder && !e.cwd.startsWith(`${folder}/`))) continue;
    const seenAt = Date.parse(e.timestamp) || null;
    const said = typeof e.debug === 'string' ? e.debug : '';
    if (/^Successfully connected/.test(said)) return { state: 'on', message: null, seenAt };
    if (/^Authentication required for|^Skipping connection \(cached needs-auth/.test(said)) return { state: 'signin', message: 'Sign in with /mcp in Claude Code.', seenAt };
    if (e.event !== 'dial_failed') continue;
    const code = /^Connection failed \(([A-Z_]+|\d{3})\)/.exec(e.error)?.[1] ?? '';
    const message = /^\d/.test(code) ? `It answered with error ${code}.` : FAILED.find(([re]) => re.test(code))?.[1] ?? 'Claude Code could not connect to it.';
    return { state: 'trouble', message, seenAt };
  }
  return null;
}

function tailOf(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    const { size } = fs.fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, TAIL));
    return buffer.toString('utf8', 0, fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length));
  } catch {
    return '';
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

export function createClaude({ home, env = {}, run, now = Date.now, platform = process.platform, wait = (ms) => new Promise((r) => { setTimeout(r, ms); }) }) {
  const settings = createClaudeSettings({ home, env, now });
  const configured = env.CLAUDE_CONFIG_DIR?.trim();
  const base = configured && path.isAbsolute(configured) ? configured : null;
  const file = path.join(base ?? home, '.claude.json');
  const folder = base ?? path.join(home, '.claude');
  const cache = path.join(platform === 'darwin' ? path.join(home, 'Library/Caches') : env.XDG_CACHE_HOME || path.join(home, '.cache'), 'claude-cli-nodejs');

  function seen(project, name) {
    const box = path.join(cache, dashed(project), `mcp-logs-${dashed(name)}`);
    let files;
    try {
      files = fs.readdirSync(box).filter((f) => f.endsWith('.jsonl')).sort().slice(-3).reverse();
    } catch {
      return null;
    }
    for (const f of files) {
      const found = lastEvent(tailOf(path.join(box, f)), project);
      if (found) return found;
    }
    return null;
  }

  /** [{ key, name, entry, project }]: the servers of the plugins that are installed. */
  function plugins() {
    const list = [];
    for (const [id, places] of Object.entries(own(readJson(path.join(folder, 'plugins/installed_plugins.json')), 'plugins') ?? {})) {
      for (const place of Array.isArray(places) ? places : []) {
        if (typeof place?.installPath !== 'string' || !path.isAbsolute(place.installPath)) continue;
        const plugin = id.split('@')[0];
        const at = (f) => readJson(path.join(place.installPath, f));
        const shared = at('.mcp.json');
        const named = own(at('.claude-plugin/plugin.json'), 'mcpServers');
        const inFile = typeof named === 'string' && !named.split('/').includes('..') ? at(named) : isObj(named) ? named : null;
        for (const [name, entry] of [shared, inFile].flatMap((v) => serversIn(own(v, 'mcpServers') ?? v))) {
          const key = `plugin:${plugin}:${name}`;
          if (!list.some((p) => p.key === key && p.project === (place.projectPath ?? null))) list.push({ id, key, name: plugin === name ? name : `${plugin}: ${name}`, entry, project: place.projectPath ?? null });
        }
      }
    }
    return list;
  }

  function look() {
    const all = readJson(file);
    if (!all) return { problem: `${settings.nice(file)} cannot be read or has a mistake in it.` };
    const user = serversIn(all.mcpServers);
    const added = plugins();
    const userSettings = readJson(path.join(folder, 'settings.json')) ?? {};
    const projects = [];
    const byUse = Object.entries(isObj(all.projects) ? all.projects : {}).filter(([p, e]) => isObj(e) && path.isAbsolute(p))
      .sort(([, a], [, b]) => (Number(b.lastStartTime) || 0) - (Number(a.lastStartTime) || 0));
    for (const [p, entry] of byUse) {
      if (projects.length >= PROJECTS) break;
      if (!isFolder(p) || rootOf(p) !== p) continue; // the switch of a subfolder has no effect
      const layers = [userSettings, readJson(path.join(p, '.claude/settings.json')) ?? {}, readJson(path.join(p, '.claude/settings.local.json')) ?? {}];
      const named = (key, from = layers) => new Set([...from, entry].flatMap((l) => strings(l[key])));
      const denied = new Set(layers.flatMap((l) => (Array.isArray(l.deniedMcpServers) ? l.deniedMcpServers.map((d) => d?.serverName) : [])));
      const approved = named('enabledMcpjsonServers');
      const approvesAll = [...layers, entry].some((l) => l.enableAllProjectMcpServers === true);
      const rejected = named('disabledMcpjsonServers');
      const off = new Set(strings(entry.disabledMcpServers));
      const enabled = (id) => layers.map((l) => own(l.enabledPlugins, id)).findLast((v) => v !== undefined) === true;

      const servers = new Map(); // the nearest one wins
      const add = (scope, key, name, value) => {
        if (servers.has(key)) return;
        const s = { key, name, ...whatIs(value), scope, state: 'on', message: null, seenAt: null, switchable: true, why: null };
        const fixed = (state, why) => Object.assign(s, { state, switchable: false, why });
        if (denied.has(key)) fixed('off', 'Blocked by "deniedMcpServers" in the settings of Claude Code.');
        else if (scope === 'shared' && rejected.has(key)) fixed('off', 'You have rejected it in Claude Code. "claude mcp reset-project-choices" makes it ask again.');
        else if (scope === 'shared' && !approvesAll && !approved.has(key)) fixed('unapproved', 'Claude Code asks you about it when you start it in this project.');
        else if (off.has(key)) s.state = 'off';
        else Object.assign(s, seen(p, key));
        servers.set(key, s);
      };
      for (const [name, value] of serversIn(entry.mcpServers)) add('project', name, name, value);
      for (const [name, value] of serversIn(own(readJson(path.join(p, '.mcp.json')), 'mcpServers'))) add('shared', name, name, value);
      for (const [name, value] of user) add('user', name, name, value);
      for (const x of added) if ((x.project === null || x.project === p) && enabled(x.id)) add('plugin', x.key, x.name, x.entry);
      if (servers.size) projects.push({ path: p, trusted: entry.hasTrustDialogAccepted === true, servers: [...servers.values()] });
    }
    // For all projects there is no switch; the state is what was seen last in any of them.
    const general = (key, scope) => {
      const last = projects.flatMap((p) => p.servers).filter((s) => s.key === key && s.scope === scope && s.seenAt).sort((x, y) => y.seenAt - x.seenAt)[0];
      return { scope, state: last?.state ?? 'on', message: last?.message ?? null, seenAt: last?.seenAt ?? null, switchable: false, why: 'Claude Code switches servers for each project.' };
    };
    return {
      projects,
      servers: [
        ...user.map(([name, value]) => ({ key: name, name, ...whatIs(value), ...general(name, 'user') })),
        ...added.filter((x) => x.project === null && own(userSettings.enabledPlugins, x.id) === true).map((x) => ({ key: x.key, name: x.name, ...whatIs(x.entry), ...general(x.key, 'plugin') })),
      ],
    };
  }

  /** Holds the lock of Claude Code while `work` runs, which has to be synchronous. */
  async function locked(work) {
    const lock = `${file}.lock`;
    for (let n = 0; ; n += 1) {
      try {
        fs.mkdirSync(lock);
        break;
      } catch (err) {
        if (err.code !== 'EEXIST') throw new Refusal(`${settings.nice(file)} is write-protected, so EdgeMeter left it alone.`);
        if (n >= LOCK_TRIES) throw new Refusal('Claude Code is writing its settings. Try again in a moment.');
      }
      await wait(LOCK_MS);
    }
    try {
      return work();
    } finally {
      try {
        fs.rmdirSync(lock);
      } catch { /* somebody took it away */ }
    }
  }

  return {
    tool: 'claude-code',
    found: () => isFolder(folder) || fs.existsSync(file),
    read: look,

    set: ({ project, key, enabled }) => locked(() => {
      const was = settings.read(file);
      const entry = own(was.value.projects, project);
      if (!isObj(entry) || (entry.disabledMcpServers !== undefined && !Array.isArray(entry.disabledMcpServers))) throw new Refusal(`EdgeMeter does not understand this project in ${settings.nice(file)}, so it left it alone.`);
      const at = ['projects', project, 'disabledMcpServers'];
      const list = [...entry.disabledMcpServers ?? []];
      if (list.includes(key) === !enabled) return;
      let text;
      if (!enabled) {
        const old = getPath(was.text, at);
        text = setPath(was.text, at, old === null ? [key] : raw(addElement(old, key)));
        list.push(key);
      } else {
        ({ text } = was);
        for (let n = list.length - 1; n >= 0; n -= 1) {
          if (list[n] !== key) continue;
          text = setPath(text, at, raw(removeElement(getPath(text, at), n)));
          list.splice(n, 1);
        }
      }
      const next = { ...was.value, projects: { ...was.value.projects, [project]: { ...entry, disabledMcpServers: list } } };
      settings.verify(was, text, next);
      keepCopy(settings, 'claude-code', was.text, now());
      settings.write(was, text);
    }),

    /** Its own check, in as few folders as show every server once. What it prints is not looked at: it also logs. */
    async check() {
      const left = look().projects?.filter((p) => p.trusted) ?? [];
      const done = new Set();
      const places = [];
      for (const p of left) {
        const fresh = p.servers.filter((s) => !['off', 'unapproved'].includes(s.state)).map((s) => (['user', 'plugin'].includes(s.scope) ? s.key : `${p.path}\n${s.key}`)).filter((k) => !done.has(k));
        if (!fresh.length || places.length >= CHECKS) continue;
        fresh.forEach((k) => done.add(k));
        places.push(p.path);
      }
      if (!places.length) return 'There is nothing to check: no server is on in a project that Claude Code trusts.';
      for (const cwd of places) {
        const { code } = await run('claude', ['mcp', 'list'], { cwd, timeoutMs: CHECK_MS });
        if (typeof code !== 'number') throw new Refusal('Claude Code was not found or did not finish in time.');
        if (code !== 0) throw new Refusal('Claude Code could not check its servers.');
      }
      return null;
    },
  };
}
