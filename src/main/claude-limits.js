// Connects Claude Code's status line, the only place where it hands out its plan limits.
//
// This edits a file that belongs to the user: ~/.claude/settings.json. The rules:
// - only on an explicit click, through claude-settings.js: with a copy, in one step, to the real file behind a link;
// - only the `statusLine` entry changes, and in it only the command; the rest stays byte for byte;
// - whatever is not fully understood is left alone, with a sentence that says why;
// - what the user changed since is never overwritten.
//
// ~/.edgemeter/statusline.sh saves the limits and runs the former command. It also carries the record of what
// was there before, so there is one file that says whether and how we are connected. It works without the app.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from './claude-settings.js';
import { getRaw, raw as asWritten, removeMember, setMember } from './json-edit.js';
import { writeFileAtomic } from './store.js';

const MARK = '# Written by EdgeMeter.';
const RECORD = '# edgemeter-record: ';
const SCRIPT = 'statusline.sh';
/** Claude Code runs the command through a shell. `sh` spares the file its executable bit; a tilde needs no quotes. */
export const COMMAND = `sh ~/.edgemeter/${SCRIPT}`;
/** What the README of 1.0 told people to put in by hand. */
export const SNIPPET = 'i=$(cat); d="$HOME/.edgemeter"; case "$i" in *\'"rate_limits"\'*) mkdir -p "$d" && printf \'%s\' "$i" > "$d/limits.$$" && mv "$d/limits.$$" "$d/claude-limits.json";; esac';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const same = (a, b) => JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));

/** The command a `statusLine` value (as text) runs, or ''. */
function commandOf(raw) {
  const value = raw === null ? null : JSON.parse(raw);
  return isObj(value) && typeof value.command === 'string' ? value.command.trim() && value.command : '';
}

/**
 * The script. The former command replaces the shell (exec), so its output, exit code and a cancellation by Claude Code
 * are its own. Names are prefixed because assigning to an exported variable would change it for that command.
 */
export function scriptText(record) {
  const command = commandOf(record.original);
  return `#!/bin/sh
${MARK} Claude Code runs this as its status line command ("statusLine" in settings.json).
# It saves the plan limits for EdgeMeter, then runs the status line command you had before, if any.
# It works without the app. To undo it, disconnect the plan limits in EdgeMeter, or remove "statusLine" from
# settings.json, or put the command below back in there.
${RECORD}${Buffer.from(JSON.stringify(record)).toString('base64')}
edgemeter_command=${quote(command)}

case $0 in */*) edgemeter_dir=\${0%/*} ;; *) edgemeter_dir=. ;; esac
edgemeter_file=$edgemeter_dir/limits.$$
edgemeter_input=$(cat; printf x)
edgemeter_input=\${edgemeter_input%x}
if (umask 077; printf '%s' "$edgemeter_input" > "$edgemeter_file") 2>/dev/null; then
  exec 3< "$edgemeter_file"
  case $edgemeter_input in
    *'"rate_limits"'*) mv -f "$edgemeter_file" "$edgemeter_dir/claude-limits.json" 2>/dev/null || rm -f "$edgemeter_file" ;;
    *) rm -f "$edgemeter_file" ;;
  esac
  [ -n "$edgemeter_command" ] || exit 0
  exec /bin/sh -c "$edgemeter_command" <&3 3<&-
fi
rm -f "$edgemeter_file" 2>/dev/null
[ -n "$edgemeter_command" ] || exit 0
printf '%s' "$edgemeter_input" | /bin/sh -c "$edgemeter_command"
`;
}

/** env: only CLAUDE_CONFIG_DIR is read. */
export function createClaudeLimits({ home, env = {}, now = Date.now, log = () => {} }) {
  const dir = path.join(home, '.edgemeter');
  const script = path.join(dir, SCRIPT);
  const settings = createClaudeSettings({ home, env, now });
  const { nice, write, backUp, defaultFile } = settings;
  const read = (file) => {
    const was = settings.read(file);
    const text = was.empty ? null : getRaw(was.text, 'statusLine');
    return { ...was, raw: text, command: commandOf(text) };
  };

  /** { exists, ours, text, record }. record is null if it is damaged. */
  function readScript() {
    let text;
    try {
      text = fs.readFileSync(script, 'utf8');
    } catch (err) {
      return { exists: err.code !== 'ENOENT' && err.code !== 'ENOTDIR', ours: false, text: null, record: null };
    }
    const ours = text.includes(`\n${MARK}`);
    let record = null;
    try {
      const line = text.split('\n').find((l) => l.startsWith(RECORD));
      const value = JSON.parse(Buffer.from(line.slice(RECORD.length), 'base64').toString('utf8'));
      if (typeof value.file === 'string' && path.isAbsolute(value.file) && typeof value.written === 'string'
        && (value.original === null || typeof value.original === 'string')) {
        JSON.parse(value.written);
        if (value.original !== null) JSON.parse(value.original);
        record = value;
      }
    } catch { /* damaged or not ours */ }
    return { exists: true, ours, text, record: ours ? record : null };
  }

  const isOurs = (command) => command.includes(`.edgemeter/${SCRIPT}`);
  const isManual = (command) => !isOurs(command) && command.includes('.edgemeter') && command.includes('claude-limits.json');

  /** The file we are connected in, if we are; CLAUDE_CONFIG_DIR may be another one today. */
  function find(own) {
    if (own.record && own.record.file !== defaultFile) {
      try {
        const there = read(own.record.file);
        if (isOurs(there.command)) return there;
      } catch { /* not there any more */ }
    }
    return read(defaultFile);
  }

  function state() {
    const own = readScript();
    let present;
    try {
      present = find(own);
    } catch {
      return own.ours ? 'broken' : 'off';
    }
    if (isOurs(present.command)) return own.ours ? 'on' : own.exists ? 'off' : 'broken';
    if (isManual(present.command)) return 'on';
    return own.ours ? 'broken' : 'off';
  }

  function writeScript(record) {
    try {
      writeFileAtomic(script, scriptText(record), { mode: 0o700 });
    } catch (err) {
      throw new Refusal(`${nice(script)} could not be written (${err.code}).`);
    }
  }

  function connect() {
    const own = readScript();
    if (own.exists && !own.ours) throw new Refusal(`There is a file ${nice(script)} that is not from EdgeMeter. Move it away, then try again.`);
    const was = find(own);
    if (was.value.disableAllHooks === true) {
      throw new Refusal(`Status lines are switched off in ${nice(was.file)} ("disableAllHooks"), so Claude Code would not report its limits.`);
    }
    if (isManual(was.command)) return 'Already connected: your status line command saves the limits.';
    if (isOurs(was.command)) {
      if (own.record) {
        if (own.text !== scriptText(own.record)) writeScript(own.record);
        return 'Already connected.';
      }
      // The script is gone or damaged, and with it the command that was there before.
      settings.prepareFolder();
      writeScript({ v: 1, file: was.file, created: false, original: null, written: was.raw });
      return 'Connected again. A status line you had before is not known any more.';
    }

    const old = was.raw === null ? null : JSON.parse(was.raw);
    if (old !== null && (!isObj(old) || (old.type !== undefined && old.type !== 'command') || (old.command !== undefined && typeof old.command !== 'string'))) {
      throw new Refusal(`EdgeMeter does not understand the "statusLine" in ${nice(was.file)}, so it left it alone.`);
    }
    if (was.command.includes('\0')) throw new Refusal(`EdgeMeter does not understand the "statusLine" in ${nice(was.file)}, so it left it alone.`);
    let text = was.empty ? '{}\n' : was.text;
    if (old === null) text = setMember(text, 'statusLine', { type: 'command', command: COMMAND });
    else {
      let line = setMember(was.raw, 'command', COMMAND);
      if (old.type === undefined) line = setMember(line, 'type', 'command');
      text = setMember(text, 'statusLine', asWritten(line));
    }
    const written = getRaw(text, 'statusLine');
    settings.verify(was, text, { ...was.value, statusLine: { ...(old ?? {}), type: 'command', command: COMMAND } });

    settings.prepareFolder();
    backUp(was);
    writeScript({ v: 1, file: was.file, created: was.text === null, original: was.raw, written });
    try {
      write(was, text);
    } catch (err) {
      // Not connected after all: back to how the script was.
      if (own.text === null) fs.rmSync(script, { force: true });
      else writeFileAtomic(script, own.text, { mode: 0o700 });
      throw err;
    }
    return `Connected.${was.command ? ' Your own status line stays as it is.' : ''} The limits appear after the next answer of Claude Code.`;
  }

  function disconnect() {
    const own = readScript();
    let message = 'Disconnected.';
    const was = find(own);
    if (isOurs(was.command) && own.exists && !own.ours) throw new Refusal(`The status line runs a file ${nice(script)} that is not from EdgeMeter.`);
    if (isManual(was.command)) {
      if (was.command.trim() !== SNIPPET) {
        throw new Refusal(`Your own status line command in ${nice(was.file)} saves the limits. Take that part out of it to stop it.`);
      }
      settings.prepareFolder();
      backUp(was);
      write(was, removeMember(was.text, 'statusLine'));
    } else if (isOurs(was.command)) {
      if (was.command.trim() !== COMMAND) {
        throw new Refusal(`The status line command in ${nice(was.file)} was changed and still runs ${nice(script)}. Take that part out of it to stop it.`);
      }
      const original = own.record?.original ?? null;
      const command = commandOf(original);
      let text;
      if (original !== null && (same(was.raw, own.record.written) || !command)) text = setMember(was.text, 'statusLine', asWritten(original));
      else if (command) text = setMember(was.text, 'statusLine', asWritten(setMember(was.raw, 'command', command))); // other fields were changed since
      else text = removeMember(was.text, 'statusLine');
      const empty = Object.keys(JSON.parse(text.replace(/^\uFEFF/, ''))).length === 0;
      write(was, text);
      if (empty && own.record?.created) fs.rmSync(was.target, { force: true }); // there was no file before us
      message = command ? 'Disconnected. Your former status line is back.' : own.record ? 'Disconnected.' : 'Disconnected. A status line you had before is not known any more.';
    } else if (own.ours) {
      message = 'Disconnected. The status line was changed since, so EdgeMeter left it as it is.';
    } else return 'Not connected.';
    if (own.ours) fs.rmSync(script, { force: true });
    fs.rmSync(path.join(dir, 'claude-limits.json'), { force: true });
    return message;
  }

  const attempt = (work) => {
    try {
      return { ok: true, message: work(), state: state() };
    } catch (err) {
      if (!(err instanceof Refusal)) log(`plan limits: ${err.stack ?? err}`);
      return { ok: false, message: err instanceof Refusal ? err.message : 'That did not work. Nothing was changed in the settings of Claude Code.', state: state() };
    }
  };
  return { state, connect: () => attempt(connect), disconnect: () => attempt(disconnect) };
}
