// Is the program behind a silent log still running? Asks ps for names (never for arguments, they may hold secrets) and
// lsof for the files or the folder of just those processes. true, false, or null when it cannot be known.
import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

const LSOF = { darwin: '/usr/sbin/lsof' };

function run(file, args) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout: 5000, maxBuffer: 16 << 20, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } }, (err, out) => {
      // lsof also ends with 1 when it merely found less than asked for.
      resolve(err && (typeof err.code !== 'number' || !out) ? null : out);
    });
  });
}

/** "[[dd-]hh:]mm:ss" in ms */
export function elapsed(text) {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  return m ? (((+(m[1] ?? 0) * 24 + +(m[2] ?? 0)) * 60 + +m[3]) * 60 + +m[4]) * 1000 : null;
}

export function createProcesses({ platform = process.platform, exec = run, now = Date.now } = {}) {
  let names = null;
  let namesAt = -Infinity;

  /** Numbers of all processes with such a name; null if ps does not work. */
  async function pidsOf(pattern) {
    if (!names || Math.abs(now() - namesAt) > 5000) {
      namesAt = now();
      names = exec('/bin/ps', ['-axo', 'pid=,comm=']).then((out) => (out === null ? null : out.split('\n').map((l) => {
        const m = /^\s*(\d+)\s+(.+?)\s*$/.exec(l);
        return m && [m[1], path.basename(m[2]).replace(/^-/, '')];
      }).filter(Boolean)));
    }
    return (await names)?.filter(([, name]) => pattern.test(name)).map(([pid]) => pid) ?? null;
  }

  /** The names lsof prints for these processes; null if it does not work. */
  async function openOf(pids, more) {
    const out = await exec(LSOF[platform] ?? 'lsof', ['-nPw', '-a', '-p', pids.join(','), ...more, '-Fn']);
    const found = out?.split('\n').filter((l) => l[0] === 'n').map((l) => l.slice(1));
    return found?.length ? found : null;
  }

  /** [{ pid, names }] of all processes with such a name: the files lsof prints for them. null: cannot be known. */
  async function filesOf(pattern, more) {
    const pids = await pidsOf(pattern);
    if (!pids) return null;
    if (!pids.length) return [];
    const out = await exec(LSOF[platform] ?? 'lsof', ['-nPw', '-a', '-p', pids.join(','), ...more, '-Fpn']);
    if (!out) return null;
    const found = [];
    for (const line of out.split('\n')) {
      if (line[0] === 'p') found.push({ pid: Number(line.slice(1)), names: [] });
      else if (line[0] === 'n') found.at(-1)?.names.push(line.slice(1));
    }
    return found;
  }

  return {
    /** What all processes with such a name have open. */
    openFiles: (pattern) => filesOf(pattern, []),
    /** The folders they run in. */
    foldersOf: (pattern) => filesOf(pattern, ['-d', 'cwd']),
    /** The app a program runs in, a terminal for example: { name, file }, or null. */
    async appOf(pid) {
      const out = await exec('/bin/ps', ['-axww', '-o', 'pid=,ppid=,comm=']);
      const all = new Map((out ?? '').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(l)).filter(Boolean).map((m) => [Number(m[1]), { parent: Number(m[2]), file: m[3] }]));
      for (let at = Number(pid), n = 0; at > 1 && n < 30; at = all.get(at)?.parent ?? 0, n += 1) {
        const app = /^(\/.*?\/([^/]+)\.app)\/Contents\//.exec(all.get(at)?.file ?? '');
        if (app) return { file: app[1], name: app[2] };
      }
      return null;
    },
    alive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return err.code === 'EPERM';
      }
    },
    async startedAt(pid) {
      const out = await exec('/bin/ps', ['-o', 'etime=', '-p', String(pid)]);
      const ms = out === null ? null : elapsed(out);
      return ms === null ? null : now() - ms;
    },
    /** Codex keeps the log and a lock of its session open as long as the session is. */
    async codex(file, thread) {
      const pids = await pidsOf(/codex|chatgpt/i);
      if (!pids) return null;
      if (!pids.length) return false;
      const open = await openOf(pids, []);
      return open && open.some((n) => n === file || (thread.length > 8 && n.includes(thread)));
    },
    /** Gemini CLI runs in node: is there one in the folder of the project? */
    async gemini(root) {
      if (!root) return null;
      const pids = await pidsOf(/^(node|bun|gemini.*)$/i);
      if (!pids) return null;
      if (!pids.length) return false;
      const open = await openOf(pids, ['-d', 'cwd']);
      if (!open) return null;
      const real = await realpath(root).catch(() => root);
      return open.some((n) => n === real || n === root);
    },
  };
}
