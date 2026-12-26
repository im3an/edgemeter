// The MCP servers of Codex. Measured with 0.180.0 (Linux):
//   - [mcp_servers.<name>] in ~/.codex/config.toml, for all projects, and in <project>/.codex/config.toml of trusted ones,
//     which goes on top of it. Its switch is `enabled` in the same table; a server with `enabled = false` is not started.
//   - A running session does not look at the file again. By its source (read, not measured) Codex writes a new file by renaming,
//     without a lock, and reads it again before each change of its own.
//   - The file of a project may be shared with others, so EdgeMeter does not change that one.
//   - It keeps no log of its servers that could be read: trouble is not known. `codex mcp list --json` starts nothing and says
//     only who has to sign in.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { isFolder, isObj, keepCopy, own, readText, serversIn, whatIs } from './config-files.js';
import { parseToml, setEnabled } from './config-toml.js';

const CHECK_MS = 30_000;

export function createCodex({ home, env = {}, run, now = Date.now }) {
  const settings = createClaudeSettings({ home, env: {}, now });
  const configured = env.CODEX_HOME?.trim();
  const folder = configured && path.isAbsolute(configured) ? configured : path.join(home, '.codex');
  const file = path.join(folder, 'config.toml');
  const signIn = new Map(); // name -> when it was seen
  const damaged = () => new Refusal(`${settings.nice(file)} cannot be read or has a mistake in it, so EdgeMeter left it alone.`);

  function look() {
    let config;
    try {
      config = parseToml(readText(file) ?? '').value;
    } catch {
      return { problem: `${settings.nice(file)} cannot be read or has a mistake in it.` };
    }
    const user = serversIn(config.mcp_servers);
    const show = (name, entry, more) => ({
      key: name, name, ...whatIs(entry), scope: 'user', message: null, seenAt: null, switchable: true, why: null, ...more,
      ...(entry.enabled === false ? { state: 'off' } : signIn.has(name) ? { state: 'signin', message: 'Sign in with "codex mcp login".', seenAt: signIn.get(name) } : { state: 'on' }),
    });
    const projects = [];
    for (const [p, entry] of serversIn(config.projects)) {
      if (entry.trust_level !== 'trusted' || !path.isAbsolute(p) || path.join(p, '.codex') === folder) continue;
      let shared;
      try {
        shared = serversIn(parseToml(readText(path.join(p, '.codex/config.toml')) ?? '').value.mcp_servers);
      } catch {
        continue;
      }
      const servers = shared.map(([name, value]) => show(name, { ...own(config.mcp_servers, name), ...value }, {
        scope: 'shared', switchable: false, why: 'It is in the file .codex/config.toml of the project, which others may share. "enabled" switches it there.',
      }));
      if (servers.length) projects.push({ path: p, servers });
    }
    return { projects, servers: user.map(([name, value]) => show(name, value)) };
  }

  return {
    tool: 'codex',
    found: () => isFolder(folder),
    read: look,

    set({ key, enabled }) {
      let was;
      try {
        const bytes = fs.readFileSync(file);
        const text = bytes.toString('utf8');
        if (!Buffer.from(text).equals(bytes)) throw new TypeError('not UTF-8');
        was = { file, target: fs.realpathSync(file), text, mode: fs.statSync(file).mode & 0o7777 };
        parseToml(text);
      } catch {
        throw damaged();
      }
      const text = setEnabled(was.text, key, enabled);
      if (text === null) throw new Refusal(`EdgeMeter did not find a safe place for this in ${settings.nice(file)}, so it left it alone. Write enabled = ${enabled} for this server there.`);
      if (text === was.text) return;
      keepCopy(settings, 'codex', was.text, now());
      settings.write(was, text);
    },

    async check() {
      const { code, stdout } = await run('codex', ['mcp', 'list', '--json'], { cwd: home, timeoutMs: CHECK_MS });
      if (typeof code !== 'number') throw new Refusal('Codex was not found or did not finish in time.');
      let list;
      try {
        list = JSON.parse(stdout);
      } catch { /* said below */ }
      if (code !== 0 || !Array.isArray(list)) throw new Refusal('Codex could not check its servers.');
      signIn.clear();
      for (const s of list) if (isObj(s) && typeof s.name === 'string' && s.auth_status === 'not_logged_in') signIn.set(s.name, now());
      return 'Codex only says which servers need you to sign in, not whether they work.';
    },
  };
}
