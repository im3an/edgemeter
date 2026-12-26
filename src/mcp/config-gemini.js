// The MCP servers of Gemini CLI. Measured with 0.74.1 (Linux):
//   - `mcpServers` in ~/.gemini/settings.json for all projects, in <project>/.gemini/settings.json for one, and in extensions.
//   - Its switch is ~/.gemini/mcp-server-enablement.json: { "name in lower case": { "enabled": false } }. It counts for this name
//     in all projects. "gemini mcp disable" writes the same, but does not find any server in this version.
//     By its source (read, not measured) it reads the file again before each change of its own, and has no lock.
//   - In a folder that is not trusted no server is started. It keeps no log of its servers: trouble is known only after a check,
//     `gemini mcp list`, which starts them.

import path from 'node:path';
import fs from 'node:fs';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { removeMember, setMember } from '../main/json-edit.js';
import { isFolder, isObj, keepCopy, own, readJson, serversIn, strings, whatIs } from './config-files.js';

const CHECK_MS = 60_000;
const CHECKS = 5;
const idOf = (name) => name.toLowerCase().trim();

/** Folder rules of Gemini CLI: the longest one that fits counts. */
export function isTrusted(rules, folder) {
  let best = null;
  for (const [p, rule] of Object.entries(rules ?? {})) {
    const at = rule === 'TRUST_PARENT' ? path.dirname(p) : p;
    if ((folder === at || folder.startsWith(at.endsWith('/') ? at : `${at}/`)) && (!best || p.length > best.length)) best = p;
  }
  return best !== null && ['TRUST_FOLDER', 'TRUST_PARENT'].includes(rules[best]);
}

export function createGemini({ home, env = {}, run, now = Date.now }) {
  const settings = createClaudeSettings({ home, env: {}, now });
  const folder = path.join(path.isAbsolute(env.GEMINI_CLI_HOME || '') ? env.GEMINI_CLI_HOME : home, '.gemini');
  const at = (f) => path.join(folder, f);
  const switches = at('mcp-server-enablement.json');
  const checked = new Map(); // `${project}\n${name}`, project '' for those of all projects -> { state, message, seenAt }

  function look() {
    const user = readJson(at('settings.json'), { comments: true });
    if (!user) return { problem: `${settings.nice(at('settings.json'))} cannot be read or has a mistake in it.` };
    const off = readJson(switches);
    const free = user.security?.folderTrust?.enabled === false;
    const rules = readJson(at('trustedFolders.json'), { comments: true });

    const show = (project, scope, layers) => ([name, entry]) => {
      const s = { key: name, name, ...whatIs(entry), scope, state: scope === 'plugin' ? 'unknown' : 'on', message: null, seenAt: null, switchable: true, why: null };
      const listed = (key) => layers.map((l) => own(l.mcp, key)).filter(Array.isArray);
      const inList = (list) => strings(list).map(idOf).includes(idOf(name));
      if (!off) return { ...s, state: 'unknown', switchable: false, why: `${settings.nice(switches)} has a mistake in it.` };
      if (listed('excluded').some(inList) || listed('allowed').some((l) => !inList(l))) return { ...s, state: 'off', switchable: false, why: 'Blocked by "mcp" in the settings of Gemini CLI.' };
      if (own(off, idOf(name))?.enabled === false) return { ...s, state: 'off' };
      return { ...s, ...checked.get(`${project}\n${name}`) };
    };

    const projects = [];
    for (const p of Object.keys(own(readJson(at('projects.json')), 'projects') ?? {})) {
      if (!path.isAbsolute(p) || path.join(p, '.gemini') === folder || !isFolder(p)) continue;
      const trusted = free || isTrusted(rules, p);
      const inside = readJson(path.join(p, '.gemini/settings.json'), { comments: true }) ?? {};
      const servers = serversIn(inside.mcpServers).map(show(p, 'shared', [user, inside]))
        .map((s) => (trusted ? s : { ...s, state: 'unapproved', switchable: false, why: 'Gemini CLI does not trust this folder.' }));
      projects.push({ path: p, trusted, servers });
    }
    let extensions = [];
    try {
      extensions = fs.readdirSync(at('extensions'));
    } catch { /* none */ }
    const added = extensions.flatMap((x) => serversIn(own(readJson(at(`extensions/${x}/gemini-extension.json`)), 'mcpServers')));
    const mine = serversIn(user.mcpServers);
    return {
      projects: projects.filter((p) => p.servers.length),
      places: projects.filter((p) => p.trusted),
      servers: [...mine.map(show('', 'user', [user])), ...added.filter(([name]) => !mine.some(([m]) => m === name)).map(show('', 'plugin', [user]))],
    };
  }

  return {
    tool: 'gemini-cli',
    found: () => isFolder(folder),
    read: look,

    set({ key, enabled }) {
      const was = settings.read(switches);
      const id = idOf(key);
      const old = was.empty ? '{}\n' : was.text;
      if (enabled !== (own(was.value, id)?.enabled === false)) return;
      const next = { ...was.value };
      if (enabled) delete next[id];
      else next[id] = { enabled: false };
      const text = enabled ? removeMember(old, id) : setMember(old, id, { enabled: false });
      settings.verify(was, text, next);
      keepCopy(settings, 'gemini-cli', was.text, now());
      settings.write(was, text);
    },

    async check() {
      const { places, servers, problem } = look();
      if (problem) throw new Refusal(problem);
      const wanted = places.filter((p, i) => p.servers.length || i === 0).slice(0, CHECKS);
      if (!wanted.length) return 'There is nothing to check: Gemini CLI starts servers only in folders that you trust.';
      for (const p of wanted) {
        const { code, stdout, stderr } = await run('gemini', ['mcp', 'list'], { cwd: p.path, timeoutMs: CHECK_MS });
        if (typeof code !== 'number') throw new Refusal('Gemini CLI was not found or did not finish in time.');
        // "✓ name: …private… - Connected". Only for names that are known, only the last word.
        // eslint-disable-next-line no-control-regex
        const lines = `${stdout}\n${stderr}`.replace(/\u001b\[[\d;]*m/g, '').split(/\r?\n/);
        for (const [project, list] of [[p.path, p.servers], ['', servers]]) {
          for (const { key } of list) {
            const line = lines.find((l) => l.slice(2).startsWith(`${key}: `) || l.slice(2).startsWith(`${key} (from `));
            const said = / - (Connected|Disconnected)$/.exec(line ?? '')?.[1];
            if (said && !(project === '' && p.servers.some((s) => s.key === key))) checked.set(`${project}\n${key}`, { state: said === 'Connected' ? 'on' : 'trouble', message: said === 'Connected' ? null : 'Gemini CLI could not connect to it.', seenAt: now() });
          }
        }
      }
      return null;
    },
  };
}
