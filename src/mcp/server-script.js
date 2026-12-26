// The program that a coding tool starts: ~/.edgemeter/mcp-server.sh, plain sh with awk and curl as every Mac has them.
//
// It speaks MCP over stdin and stdout, one JSON message per line. Everything a tool wants to know when it starts
// (initialize, tools/list, ping) is answered here, from constants, without the app: a start costs nothing, can not hang
// and looks the same whether EdgeMeter runs or not. Only a question itself, tools/call, goes to the app, over the Unix
// socket in the user's private folder and for two seconds at most. Without an answer the tool is told so in a sentence,
// not with an error, and the next question tries again; nobody has to reconnect when the app starts later.
//
// Messages are read by awk with a real tokenizer rather than by patterns: "id" and "method" also occur inside of
// arguments, and the order of members is the sender's business. Nothing from a message is ever run, written to a file
// or put into the arguments of a program. The id goes back exactly as it came.

import fs from 'node:fs';
import path from 'node:path';
import { Refusal } from '../main/claude-settings.js';
import { writeFileAtomic } from '../main/store.js';
import { FALLBACK, INSTRUCTIONS, PROTOCOLS, TOOLS } from './server-tools.js';

export const SCRIPT = 'mcp-server.sh';
export const FOLDER = 'run';
export const SOCKET = 'mcp.sock';
/** Real ones have one or two kilobytes. The awk of macOS takes a second for 16 KB of single characters, and 19 for 64. */
export const MAX_MESSAGE = 16 * 1024;
const MARK = '# Written by EdgeMeter.';

export const NO_ANSWER = 'EdgeMeter is not running or did not answer, so limits, budgets and usage are unknown right now. Go on without them; do not ask again in this task.';

const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const line = (value) => quote(JSON.stringify(value));

// Prints what to do: "skip" | "bad" | "odd" | "<call|tools|ping|other> - <id>" | "init <version> <id>".
// where[d]: 0 a key (or the end) comes next, 1 a colon, 2 a value, 3 a comma or the end; first[d]: nothing in it yet.
const AWK = String.raw`
function fail(what) { print what; done = 1; exit }
function value(raw, type) {
  if (d == 0) { over = 1; return }
  if (d == 1 && key[1] == "\"method\"") { method = raw; methodtype = type }
  if (d == 1 && key[1] == "\"id\"") { id = raw; idtype = type }
  if (d == 1 && key[1] == "\"jsonrpc\"") rpc = raw
  if (d == 1 && (key[1] == "\"result\"" || key[1] == "\"error\"")) reply = 1
  if (d == 2 && kind[1] == "{" && kind[2] == "{" && key[1] == "\"params\"" && key[2] == "\"protocolVersion\"") version = raw
  where[d] = 3; first[d] = 0
}
{
  if (length($0) > ${MAX_MESSAGE}) fail("odd")
  s = $0; d = 0; over = 0; seen = 0
  while (s != "") {
    if (match(s, /^[ \t\r]+/)) { s = substr(s, RLENGTH + 1); continue }
    c = substr(s, 1, 1)
    if (over) fail("bad")
    seen = 1
    if (d > 0 && c == "," ) {
      if (where[d] != 3) fail("bad")
      where[d] = (kind[d] == "{") ? 0 : 2; s = substr(s, 2); continue
    }
    if (d > 0 && c == ":") {
      if (where[d] != 1) fail("bad")
      where[d] = 2; s = substr(s, 2); continue
    }
    if (d > 0 && (c == "}" || c == "]")) {
      if (kind[d] != (c == "}" ? "{" : "[")) fail("bad")
      if (where[d] != 3 && !first[d]) fail("bad")
      d--; s = substr(s, 2); value("", kind[d + 1]); continue
    }
    if (c == "\"") {
      if (!match(s, /^"([^"\\]|\\["\\\/bfnrt]|\\u[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f])*"/)) fail("bad")
      raw = substr(s, 1, RLENGTH); s = substr(s, RLENGTH + 1)
      if (d > 0 && kind[d] == "{" && where[d] == 0) { key[d] = raw; where[d] = 1; first[d] = 0; continue }
      if (d > 0 && where[d] != 2) fail("bad")
      value(raw, "string"); continue
    }
    if (d > 0 && where[d] != 2) fail("bad")
    if (c == "{" || c == "[") {
      if (d >= 200) fail("odd")
      d++; kind[d] = c; where[d] = (c == "{") ? 0 : 2; first[d] = 1; key[d] = ""; s = substr(s, 2)
      if (d == 1) top = c
      continue
    }
    if (match(s, /^-?(0|[1-9][0-9]*)([.][0-9]+)?([eE][-+]?[0-9]+)?/)) type = "number"
    else if (match(s, /^(true|false|null)/)) type = "word"
    else fail("bad")
    raw = substr(s, 1, RLENGTH); s = substr(s, RLENGTH + 1); value(raw, type)
  }
  if (!seen) fail("skip")
  if (d > 0 || !over) fail("bad")
  if (top != "{") fail("odd")
  if (reply && methodtype == "") fail("skip")
  if (methodtype != "string" || rpc != "\"2.0\"") fail("odd")
  if (idtype == "") fail("skip")
  if (idtype != "string" && idtype != "number") fail("odd")
  gsub(/\\\//, "/", method)
  if (method == "\"tools/call\"") print "call - " id
  else if (method == "\"tools/list\"") print "tools - " id
  else if (method == "\"ping\"") print "ping - " id
  else if (method == "\"initialize\"") {
    gsub(/"/, "", version)
    print "init " (version ~ /^(${PROTOCOLS.join('|')})$/ ? version : "${FALLBACK}") " " id
  }
  else print "other - " id
  exit
}`.trim();

export function scriptText({ version = '1' } = {}) {
  const info = { name: 'edgemeter', title: 'EdgeMeter', version };
  // The version of the protocol goes in between; everything else is fixed.
  const [head, tail] = JSON.stringify({ protocolVersion: '@', capabilities: { tools: {} }, serverInfo: info, instructions: INSTRUCTIONS }).split('@');
  return `#!/bin/sh
${MARK} Claude Code, Codex and Gemini CLI start this to ask EdgeMeter how much of your limits is left.
# It only reads, and it works (and says so) when the app is not running. To undo it, disconnect the tool in EdgeMeter,
# or remove the MCP server "edgemeter" in the tool. Changes to this file are overwritten.

em_awk=${quote(AWK)}
em_tools=${line({ tools: TOOLS })}
em_none=${line({ content: [{ type: 'text', text: NO_ANSWER }] })}
em_init=${quote(head)}
em_init_end=${quote(tail)}

em_say() { printf '%s\\n' "$1" || exit 0; }
em_result() { em_say "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$em_id,\\"result\\":$1}"; }
em_error() { em_say "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$1,\\"error\\":{\\"code\\":$2,\\"message\\":\\"$3\\"}}"; }

em_ask() {
  em_sock=$HOME/.edgemeter/${FOLDER}/${SOCKET}
  em_reply=
  if [ -S "$em_sock" ] && [ -O "$em_sock" ]; then
    em_reply=$(printf '%s\\n' "$em_line" | /usr/bin/curl -q -s -f --unix-socket "$em_sock" --noproxy '*' --max-time 2 -H Expect: \\
      -H Content-Type:application/json -H "X-EdgeMeter-Tool: $em_tool" --data-binary @- http://edgemeter/v1/call 2>/dev/null) || em_reply=
  fi
  # One line, a result or an error of ours, or it does not count.
  case $em_reply in
    *"
"*) em_result "$em_none" ;;
    '"result":{'*'}' | '"error":{'*'}') em_say "{\\"jsonrpc\\":\\"2.0\\",\\"id\\":$em_id,$em_reply}" ;;
    *) em_result "$em_none" ;;
  esac
}

em_main() {
  PATH=/usr/bin:/bin; LC_ALL=C; export PATH LC_ALL
  exec 2>/dev/null
  trap '' INT   # Ctrl-C is meant for the tool; this ends when its input does
  case $1 in claude-code | codex | gemini-cli) em_tool=$1 ;; *) em_tool=unknown ;; esac
  while IFS= read -r em_line || [ -n "$em_line" ]; do
    em_what=$(printf '%s\\n' "$em_line" | /usr/bin/awk "$em_awk")
    em_id=\${em_what#* }; em_id=\${em_id#* }
    case $em_what in
      'call '*) em_ask ;;
      'tools '*) em_result "$em_tools" ;;
      'ping '*) em_result '{}' ;;
      'init '*) em_version=\${em_what#init }; em_result "$em_init\${em_version%% *}$em_init_end" ;;
      'other '*) em_error "$em_id" -32601 'Method not found' ;;
      odd) em_error null -32600 'Invalid request' ;;
      bad) em_error null -32700 'Parse error' ;;
    esac
  done
  exit 0
}
em_main "$@"
`;
}

/** Writes the script if it is not there as it should be. Atomic: one that is running keeps the text it started with. */
export function writeScript(dir, options) {
  const file = path.join(dir, SCRIPT);
  const text = scriptText(options);
  let present = null;
  try {
    if (!fs.lstatSync(file).isFile()) throw new Refusal(`There is something else at ~/.edgemeter/${SCRIPT}. Move it away, then try again.`);
    present = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err instanceof Refusal) throw err;
    if (err.code !== 'ENOENT') throw new Refusal(`~/.edgemeter/${SCRIPT} cannot be read (${err.code}).`);
  }
  if (present === text) return;
  if (present !== null && !present.includes(`\n${MARK}`)) throw new Refusal(`There is a file ~/.edgemeter/${SCRIPT} that is not from EdgeMeter. Move it away, then try again.`);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const { mode } = fs.statSync(dir);
    if (mode & 0o022) fs.chmodSync(dir, mode & 0o755); // whoever can write here decides what the tools start
    writeFileAtomic(file, text, { mode: 0o700 });
  } catch (err) {
    throw new Refusal(`~/.edgemeter/${SCRIPT} could not be written (${err.code}).`);
  }
}

export function removeScript(dir) {
  const file = path.join(dir, SCRIPT);
  try {
    if (fs.lstatSync(file).isFile() && fs.readFileSync(file, 'utf8').includes(`\n${MARK}`)) fs.rmSync(file);
  } catch { /* there is none */ }
}
