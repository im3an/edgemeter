// Opens the user's terminal in a project: with a coding tool and a text as its first prompt (quick prompt), with a session
// to go on with (src/projects), or with nothing but the shell.
//
// The text can be anything, so nothing on the way may read it as something else than a text:
//  - It goes through a named pipe, from memory to memory. The file the terminal runs is always the same few lines, apart
//    from the name of the tool and of the pipe. Both lie in a new folder only this user can enter, and are gone as soon
//    as the text has been read, or when nobody came for it.
//  - The script reads it into a variable and hands it over in quotes, which no shell looks into. AppleScript is not used.
//  - `--`, or `=` directly behind an option, keeps the tool from taking a text for an option.
//  - Two things the tools do with a first prompt that nobody expects here (measured with Claude Code 2.1.358, Codex 0.180
//    and Gemini CLI 0.74): Claude Code takes a single word that is also the name of one of its commands for that command,
//    even behind `--`, and Codex runs a text that begins with "!" in a shell. One character of white space, behind the
//    word or before the "!", keeps both from happening.
//  - No option that has to do with permissions is ever passed.
//  - A session is named by its id, which came from the tool's own log and must look like one. It goes the same way as a text.
//  - The tools take a first prompt only as an argument. While the tool runs, other programs of this user can see it in the
//    list of processes, and depending on the system other users of this Mac, too.
//
// All terminals of quick-actions.js run a .command file they are asked to open, the way Finder does it, in a new tab or
// window with the user's login shell around it. Read in their sources: Ghostty, WezTerm, kitty and Warp; iTerm says so in
// its list of file types. Ghostty and kitty ask the user first. Alacritty opens no files, it gets the script as `-e`.

import { execFile as nodeExecFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createProjects } from './projects.js';
import { findProgram, searchPath } from './run-tool.js';

const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const COMMANDS = { 'claude-code': 'claude', codex: 'codex', 'gemini-cli': 'gemini' };
const HAND_OVER = { 'claude-code': '-- "$text"', codex: '-- "$text"', 'gemini-cli': '"--prompt-interactive=$text"' };
/** With the id of a session: `claude --resume`, `codex resume`, `gemini --resume`. See src/projects/talks.js. */
const TAKE_UP = { 'claude-code': '--resume "$text"', codex: 'resume "$text"', 'gemini-cli': '--resume "$text"' };
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Where the tools are installed, for a PATH that says nothing about it. "$HOME" is that of the terminal. */
const USUAL = ['.local/bin', '.claude/local', '.npm-global/bin', '.bun/bin', '.volta/bin', '/opt/homebrew/bin', '/usr/local/bin'];

const OPEN = '/usr/bin/open';
const MKFIFO = '/usr/bin/mkfifo';
const MOST_BYTES = 120_000; // one argument may have 128 KB on Linux; macOS allows more
const LOOK_MS = 100;
const WAIT_MS = 60_000; // some terminals ask the user before they run anything
const SAFE = /^\/[\w./+-]+$/; // stands in the script and is typed by terminals

/** For "Open in terminal": the shell of the user, in a folder that waits in the pipe. */
const shellScript = (dir) => `#!/bin/sh
# EdgeMeter: opens a folder that waits in a pipe. This file is removed by itself.
[ -p '${dir}/prompt' ] || { echo 'EdgeMeter: this folder is no longer waiting. Open it again.'; exit 1; }
unset folder
IFS= read -r folder <'${dir}/prompt'
cd -- "$folder" || exit 1
unset folder
exec "\${SHELL:-/bin/zsh}" -l
`;

/** What the terminal runs. dir and command are ours, never the user's. how: 'prompt', 'session' or 'shell' */
export function scriptFor(tool, dir, how = 'prompt') {
  if (how === 'shell') return shellScript(dir);
  const command = COMMANDS[tool];
  return `#!/bin/sh
# EdgeMeter: starts ${NAMES[tool]} with a prompt that waits in a pipe. This file is removed by itself.
PATH="$PATH:${USUAL.map((d) => (d.startsWith('/') ? d : `$HOME/${d}`)).join(':')}"
if ! command -v ${command} >/dev/null 2>&1; then
  if [ -z "$EDGEMETER_AGAIN" ]; then
    export EDGEMETER_AGAIN=1
    exec "\${SHELL:-/bin/zsh}" -l -i -c "exec '${dir}/start.command'"
  fi
  rm -f '${dir}/prompt'
  echo 'EdgeMeter: ${command} was not found.'
  exit 127
fi
unset EDGEMETER_AGAIN
[ -p '${dir}/prompt' ] || { echo 'EdgeMeter: this prompt is no longer waiting. Start it again.'; exit 1; }
unset folder text # a variable of that name in the user's own environment would be passed on with the new content
{ IFS= read -r folder; text=$(cat; printf x); } <'${dir}/prompt'
text=\${text%x}
cd -- "$folder" || exit 1
unset folder
${how === 'session' ? `[ -n "$text" ] || exit 1
exec ${command} ${TAKE_UP[tool]}` : `[ -n "$text" ] || exec ${command}
exec ${command} ${HAND_OVER[tool]}`}
`;
}

/** What the tool gets for a text of the user; see above. */
export function promptFor(tool, text) {
  if (tool === 'claude-code' && /^[\w-]+$/.test(text)) return `${text}\n`;
  if (tool === 'codex' && text.startsWith('!')) return ` ${text}`;
  return text;
}

/**
 * terminal(tool): Promise<{ id, label, file } | { problem } | null>, the app to use (quick-actions.js).
 * openIn(terminal, script): starts it; for tests.
 */
export function createLauncher({
  home, env = {}, terminal, projects = createProjects({ home, env }), execFile = nodeExecFile, openIn = null, temp = os.tmpdir(), waitMs = WAIT_MS, log = () => {},
}) {
  const waiting = new Set(); // folders of prompts nobody has come for yet
  const run = (file, args) => new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 15_000 }, (error) => (error ? reject(error) : resolve()));
  });
  const fail = (message) => ({ ok: false, message });
  const remove = (dir) => {
    waiting.delete(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  const open = openIn ?? ((t, script) => run(OPEN, t.id === 'alacritty' ? ['-n', '-a', t.file, '--args', '-e', script] : ['-a', t.file, script]));

  /** Kinds that can be started: the program is there, or its logs show that it is used. */
  function tools(used) {
    const dirs = searchPath({ home, env });
    return Object.keys(COMMANDS).filter((kind) => findProgram(COMMANDS[kind], dirs) || used.has(kind));
  }

  /** Resolves once the script has everything. null: nobody came in time. false: the pipe is gone. */
  async function handOver(pipe, data) {
    const end = Date.now() + waitMs;
    let fd = null;
    while (fd === null) {
      try {
        fd = fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
      } catch (err) {
        if (err.code === 'ENOENT') return false;
        if (err.code !== 'ENXIO') throw err; // ENXIO: nobody reads yet
        if (Date.now() > end) return null;
        await new Promise((resolve) => { setTimeout(resolve, LOOK_MS); });
      }
    }
    await new Promise((resolve, reject) => {
      const stream = new net.Socket({ fd, readable: false, writable: true });
      stream.on('error', reject);
      stream.on('close', (failed) => { if (!failed) resolve(); });
      stream.end(data);
    });
    return true;
  }

  /** { ok, message }. Waits until the script has everything, which can take as long as the user needs to agree. */
  async function launch({ tool, folder, how, text, done: message, missing }) {
    // A line break in the name of the folder would cut it off; no log names such a folder (projects.js).
    if (/[\0\n]/.test(folder) || !fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return fail('This folder is no longer there.');
    const app = await terminal(tool);
    if (!app || app.problem) return fail(app?.problem ?? 'No terminal was found.');
    let dir = null;
    try {
      dir = path.join(fs.realpathSync(temp), `edgemeter-${crypto.randomUUID()}`);
      if (!SAFE.test(dir)) dir = path.join('/tmp', path.basename(dir));
      fs.mkdirSync(dir, { mode: 0o700 }); // fails if somebody was faster
      waiting.add(dir);
      const pipe = path.join(dir, 'prompt');
      const script = path.join(dir, 'start.command');
      await run(MKFIFO, ['-m', '600', pipe]);
      fs.writeFileSync(script, scriptFor(tool, dir, how), { mode: 0o700, flag: 'wx' });
      await open(app, script);
      const done = await handOver(pipe, `${folder}\n${text}`);
      if (done === null) return fail(`${app.label} did not start it.`);
      if (done === false) return fail(waiting.has(dir) && missing ? missing : 'Nothing was started.');
      return { ok: true, message };
    } catch (err) {
      log(`terminal: ${app.label}: ${err.code ?? err.name}`); // never what was to be handed over
      return fail(`${app.label} could not be opened.`);
    } finally {
      if (dir) remove(dir);
    }
  }
  const missing = (tool) => `${NAMES[tool]} is not installed, or your terminal does not find it.`;

  return {
    /** For the page: no paths. */
    async targets() {
      const all = await projects.list();
      return {
        projects: all.map(({ id, name, hint, lastUsed }) => ({ id, name, hint, lastUsed })),
        tools: tools(new Set(all.flatMap((p) => p.tools))),
      };
    },
    projects: () => projects.list(),
    /** Starts a tool with a text. */
    async start({ tool, project, text }) {
      if (!Object.hasOwn(COMMANDS, tool) || typeof text !== 'string') return fail('This cannot be started.');
      const where = projects.get(project);
      if (!where) return fail('This folder is no longer there.');
      if (text.includes('\0')) return fail('The text contains a character that cannot be handed over.');
      const prompt = text.trim() ? promptFor(tool, text.toWellFormed()) : '';
      if (Buffer.byteLength(prompt) > MOST_BYTES) return fail('The text is too long to be handed over. Put it into a file and mention that.');
      return launch({ tool, folder: where.folder, how: 'prompt', text: prompt, done: `${NAMES[tool]} starts in ${where.name}.`, missing: missing(tool) });
    },
    /** Goes on with a session. folder and session come from the logs of the tool, not from a page. */
    async resume({ tool, folder, name, session }) {
      if (!Object.hasOwn(COMMANDS, tool) || typeof session !== 'string' || !SESSION_ID.test(session)) return fail('This session cannot be opened.');
      return launch({ tool, folder, how: 'session', text: session, done: `${NAMES[tool]} goes on in ${name}.`, missing: missing(tool) });
    },
    /** The shell of the user in a folder. */
    shell: ({ folder, name }) => launch({ tool: null, folder, how: 'shell', text: '', done: `Opened ${name} in the terminal.`, missing: null }),
    /** Quitting: whatever still waits is not going to be started. */
    stop() {
      for (const dir of [...waiting]) remove(dir);
    },
  };
}
