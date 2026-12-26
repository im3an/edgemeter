// CLAUDE_CONFIG_DIR, CODEX_HOME and PATH as the user's terminal has them. An app that Finder or launchd has started does not
// get what ~/.zshrc and the like export: it would read and edit the files of the wrong folder, and not find the tools.
//
// The login shell is started once with a fixed command, which prints those variables between marks and nothing
// else is looked at. No answer in time, an odd answer or an odd shell: as if the variables were not set.

import { spawn as nodeSpawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

export const NAMES = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'PATH'];
const LIMIT_MS = 5000;
const MAX_OUTPUT = 1024 * 1024;
const MARK = 'edgemeter-env';
// Only what sh, bash, zsh and fish understand alike. -i: many people export in .zshrc, which only interactive shells read.
const ARGS = ['-i', '-l', '-c', [...NAMES.map((name, i) => `echo ${MARK}-${i}; /usr/bin/printenv ${name}`), `echo ${MARK}-end`].join('; ')];
const ANSWER = new RegExp(`${NAMES.map((_, i) => `${MARK}-${i}\\r?\\n(?:([^\\n]*)\\n)?`).join('')}${MARK}-end`);

/** Whatever the start-up files print stays outside the marks. -> { NAME: '/absolute/path', PATH: '/a:/b' }, null: not there yet */
export function parseAnswer(text) {
  const found = ANSWER.exec(text);
  if (!found) return null;
  const out = {};
  NAMES.forEach((name, i) => {
    const value = (found[i + 1] ?? '').replace(/\r$/, '');
    // eslint-disable-next-line no-control-regex
    if (path.isAbsolute(value) && value.length <= (name === 'PATH' ? 16_384 : 1024) && !/[\u0000-\u001f\u007f]/.test(value)) out[name] = value;
  });
  return out;
}

export function loginShell() {
  let shell = null;
  try {
    ({ shell } = os.userInfo());
  } catch { /* no entry for this user */ }
  return [shell, process.env.SHELL].find((s) => s && path.isAbsolute(s)) ?? null;
}

/** Never rejects. */
export function readShellEnv({ shell = loginShell(), home = os.homedir(), env = process.env, limitMs = LIMIT_MS, spawn = nodeSpawn, log = () => {} } = {}) {
  if (!shell || process.platform === 'win32') return Promise.resolve({});
  return new Promise((resolve) => {
    let child;
    let text = '';
    let timer = null;
    const answer = (value, problem) => {
      if (problem) log(`login shell: ${problem}`); // never what it printed
      resolve(value ?? {});
      // From here on nothing waits for the shell; the timer still ends one that hangs after its answer.
      for (const x of [timer, child, child?.stdout]) x?.unref?.();
    };
    try {
      child = spawn(shell, ARGS, {
        cwd: home,
        env: { ...env, DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTART: 'false' }, // oh-my-zsh would ask or open tmux
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: true, // a session of its own: no terminal to fight for, and everything it starts can be ended together
      });
    } catch (err) {
      answer(null, err.code ?? err.name);
      return;
    }
    timer = setTimeout(() => {
      answer(null, 'no answer in time');
      if (child.exitCode !== null || child.signalCode !== null) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch { /* gone */ }
    }, limitMs);
    child.stdout.setEncoding('utf8');
    child.stdout.on('error', () => {});
    child.stdout.on('data', (part) => {
      if (text.length < MAX_OUTPUT) text += part;
      const found = parseAnswer(text);
      if (found) answer(found); // whatever a start-up file left running may keep the pipe open
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      answer(null, err.code ?? err.name);
    });
    child.on('close', () => {
      clearTimeout(timer);
      answer(parseAnswer(text));
    });
  });
}
