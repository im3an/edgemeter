// The hook command: a small POSIX shell script that hands a request to the app and prints the answer.
//
// The whole script stands in the command itself, in the settings of the tool. There is no script file that somebody could
// replace, nothing to check first and run later, and what Codex asks the user to trust is all there is.
//
// It fails towards the terminal. Whatever goes wrong, it prints nothing and exits with 0, and the tool asks as usual.
// What it prints is one of two sentences given to it in the command; nothing that comes over the socket is ever passed on.
//
//   1. GET  /v1/ping            is the app alive? one second at most
//   2. POST /v1/ask             the request as the tool sent it. The reply begins at once and grows by a few dots every
//                               second, so that a frozen app is noticed; it ends with the decision: "allow <token>"
//   3. POST /v1/confirm/<token> "I am still here and about to print": answered "allow <token> go", once
//   4. POST /v1/done/<token>    "printed". Only now the app reports the answer as given.
// Without step 3 nothing is printed, without step 4 the user is told that the answer may not have arrived.

import fs from 'node:fs';
import path from 'node:path';

export const FOLDER = 'run';
export const SOCKET = 'ask.sock';
export const TOOLS = ['claude-code', 'codex', 'gemini-cli'];
export const BEAT = '.....';

/**
 * How long a request may wait, in seconds.
 * claude-code: measured with 2.1.358, the terminal asks at the same time, so waiting costs nothing.
 *   subagent: measured too, for them the terminal asks only after the hook has ended.
 *   unattended (claude -p): nobody else can answer and the run stands still meanwhile.
 * codex: the terminal asks only after the hook has ended.
 * gemini-cli: the same, and it takes no answer: the hook only reports and ends at once.
 */
export const WAIT = { 'claude-code': 3600, subagent: 60, unattended: 30, codex: 60, 'gemini-cli': 0 };
/** Seconds without a sign of life from the app. curl needs some five more to notice that it has become quiet. */
const SILENCE = 8;

export const MESSAGE = 'The user denied this in EdgeMeter. Do not try to get the same result in another way; ask what to do instead.';
const decision = (d) => JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d } });
/** The same for Claude Code and Codex. Codex refuses `interrupt`, `updatedInput` and `updatedPermissions`. */
export const OUTPUT = { allow: decision({ behavior: 'allow' }), deny: decision({ behavior: 'deny', message: MESSAGE }) };

/** Features of Codex under which it leaves a command's additional permissions out of what it tells the hook. */
export const HIDING = ['exec_permission_approvals', 'request_permissions'];

// It has to survive inside '…' in sh, bash, zsh and fish, on one line: no single quotes, no backslashes, no line breaks.
// The names begin with em_ because Gemini CLI puts in environment variables wherever it finds $name in its settings.
const CURL = '/usr/bin/curl -q -s -f --unix-socket "$em_sock" --noproxy "*"';
const LINES = [
  ': EdgeMeter shows permission requests and prints your answer. It never decides by itself, and without an answer it prints nothing;',
  'PATH=/usr/bin:/bin; LC_ALL=C; export PATH LC_ALL;',
  'em_no() { cat >/dev/null; exit 0; };',
  'em_attended=1; em_hidden=0;',
  'case $2 in',
  `claude-code) em_wait=${WAIT['claude-code'] + 5};`,
  `case $CLAUDE_CODE_SESSION_ATTENDED/$CLAUDE_CODE_ENTRYPOINT in 0/* | /sdk-cli) em_attended=0; em_wait=${WAIT.unattended + 5} ;; esac ;;`,
  `codex) em_wait=${WAIT.codex + 5};`,
  `case $(ps -ww -o args= -p "$PPID") in ${HIDING.map((w) => `*${w}*`).join(' | ')}) em_hidden=1 ;; esac ;;`,
  'gemini-cli) em_wait=2 ;;',
  '*) em_no ;;',
  'esac;',
  `em_sock=$HOME/.edgemeter/${FOLDER}/${SOCKET};`,
  '[ -S "$em_sock" ] && [ -O "$em_sock" ] && [ -x /usr/bin/curl ] || em_no;',
  `em_reply=$(${CURL} --fail-early --max-time 1 -o /dev/null http://edgemeter/v1/ping`,
  `--next ${CURL.replace('/usr/bin/curl -q ', '')} --max-time "$em_wait" --speed-limit 1 --speed-time ${SILENCE} -H Expect: -H Content-Type:application/json`,
  '-H "X-EdgeMeter-Tool: $2" -H "X-EdgeMeter-Process: $$ $PPID $em_attended $em_hidden" --data-binary @- http://edgemeter/v1/ask) || em_no;',
  'em_end=${em_reply##*.};',
  'case ${em_reply%"$em_end"} in "" | *[!.]*) exit 0 ;; esac;',
  'em_word=${em_end%% *}; em_token=${em_end#* };',
  'case $em_word in allow | deny) ;; *) exit 0 ;; esac;',
  'case $em_token in "" | *[!0-9a-f]*) exit 0 ;; esac;',
  '[ "$em_end" = "$em_word $em_token" ] || exit 0;',
  `em_go=$(${CURL} --max-time 2 -X POST "http://edgemeter/v1/confirm/$em_token") || exit 0;`,
  '[ "$em_go" = "$em_word $em_token go" ] || exit 0;',
  'case $em_word in allow) printf %s "$3" ;; deny) printf %s "$4" ;; esac || exit 0;',
  `${CURL} --max-time 1 -o /dev/null -X POST "http://edgemeter/v1/done/$em_token";`,
  'exit 0',
];
export const SOURCE = LINES.join(' ');

/** What the tools are told to run. The frame around the script makes sure that nothing in it, not even an error of syntax,
 *  can end with anything but 0 or say a word: Codex reads 2 with a message as "deny". `exec`: the script's parent is then the tool itself, and the app can see when that is
 *  gone. A change here means that users have to connect again, and that Codex asks them for their trust again:
 *  add the SHA-256 of the former command to FORMER. */
export const commandFor = (tool) => `exec /bin/sh -c 'trap "exit 0" 0; exec 2>/dev/null; eval "$1"' edgemeter '${SOURCE}' ${tool}${tool === 'gemini-cli' ? '' : ` '${OUTPUT.allow}' '${OUTPUT.deny}'`}`;

/** SHA-256 of every other command that EdgeMeter has ever written; anything else belongs to the user. */
export const FORMER = {
  // test -r ~/.edgemeter/permission.sh && exec sh ~/.edgemeter/permission.sh <tool> || true
  'claude-code': ['67d01cff3a87febc3b4c9c18dd8ab2308d74ab7212a2fce4e140b1d1fc8e9607'],
  codex: ['06720e568777fb063ead74091d2d39c6028272cb44ed9f32fea4cde31e0aa864'],
  'gemini-cli': ['921b3abd5e78f659f8e15755f8858a0eba417fd239e7d5f5b029f787688446be'],
};

/** Before the script stood in the command it was a file. Whatever still calls it finds nothing and stays silent. */
export function removeOldScript(dir) {
  const file = path.join(dir, 'permission.sh');
  try {
    if (fs.readFileSync(file, 'utf8').includes('\n# Written by EdgeMeter.')) fs.rmSync(file);
  } catch { /* there is none */ }
}
