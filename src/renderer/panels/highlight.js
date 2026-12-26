// Colours for code. It never changes a character, and it would rather say nothing than something wrong:
// what a shell or an interpreter would run must not look like a comment or like mere text. Each language is a small machine with
// a stack of its own, never one big expression, so the time grows with the length only. As soon as a machine is not sure
// (quotes that do not close, rules that differ between shells), everything from the last safe point on stays plain.
//
// Kinds: command flag string number keyword path variable operator comment, and add del for patches. null = plain.

const DOUBT = Symbol('not sure');
const doubt = () => { throw DOUBT; };
const DEEP = 200;                // brackets within brackets; nobody can read more, and looking through them must stay quick

const words = (s) => new Set(s.split(' '));
const EXTENSIONS = {
  shell: 'sh bash zsh ksh command bashrc zshrc zprofile zshenv bash_profile bash_aliases profile envrc',
  js: 'js jsx mjs cjs tsx', ts: 'ts mts cts', json: 'json webmanifest', python: 'py pyi pyw', css: 'css', html: 'html htm xhtml svg xml vue plist', diff: 'diff patch',
};
const BY_EXTENSION = new Map(Object.entries(EXTENSIONS).flatMap(([name, list]) => list.split(' ').map((x) => [x, name])));
/** The language of a file by its name, or null. */
export const languageOf = (path) => BY_EXTENSION.get(/\.([^./\\]+)$/.exec(String(path ?? '').slice(-40))?.[1].toLowerCase()) ?? null;

/* The bounded patterns can take several units per character; without a bound they run out of memory on names of millions of letters. */
/** Where a sticky pattern (one run of characters) ends when it starts at `i`; `i` itself if it does not match. */
const span = (pattern, text, i) => { pattern.lastIndex = i; return pattern.test(text) ? pattern.lastIndex : i; };

/* ------------------------------------------------------------------ shell */

const BLANK = /[ \t]+/y;
const NAME = /[A-Za-z_][A-Za-z0-9_]*/y;
const PLAIN = /[^ \t\n;&|()<>"'`$\\]+/y;
const IN_QUOTES = /[^"\\$`]+/y;
const IN_BODY = /[^\\$`]+/y;
const IN_PARAMETER = /[^}"'\\$`]+/y;
const DELIMITER = /[A-Za-z0-9_.-]+/y;
const SUM_NUMBER = /[0-9A-Za-z_#@.]+/y;
const ENDS_WORD = words(' ;&|)<>'.split('').join(' ')).add(' ').add('\t').add('\n');

const GO_ON = words('if then else elif while until do { ! time coproc');
const ENDS = words('fi done }');
/** Commands that start another one, with the letters of their options that take a value. */
const PREFIX = {
  sudo: 'ugpCrtTURDh', doas: 'uC', env: 'uSCP', nice: 'n', nohup: '', command: '', builtin: '', exec: 'a', xargs: 'nIPLsdEaJRS', timeout: 'sk', gtimeout: 'sk',
  caffeinate: 'tw', stdbuf: 'ioe', arch: '', noglob: '', nocorrect: '', setsid: '', ionice: 'cnp',
};
const LONG_WITH_VALUE = words('--user --group --unset --chdir --host --prompt --signal --kill-after --adjustment --max-args --max-procs --replace --delimiter --arg-file --split-string --close-from --role --type');
const DECLARES = words('export declare local readonly typeset integer');
/** They run text they are given. That text is not drawn as harmless. */
const RUNS_TEXT = /^(?:[a-z]{0,2}sh|fish|tcsh|eval|trap|alias|su|ssh|watch|parallel|node|deno|bun|tsx|python[\d.]*|perl|ruby|php|osascript|lua|tclsh|expect|[gmn]?awk|psql|mysql|sqlite3|script|screen|tmux|at|batch|crontab|source|\.|(?:g|bsd)?(?:sed|tar|split|make|m4)|read|let|declare|typeset|integer|mapfile|readarray|compgen|complete|zstyle)$/;
const RUNS_AS_ARGUMENT = /^(?:(?:ba|z|da|k|a)?sh|fish|eval|node|python[\d.]*|perl|ruby|osascript)$/;
const TAKES_CODE = /^(?:-[A-Za-z]{0,2}[ceEr]|--?(?:eval|command|exec|execute|cmd|run|print|init-command))$/;
/** test -v, printf -v and print -P look into their text for commands. */
const LOOKS_INSIDE = words('test [ printf print');
/** Text in quotes that some command may run after all: a[$(…)] as the name of a variable, or $(…) in a prompt. Also $'\x24(…)'. */
const HOLDS_CODE = /\$\(|`|\[\$/;
const HIDES_CODE = /\\[xuUcC0-7]/;
/* The programs that run what they read, and those that start another one. */
const READS_CODE = /(?<![\w-])(?:(?:ba|z|da|k|mk|a|s|c|tc|fi|r)?sh|eval|source|su|node|deno|bun|tsx|python[\d.]*|perl|ruby|php|osascript|lua|tclsh|expect|psql|mysql|sqlite3|script|screen|tmux|at|batch|crontab|parallel|busybox|g?make|m4|bc|ed|ex|vim?|chmod)(?![\w-])|(?<!\S)\.(?!\S)/;
const STARTS = new RegExp(String.raw`(?<!\w)-(?:exec|ok)(?:dir)?(?!\w)|(?<![\w-])(?:${Object.keys(PREFIX).filter((k) => k !== 'xargs').join('|')})(?![\w-])`);
const BEFORE_COMMAND = /^(?:do|then|else|elif|if|while|until|time|coproc|!|[A-Za-z_]\w*\+?=.*|\d*[<>].*|)$/;
/**
 * May some text in quotes here be run in the end? Then none is drawn as harmless. Not worked out but suspected: something is passed on
 * or written to a file, and further on comes a program that runs what it reads, in whatever brackets; or a command is in a variable.
 */
export function runsLater(text) {
  if (text.length > 2_000_000) return true;
  const t = text.replace(/\\\n|["'\\]/g, '').replace(/[ \t]+/g, ' ').replace(/([<>])[& ]+/g, '$1');
  const passed = /\(\)|(?<!\w)function /.test(t) ? 0 : t.search(/(?<!\|)\|(?!\|)|>/);
  if (passed >= 0 && READS_CODE.test(t.slice(passed))) return true;
  return t.split(/[\n;|&`(){}]/).some((part) => {
    if (part.includes('$') && part.split(' ').find((w) => !BEFORE_COMMAND.test(w))?.includes('$')) return true;
    const at = Math.min(...[READS_CODE, STARTS].map((p) => part.search(p)).filter((n) => n >= 0));
    const xargs = /(?<![\w-])xargs /.test(part);
    return at < Infinity ? xargs || part.includes('$', at) : xargs && part.includes('$');
  });
}
/** Does a program that runs text stand in this command, outside of sentences in quotes? */
export const readsCode = (text) => READS_CODE.test(text.replace(/"[^"]*"|'[^']*'/g, (q) => (/\s/.test(q) ? '' : q.slice(1, -1))));
const MAY_RUN = /command|cmd|exec|eval|hook|script|pager|editor|shell|^PS\d|PROMPT|_ENV|alias|_SSH|ASKPASS|OPENER|BROWSER/i;

function* shell(text) {
  let i = 0;
  let out = [];
  const stack = [];
  const neutral = runsLater(text); // then no text in quotes is drawn as harmless
  let waiting = 0;               // heredocs announced, whose text comes after the line
  const code = (end, limit, inherit) => ({
    type: 'code', end, limit, inherit, exec: inherit, cmd: true, name: null, prev: null, prefix: null, eat: 0, redirect: false, word: null, cond: false,
    loop: null, cases: [], fn: false, pending: [], todo: [], pipe: 0, piped: false, fresh: false,
  });
  let f = code(null, text.length, false);

  const emit = (end, kind) => { if (end > i) { out.push({ end, kind }); i = end; } };
  /** Like emit, for text with line breaks in it. While a heredoc is announced, those mean different things to different shells. */
  const whole = (end, kind) => {
    if (waiting && text.slice(i, end).includes('\n')) doubt();
    if (kind === 'string') (f.type === 'quotes' ? f.of : f.word)?.strings.push(out.length);
    emit(end, kind);
  };
  const push = (frame) => { if (stack.length > DEEP) doubt(); frame.pipe = out.length; stack.push(f); f = frame; };
  const pop = () => { f = stack.pop(); };
  const inQuotes = () => f.type === 'quotes' || f.type === 'body' || (f.type === 'parameter' && f.quoted);
  const isCode = () => f.type === 'code' || f.type === 'list';

  function statement(piped = false) {
    Object.assign(f, { exec: f.inherit, cmd: true, name: null, prev: null, prefix: null, eat: 0, redirect: false, word: null, loop: null, fn: false, piped });
    if (!piped) { f.pipe = out.length; f.fresh = true; }
  }
  /** This command runs text it is given, and so it does with everything that is piped into it. */
  function runs() {
    f.exec = true;
    if (f.piped) for (let k = f.pipe; k < out.length; k += 1) if (out[k].kind === 'string') out[k].kind = null;
    f.pipe = out.length;
  }

  function startWord() {
    if (f.word) return f.word;
    let role = 'arg';
    if (f.redirect) role = 'target';
    else if (f.type === 'list' || f.cond || f.cases.at(-1) === 'pattern') role = 'arg';
    else if (f.loop === 'name') role = 'name';
    else if (f.eat > 0) { f.eat -= 1; role = 'value'; } else if (f.cmd) role = 'command';
    f.fresh = false;
    f.word = { from: i, strings: [], role, whole: true, text: null, code: TAKES_CODE.test(f.prev ?? ''), list: false };
    return f.word;
  }
  function endWord() {
    const w = f.word;
    if (!w) return;
    f.word = null;
    if (w.strings.length) {
      const raw = text.slice(w.from, i);
      if (HOLDS_CODE.test(raw.replace(/["'\\\n]/g, '')) || (raw.includes('$\'') && HIDES_CODE.test(raw)) || (f.name === 'export' && raw.includes('['))) for (const k of w.strings) out[k].kind = null;
    }
    if (w.role === 'target') { f.redirect = false; return; }
    if (w.role === 'command') { f.cmd = false; if (!w.whole) runs(); } // a command whose name is put together may be anything
    if (w.role === 'name') f.loop = 'in';
    f.prev = w.text;
  }
  /** The kind of quoted text in the current word. */
  function quotedKind(w) {
    if (w.role === 'command') return 'command';
    if (w.role === 'target') return 'path';
    return neutral || f.exec || w.code || (f.cmd && w.role !== 'assigned') ? null : 'string';
  }
  const valueKind = (s) => (/^\d+(?:\.\d+)?$/.test(s) ? 'number' : s.includes('/') || s[0] === '~' || s === '.' || s === '..' ? 'path' : null);

  /** A piece of a word without any quoting. */
  function plainPiece(end) {
    const first = !f.word;
    const w = startWord();
    const s = text.slice(i, end);
    const next = end < f.limit ? text[end] : ' ';
    const complete = first && (ENDS_WORD.has(next) || (next === '(' && text[end + 1] === ')'));
    if (complete) w.text = s; else w.whole = false;

    if (w.role === 'target') { emit(end, /^(?:\d+|-)$/.test(s) ? 'number' : 'path'); return; }
    if (w.role === 'name') { emit(end, complete ? 'variable' : null); return; }
    if (first && f.type === 'code' && !f.cond && (w.role === 'command' || (w.role === 'arg' && DECLARES.has(f.name)))) {
      let to = span(NAME, text, i);
      if (to > i && to < end) {
        const name = text.slice(i, to);
        if (text[to] === '+') to += 1;
        if (to < end && text[to] === '=') {
          if (w.role === 'command') w.role = 'assigned';
          if (MAY_RUN.test(name)) w.code = true;
          w.list = to + 1 === end;
          emit(i + name.length, 'variable');
          emit(to + 1, 'operator');
          if (end > i) emit(end, valueKind(text.slice(i, end)));
          return;
        }
      }
    }
    if (w.role === 'command') {
      if (complete) { emit(end, commandWord(s)); return; }
      if (first && f.prefix && s[0] === '-') { w.role = 'kept'; w.code = true; emit(end, 'flag'); return; }
      emit(end, 'command');
      return;
    }
    if (f.cond) { if (complete && s === ']]') { f.cond = false; emit(end, 'keyword'); return; } if (complete && s === '=~') { emit(end, 'operator'); return; } }
    if (complete && s === 'in' && f.loop === 'in') { f.loop = null; emit(end, 'keyword'); return; }
    if (f.cases.at(-1) === 'word' && f.prev !== 'case' && first) { if (!complete || s !== 'in') doubt(); f.cases[f.cases.length - 1] = 'pattern'; emit(end, 'keyword'); return; }
    if (complete && s === 'esac' && f.cases.at(-1) === 'pattern') { f.cases.pop(); emit(end, 'keyword'); return; }
    if (complete && f.name === 'find' && /^-(?:exec|execdir|ok|okdir)$/.test(s)) { emit(end, 'flag'); f.cmd = true; return; }
    if (complete && f.type === 'code' && RUNS_AS_ARGUMENT.test(s.slice(s.lastIndexOf('/') + 1))) f.exec = true;
    if (/^-\w*[vP]$/.test(s) && (f.cond || LOOKS_INSIDE.has(f.name))) f.exec = true;
    if (!complete && MAY_RUN.test(s)) w.code = true;
    if (first && s[0] === '-' && s.length > 1) {
      const equals = s.indexOf('=');
      emit(equals < 0 ? end : i + equals, 'flag');
      if (equals >= 0) { emit(i + 1, 'operator'); if (end > i) emit(end, valueKind(text.slice(i, end))); }
      return;
    }
    emit(end, valueKind(s));
  }

  /** A complete word where a command is expected. */
  function commandWord(s) {
    const w = f.word;
    const stay = (kind) => { w.role = 'kept'; return kind; };
    if (f.fn) { f.fn = false; return stay('command'); }
    if (!f.prefix) {
      if (GO_ON.has(s)) return stay('keyword');
      if (ENDS.has(s)) return 'keyword';
      if (s === 'for' || s === 'select') { f.loop = 'name'; return 'keyword'; }
      if (s === 'case') { if (stack.length) doubt(); f.cases.push('word'); return 'keyword'; }
      if (s === 'esac') { if (!f.cases.length) doubt(); f.cases.pop(); return 'keyword'; }
      if (s === 'in' && f.cases.at(-1) === 'word') { f.cases[f.cases.length - 1] = 'pattern'; return 'keyword'; }
      if (s === 'function') { f.fn = true; return stay('keyword'); }
      if (s === '[[') { f.cond = true; return 'keyword'; }
    }
    if (f.prefix && s[0] === '-') {
      f.eat = LONG_WITH_VALUE.has(s) || (s[1] !== '-' && f.prefix.takes.includes(s.at(-1))) ? 1 : 0;
      return stay('flag');
    }
    const name = s.slice(s.lastIndexOf('/') + 1);
    if (f.prefix?.duration) { f.prefix.duration = false; return stay('number'); }
    if (Object.hasOwn(PREFIX, name)) { f.prefix = { takes: PREFIX[name], duration: name.endsWith('timeout') }; return stay('keyword'); }
    f.name = name;
    if (RUNS_TEXT.test(name)) runs();
    return 'command';
  }

  const inherited = () => (isCode() ? f.exec || Boolean(f.word?.code) : f.inherit);

  function dollar(kind) {
    const n = i + 1 < f.limit ? text[i + 1] : '';
    if (n === '\\' && text[i + 2] === '\n') doubt();
    if (n === '[') doubt(); // old arithmetic, in some shells only
    const quoted = inQuotes();
    const inherit = inherited();
    if (n === '(') {
      if (text[i + 2] === '(') { emit(i + 3, 'operator'); push({ type: 'sum', limit: f.limit, depth: 0, inherit }); return; }
      emit(i + 2, 'operator');
      push(code(')', f.limit, inherit));
      return;
    }
    if (n === '{') {
      if (/[\s(|]/.test(text[i + 2] ?? ' ')) doubt(); // flags of zsh, and commands in newer versions of bash
      emit(i + 2, 'variable');
      push({ type: 'parameter', limit: f.limit, quoted, inherit });
      return;
    }
    const to = /[0-9@*#?$!-]/.test(n) ? i + 2 : span(NAME, text, i + 1);
    if (n && to > i + 1) { emit(Math.min(to, f.limit), 'variable'); return; }
    if (n === '\'' && !quoted) {
      if (f.type !== 'code' && f.type !== 'list') doubt();
      let end = i + 2;
      while (end < f.limit && text[end] !== '\'') end += text[end] === '\\' ? 2 : 1;
      if (end >= f.limit) doubt();
      whole(end + 1, kind);
      return;
    }
    emit(i + 1, kind);
  }

  function backtick() {
    const close = text.indexOf('`', i + 1);
    if (close < 0 || close >= f.limit) doubt();
    const inner = text.slice(i + 1, close);
    if (inner.includes('\\') || (inner.includes('"') && [f, ...stack].some((x) => x.type === 'quotes'))) doubt();
    const inherit = inherited();
    emit(i + 1, 'operator');
    push(code('`', close, inherit));
  }

  function readBodies() {
    const doc = f.todo[0];
    if (doc.end === undefined) {
      let at = i;
      let before = '';
      for (;;) {
        if (at >= f.limit) doubt();
        let stop = text.indexOf('\n', at);
        if (stop < 0 || stop > f.limit) stop = f.limit;
        let from = at;
        if (doc.tabs) while (text[from] === '\t') from += 1;
        if (text.startsWith(doc.word, from)) {
          if (from + doc.word.length === stop) { if (!doc.quoted && before === '\\') doubt(); doc.end = at; doc.stop = stop; break; }
          if (stack.length && !/[\w.-]/.test(text[from + doc.word.length])) doubt(); // "EOF)" ends it in some versions
        }
        before = text[stop - 1];
        at = stop + 1;
      }
      if (doc.quoted) emit(doc.end, null);
      else if (doc.end > i) push({ type: 'body', limit: doc.end, inherit: doc.exec });
      return;
    }
    emit(doc.stop, 'keyword');
    f.todo.shift();
    if (f.todo.length) { if (i >= f.limit) doubt(); emit(i + 1, null); }
  }

  function redirect() {
    const at = (s) => text.startsWith(s, i) && i + s.length <= f.limit;
    if (text[i + 1] === '\\') doubt();
    if (f.cond) { endWord(); emit(i + 1, 'operator'); return; }
    if (at('<(') || at('>(')) {
      const w = startWord();
      w.whole = false;
      w.text = null;
      const inherit = inherited() || w.role === 'command';
      emit(i + 2, 'operator');
      push(code(')', f.limit, inherit));
      return;
    }
    if (f.word?.role === 'command' && /^\d+$/.test(f.word.text ?? '')) f.word = null; // "2> file" before the command
    else endWord();
    if (f.type === 'list' || f.redirect) doubt();
    f.fresh = false;
    if (at('<<<')) { emit(i + 3, 'operator'); return; }
    if (at('<<')) {
      if (f.end === '`') doubt();
      const tabs = text[i + 2] === '-';
      emit(i + (tabs ? 3 : 2), 'operator');
      emit(span(BLANK, text, i), null);
      const q = text[i] === '\'' || text[i] === '"' || text[i] === '\\' ? text[i] : '';
      const from = i + q.length;
      const to = span(DELIMITER, text, from);
      const end = to + (q === '\\' ? 0 : q.length);
      if (to === from || end > f.limit || (end > to && text[to] !== q) || (end < f.limit && !ENDS_WORD.has(text[end]))) doubt();
      emit(end, 'keyword');
      f.pending.push({ word: text.slice(from, to), quoted: q !== '', tabs, exec: f.exec });
      waiting += 1;
      return;
    }
    const two = ['>>', '<>', '>|', '>&', '<&'].some(at);
    if (text[i + 1] === '!' || (two && /[!|&]/.test(text[i + 2] ?? ''))) doubt();
    emit(i + (two ? 2 : 1), 'operator');
    f.redirect = true;
  }

  function separator(c) {
    if (c === '&' && text[i + 1] === '>') {
      endWord();
      if (f.redirect) doubt();
      emit(i + (text[i + 2] === '>' ? 3 : 2), 'operator');
      f.redirect = true;
      f.fresh = false;
      return;
    }
    endWord();
    if (f.type === 'list' || f.redirect) doubt();
    if (c === ';' && (text[i + 1] === ';' || text[i + 1] === '&')) {
      if (f.cases.at(-1) !== 'body') doubt();
      emit(i + (text.startsWith(';;&', i) ? 3 : 2), 'operator');
      statement();
      f.cases[f.cases.length - 1] = 'pattern';
      return;
    }
    if (text[i + 1] === '\\' && text[i + 2] === '\n') doubt();
    const twin = text[i + 1] === c || (c === '|' && text[i + 1] === '&');
    const pipe = c === '|' && text[i + 1] !== '|';
    emit(i + (twin ? 2 : 1), 'operator');
    if (!f.cond && f.cases.at(-1) !== 'pattern') statement(pipe);
  }

  function open() {
    const w = f.word;
    if (w?.role === 'assigned' && w.list && text[i - 1] === '=') { emit(i + 1, 'operator'); w.list = false; push({ ...code(')', f.limit, w.code), type: 'list' }); return; }
    if (text[i + 1] === ')' && f.type === 'code' && !f.cond && !f.prefix && !f.redirect && f.cases.at(-1) !== 'pattern' && (w ? w.whole && w.text && (w.role === 'command' || w.role === 'kept') : f.prev !== null && !f.cmd)) {
      endWord();
      emit(i + 2, 'operator');
      statement();
      f.fresh = false;
      return;
    }
    if (w || f.type === 'list' || f.redirect) doubt();
    if (f.cond || f.cases.at(-1) === 'pattern') { emit(i + 1, 'operator'); return; }
    if ((f.cmd || f.loop === 'name') && !f.prefix && text[i + 1] === '(') {
      emit(i + 2, 'operator');
      f.loop = null;
      f.cmd = false;
      f.fresh = false;
      push({ type: 'sum', limit: f.limit, depth: 0, inherit: f.inherit, statement: true });
      return;
    }
    if (!f.cmd || f.prefix) doubt();
    emit(i + 1, 'operator');
    f.cmd = false;
    f.fresh = false;
    push(code(')', f.limit, f.inherit));
  }

  function inCode() {
    if (f.todo.length) { readBodies(); return; }
    const c = text[i];
    if (c === ' ' || c === '\t') { endWord(); emit(Math.min(span(BLANK, text, i), f.limit), null); return; }
    if (c === '\n') {
      endWord();
      if (f.redirect || waiting > f.pending.length) doubt();
      waiting -= f.pending.length;
      f.todo = f.pending;
      f.pending = [];
      emit(i + 1, null);
      if (f.type === 'code' && !f.cond) statement();
      return;
    }
    if (c === '#' && !f.word) {
      if (f.cond || f.redirect || (text[i - 1] === '\n' && text[i - 2] === '\\')) doubt();
      let end = text.indexOf('\n', i);
      if (end < 0 || end > f.limit) end = f.limit;
      if (stack.length && /[)'"`]/.test(text.slice(i, end))) doubt(); // shells do not agree on where the bracket ends
      emit(end, 'comment');
      return;
    }
    if (c === ';' || c === '|' || c === '&') { separator(c); return; }
    if (c === '(') { open(); return; }
    if (c === ')') {
      endWord();
      if (f.cond) { emit(i + 1, 'operator'); return; }
      if (f.cases.at(-1) === 'pattern') { emit(i + 1, 'operator'); statement(); f.fresh = false; f.cases[f.cases.length - 1] = 'body'; return; }
      if (f.end !== ')' || f.pending.length || f.redirect || f.cases.length) doubt();
      pop();
      emit(i + 1, 'operator');
      return;
    }
    if (c === '<' || c === '>') { redirect(); return; }
    if (c === '\\' && text[i + 1] === '\n') { emit(Math.min(i + 2, f.limit), null); return; }
    if (c === '\\' || c === '\'' || c === '"' || c === '$' || c === '`') {
      const w = startWord();
      if (w.role === 'name') doubt();
      w.whole = false;
      w.text = null;
      w.list = false;
      const kind = quotedKind(w);
      if (c === '\\') emit(Math.min(i + 2, f.limit), w.role === 'command' ? 'command' : null);
      else if (c === '\'') {
        const end = text.indexOf('\'', i + 1);
        if (end < 0 || end >= f.limit) doubt();
        whole(end + 1, kind);
      } else if (c === '"') {
        const inherit = inherited();
        whole(i + 1, kind);
        push({ type: 'quotes', limit: f.limit, kind, inherit, of: w });
      } else if (c === '`') backtick();
      else dollar(kind);
      return;
    }
    plainPiece(Math.min(span(PLAIN, text, i), f.limit));
  }

  function inSum() {
    const c = text[i];
    if (/["'`\\#{\n]/.test(c) || (c === ';' && !f.statement)) doubt();
    if (c === ' ' || c === '\t') emit(Math.min(span(BLANK, text, i), f.limit), null);
    else if (c === '$') dollar(null);
    else if (c === '(') { f.depth += 1; emit(i + 1, 'operator'); } else if (c === ')') {
      if (f.depth) { f.depth -= 1; emit(i + 1, 'operator'); return; }
      if (text[i + 1] !== ')' || i + 2 > f.limit) doubt();
      pop();
      emit(i + 2, 'operator');
    } else if (/[0-9]/.test(c)) emit(Math.min(span(SUM_NUMBER, text, i), f.limit), 'number');
    else if (/[A-Za-z_]/.test(c)) emit(Math.min(span(NAME, text, i), f.limit), 'variable');
    else emit(i + 1, 'operator');
  }

  function step() {
    const c = text[i];
    if (isCode()) { inCode(); return; }
    if (f.type === 'sum') { inSum(); return; }
    if (c === '$') { dollar(f.type === 'parameter' ? 'variable' : f.kind ?? null); return; }
    if (c === '`') { backtick(); return; }
    if (f.type === 'parameter') {
      if (c === '}') { pop(); emit(i + 1, 'variable'); return; }
      if (c === '\\') { whole(Math.min(i + 2, f.limit), 'variable'); return; }
      if (c === '"' || c === '\'') {
        if (f.quoted) doubt();
        if (c === '"') { emit(i + 1, 'variable'); push({ type: 'quotes', limit: f.limit, kind: 'variable', inherit: f.inherit }); return; }
        const end = text.indexOf('\'', i + 1);
        if (end < 0 || end >= f.limit) doubt();
        whole(end + 1, 'variable');
        return;
      }
      const end = Math.min(span(IN_PARAMETER, text, i), f.limit);
      if (/[<>=]\(/.test(text.slice(i, end))) doubt();
      whole(end, 'variable');
      return;
    }
    if (c === '\\') { whole(Math.min(i + 2, f.limit), f.kind ?? null); return; }
    if (f.type === 'quotes') {
      if (c === '"') { whole(i + 1, f.kind); pop(); return; }
      whole(Math.min(span(IN_QUOTES, text, i), f.limit), f.kind);
      return;
    }
    whole(Math.min(span(IN_BODY, text, i), f.limit), null);
  }

  for (;;) {
    if (i >= f.limit) {
      if (!stack.length) break;
      if (f.type === 'body') { pop(); continue; }
      if (f.end !== '`' || f.pending.length || f.todo.length || f.redirect) doubt();
      endWord();
      pop();
      emit(i + 1, 'operator');
      continue;
    }
    step();
    if (!stack.length && f.fresh && !f.pending.length && !f.todo.length && out.length) { yield out; out = []; f.pipe = 0; }
  }
  endWord();
  if (f.todo.length) doubt();
  yield out;
}

/* ------------------------------------------------------------------ JavaScript, TypeScript */

const SPACE = /[ \t\f\v]+/y;
const ANY_SPACE = /\s+/y;
const JS_NAME = /[\p{ID_Start}$_][\p{ID_Continue}$]{0,2000}/uy;
const JS_NUMBER = /[0-9][0-9A-Za-z_.]*/y;
const DIGITS = /[0-9_]+/y;
const REGEX_FLAGS = /[a-z]*/y;
const TAG_NAME = /[\p{ID_Continue}$.:-]{1,2000}/uy;
const TAG_END = /[\p{ID_Continue}$.:\- \n\t]{0,2000}/uy;
const TAG_TEXT = /[^<{]+/y;
const JS_BREAK = /[\n\r\u2028\u2029]/g;
const JS_WORDS = words('abstract as async await break case catch class const continue debugger declare default delete do else enum export extends finally for from function get if implements import in instanceof interface is keyof let module namespace new of override private protected public readonly return satisfies set static switch throw try type typeof var void while with yield');
/** Those that can never be a name. After the others a "/" may still be a division. */
const JS_RESERVED = words('case catch class const default delete do else export extends finally for function if import in instanceof new return switch throw try typeof var void while with');
const JS_VALUES = words('this super true false null undefined NaN Infinity');
const JS_AFTER_TEXT = words('in instanceof as of satisfies from else with assert');

const nextOf = (pattern, text, i) => { pattern.lastIndex = i; return pattern.exec(text)?.index ?? text.length; };

function* javascript(text, jsx) {
  let i = 0;
  let out = [];
  let prev = 'op';               // op: a value may follow; value: an operator; close: either, after ) and }; word: either, after words like "of"
  let line = true;               // nothing but space since the last line break
  let dot = false;
  let first = true;              // nothing yet: in a part of a file, a "/" could be a division after all
  const stack = [];
  const emit = (end, kind) => { if (end > i) { out.push({ end, kind }); i = end; } };
  const after = (what) => { prev = what; line = false; dot = false; first = false; };

  function string(quote) {
    if (prev !== 'op' && prev !== 'word' && !line) doubt();
    let end = i + 1;
    while (text[end] !== quote) {
      if (end >= text.length || text[end] === '\n' || text[end] === '\r') doubt();
      end += text[end] === '\\' ? (text[end + 1] === '\r' && text[end + 2] === '\n' ? 3 : 2) : 1;
    }
    end += 1;
    // Text, and then a name or more text with nothing between: then this was not the start of a text but the end of one.
    const next = span(SPACE, text, end);
    const to = span(JS_NAME, text, next);
    if (to > next ? !JS_AFTER_TEXT.has(text.slice(next, Math.min(to, next + 12))) : /["'0-9`\\]/.test(text[next] ?? '')) doubt();
    emit(end, 'string');
    after('value');
  }

  function tag() {               // at the "<" of a JSX tag
    const f = stack.at(-1);
    if (text[i + 1] === '/') {
      const end = span(TAG_END, text, i + 2);
      if (text[end] !== '>' || !f.open) doubt();
      emit(end + 1, 'keyword');
      f.open -= 1;
      if (!f.open) { stack.pop(); after('value'); }
      return;
    }
    emit(Math.max(i + 1, span(TAG_NAME, text, i + 1)), 'keyword');
    f.inTag = true;
  }

  function markup() {
    const f = stack.at(-1);
    const c = text[i];
    if (c === '{') { emit(i + 1, 'operator'); stack.push({ type: 'code', depth: 0 }); after('op'); return; }
    if (!f.inTag) {
      if (c !== '<') { emit(span(TAG_TEXT, text, i), null); return; }
      if (!/[\p{ID_Start}$_/>]/u.test(text[i + 1] ?? '')) doubt();
      tag();
      return;
    }
    if (/\s/.test(c)) emit(span(ANY_SPACE, text, i), null);
    else if (c === '=') emit(i + 1, 'operator');
    else if (c === '"' || c === '\'') {
      const end = text.indexOf(c, i + 1);
      if (end < 0 || text[i - 1] !== '=') doubt();
      emit(end + 1, 'string');
    } else if (c === '/' && text[i + 1] === '>') {
      emit(i + 2, 'keyword');
      f.inTag = false;
      if (!f.open) { stack.pop(); after('value'); }
    } else if (c === '>') { emit(i + 1, 'keyword'); f.inTag = false; f.open += 1; } else {
      const end = span(TAG_NAME, text, i);
      if (end === i) doubt();
      emit(end, 'flag');
    }
  }

  function template() {
    let end = i;
    while (end < text.length && text[end] !== '`' && !(text[end] === '$' && text[end + 1] === '{')) end += text[end] === '\\' ? 2 : 1;
    if (end >= text.length) doubt();
    if (text[end] === '`') { emit(end + 1, 'block'); stack.pop(); after('value'); return; }
    emit(end, 'block');
    emit(end + 2, 'operator');
    stack.push({ type: 'code', depth: 0 });
    after('op');
  }

  function slash() {
    if (text[i + 1] === '/') { emit(nextOf(JS_BREAK, text, i), 'comment'); return; }
    if (text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) doubt();
      if (/[\n\r\u2028\u2029]/.test(text.slice(i, end))) line = true;
      emit(end + 2, 'comment');
      return;
    }
    if (prev !== 'op') {
      if (prev !== 'value' || line) { // division, or an expression between slashes?
        let k = i + 1;
        while (k < text.length && text[k] !== '\n' && text[k] !== '\r' && text[k] !== '/') k += 1;
        if (text[k] === '/') doubt();
      }
      emit(i + 1, 'operator');
      after('op');
      return;
    }
    let inClass = false;
    let end = i + 1;
    for (; ; end += 1) {
      if (text[end] === '\\') end += 1;
      else if (text[end] === '[') inClass = true;
      else if (text[end] === ']') inClass = false;
      else if (text[end] === '/' && !inClass) break;
      if (/[\n\r\u2028\u2029]/.test(text[end] ?? '\n')) doubt();
    }
    emit(span(REGEX_FLAGS, text, end + 1), first ? 'block' : 'string');
    after('value');
  }

  function name(to) {
    const word = to - i < 20 ? text.slice(i, to) : '';
    const next = text[span(SPACE, text, to)];
    const known = dot || next === ':' ? null : JS_VALUES.has(word) ? 'value' : JS_WORDS.has(word) ? 'op' : null;
    emit(to, known ? 'keyword' : next === '(' ? 'command' : null);
    after(known === 'op' && !JS_RESERVED.has(word) ? 'word' : known ?? 'value');
  }

  function inCode(f) {
    const c = text[i];
    if (text.startsWith('<!--', i) || (line && text.startsWith('-->', i))) doubt(); // a comment in scripts, but not in modules
    if (/[\n\r\u2028\u2029]/.test(c)) { emit(i + 1, null); line = true; return; }
    let to = span(SPACE, text, i);
    if (to > i) { emit(to, null); return; }
    if (c === '\'' || c === '"') { string(c); return; }
    if (c === '`') { emit(i + 1, 'block'); stack.push({ type: 'template' }); return; }
    if (c === '/') { slash(); return; }
    to = span(JS_NUMBER, text, i);
    if (to > i) {
      if (/[eE]/.test(text[to - 1]) && /[+-]/.test(text[to] ?? '')) to = Math.max(to, span(DIGITS, text, to + 1)); // 1e+5
      emit(to, 'number');
      after('value');
      return;
    }
    to = span(JS_NAME, text, i);
    if (to > i) { name(to); return; }
    if (c === '{') { if (f) f.depth += 1; emit(i + 1, 'operator'); after('op'); return; }
    if (c === '}') {
      emit(i + 1, 'operator');
      if (f && !f.depth) { stack.pop(); after('op'); return; }
      if (f) f.depth -= 1;
      after('close');
      return;
    }
    if (c === '<' && jsx && prev !== 'value' && /[\p{ID_Start}$_>]/u.test(text[i + 1] ?? '')) {
      if (prev !== 'op') doubt();
      stack.push({ type: 'jsx', open: 0, inTag: false });
      tag();
      return;
    }
    if (c === '.') {
      const alone = text[i + 1] !== '.' && text[i - 1] !== '.';
      emit(i + 1, 'operator');
      after('op');
      dot = alone;
      return;
    }
    const twin = (c === '+' || c === '-') && text[i + 1] === c;
    if (c === ')' || twin || (c === '!' && text[i + 1] !== '=' && prev !== 'op')) { emit(i + (twin ? 2 : 1), 'operator'); after('close'); return; }
    const operator = /[=+\-*%&|^~!?:;,<>([@#]/.test(c);
    emit(i + 1, operator || c === ']' ? 'operator' : null);
    after(operator ? 'op' : 'value');
  }

  if (text.startsWith('#!')) emit(nextOf(JS_BREAK, text, 0), 'comment');
  while (i < text.length) {
    const f = stack.at(-1);
    if (f?.type === 'jsx') markup();
    else if (f?.type === 'template') template();
    else inCode(f);
    if (!stack.length && out.length) { yield out; out = []; }
  }
  if (stack.length) doubt();
}

/* ------------------------------------------------------------------ Python */

const PY_NAME = /[\p{ID_Start}_][\p{ID_Continue}]{0,2000}/uy;
const PY_BREAK = /[\n\r]/g;
const PY_WORDS = words('and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield');
const PY_VALUES = words('True False None self cls');
const PY_AFTER_TEXT = words('and as else for if in is not or async');
const PY_PREFIX = /^(?:[rbuft]|br|rb|fr|rf|tr|rt)$/i;

function* python(text) {
  let i = 0;
  let out = [];
  let prev = 'op';               // op: a value may follow; text: so may more text; value: an operator
  const stack = [];              // text with code in it, the code in there, and its format
  const emit = (end, kind) => { if (end > i) { out.push({ end, kind }); i = end; } };

  /** After text there is an operator, a bracket, a few words or more text. Otherwise it was the end of a text, not its start. */
  function checkAfter(end) {
    const next = span(SPACE, text, end);
    const to = span(PY_NAME, text, next);
    const word = text.slice(next, Math.min(to, next + 8));
    if (to === next ? /[0-9\\]/.test(text[next] ?? '') : !PY_AFTER_TEXT.has(word) && !(PY_PREFIX.test(word) && /["']/.test(text[to] ?? ''))) doubt();
  }

  function string(prefix, at) {
    if (prev === 'value') doubt();
    const quote = text.startsWith(text[at].repeat(3), at) ? text[at].repeat(3) : text[at];
    if (stack.some((f) => f.quote?.[0] === quote[0])) doubt(); // before Python 3.12 this ends the outer text
    if (/[ft]/i.test(prefix)) { emit(at + quote.length, 'block'); stack.push({ type: 'text', quote }); return; }
    let end = at + quote.length;
    while (!text.startsWith(quote, end)) {
      if (end >= text.length || (quote.length === 1 && /[\n\r]/.test(text[end]))) doubt();
      end += text[end] === '\\' ? (text[end + 1] === '\r' && text[end + 2] === '\n' ? 3 : 2) : 1;
    }
    end += quote.length;
    checkAfter(end);
    emit(end, quote.length === 3 ? 'block' : 'string');
    prev = 'text';
  }

  /** f"…" up to the next { or its end; a format such as :>8 up to its } */
  function inText(f) {
    const format = f.type === 'format';
    const { quote } = f;
    let end = i;
    for (;;) {
      const c = text[end];
      if (c === undefined || (quote.length === 1 && (c === '\n' || c === '\r'))) doubt();
      if (text.startsWith(quote, end)) {
        if (format) doubt();
        checkAfter(end + quote.length);
        emit(end + quote.length, 'block');
        stack.pop();
        prev = 'text';
        return;
      }
      if (format && c === '}') { emit(end, null); stack.pop(); return; }
      if (c === '{' && !format && text[end + 1] === '{') { end += 2; continue; }
      if (c === '{') { emit(end, format ? null : 'block'); emit(end + 1, 'operator'); stack.push({ type: 'code', depth: 0, quote }); prev = 'op'; return; }
      end += c === '\\' && text[end + 1] !== '{' ? 2 : 1;
    }
  }

  function inCode(f) {
    const c = text[i];
    if (f && /[#\\\n\r]/.test(c)) doubt();
    if (c === '\n' || c === '\r') { emit(i + 1, null); prev = 'op'; return; }
    let to = span(SPACE, text, i);
    if (to > i) { emit(to, null); return; }
    if (c === '#') { emit(nextOf(PY_BREAK, text, i), 'comment'); return; }
    if (c === '"' || c === '\'') { string('', i); return; }
    to = span(PY_NAME, text, i);
    if (to > i) {
      const word = to - i < 12 ? text.slice(i, to) : '';
      if (text[to] === '"' || text[to] === '\'') {
        if (PY_PREFIX.test(word)) { string(word, to); return; }
        if (!PY_WORDS.has(word)) doubt();
      }
      const known = text[i - 1] === '.' ? null : PY_WORDS.has(word) ? 'op' : PY_VALUES.has(word) ? 'value' : null;
      emit(to, known ? 'keyword' : text[span(SPACE, text, to)] === '(' ? 'command' : null);
      prev = known ?? 'value';
      return;
    }
    to = span(JS_NUMBER, text, i);
    if (to > i) { emit(to, 'number'); prev = 'value'; return; }
    if (f && !f.depth && c === '}') { stack.pop(); emit(i + 1, 'operator'); return; }
    if (f && !f.depth && c === ':') { emit(i + 1, 'operator'); stack.push({ type: 'format', quote: f.quote }); return; }
    if (f && /[([{]/.test(c)) f.depth += 1;
    if (f && /[)\]}]/.test(c)) { if (!f.depth) doubt(); f.depth -= 1; }
    const operator = /[=+\-*/%&|^~<>!:;,.@()[\]{}]/.test(c);
    emit(i + 1, operator ? 'operator' : null);
    prev = operator && !/[)\]}]/.test(c) ? 'op' : c === '\\' ? 'op' : 'value';
  }

  while (i < text.length) {
    const f = stack.at(-1);
    if (stack.length > DEEP) doubt();
    if (f && f.type !== 'code') inText(f); else inCode(f);
    if (!stack.length && out.length) { yield out; out = []; }
  }
  if (stack.length) doubt();
}

/* ------------------------------------------------------------------ JSON, CSS, HTML, patches */

const JSON_NUMBER = /[-0-9][0-9.eE+-]*/y;
const LETTERS = /[A-Za-z_]+/y;

function* json(text) {
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    let end = span(ANY_SPACE, text, i);
    let kind = null;
    if (end === i) {
      if (c === '"') {
        end += 1;
        while (text[end] !== '"') { if (end >= text.length || text[end] === '\n') doubt(); end += text[end] === '\\' ? 2 : 1; }
        end += 1;
        kind = text[span(ANY_SPACE, text, end)] === ':' ? 'flag' : 'string';
      } else if ((end = span(JSON_NUMBER, text, i)) > i) kind = 'number';
      else if ((end = span(LETTERS, text, i)) > i) kind = /^(?:true|false|null)$/.test(text.slice(i, Math.min(end, i + 6))) ? 'keyword' : null;
      else { if (c === '\'' || c === '/' || c === '`') doubt(); end = i + 1; kind = /[{}[\]:,]/.test(c) ? 'operator' : null; }
    }
    yield [{ end, kind }];
    i = end;
  }
}

const CSS_NUMBER = /\.?[0-9][0-9.]*[A-Za-z%]*/y;
const CSS_COLOR = /[0-9A-Fa-f]+/y;
const CSS_NAME = /[\p{L}_-][\p{L}0-9_-]{0,2000}/uy;

function* css(text) {
  let i = 0;
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    let end = span(ANY_SPACE, text, i);
    let kind = null;
    if (end === i) {
      if (c === '/' && text[i + 1] === '*') {
        end = text.indexOf('*/', i + 2) + 2;
        if (end < 2) doubt();
        kind = 'comment';
      } else if (c === '"' || c === '\'') {
        end = i + 1;
        while (text[end] !== c) { if (end >= text.length || /[\n\r\f]/.test(text[end])) doubt(); end += text[end] === '\\' ? 2 : 1; }
        end += 1;
        if (/[\p{L}0-9_"']/u.test(text[end] ?? '')) doubt();
        kind = 'string';
      } else if ((end = span(CSS_NUMBER, text, i)) > i) kind = 'number';
      else if (c === '#' && depth && (end = span(CSS_COLOR, text, i + 1)) > i + 1) kind = 'number';
      else if (c === '@' && (end = span(CSS_NAME, text, i + 1)) > i + 1) kind = 'keyword';
      else if ((end = span(CSS_NAME, text, i)) > i) {
        const isUrl = text[end] === '(' && end - i === 3 && /^url$/i.test(text.slice(i, end));
        if (isUrl && !/["']/.test(text[span(ANY_SPACE, text, end + 1)] ?? '')) {
          const close = text.indexOf(')', end); // what stands here without quotes knows no comments
          if (close < 0) doubt();
          yield [{ end: end + 1, kind: 'command' }];
          end = close;
          kind = 'path';
        } else kind = text.startsWith('--', i) ? 'variable' : text[end] === '(' ? 'command' : depth && text[end] === ':' ? 'flag' : null;
      } else {
        end = i + 1;
        if (c === '{') depth += 1;
        if (c === '}') depth = Math.max(0, depth - 1);
        if (c === '\\' && end < text.length) end += 1;
        else if (/[{}:;,()>+~*=[\]!]/.test(c)) kind = 'operator';
      }
    }
    yield [{ end, kind }];
    i = end;
  }
}

const RAW = words('script style textarea title xmp iframe noembed noframes noscript plaintext');
const HTML_TAG = /<\/?[A-Za-z][^\s/>]*/y;
const HTML_GAP = /[\s/]+/y;
const HTML_NAME = /[^\s/>=][^\s/>=]*/y;
const HTML_BARE = /[^\s>]+/y;
const COMMENT_END = /--!?>/g;

function* html(text) {
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '<') { let end = text.indexOf('<', i); if (end < 0) end = text.length; yield [{ end, kind: null }]; i = end; continue; }
    if (text.startsWith('<!--', i)) {
      // "<!-->" and "<!--->" are complete, and "--!>" ends one as well.
      let end = text[i + 4] === '>' ? i + 5 : text.startsWith('->', i + 4) ? i + 6 : 0;
      if (!end) { COMMENT_END.lastIndex = i + 4; if (!COMMENT_END.test(text)) doubt(); end = COMMENT_END.lastIndex; }
      yield [{ end, kind: 'comment' }];
      i = end;
      continue;
    }
    if (text[i + 1] === '?' || text[i + 1] === '%') doubt(); // a template: whatever it is, it runs
    if (text[i + 1] === '!') { const end = text.indexOf('>', i) + 1; if (!end) doubt(); yield [{ end, kind: null }]; i = end; continue; }
    let end = span(HTML_TAG, text, i);
    if (end === i) { yield [{ end: i + 1, kind: null }]; i += 1; continue; }
    const tag = text.slice(i + 1, Math.min(end, i + 12)).toLowerCase();
    const out = [{ end, kind: 'keyword' }];
    i = end;
    while (text[i] !== '>') {
      if (i >= text.length || text[i] === '<') doubt();
      end = span(HTML_GAP, text, i);
      if (end > i) { out.push({ end, kind: null }); i = end; continue; }
      end = span(HTML_NAME, text, i);
      if (end === i) doubt();
      const attribute = text.slice(i, end);
      out.push({ end, kind: 'flag' });
      i = span(ANY_SPACE, text, end);
      if (i > end) out.push({ end: i, kind: null });
      if (text[i] !== '=') continue;
      out.push({ end: i += 1, kind: 'operator' });
      end = span(ANY_SPACE, text, i);
      if (end > i) { out.push({ end, kind: null }); i = end; }
      if (text[i] === '"' || text[i] === '\'') { end = text.indexOf(text[i], i + 1) + 1; if (!end) doubt(); } else end = span(HTML_BARE, text, i);
      // Handlers, script addresses and the attributes of templates run.
      const safe = /^[a-z][a-z-]*$/i.test(attribute) && !/^(?:on|srcdoc|v-|x-)/i.test(attribute) && !/script|data:|[{&]/i.test(text.slice(i, end));
      if (end > i) out.push({ end, kind: safe ? 'block' : null });
      i = end;
    }
    out.push({ end: i += 1, kind: 'keyword' });
    yield out;
    if (RAW.has(tag)) {
      const close = new RegExp(`</${tag}[\\s/>]`, 'gi');
      close.lastIndex = i;
      const m = close.exec(text);
      if (!m) doubt();
      if (m.index > i) yield [{ end: i = m.index, kind: null }];
    }
  }
}

function* patch(text) {
  let i = 0;
  while (i < text.length) {
    let end = text.indexOf('\n', i) + 1;
    if (!end) end = text.length;
    if (/^(?:\*\*\* |diff|--- |\+\+\+ |@@)/.test(text.slice(i, i + 4))) yield [{ end, kind: 'keyword' }];
    else {
      if (text[i] === '+' || text[i] === '-') yield [{ end: i + 1, kind: text[i] === '+' ? 'add' : 'del' }];
      yield [{ end, kind: null }];
    }
    i = end;
  }
}

/* ------------------------------------------------------------------ outside */

const LIMIT = 500_000;           // characters; longer texts stay plain
const MACHINES = { shell, js: (t) => javascript(t, true), ts: (t) => javascript(t, false), python, json, css, html, diff: patch };

/**
 * An edit shows a part of a file, and nobody knows whether that starts in the middle of a text or a comment. Then what looks like a
 * text here is code there, and the other way round. So whatever would be something else in that case is not drawn as text or comment:
 * all texts that may go over several lines, everything on the first line, and whatever holds the end of something that could have
 * begun before. After such a place the rest of the line is not sure either.
 */
const FRAGMENT = { js: /\*\/|[`{<]/, ts: /\*\/|`/, css: /\*\//, python: /"""|'''/, shell: /["'`$]/, html: /["'\n\r]/ };
function* unsure(source, text, language) {
  const breaks = /[\n\r\u2028\u2029]/g;
  const lineEnd = (from) => {    // of the line as written: a backslash at the end carries it on
    for (let at = from; ;) { at = nextOf(breaks, text, at); if (at >= text.length || text[at - 1] !== '\\') return at; at += 1; }
  };
  let until = lineEnd(0);
  let at = 0;
  for (const { end, kind } of source) {
    let shown = kind;
    if (kind === 'string' || kind === 'block' || kind === 'comment') {
      const inside = text.startsWith('/*', at) ? text.slice(at, end - 2) : text.slice(at, end);
      const odd = kind === 'block' || (text[at] === '/' && text[at - 1] === '*') || (language === 'shell' && kind === 'string') || (FRAGMENT[language]?.test(inside) ?? false);
      if (odd && end > until) until = lineEnd(end);
      if (odd || at < until) shown = null;
    }
    yield { end, kind: shown };
    at = end;
  }
}

/** { end, kind } one after the other up to the end of the text, whatever happens. */
function* steps(text, language) {
  let at = 0;
  if (text.length <= LIMIT && Object.hasOwn(MACHINES, language ?? '')) {
    try {
      for (const batch of MACHINES[language](text)) for (const step of batch) if (step.end > at) { yield step; at = step.end; }
    } catch (e) {
      if (e !== DOUBT) console.error('highlight', e); // a mistake in here must not keep a request from being shown
    }
  }
  if (at < text.length) yield { end: text.length, kind: null };
}

/**
 * For texts too long to colour at once: take(n) gives the next n characters as [{ text, kind }], coloured only now.
 * Put together, the pieces are exactly the text. fragment: the text is a part of a file that may begin anywhere.
 */
export function colours(text, language, { fragment = false } = {}) {
  const source = fragment ? unsure(steps(text, language), text, language) : steps(text, language);
  let at = 0;
  let step = { end: 0, kind: null };
  return {
    take(n) {
      const to = Math.min(text.length, at + n);
      const out = [];
      while (at < to) {
        if (step.end <= at) {
          const { end, kind } = source.next().value ?? { end: text.length, kind: null };
          step = { end, kind: kind === 'block' ? 'string' : kind };
          continue;
        }
        let stop = Math.min(step.end, to);
        if (stop < to && (text.charCodeAt(stop) & 0xfc00) === 0xdc00 && (text.charCodeAt(stop - 1) & 0xfc00) === 0xd800) stop += 1; // never between the halves of one character
        const last = out.at(-1);
        if (last && last.kind === step.kind) last.text += text.slice(at, stop); else out.push({ text: text.slice(at, stop), kind: step.kind });
        at = stop;
      }
      return out;
    },
  };
}

export const highlight = (text, language, options) => colours(text, language, options).take(text.length);
