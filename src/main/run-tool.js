// Runs a command of a coding tool (`claude mcp list` …) for a click of the user: no shell, no terminal, limited time and
// output. The tool is found in the PATH of the user's login shell (shell-env.js) and in the usual places.

import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const USUAL = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
const MOST = 4 * 1024 * 1024;

/** Folders to look for programs in. PATH may be missing. */
export const searchPath = ({ home, env = {} }) => [...new Set([
  ...(env.PATH ?? '').split(':').filter((d) => path.isAbsolute(d)), ...USUAL.map((d) => path.resolve(home, d)),
])];

/** Absolute path of a program, or null. */
export function findProgram(name, dirs) {
  for (const dir of dirs) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* not here */ }
  }
  return null;
}

/** base: the environment to start from. -> run(command, args, { cwd, timeoutMs }) -> { code, stdout, stderr }, never rejects */
export function createRunTool({ home, env = {}, base = process.env, spawn = nodeSpawn }) {
  return (command, args, { cwd = home, timeoutMs = 20_000 } = {}) => new Promise((resolve) => {
    const dirs = searchPath({ home, env });
    const file = findProgram(command, dirs);
    const out = { stdout: '', stderr: '' };
    if (!file) {
      resolve({ code: null, ...out });
      return;
    }
    const own = Object.fromEntries(['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME'].filter((k) => env[k]).map((k) => [k, env[k]]));
    let child;
    try {
      child = spawn(file, args, {
        cwd, env: { ...base, ...own, HOME: home, PATH: dirs.join(':'), NO_COLOR: '1' }, stdio: ['ignore', 'pipe', 'pipe'],
        detached: true, // with everything it starts, it can be ended together
      });
    } catch {
      resolve({ code: null, ...out });
      return;
    }
    const end = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch { /* gone */ }
    };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      end();
    }, timeoutMs);
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('error', () => {});
      child[name].on('data', (part) => { if (out[name].length < MOST) out[name] += part; });
    }
    let over = false;
    const finish = (code) => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve({ code: late ? null : code, ...out });
      if (code !== null || late) end(); // servers it has started and left behind
    };
    child.on('error', () => finish(null));
    child.on('exit', (code) => setTimeout(finish, 100, code)); // something left running may keep the pipes open
    child.on('close', finish);
  });
}
