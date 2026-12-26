// The folders somebody works in with coding tools, read from the tools' own logs: which, when last, with which tools.
//
// Everything stays in memory. A folder is only listed while it exists. Pages get an id, a name and the name of the
// folder above it; the path stays here (get).

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { claudeRoots } from '../data/providers/claude.js';
import { codexRoots } from '../data/providers/codex.js';
import { geminiRoots } from '../data/providers/gemini.js';
import { openRegular, projectRoot } from '../data/regular.js';

const FRESH_MS = 5000;
const MOST = 60;
const HEAD = 64 * 1024;
const WIDEST = 1024 * 1024; // the first line of a Codex log holds its whole instructions
const CODEX_LOGS = 400;
const TRIES = 3; // logs of one folder that are asked where it is

const list = (dir) => fs.readdir(dir, { withFileTypes: true }).catch(() => []);
const inside = (folder, file) => file.startsWith(`${folder}${path.sep}`);

/** The first `cwd` in a log, read no further than needed; null without one. pick(record) -> cwd or undefined */
async function folderIn(file, pick) {
  let handle;
  try {
    handle = await openRegular(file);
    for (let size = HEAD; ; size *= 4) {
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(size), 0, size, 0);
      const lines = buffer.toString('utf8', 0, bytesRead).split('\n');
      const whole = bytesRead < size;
      if (!whole) lines.pop(); // cut off
      for (const line of lines) {
        if (!line.includes('"cwd"')) continue;
        try {
          const found = pick(JSON.parse(line));
          if (typeof found === 'string' && found) return found;
        } catch { /* being written, or not JSON */ }
      }
      if (whole || size >= WIDEST) return null;
    }
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The newest logs of a folder: [{ file, at }] */
async function newest(dir, accept) {
  const files = (await list(dir)).filter((e) => e.isFile() && accept(e.name)).map((e) => path.join(dir, e.name));
  const seen = await Promise.all(files.map((file) => fs.stat(file).then((s) => ({ file, at: s.mtimeMs }), () => null)));
  return seen.filter(Boolean).sort((a, b) => b.at - a.at);
}

async function claude(o, add) {
  for (const root of claudeRoots(o)) {
    for (const entry of await list(root)) {
      if (!entry.isDirectory()) continue;
      const logs = await newest(path.join(root, entry.name), (name) => name.endsWith('.jsonl'));
      for (const { file } of logs.slice(0, TRIES)) {
        const folder = await folderIn(file, (r) => r.cwd);
        if (!folder) continue;
        add(folder, logs[0].at);
        break;
      }
    }
  }
}

async function codex(o, add) {
  const [root] = codexRoots(o);
  let left = CODEX_LOGS;
  const down = async (dir) => (await list(dir)).filter((e) => e.isDirectory() && /^\d+$/.test(e.name)).map((e) => path.join(dir, e.name)).sort().reverse();
  // sessions/2026/12/26/rollout-….jsonl, newest first
  for (const year of await down(root)) {
    for (const month of await down(year)) {
      for (const day of await down(month)) {
        for (const { file, at } of await newest(day, (name) => /^rollout-.*\.jsonl$/.test(name))) {
          if ((left -= 1) < 0) return;
          const folder = await folderIn(file, (r) => r.payload?.cwd);
          if (folder) add(folder, at);
        }
      }
    }
  }
}

async function gemini(o, add) {
  for (const root of geminiRoots(o)) {
    for (const entry of await list(root)) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(root, entry.name);
      const folder = await projectRoot(dir);
      if (!folder) continue;
      const [last] = await newest(path.join(dir, 'chats'), (name) => /^session-.*\.jsonl?$/.test(name));
      if (last) add(folder, last.at);
    }
  }
}

/** Ids that say nothing about the folder: random, and the same for one folder as long as the app runs. */
export function createIds() {
  const ids = new Map();
  return (folder) => {
    if (!ids.has(folder)) ids.set(folder, `p-${crypto.randomUUID()}`);
    return ids.get(folder);
  };
}

/** Places tools make for themselves, and the root of the disk: not a folder anybody means. real: that of the home folder. */
const TEMPORARY = ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders', os.tmpdir()];
export const isOdd = (folder, real) => folder === path.parse(folder).root
  || (folder !== real && !inside(real, folder) && TEMPORARY.some((t) => folder === t || inside(t, folder)));

const READERS = { 'claude-code': claude, codex, 'gemini-cli': gemini };

export function createProjects({ home, env = {}, now = Date.now, log = () => {}, idOf = createIds() }) {
  let known = new Map(); // id -> project
  let reading = null;
  let readAt = -Infinity;
  const odd = (folder, at) => folder.includes(`${path.sep}.claude${path.sep}worktrees${path.sep}`) || isOdd(folder, at);

  async function read() {
    const found = new Map(); // folder as written -> Map(tool -> last used)
    for (const [tool, reader] of Object.entries(READERS)) {
      try {
        await reader({ home, env }, (folder, at) => {
          // eslint-disable-next-line no-control-regex
          if (!path.isAbsolute(folder) || folder.length > 1024 || /[\u0000-\u001f\u007f]/.test(folder)) return;
          const key = path.resolve(folder);
          const tools = found.get(key) ?? new Map();
          tools.set(tool, Math.max(tools.get(tool) ?? 0, at));
          found.set(key, tools);
        });
      } catch (err) {
        log(`projects: ${tool}: ${err.code ?? err.name}`); // not which folder
      }
    }
    const at = await fs.realpath(home).catch(() => home);
    const merged = new Map(); // real folder -> Map(tool -> last used)
    for (const [folder, tools] of found) {
      let real;
      try {
        real = await fs.realpath(folder);
        if (odd(real, at) || !(await fs.stat(real)).isDirectory()) continue;
      } catch {
        continue; // moved or deleted
      }
      const used = merged.get(real) ?? new Map();
      for (const [tool, t] of tools) used.set(tool, Math.max(used.get(tool) ?? 0, t));
      merged.set(real, used);
    }
    const all = [...merged].map(([folder, used]) => {
      const above = path.dirname(folder);
      return {
        id: idOf(folder), folder,
        name: folder === at ? 'Home folder' : path.basename(folder),
        hint: folder === at ? '' : above === at ? '~' : path.basename(above) || above,
        lastUsed: Math.round(Math.min(Math.max(...used.values()), now())),
        tools: [...used].sort((a, b) => b[1] - a[1]).map(([tool]) => tool),
      };
    }).sort((a, b) => b.lastUsed - a.lastUsed).slice(0, MOST);
    known = new Map(all.map((p) => [p.id, p]));
    readAt = now();
  }

  const upToDate = async () => {
    if (Math.abs(now() - readAt) > FRESH_MS) await (reading ??= read().finally(() => { reading = null; }));
  };
  return {
    /** The same with folders, for the main process. */
    async folders() {
      await upToDate();
      return [...known.values()].map((p) => ({ ...p, tools: [...p.tools] }));
    },
    /** [{ id, name, hint, lastUsed, tools }], the last used first. Without paths: this may go to a page. */
    async list() {
      await upToDate();
      return [...known.values()].map(({ id, name, hint, lastUsed, tools }) => ({ id, name, hint, lastUsed, tools: [...tools] }));
    },
    /** With its folder; only for ids that list() has given out. */
    get: (id) => known.get(id) ?? null,
  };
}
