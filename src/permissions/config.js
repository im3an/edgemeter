// Enters our hook into the settings of Claude Code, Codex and Gemini CLI, and takes it out again.
//
// Files of the user, so: only on an explicit click, and only entries that we have written ourselves; a copy first; one step, to the real file behind a link; text around
// our entry stays byte for byte (json-edit.js); whatever is not understood is left alone with a sentence that says why.
// Everything between reading and writing is synchronous, so the status line editor of the same file cannot get in between.
//
//   Claude Code  settings.json   hooks.PermissionRequest   seconds
//   Codex        hooks.json      hooks.PermissionRequest   seconds
//   Gemini CLI   settings.json   hooks.Notification        milliseconds
//
// Codex: remembers the user's trust by the *position* of a hook ("…/hooks.json:permission_request:0:0"). So our entry goes
// to the end, and when others have come after it, an empty group stays in its place; otherwise their trust would be void
// and Codex would silently stop running them. Hooks in config.toml count as well as hooks.json; both run.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { getPath, raw as asWritten, removePath, setPath } from '../main/json-edit.js';
import { writeFileAtomic } from '../main/store.js';
import { elements, replaceElement, addElement, removeElement } from './json-array.js';
import { FORMER, HIDING, TOOLS, WAIT, commandFor, removeOldScript } from './script.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const EVENT = { 'claude-code': 'PermissionRequest', codex: 'PermissionRequest', 'gemini-cli': 'Notification' };

/** What we write. The tool's own limit is a little longer than ours, so that ours is the one that ends it. */
export const HANDLERS = {
  'claude-code': { type: 'command', command: commandFor('claude-code'), timeout: WAIT['claude-code'] + 10 },
  codex: { type: 'command', command: commandFor('codex'), timeout: WAIT.codex + 10, statusMessage: 'Waiting for your answer in EdgeMeter' },
  'gemini-cli': { type: 'command', name: 'edgemeter', command: commandFor('gemini-cli'), timeout: 4000 },
};
/** Ours is exactly what we have written once, to the letter. Whatever the user has made of it is theirs. */
const isOurs = (tool, handler) => isObj(handler) && typeof handler.command === 'string'
  && (handler.command === HANDLERS[tool].command || FORMER[tool].includes(crypto.createHash('sha256').update(handler.command).digest('hex')));
const TRACE = /\.edgemeter\/(run\/ask\.sock|permission\.sh)/;

/** As Codex computes it (codex-rs/hooks/src/engine/discovery.rs, hook_hash): SHA-256 of the entry with sorted keys. */
export function codexHash({ command, timeout, statusMessage }, matcher, event = 'permission_request') {
  const hook = { async: false, command, ...(statusMessage === undefined ? {} : { statusMessage }), timeout, type: 'command' };
  return `sha256:${crypto.createHash('sha256').update(JSON.stringify({ event_name: event, hooks: [hook], ...(matcher === undefined ? {} : { matcher }) })).digest('hex')}`;
}

const readText = (file) => {
  try {
    return fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : '';
  } catch {
    return '';
  }
};
const readObject = (file) => {
  try {
    const value = JSON.parse(readText(file));
    return isObj(value) ? value : {};
  } catch {
    return {};
  }
};

/** env: CLAUDE_CONFIG_DIR and CODEX_HOME are read. Pass {} for another home than the real one. system: root of /etc and /Library. */
export function createConfig({ home, env = {}, now = Date.now, system = '/', platform = process.platform }) {
  const settings = createClaudeSettings({ home, env, now });
  const { dir, nice } = settings;
  const codexHome = env.CODEX_HOME?.trim();
  const files = {
    'claude-code': settings.defaultFile,
    codex: path.join(codexHome && path.isAbsolute(codexHome) ? codexHome : path.join(home, '.codex'), 'hooks.json'),
    'gemini-cli': path.join(home, '.gemini', 'settings.json'),
  };
  const installed = (tool) => {
    try {
      return fs.statSync(path.dirname(files[tool])).isDirectory();
    } catch {
      return false;
    }
  };

  /** The groups of our event as they are, with the places of our entries: [{ group, handler }]. */
  function look(tool, was) {
    const strange = () => new Refusal(`EdgeMeter does not understand the "hooks" in ${nice(was.file)}, so it left them alone.`);
    const { hooks } = was.value;
    if (hooks !== undefined && !isObj(hooks)) throw strange();
    const groups = hooks?.[EVENT[tool]];
    if (groups !== undefined && !Array.isArray(groups)) throw strange();
    const places = [];
    let others = false;         // somebody else's entry that uses EdgeMeter
    (groups ?? []).forEach((group, g) => {
      if (Array.isArray(group?.hooks)) group.hooks.forEach((handler, h) => {
        if (isOurs(tool, handler)) places.push({ group: g, handler: h });
        else if (TRACE.test(handler?.command)) others = true;
      });
    });
    return { groups: groups ?? [], places, others };
  }
  const same = (a, b) => isObj(a) && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every((k) => a[k] === b[k]);
  /** Exactly one entry of ours, as we write it, for all tools of the program. */
  function intact(tool, { groups, places }) {
    if (places.length !== 1) return false;
    const group = groups[places[0].group];
    return same(group.hooks[places[0].handler], HANDLERS[tool]) && [undefined, '', '*'].includes(group.matcher);
  }

  function managed() {
    const folder = platform === 'darwin' ? 'Library/Application Support/ClaudeCode' : 'etc/claude-code';
    const root = path.join(system, folder);
    let more = [];
    try {
      more = fs.readdirSync(path.join(root, 'managed-settings.d')).filter((f) => f.endsWith('.json')).sort().map((f) => path.join('managed-settings.d', f));
    } catch { /* there are none */ }
    return ['managed-settings.json', ...more].reduce((all, f) => ({ ...all, ...readObject(path.join(root, f)) }), {});
  }

  /** What keeps a correct entry from working, or what the user still has to do; null if nothing is known. */
  function noteFor(tool, was, found) {
    const name = NAMES[tool];
    if (tool === 'claude-code') {
      const rules = managed();
      if (rules.disableAllHooks === true || rules.allowManagedHooksOnly === true) return `Your organization has switched off hooks of your own in ${name}, so it will ask only in the terminal.`;
      if (was.value.disableAllHooks === true) return `Hooks are switched off in ${nice(was.file)} ("disableAllHooks"), so ${name} asks only in the terminal.`;
      return null;
    }
    if (tool === 'gemini-cli') {
      const config = was.value.hooksConfig;
      if (config?.enabled === false) return `Hooks are switched off in ${nice(was.file)} ("hooksConfig").`;
      if (Array.isArray(config?.disabled) && config.disabled.includes(HANDLERS[tool].name)) return `The hook is switched off in ${nice(was.file)} ("hooksConfig.disabled").`;
      return 'Gemini CLI takes answers only in the terminal. EdgeMeter tells you when it is waiting.';
    }
    const toml = readText(path.join(path.dirname(was.file), 'config.toml'));
    if (/^\s*allow_managed_hooks_only\s*=\s*true/m.test(readText(path.join(system, 'etc/codex/requirements.toml')))) return `Your organization has switched off hooks of your own in ${name}, so it will ask only in the terminal.`;
    if (/^\s*(features\.)?(codex_)?hooks\s*=\s*false/m.test(toml)) return 'Hooks are switched off in the config.toml of Codex, so it asks only in the terminal.';
    if (!found) return null;
    const trust = trustOf(was, found, toml);
    if (trust === 'off') return 'The hook is switched off in Codex. Open Codex, type /hooks and switch it on.';
    if (trust === 'changed') return 'The hook has changed, so Codex does not run it until you trust it again: open Codex, type /hooks and trust the hook of EdgeMeter.';
    if (trust !== 'yes') return 'One more step: open Codex, type /hooks and trust the hook of EdgeMeter. Codex does not run it before.';
    return null;
  }

  /** What Codex has written down about our entry in config.toml: 'yes' | 'no' | 'changed' | 'off'. */
  function trustOf(was, { groups, places }, toml) {
    const place = places[0];
    const group = groups[place.group];
    const end = `:permission_request:${place.group}:${place.handler}`;
    // Codex may know the folder under its real name.
    const keys = [was.file, was.target].map((f) => JSON.stringify(`${f}${end}`).slice(1, -1));
    const lines = toml.split(/\r?\n/);
    const at = lines.findLastIndex((l) => /^\s*\[hooks\.state\./.test(l) && keys.some((k) => l.includes(k)));
    if (at < 0) return 'no';
    const next = lines.findIndex((l, i) => i > at && /^\s*\[/.test(l));
    const table = lines.slice(at + 1, next < 0 ? undefined : next).join('\n');
    if (/^\s*enabled\s*=\s*false/m.test(table)) return 'off';
    return table.includes(codexHash(group.hooks[place.handler], group.matcher)) ? 'yes' : table.includes('trusted_hash') ? 'changed' : 'no';
  }

  function status(tool) {
    const name = NAMES[tool];
    if (!installed(tool)) return { state: 'missing', message: `${name} was not found on this Mac.`, note: null };
    let was;
    let found;
    try {
      was = settings.read(files[tool]);
      found = look(tool, was);
    } catch (err) {
      const ours = TRACE.test(readText(files[tool]));
      return { state: ours ? 'broken' : 'off', message: ours ? `The connection to ${name} is broken.` : `${name} asks only in the terminal.`, note: err instanceof Refusal ? err.message : null };
    }
    const others = found.others ? `${nice(was.file)} has another entry that uses EdgeMeter. EdgeMeter did not write it like this, so it leaves it alone.` : null;
    if (!found.places.length) return { state: 'off', message: `${name} asks only in the terminal.`, note: others };
    if (!intact(tool, found)) {
      const again = tool === 'codex' ? 'Connect again to repair it; Codex then asks you to trust it again.' : 'Connect again to repair it.';
      return { state: 'broken', message: `The entry in ${nice(was.file)} is from another version of EdgeMeter or was changed. ${again}`, note: others };
    }
    return { state: 'on', message: tool === 'gemini-cli' ? `${name} tells EdgeMeter when it waits for you.` : `${name} asks here too.`, note: noteFor(tool, was, found) ?? others };
  }

  function backUp(tool, was) {
    if (tool === 'claude-code') return settings.backUp(was);
    if (was.text === null) return undefined;
    settings.prepareFolder();
    const stamp = new Date(now()).toISOString().replace(/\.\d+Z$/, '').replace(/\D/g, '-');
    const stem = path.join(dir, `${tool === 'codex' ? 'codex-hooks' : 'gemini-settings'}.backup-${stamp}`);
    try {
      let file = `${stem}.json`;
      for (let n = 2; fs.existsSync(file); n += 1) file = `${stem}-${n}.json`;
      writeFileAtomic(file, was.text, { mode: 0o600 });
    } catch (err) {
      throw new Refusal(`A copy of ${nice(was.file)} could not be made (${err.code}), so nothing was changed.`);
    }
    return undefined;
  }

  /** groups -> new groups, once as values and once as text, which have to agree. */
  function change(tool, was, edit) {
    const at = ['hooks', EVENT[tool]];
    let text = was.empty ? '{}\n' : was.text;
    const value = structuredClone(was.value);
    const list = structuredClone(value.hooks?.[EVENT[tool]] ?? []);
    const next = edit(list, getPath(text, at) ?? '[]');
    if (next.list.length) {
      text = getPath(text, at) === null ? setPath(text, at, next.list) : setPath(text, at, asWritten(next.text));
      value.hooks = { ...value.hooks, [EVENT[tool]]: next.list };
    } else {
      text = removePath(text, at);
      if (value.hooks) {
        delete value.hooks[EVENT[tool]];
        if (!Object.keys(value.hooks).length) delete value.hooks;
      }
    }
    settings.verify(was, text, value);
    backUp(tool, was);
    settings.write(was, text);
  }

  function connect(tool) {
    const name = NAMES[tool];
    if (!installed(tool)) throw new Refusal(`${name} was not found on this Mac. Use it once, then try again.`);
    const was = settings.read(files[tool]);
    const found = look(tool, was);
    settings.prepareFolder();
    const fine = intact(tool, found);
    if (!fine) {
      change(tool, was, (list, text) => {
        // Repairs in place; what else the user keeps in the same group stays there.
        let out = text;
        for (const p of [...found.places].reverse()) ({ list, text: out } = takeOut(list, out, p, tool === 'codex'));
        const fresh = { hooks: [HANDLERS[tool]] };
        const hole = tool === 'codex' ? list.findIndex((g) => isObj(g) && Object.keys(g).length === 1 && Array.isArray(g.hooks) && !g.hooks.length) : -1;
        if (hole >= 0) return { list: list.with(hole, fresh), text: replaceElement(out, hole, fresh) };
        return { list: [...list, fresh], text: addElement(out, fresh) };
      });
    }
    removeOldScript(dir);
    if (tool === 'codex' && !fine) return `${name} is connected. Now open Codex, type /hooks and trust the hook. Codex asks for that again whenever EdgeMeter changes it.`;
    return `${name} is connected.`;
  }

  /** keep: leave an empty group where others follow, see above. */
  function takeOut(list, text, { group, handler }, keep) {
    const hooks = list[group].hooks.toSpliced(handler, 1);
    const rest = { ...list[group], hooks };
    const alone = !hooks.length && Object.keys(rest).every((k) => k === 'hooks' || k === 'matcher');
    if (alone && !(keep && group < list.length - 1)) return { list: list.toSpliced(group, 1), text: removeElement(text, group) };
    if (alone) return { list: list.with(group, { hooks: [] }), text: replaceElement(text, group, { hooks: [] }) };
    const { start, end } = elements(text)[group];
    const inner = text.slice(start, end);
    const next = setPath(inner, ['hooks'], asWritten(removeElement(getPath(inner, ['hooks']), handler)));
    return { list: list.with(group, rest), text: text.slice(0, start) + next + text.slice(end) };
  }

  function disconnect(tool) {
    const name = NAMES[tool];
    if (installed(tool)) {
      const was = settings.read(files[tool]);
      const { places } = look(tool, was);
      if (places.length) {
        change(tool, was, (list, text) => {
          for (const p of [...places].reverse()) ({ list, text } = takeOut(list, text, p, tool === 'codex'));
          return { list, text };
        });
      }
    }
    // Sessions that are already running still call it; without the app listening the command does nothing.
    removeOldScript(dir);
    return `${name} asks only in the terminal again.`;
  }

  /** Every settings file that Codex may read for a session in cwd, and the plists of a device profile. */
  function codexFiles(cwd) {
    const own = path.dirname(files.codex);
    const tomls = (folder) => {
      try {
        return fs.readdirSync(folder).filter((f) => f.endsWith('.toml')).map((f) => path.join(folder, f));
      } catch {
        return [];
      }
    };
    const all = [...tomls(own), path.join(own, 'cloud-config-bundle-cache.json'), ...tomls(path.join(system, 'etc/codex'))];
    const profiles = path.join(system, 'Library/Managed Preferences');
    all.push(path.join(profiles, 'com.openai.codex.plist'), path.join(profiles, path.basename(home), 'com.openai.codex.plist'));
    if (cwd) {
      all.push(path.join(cwd, 'config.toml'));
      for (let at = cwd; ; at = path.dirname(at)) {
        all.push(...tomls(path.join(at, '.codex')));
        if (at === path.dirname(at)) break;
      }
    }
    return all;
  }
  const mentions = (text) => {
    const plain = text.replace(/\\(?:u([0-9a-f]{4})|U([0-9a-f]{8})|x([0-9a-f]{2}))/gi, (all, ...n) => {
      const code = parseInt(n[0] ?? n[1] ?? n[2], 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : all;
    });
    return HIDING.some((word) => new RegExp(`${word}(?!\\w)`).test(plain));
  };

  return {
    dir, files, status, connect, disconnect,
    /** Is anybody going to call? Decides whether the app listens. */
    wanted: () => TOOLS.some((tool) => {
      try {
        return look(tool, settings.read(files[tool])).places.length > 0;
      } catch {
        return TRACE.test(readText(files[tool])); // perhaps somebody is just writing it
      }
    }),
    /** Changes whenever one of the files does that status() depends on. */
    signature() {
      const etc = path.join(system, 'etc/codex/requirements.toml');
      return [...Object.values(files), path.join(path.dirname(files.codex), 'config.toml'), etc].map((file) => {
        try {
          const s = fs.statSync(file);
          return `${s.ino}:${s.size}:${s.mtimeMs}`;
        } catch {
          return fs.existsSync(path.dirname(file)) ? '-' : '';
        }
      }).join('|');
    },
    /**
     * Codex may leave a command's additional permissions out of what it tells the hook (off by default). The word anywhere
     * is enough, however it is written and whatever it is set to: seeing too much here only costs the buttons.
     */
    codexHidesPermissions: (cwd) => codexFiles(cwd).some((file) => {
      const text = readText(file);
      const packed = file.endsWith('.toml') ? [] : text.replace(/\s+/g, '').match(/[A-Za-z0-9+/]{24,}={0,2}/g) ?? [];
      return mentions(text) || packed.some((p) => [0, 1, 2, 3].some((from) => mentions(Buffer.from(p.slice(from), 'base64').toString('latin1'))));
    }),
  };
}
