// "May I run this?": one permission request at a time, with Deny and Allow.
// Safety outranks looks here (docs/architecture.md): the complete input is on screen, odd characters are visible,
// a press only counts 600 ms after the request came into view, and every text from outside goes through textContent.
import { PROVIDER_PRESETS } from '../../shared/defaults.js';
import { contrast, themed } from '../../shared/themes.js';
import { colours, languageOf, readsCode, runsLater } from './highlight.js';
import { providerIcon } from '../parts/icons.js';
import { EASE, h, nextId, reducedMotion, setText, svg } from './settings.js';

export const ARM_MS = 600;
const CONFIRM_MS = 1050;
const GONE_MS = 1700;
const REPLY_MS = 8000;
const SENT_MS = 6000;

/* ------------------------------------------------------------------ odd characters */

const NAMES = {
  0x00: 'NUL', 0x07: 'BEL', 0x08: 'BACKSPACE', 0x0a: '↵', 0x0b: 'VT', 0x0c: 'FF', 0x0d: 'CR', 0x1b: 'ESC', 0x7f: 'DEL', 0x85: 'NEL',
  0xa0: 'NBSP', 0xad: 'SOFT HYPHEN', 0x061c: 'ALM', 0x200b: 'ZERO WIDTH', 0x200c: 'ZWNJ', 0x200d: 'ZWJ', 0x200e: 'LRM', 0x200f: 'RLM',
  0x2028: 'LINE SEP', 0x2029: 'PARA SEP', 0x202a: 'LRE', 0x202b: 'RLE', 0x202c: 'PDF', 0x202d: 'LRO', 0x202e: 'RLO', 0x202f: 'NNBSP',
  0x2060: 'WORD JOINER', 0x2066: 'LRI', 0x2067: 'RLI', 0x2068: 'FSI', 0x2069: 'PDI', 0x3000: 'WIDE SPACE', 0xfeff: 'BOM',
};
/** Everything that is invisible, looks like a space without being one, or has no agreed look. */
const ODD = String.raw`[[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]--[ \t\n]]`;
const RTL = String.raw`[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]`;
const TOKEN = new RegExp(String.raw`(?<odd>${ODD}|\n)|(?<tab>\t)|(?<spaces> {13,}| +$)|(?<marks>\p{M}{4})|(?<rtl>[${RTL}--${ODD}])|(?<other>[[\u{80}-\u{10ffff}]--${ODD}--${RTL}--\p{M}])`, 'gv');
// What goes on after such a start. In portions: a single expression runs out of memory on a run of millions of characters.
const MORE = Object.fromEntries([['marks', String.raw`\p{M}`], ['rtl', `[${RTL}--${ODD}]`], ['other', String.raw`[[\u{80}-\u{10ffff}]--${ODD}--${RTL}--\p{M}]`]].map(([k, one]) => [k, new RegExp(`${one}{1,500}`, 'vy')]));
function runEnd(pattern, text, at) {
  let end = at;
  for (pattern.lastIndex = at; pattern.test(text); pattern.lastIndex = end) end = pattern.lastIndex;
  return end;
}
/** All runs of what `start` finds one of: [[from, to]] */
function* runs(start, more, text) {
  for (start.lastIndex = 0; ;) {
    const m = start.exec(text);
    if (!m) return;
    const end = runEnd(more, text, m.index);
    yield [m.index, end];
    start.lastIndex = end;
  }
}
const HOST_PART = String.raw`[\p{L}\p{N}\p{M}\p{Default_Ignorable_Code_Point}._\-。．｡]`;
const [HOST_START, HOST_MORE] = [new RegExp(HOST_PART, 'gu'), new RegExp(`${HOST_PART}{1,500}`, 'uy')];
const [WORD_START, WORD_MORE] = [/[\p{L}\p{M}\p{N}]/gu, /[\p{L}\p{M}\p{N}]{1,500}/uy];
const ODD_ALL = new RegExp(ODD, 'gv');
const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const codeOf = (c) => `U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/* Characters that pass as ASCII ones. Normalising finds the full-width, mathematical and Roman ones; the others are listed. */
const PLAIN = /^[\x21-\x7e]+$/;
const LATIN = /[\p{Script=Latin}]/u;
const FOREIGN = /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}]/u;
/** In running text of any kind only these are pointed out next to Latin letters: "μm" is no trick. */
const FOREIGN_TEXT = /[\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Cherokee}\p{Script=Coptic}\p{Script=Lisu}οΑΒΕΖΗΙΚΜΝΟΡΤΥΧν]/u;
const LETTER_ALIKE = /[асԁеһіїјӏорԛѕухүԝѵҽАВЕЗІЇЈКМНОРСТУХЅҮԌԍԚԜӀѴҺЬοανικρΑΒΕΖΗΙΚΜΝΟΡΤΥΧϲϳϹϜաեզիլհյոռստցւքօսԼՍՏՕıȷƅƨƽǀǁǃꜰꜱ\u0250-\u02af\u1d00-\u1d25\u13a0-\u13fd\uab70-\uabbf\u2c80-\u2cff\ua4d0-\ua4ff\u{10400}-\u{1044f}]/u;
/** Letters that are close, but also common in ordinary words, and signs that are common in ordinary sentences: marked, without a warning. */
const LETTER_NEAR = /[вкмнтьгЈγηκτυωσχε\p{Script=Canadian_Aboriginal}\p{Script=Runic}\p{Script=Tifinagh}]|(?![0-9])\p{Nd}/u;
const SIGN_ALIKE = /[\u037e\u0589\u05c3\u02d0\u02f8\ua789\u2044\u2215\u29f8\u27cb\u2571\u3033\u2216\u29f5\u29f9\u27cd\u2572\ufe68\u2236\u204f\u061b\u2223\u2502\uffe8\u02c2\u02c3\u276e\u276f\u2329\u232a\u27e8\u27e9\u3008\u3009\u02c6\u204e\u2217\u2731\u055d\u2024\u066a\u223c\u2053\u02f7\u02cb\u2035\u1fef\u02bc\u02b9\u02bb\u02bd\u02c8\u2032\u2033\u02ba\u05f3\u05f4\u201a\ua4f8\ua4f9\ua60e\u2212\u02d7\ua4ff\ua78a\u2768\u2769\u2774\u2775\ufd3e\ufd3f\u16ed\u2795\ufe52\ufe54\ufe55\ufe5f\ufe60\ufe61\ufe62-\ufe6b]/u;
const SIGN_NEAR = /[\u2010-\u2015\u2018\u2019\u201b-\u201f\u2039\u203a\u00b4\u00b7\u2022\u2027\u2219\u22c5\u30fb\u3001\u3002\uff61\u301c\u2796]/u;
/** What there is to know about one character: how it passes for an ASCII one (0 no, 1 close, 2 yes), and its script. */
const known = new Map();
function about(c) {
  let a = known.get(c);
  if (!a) {
    let alike = 0;
    if (c <= '\x7f') alike = 0;
    else if (LETTER_ALIKE.test(c) || SIGN_ALIKE.test(c)) alike = 2;
    else if (LETTER_NEAR.test(c) || SIGN_NEAR.test(c)) alike = 1;
    else if (PLAIN.test(c.normalize('NFKC'))) alike = /[\p{L}\p{Nl}\p{Nd}]/u.test(c) && !/[ªº]/.test(c) ? 2 : 1;
    a = { alike, latin: LATIN.test(c), foreign: FOREIGN.test(c), foreignText: FOREIGN_TEXT.test(c), digit: c >= '0' && c <= '9' };
    known.set(c, a);
  }
  return a;
}
const charAt = (text, at) => (at >= 0 && at < text.length ? String.fromCodePoint(text.codePointAt(at)) : '');
/** Where a run of characters outside ASCII holds letters that pass for others: [from, to] within the line. */
function* alikeParts(line, from, to, strict) {
  const near = (at) => about(charAt(line, at)).latin;
  const wanted = strict ? 'foreign' : 'foreignText';
  let start = -1;                // of the part that is being collected
  for (let at = from; at < to;) {
    let end = at;
    for (let c = charAt(line, at); end < to && about(c)[wanted]; c = charAt(line, end)) end += c.length;
    const mixed = end > at && (near(at - 1) || near(end));
    if (end === at) end += charAt(line, at).length;
    for (let k = at; k < end;) {
      const c = charAt(line, k);
      const hit = mixed || (strict && about(c).alike > 0);
      if (hit && start < 0) start = k;
      if (!hit && start >= 0) { yield [start, k]; start = -1; }
      k += c.length;
    }
    at = end;
  }
  if (start >= 0) yield [start, to];
}

/**
 * One line as pieces: { text } as it is, { text, rtl } kept apart so that it cannot reorder its neighbours, { faint } for tabs and
 * trailing spaces, { text, alike } for characters that pass as others, { mark, title } for what would otherwise not be seen.
 * `raw` of all pieces together is exactly the input. strict (commands, paths, addresses): everything that looks like ASCII counts,
 * not only foreign letters in the middle of a Latin word.
 */
export function pieces(line, { start = true, end = true, strict = false } = {}) {
  const out = [];
  let at = 0;
  const add = (piece, from, to) => {
    if (from > at) out.push({ text: line.slice(at, from), raw: line.slice(at, from) });
    out.push({ ...piece, raw: line.slice(from, to) });
    at = to;
  };
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(line); m; m = TOKEN.exec(line)) {
    const g = m.groups;
    let to = m.index + m[0].length;
    const more = g.marks ? MORE.marks : g.rtl ? MORE.rtl : g.other ? MORE.other : null;
    if (more) TOKEN.lastIndex = to = runEnd(more, line, to);
    const raw = line.slice(m.index, to);
    let piece;
    if (g.other) {
      for (const [a, b] of alikeParts(line, m.index, to, strict)) add({ text: line.slice(a, b), alike: true, title: [...line.slice(a, Math.min(b, a + 80))].map(codeOf).join(' ') }, a, b);
      continue;
    }
    if (g.odd) piece = { mark: NAMES[raw.codePointAt(0)] ?? codeOf(raw), title: codeOf(raw) };
    else if (g.tab) piece = { faint: '⇥ ' };
    else if (g.marks) piece = { mark: count([...raw].length, 'stacked accent'), title: [...raw.slice(0, 80)].map(codeOf).join(' ') };
    else if (g.rtl) piece = { text: raw, rtl: true };
    else if (start && m.index === 0 && to < line.length && raw.length <= 40) continue; // indentation
    else if (raw.length > 12) piece = { mark: count(raw.length, 'space') };
    else if (end) piece = { faint: '·'.repeat(raw.length) };
    else continue;
    add(piece, m.index, to);
  }
  if (at < line.length) out.push({ text: line.slice(at), raw: line.slice(at) });
  return out;
}

const node = (p) => {
  if (p.mark) return h('span', { class: 'rq-mark', title: p.title, text: p.mark });
  if (p.faint) return h('span', { class: 'rq-faint', 'aria-hidden': 'true', text: p.faint });
  if (p.alike) return h('span', { class: 'rq-alike', title: p.title, text: p.text });
  return p.rtl ? h('bdi', { text: p.text }) : document.createTextNode(p.text);
};
/** Text for a single place such as a name or a path: line breaks are marked too. */
const inline = (text, options) => pieces(String(text ?? ''), options).map(node);
/** The same as plain text, for screen readers and tooltips. */
export const spoken = (text) => pieces(String(text ?? '')).map((p) => (p.mark ? ` [${p.title ?? p.mark}] ` : p.raw)).join('');

const NETWORK = /(?:^|[^\w.-])(?:curl|wget|ssh|scp|sftp|ftp|rsync|git|ping|nc|ncat|netcat|telnet|dig|host|nslookup|nmap|https?|open|socat|openssl|aria2c)(?![\w-])/;
const FILE_ENDING = /\.(?:txt|md|pdf|png|jpe?g|gif|svg|webp|heic|csv|tsv|docx?|xlsx?|pptx?|zip|t?gz|tar|log|ya?ml|toml|json|jsx?|tsx?|mjs|cjs|css|html?|xml|py|rb|rs|go|java|c|h|cpp|php|swift|kt|sql|sh|lock|ini|conf|cfg|mp[34]|mov|wav|app|dmg)$/i;
/** Addresses with characters outside ASCII, and where they really lead: [[as written, host]] */
export function foreignHosts(text) {
  if (!/[^\0-\x7f]/.test(text)) return [];
  const network = NETWORK.test(text);
  const out = new Map();
  for (const [from, to] of runs(HOST_START, HOST_MORE, text)) {
    if (to - from > 300) continue;
    const name = text.slice(from, to).replace(/^[.。．｡]+|[.。．｡]$/g, '');
    if (!/[^\0-\x7f]/.test(name) || out.has(name)) continue;
    const before = text.slice(Math.max(0, from - 3), from);
    const sure = before.endsWith('//') || before.endsWith('@');
    if (!sure && (!/[^.。．｡][.。．｡][^.。．｡]/u.test(name) || (!network && FILE_ENDING.test(name)) || /[/~]$/.test(before))) continue;
    let host = null;
    try { host = new URL(`http://${name}`).hostname; } catch { /* no address at all */ }
    out.set(name, host);
  }
  return [...out];
}

const short = (s) => (s.length > 40 ? `${[...s.slice(0, 39)].slice(0, 38).join('')}…` : s);
/**
 * What is worth a warning about a text as a whole, because it may sit far down. `strict` are the commands, paths and addresses among
 * them: every odd character counts there, a carriage return at the end of a line too. `told` are addresses that have a warning already.
 */
export function warnings(texts, strict = [], told = []) {
  const out = [];
  let odd = 0;
  for (const text of [...texts, ...strict]) for (const _ of text.matchAll(ODD_ALL)) odd += 1;
  if (odd) out.push(`Contains ${count(odd, 'hidden character')}, shown in ${odd === 1 ? 'a box' : 'boxes'}`);

  const words = new Map();       // word -> the first character in it that is not what it seems
  const signs = new Set();
  for (const [list, isStrict] of [[texts, false], [strict, true]]) {
    for (const text of list) {
      if (!/[^\0-\x7f]/.test(text)) continue;
      for (const [from, to] of runs(WORD_START, WORD_MORE, text)) {
        let latin = false;
        let whole = isStrict;    // nothing but letters that pass as Latin ones
        let letters = 0;
        let found = null;
        for (let at = from; at < to; letters += 1) {
          const c = charAt(text, at);
          const a = about(c);
          latin ||= a.latin;
          whole &&= a.alike === 2 || a.digit;
          if (!found && (isStrict ? a.foreign || a.alike === 2 : a.foreignText)) found = c;
          at += c.length;
        }
        if (found && (latin || (whole && letters > 1))) words.set(text.slice(from, Math.min(to, from + 300)), found);
      }
      if (isStrict) for (const [c] of text.matchAll(/[^\0-\x7f\p{L}\p{M}\p{N}]/gu)) if (about(c).alike === 2) signs.add(c);
    }
  }
  for (const word of words.keys()) if (told.some((name) => name.includes(word))) words.delete(word);
  if (words.size) {
    const [word, c] = words.entries().next().value;
    out.push(`“${short(word)}”${words.size > 1 ? ` and ${count(words.size - 1, 'other word')}` : ''}: not all letters are the Latin ones they look like (${codeOf(c)})`);
  }
  if (signs.size) out.push(`“${[...signs].slice(0, 3).join('”, “')}”${signs.size > 3 ? ' and others' : ''} only ${signs.size > 1 ? 'look' : 'looks'} like an ordinary sign (${[...signs].slice(0, 3).map(codeOf).join(', ')})`);
  return out;
}

/** The usual way to hand over a message of several lines. Nothing in it runs. */
const MESSAGE = /"\$\(cat <<'(\w{1,40})'\n[^]{0,4000}?\n[ \t]{0,9}\1\n?[ \t]{0,9}\)"/y;
const NAME_PIECE = /[^\s'"\\;&|()<>#]+/y;
/** The parts of a command that name something: no comments, no heredocs, no sentences in quotes, no commit messages, unless they may run. */
function* namesIn(command, runs = runsLater(command), reads = runs || readsCode(command)) {
  let docs = [];
  let expands = false;           // in one of these heredocs $(…) runs
  let closed = true;             // a heredoc without an end may be none: from then on everything counts
  for (let i = 0; i < command.length;) {
    const c = command[i];
    let end = i + 1;
    MESSAGE.lastIndex = i;
    if (c === '"' && !reads && MESSAGE.test(command)) end = MESSAGE.lastIndex;
    else if (c === '\n' && docs.length) {
      for (let stop; docs.length && end < command.length; end = stop + 1) {
        stop = command.indexOf('\n', end);
        if (stop < 0) stop = command.length;
        if (command.slice(end, stop).trim() === docs[0]) docs.shift();
      }
      closed = !docs.length && !(expands && /\$\(|`/.test(command.slice(i, end)));
      docs = [];
      end = closed ? end - 1 : i + 1; // on with the line break after it
    } else if (c === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) {
      end = command.indexOf('\n', i);
      if (end < 0) return;
    } else if (c === '\\') { yield command.slice(end, end + 1); end += 1; } else if (c === '"' || c === '\'') {
      while (end < command.length && command[end] !== c) end += c === '"' && command[end] === '\\' ? 2 : 1;
      const inside = command.slice(i + 1, end);
      if (/\$\(|`/.test(inside)) yield* namesIn(inside, runs, reads);
      else if (runs || (!/(?:^|\s)(?:-[A-Za-z]*m|--message)[ =]?$/.test(command.slice(Math.max(0, i - 20), i)) && (reads || !/\s/.test(inside)))) yield inside;
      end += 1;
    } else if (command.startsWith('<<', i) && command[i + 2] !== '<') {
      const [all, , word] = /^<<-?[ \t]{0,9}(["'\\]?)([\w.-]{1,200})\1?/.exec(command.slice(i, i + 220)) ?? [c + c];
      if (word && closed && !reads) { expands = (docs.length > 0 && expands) || !all.match(/["'\\]/); docs.push(word); }
      end = i + all.length;
    } else if (command.startsWith('<<<', i)) end = i + 3;
    else {
      NAME_PIECE.lastIndex = i;
      if (NAME_PIECE.test(command)) { end = NAME_PIECE.lastIndex; yield command.slice(i, end); }
    }
    i = end;
  }
}
const NOT_A_LETTER = /[^\p{L}\p{M}\p{N}]/u;
/** Letters outside ASCII where something is named. `familiar`: names one knows, such as the folder; `told`: what the other warnings say. */
function foreignLetters(names, familiar, told) {
  const split = (text) => text.normalize('NFC').split(NOT_A_LETTER);
  const usual = new Set(split(familiar));
  const found = new Map();
  for (const name of new Set(names)) {
    if (!/[^\0-\x7f]/.test(name)) continue;
    for (const word of split(name)) {
      if (!/[^\0-\x7f]/.test(word) || usual.has(word) || told.includes(word)) continue;
      for (const [letter, mark] of word.matchAll(/[^\p{M}]?(\p{M})|[^\0-\x7f]/gu)) found.set(mark ?? letter, letter);
    }
  }
  const all = [...found].map(([c, seen]) => `${seen} (${codeOf(c)})`);
  return all.length ? [`Contains letters outside ASCII: ${all.slice(0, 3).join(', ')}${all.length > 3 ? ` and ${count(all.length - 3, 'other')}` : ''}`] : [];
}

/* ------------------------------------------------------------------ lines */

const isBlank = (s) => /^[ \t]*$/.test(s);

/** Folds long runs of empty lines, which could push the end of a text out of view, and long unchanged runs of a comparison. */
export function foldRows(rows) {
  const out = [];
  const run = (from, test) => { let to = from; while (to < rows.length && rows[to].kind === rows[from].kind && test(rows[to])) to += 1; return to; };
  for (let i = 0; i < rows.length;) {
    const blankEnd = run(i, (r) => isBlank(r.text));
    if (blankEnd - i > 4) { out.push({ kind: rows[i].kind, n: rows[i].n, blank: blankEnd - i }); i = blankEnd; continue; }
    if (rows[i].kind === 'same') {
      const end = run(i, () => true);
      const from = i === 0 ? i : i + 2;
      const to = end === rows.length ? end : end - 2;
      if (to - from > 5) { out.push(...rows.slice(i, from), { kind: 'same', folded: rows.slice(from, to) }, ...rows.slice(to, end)); } else out.push(...rows.slice(i, end));
      i = end;
      continue;
    }
    out.push(rows[i]);
    i += 1;
  }
  return out;
}

/** Line by line comparison: [{ kind: 'same' | 'del' | 'add', text, from?, to? }]; from..to is the part that differs within a line. */
export function diffLines(before, after) {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const rows = a.slice(0, head).map((text) => ({ kind: 'same', text }));
  let i = 0;
  let j = 0;
  if (x.length * y.length <= 400_000) {
    const w = y.length + 1;
    const best = new Uint32Array((x.length + 1) * w);
    for (let p = x.length - 1; p >= 0; p -= 1) for (let q = y.length - 1; q >= 0; q -= 1) best[p * w + q] = x[p] === y[q] ? best[(p + 1) * w + q + 1] + 1 : Math.max(best[(p + 1) * w + q], best[p * w + q + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) { rows.push({ kind: 'same', text: x[i] }); i += 1; j += 1; } else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) rows.push({ kind: 'del', text: x[i++] }); else rows.push({ kind: 'add', text: y[j++] });
    }
  }
  while (i < x.length) rows.push({ kind: 'del', text: x[i++] });
  while (j < y.length) rows.push({ kind: 'add', text: y[j++] });
  rows.push(...a.slice(a.length - tail).map((text) => ({ kind: 'same', text })));
  return markChanges(groupChanges(rows));
}

/** Within one changed stretch: first everything removed, then everything added. */
function groupChanges(rows) {
  const out = [];
  for (let i = 0; i < rows.length;) {
    if (rows[i].kind === 'same') { out.push(rows[i++]); continue; }
    let end = i;
    while (end < rows.length && rows[end].kind !== 'same') end += 1;
    const part = rows.slice(i, end);
    out.push(...part.filter((r) => r.kind === 'del'), ...part.filter((r) => r.kind === 'add'));
    i = end;
  }
  return out;
}

function markChanges(rows) {
  for (let i = 0; i < rows.length;) {
    let mid = i;
    while (rows[mid]?.kind === 'del') mid += 1;
    let end = mid;
    while (rows[end]?.kind === 'add') end += 1;
    if (mid > i && mid - i === end - mid) for (let k = 0; k < mid - i; k += 1) markPair(rows[i + k], rows[mid + k]);
    i = Math.max(end, i + 1);
  }
  return rows;
}

function markPair(del, add) {
  const [a, b] = [[...del.text], [...add.text]];
  if (a.length + b.length > 20_000) return;
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from += 1;
  let tail = 0;
  while (tail < a.length - from && tail < b.length - from && a.at(-1 - tail) === b.at(-1 - tail)) tail += 1;
  if ((from + tail) * 3 < Math.max(a.length, b.length)) return;
  const units = (list, n) => list.slice(0, n).join('').length;
  Object.assign(del, { from: units(a, from), to: units(a, a.length - tail) });
  Object.assign(add, { from: units(b, from), to: units(b, b.length - tail) });
}

/* ------------------------------------------------------------------ reading a request */

const TOOLS = {
  'claude-code': { name: 'Claude Code', short: 'Claude' },
  codex: { name: 'Codex', short: 'Codex' },
  'gemini-cli': { name: 'Gemini CLI', short: 'Gemini' },
};
const TITLES = {
  command: 'Run a command', edit: 'Change a file', write: 'Write a file', read: 'Read a file', web: 'Open a web page', mcp: 'Use a tool',
  question: 'Has a question for you', plan: 'Has a plan for you to check', other: 'Needs your permission',
};
const str = (v) => (typeof v === 'string' && v !== '' ? v : null);
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

function durationText(ms) {
  const s = ms / 1000;
  if (s < 1) return `${ms} ms`;
  if (!Number.isInteger(s)) return `${s} s`;
  return s < 120 ? `${s} s` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`;
}

const layOut = (v, pad = '') => {
  if (typeof v === 'number') return Object.is(v, -0) ? '-0' : String(v); // JSON would make null of a number that is too large
  if (typeof v !== 'object' || v === null) return JSON.stringify(v) ?? String(v);
  const list = Array.isArray(v);
  const [a, b] = list ? '[]' : '{}';
  const parts = list ? v.map((x) => [x, '']) : Object.entries(v).map(([k, x]) => [x, `${JSON.stringify(k)}: `]);
  if (!parts.length) return a + b;
  const deeper = `${pad}  `;
  const flat = list && v.every((x) => typeof x !== 'object' || x === null) ? `${a}${v.map((x) => layOut(x)).join(', ')}${b}` : '';
  if (flat && flat.length <= 28) return flat;
  return `${a}\n${parts.map(([x, key]) => `${deeper}${key}${layOut(x, deeper)}`).join(',\n')}\n${pad}${b}`;
};

/** JSON as text. A string is only laid out anew when that loses nothing (double keys, very long numbers). */
export function prettyJson(value) {
  if (typeof value !== 'string') return layOut(value);
  try {
    const parsed = JSON.parse(value);
    if (typeof parsed === 'object' && [JSON.stringify(parsed), JSON.stringify(parsed, null, 2)].includes(value)) return layOut(parsed);
  } catch { /* not JSON: shown as it is */ }
  return value;
}

/** Folder of a path without "." and "..", or null when it is relative and there is no folder to start from. */
function resolvePath(path, cwd) {
  const full = path.startsWith('/') ? path : cwd ? `${cwd}/${path}` : null;
  if (!full) return null;
  const out = [];
  for (const part of full.split('/')) if (part === '..') out.pop(); else if (part && part !== '.') out.push(part);
  return `/${out.join('/')}`;
}

/** The host a browser would really go to, or null. */
export function hostOf(url) {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) && u.host ? u.host : null;
  } catch { return null; }
}

/**
 * Which fields of the input have a place of their own, by name, and only for the tools that are built into the CLIs: what a field of
 * an MCP server's tool means, nobody here knows. Such a field counts as shown only if the value there is the very same one.
 */
const PLACES = {
  'claude-code': {
    command: { command: 'command', description: 'says' },
    edit: { file_path: 'path', notebook_path: 'path', old_string: 'before', new_string: 'after', new_source: 'after' },
    write: { file_path: 'path', content: 'after' },
    read: { file_path: 'path', path: 'path' },
    web: { url: 'url' },
  },
  codex: { command: { command: 'command', description: 'says' }, edit: { command: 'command' } },
  'gemini-cli': { command: { command: 'command' }, edit: { filePath: 'path', originalContent: 'before', newContent: 'after' }, mcp: { serverName: 'server', toolName: 'toolName' } },
};
const OUTSIDE = 'Runs outside the sandbox';
/** Fields said in words, for exactly this value. */
const FLAGS = {
  'claude-code': {
    command: { dangerouslyDisableSandbox: [true, OUTSIDE], run_in_background: [true, 'Keeps running in the background'] },
    edit: { replace_all: [true, 'Changes every match in the file, not just one'] },
  },
  codex: { command: { with_escalated_permissions: [true, OUTSIDE], sandbox_permissions: ['require_escalated', OUTSIDE] } },
};
const TIMEOUTS = { 'claude-code': 'timeout', codex: 'timeout_ms' };
const own = (o, k) => (o && Object.hasOwn(o, k) ? o[k] : undefined);

/** All line ends are Windows ones. In a file that is a property of the file; in a command it is part of the last word of each line. */
const isWindows = (text) => { const n = text.split('\r').length - 1; return n > 0 && n === text.split('\r\n').length - 1 && n === text.split('\n').length - 1; };
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to): *(.+)$/;
/** The files a patch touches. */
export const patchFiles = (patch) => patch.split('\n').flatMap((l) => (l.includes('*** ') && l.length < 5000 ? PATCH_FILE.exec(l.trim())?.[1] ?? [] : []));

/**
 * Everything the panel says about a request. Whatever part of the input has no place of its own ends up in `rest`,
 * so that the input is always there completely.
 */
export function describe(request) {
  const d = isObject(request.detail) ? request.detail : {};
  const kind = Object.hasOwn(TITLES, request.kind) ? request.kind : 'other';
  const tool = own(TOOLS, request.tool) ?? { name: String(request.tool ?? 'A tool'), short: 'The tool' };
  const cwd = str(request.cwd);
  const says = str(request.says);
  const [command, path, url, server, toolName] = ['command', 'path', 'url', 'server', 'toolName'].map((k) => str(own(d, k)));
  const [before, after] = ['before', 'after'].map((k) => (typeof own(d, k) === 'string' ? d[k] : null));
  const facts = [];
  const meta = [];

  let title = str(request.title) ?? TITLES[kind];
  const longTitle = title.length > 90 || title.includes('\n');
  if (longTitle) title = TITLES[kind];

  // The raw input: take out what is shown elsewhere, field by field.
  const hasJson = Object.hasOwn(d, 'json') && d.json !== undefined;
  let rest = hasJson ? d.json : undefined;
  if (typeof rest === 'string') { try { const p = JSON.parse(rest); if (isObject(p) && prettyJson(rest) === layOut(p)) rest = p; } catch { /* text */ } }
  if (isObject(rest)) {
    const values = { command, path, url, server, toolName, before, after, says };
    const places = own(own(PLACES, request.tool), kind);
    const flags = own(own(FLAGS, request.tool), kind);
    const entries = Object.entries(rest);
    const left = Object.create(null); // so that no name of a field is special, "__proto__" neither
    let taken = 0;
    for (const [k, v] of entries) {
      const place = own(places, k);
      const flag = own(flags, k);
      if (place && typeof v === 'string' && v === values[place]) taken += 1;
      else if (flag && v === flag[0]) { if (!facts.includes(flag[1])) facts.push(flag[1]); } else if (flag && v === false) meta.push([k, 'false']);
      else if (kind === 'command' && k === own(TIMEOUTS, request.tool) && Number.isInteger(v) && v > 0) meta.push(['Stops after', durationText(v)]);
      else left[k] = v;
    }
    rest = Object.keys(left).length === 0 && entries.length > 0 ? undefined : left;
    if (entries.length === 0 && (command ?? path ?? url) !== null) rest = undefined;
  }

  // What EdgeMeter itself adds has a place of its own: the input of a tool can never pass for it.
  const more = own(d, 'meta');
  const [from, agent, reason = null] = isObject(more) ? ['serverFrom', 'subagent', 'reason'].map((k) => str(own(more, k))) : [];
  if (from) meta.push(['Server set up in', from]);
  if (agent) meta.push(['Subagent', agent]);
  // Fields this version does not know are shown as well.
  const strings = ['command', 'path', 'url', 'before', 'after', 'server', 'toolName'];
  const extra = Object.entries(d).filter(([k, v]) => v !== null && v !== undefined && v !== '' && k !== 'json' && !(strings.includes(k) && typeof v === 'string') && !(k === 'meta' && isObject(v)));
  if (isObject(more)) extra.push(...Object.entries(more).filter(([k, v]) => v !== null && v !== undefined && !(['serverFrom', 'subagent', 'reason'].includes(k) && typeof v === 'string')));
  const extraText = extra.length ? layOut(Object.fromEntries(extra)) : null;

  // Nothing is decided here about questions and plans: their text is enough.
  let prose = null;
  if (kind === 'question' && Array.isArray(rest?.questions)) {
    prose = rest.questions.map((q) => [str(q?.question), Array.isArray(q?.options) ? q.options.map((o) => str(o?.label) ?? str(o)).filter(Boolean).join(' · ') : ''].filter(Boolean).join('\n')).join('\n\n') || null;
  } else if (kind === 'plan') prose = str(rest?.plan);
  if (prose) rest = undefined;

  if (cwd) {
    const home = `${resolvePath(cwd)}/`;
    const leaves = (p) => !`${resolvePath(p, cwd)}/`.startsWith(home);
    if (path && leaves(path)) facts.push('Outside the project folder');
    else if (kind === 'edit' && command) {
      const away = [...new Set(patchFiles(command).filter(leaves))];
      if (away.length) facts.push(`Outside the project folder: ${short(away[0])}${away.length > 1 ? ` and ${count(away.length - 1, 'other')}` : ''}`);
    }
  }
  const host = url ? hostOf(url) : null;
  if (url && !host) facts.push('Not a normal web address');
  // The title names both, unless it is not ours or a name is written so that it could blend in with the rest of the title.
  const inTitle = !longTitle && [server, toolName].every((v) => !v || /^[\w.-]+$/.test(v)) && (!toolName || title.includes(` ${toolName}`)) && (!server || title.endsWith(` ${server}`));
  if (server && !inTitle) meta.push(['From', server]);
  if (toolName && !inTitle) meta.push(['Tool', toolName]);
  const folder = cwd?.split('/').filter(Boolean).at(-1);
  if (cwd && (['command', 'question', 'plan', 'other'].includes(kind) || (path && !path.startsWith('/')) || (kind === 'edit' && command) || folder !== request.project)) meta.unshift(['Folder', cwd]);

  const restText = rest === undefined ? null : prettyJson(rest);
  // Line ends of a file: either all of one kind, then they are named once, or every odd one is marked.
  const files = [before, after].filter((v) => v !== null);
  const windows = files.some(isWindows) && files.every((v) => isWindows(v) || !/[\r\n]/.test(v));
  if (windows) facts.push('Windows line ends (CR LF)');
  const strict = [command, path, url, cwd].filter(Boolean);
  const texts = [server, toolName, reason, ...(windows ? files.map((v) => v.replaceAll('\r\n', '\n')) : files), says, restText, extraText, prose].filter(Boolean);
  const hosts = [command, url, restText].filter(Boolean).flatMap(foreignHosts);
  for (const [name, to] of hosts.slice(0, 3)) facts.push(to === null ? `“${short(name)}” is not a normal address` : `The address “${short(name)}” is really ${to}`);
  if (hosts.length > 3) facts.push(`${count(hosts.length - 3, 'more address', 'more addresses')} with letters outside a–z`);
  facts.push(...warnings(texts, strict, hosts.slice(0, 3).map(([name]) => name)));
  const names = [path, ...(command === null ? [] : kind === 'edit' ? patchFiles(command) : /[^\0-\x7f]/.test(command) ? namesIn(command) : [])].filter(Boolean);
  facts.push(...foreignLetters(names, cwd ?? '', `${hosts.map(([name]) => name).join(' ')} ${facts.join(' ')}`));
  // Without anything to look at there is nothing to say yes to. The input of a tool nobody here knows has to be there, even if it is empty.
  const hasInput = command !== null || path !== null || url !== null || before !== null || after !== null || restText !== null;
  // With a reason why it cannot be answered here, it is not, whatever else is said.
  const answerable = request.answerable === true && !reason && hasInput && (hasJson || !['mcp', 'other'].includes(kind)) && kind !== 'question' && kind !== 'plan';
  return { kind, tool, title, facts, meta, command, path, url, host, before, after, windows, says, restText, extraText, prose, reason, answerable, hasInput };
}

/** Oldest first; an entry without an id cannot be answered and is left out. */
export const inOrder = (list) => (Array.isArray(list) ? list : []).filter((r) => isObject(r) && str(r.id))
  .map((r, i) => [r, i]).sort((a, b) => (a[0].since ?? 0) - (b[0].since ?? 0) || a[1] - b[1]).map(([r]) => r);

export const clockText = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/* ------------------------------------------------------------------ building blocks */

const LONG = 5000;      // a path or a sentence beyond this gets a box that loads its content in parts
const CHUNK = 12_000; // characters put into the page at once; the rest follows while scrolling

/**
 * Colours for rows that know where they stand in their text (`at`). Rows that are left out are passed over, up to a point:
 * colouring what nobody sees must not take long, and then the rest stays plain.
 */
function ink(text, language, options) {
  const stream = colours(text, language, options);
  let at = 0;
  let plain = !language;
  return {
    to(offset) { if (offset - at > 1_000_000) plain = true; else if (!plain && offset > at) stream.take(offset - at); at = offset; },
    take(part) { at += part.length; return plain ? [{ text: part, kind: null }] : stream.take(part.length); },
  };
}
const coloured = ({ text, kind }) => (kind ? h('span', { class: `rq-c-${kind}`, text }) : document.createTextNode(text));

/** inks(): new colours for a run through the rows: row => ink */
function* paint(list, rows, { numbered = false, strict = false, inks }) {
  let spent = 0;
  const inkOf = inks();
  for (const row of rows) {
    const line = h('div', { class: `rq-line ${row.kind ?? ''} ${row.tint ?? ''}` });
    if (row.folded) {
      line.append(h('button', { type: 'button', class: 'rq-fold', text: `${count(row.folded.length, 'unchanged line')}`, onclick: () => { const all = document.createDocumentFragment(); for (const _ of paint(all, row.folded, { strict, inks })) { /* all of it */ } line.replaceWith(all); } }));
      list.append(line);
      continue;
    }
    if (numbered) line.append(h('span', { class: 'rq-no', 'aria-hidden': 'true', text: String(row.n) }));
    if (row.kind) {
      line.append(h('span', { class: 'rq-sign', 'aria-hidden': 'true', text: { del: '−', add: '+', same: '' }[row.kind] }));
      if (row.kind !== 'same') line.append(h('span', { class: 'rq-sr', text: row.kind === 'del' ? 'Removed: ' : 'Added: ' }));
    }
    const text = h('span', { class: 'rq-text', vars: row.indent ? { '--indent': row.indent } : {} });
    line.append(text);
    list.append(line);
    if (row.blank) { text.append(h('span', { class: 'rq-mark', text: count(row.blank, 'empty line') })); continue; }
    const colour = inkOf(row);
    colour.to(row.at);
    const changed = row.to > row.from ? [[0, row.from], [row.from, row.to], [row.to, row.text.length]] : [[0, row.text.length]];
    for (const [k, [from, to]] of changed.entries()) {
      const target = changed.length > 1 && k === 1 ? h('span', { class: 'rq-changed' }) : text;
      if (target !== text) text.append(target);
      for (const p of pieces(row.text.slice(from, to), { start: from === 0, end: to === row.text.length, strict })) {
        if (!p.text) { colour.take(p.raw); target.append(node(p)); spent += 40; } else {
          for (let at = 0; at < p.text.length;) {
            let stop = Math.min(p.text.length, at + CHUNK);
            if (/[\udc00-\udfff]/.test(p.text[stop] ?? '')) stop += 1;
            const part = p.text.slice(at, stop);
            const parts = colour.take(part);
            // What passes for something else, or runs the other way, keeps its own look.
            if (p.rtl || p.alike) target.append(node({ ...p, text: part })); else target.append(...parts.map(coloured));
            spent += stop - at + parts.length * 25;
            at = stop;
            if (spent >= CHUNK) { spent = 0; yield; }
          }
        }
        if (spent >= CHUNK) { spent = 0; yield; }
      }
    }
    if (row.newline) text.append(h('span', { class: 'rq-faint', 'aria-hidden': 'true', title: 'Ends with a line break', text: '↵' }));
    spent += 60;
  }
}

/** A box that scrolls when its content is tall, says how much there is, and never hides that something follows. */
function scrollBox(className, label, total, start) {
  const inner = h('div', { class: 'rq-box-in' });
  const box = h('div', { class: `rq-box ${className}` }, inner);
  const how = h('span', { text: total });
  const down = h('button', { type: 'button', class: 'rq-down', onclick: () => box.scrollBy({ top: Math.max(40, box.clientHeight - 36), behavior: reducedMotion() ? 'auto' : 'smooth' }) }, 'More below', svg('chevron'));
  const foot = h('div', { class: 'rq-box-foot', hidden: true }, how, down);
  const el = h('div', { class: 'rq-block' }, box, foot);
  const more = start(inner);           // more(): adds the next part, true when that was the last
  let complete = more();
  const look = () => {
    while (!complete && box.scrollHeight - box.scrollTop - box.clientHeight < 800) complete = more();
    down.classList.toggle('end', complete && box.scrollHeight - box.scrollTop - box.clientHeight < 3);
  };
  box.addEventListener('scroll', look, { passive: true });
  return {
    el,
    settle() {
      const scrolls = !complete || box.scrollHeight - box.clientHeight > 2;
      foot.hidden = !scrolls;
      if (scrolls) for (const [k, v] of [['tabindex', '0'], ['role', 'region'], ['aria-label', `${label}, ${total}`]]) box.setAttribute(k, v);
      if (scrolls) look();
    },
  };
}

/** windows: the text is a file whose line ends are named elsewhere. Anywhere else a carriage return is a character like any other. */
function codeBox(label, given, { json = false, windows = false, strict = false, language = json ? 'json' : null } = {}) {
  const text = windows ? given.replaceAll('\r\n', '\n') : given;
  const lines = text.split('\n');
  const newline = lines.length > 1 && lines.at(-1) === '';
  if (newline) lines.pop();
  let start = 0;
  const rows = lines.map((t, i) => {
    const row = { text: t, n: i + 1, at: start, indent: json ? t.search(/[^ ]|$/) : 0, tint: language === 'diff' ? { '+': 'plus', '-': 'minus' }[t[0]] : undefined };
    start += t.length + 1;
    return row;
  });
  if (newline) rows.at(-1).newline = true;
  const total = lines.length > 1 ? count(lines.length, 'line') : `1 line, ${count(given.length, 'character')}`;
  const numbered = lines.length > 1 && !json;
  return scrollBox('rq-code', label, total, (inner) => {
    inner.style.setProperty('--digits', String(lines.length).length);
    if (json) inner.classList.add('json');
    const job = paint(inner, foldRows(rows), { numbered, strict, inks: () => { const all = ink(text, language); return () => all; } });
    return () => job.next().done;
  });
}

function diffBox(before, after, { windows, language, fragment }) {
  const [old, now] = windows ? [before, after].map((v) => v.replaceAll('\r\n', '\n')) : [before, after];
  const rows = diffLines(old, now);
  let [a, b] = [0, 0];
  for (const row of rows) {
    row.at = row.kind === 'del' ? a : b;
    if (row.kind !== 'add') a += row.text.length + 1;
    if (row.kind !== 'del') b += row.text.length + 1;
  }
  if (rows.length > 1 && rows.at(-1).kind === 'same' && rows.at(-1).text === '') { rows.pop(); rows.at(-1).newline = true; } // both end with a line break
  const n = (kind) => rows.filter((r) => r.kind === kind).length;
  return scrollBox('rq-code rq-diff', 'Changes', `${count(n('del'), 'line')} removed, ${n('add').toLocaleString('en-US')} added`, (inner) => {
    const job = paint(inner, foldRows(rows), { inks: () => { const [x, y] = [old, now].map((v) => ink(v, language, { fragment })); return (row) => (row.kind === 'del' ? x : y); } });
    return () => job.next().done;
  });
}

const pathNodes = (path) => {
  const cut = path.lastIndexOf('/', path.length - 2) + 1;
  return [h('span', { class: 'rq-quiet' }, inline(path.slice(0, cut), { end: false, strict: true })), h('wbr'), h('span', { class: 'rq-key' }, inline(path.slice(cut), { strict: true }))];
};

/** One request, as an element that can slide in and out. */
function buildPage(request, getColor) {
  const d = describe(request);
  const boxes = [];
  const box = (b) => { boxes.push(b); return b.el; };
  const heading = h('h2', { class: 'rq-title', id: nextId('rq'), tabindex: '-1' }, inline(d.title));
  const session = h('span', { class: 'rq-session' });
  const preset = PROVIDER_PRESETS[request.tool];
  const project = str(request.project);
  const language = d.path ? languageOf(d.path) : null;
  const who = h('div', { class: 'rq-who' },
    h('span', { class: 'rq-icon' }, providerIcon(preset?.icon ?? 'generic')),
    h('span', { class: 'rq-tool' }, inline(d.tool.name)),
    project && h('span', { class: 'rq-project', title: spoken(project) }, inline(project)), session);
  const recolor = () => {
    const given = getColor?.(request.tool);
    const color = /^#[\da-f]{6}$/i.test(given) ? given : themed(preset?.color ?? '#c4c4cc');
    who.style.setProperty('--color', color);
    who.style.setProperty('--name', contrast(color, '#000000') >= 4.5 ? color : 'var(--dim)');
  };
  recolor();

  const body = [];
  if (d.path) body.push(d.path.length > LONG ? box(codeBox('File', d.path, { strict: true })) : h('div', { class: 'rq-path' }, pathNodes(d.path)));
  if (d.url) body.push(d.host && h('div', { class: 'rq-host' }, inline(d.host)), box(codeBox('Address', d.url, { strict: true })));
  if (d.command) body.push(box(codeBox(d.kind === 'edit' ? 'Patch' : 'Command', d.command, { strict: true, language: d.kind === 'edit' ? 'diff' : 'shell' })));
  if (d.before !== null && d.after !== null) body.push(box(diffBox(d.before, d.after, { windows: d.windows, language, fragment: true })));
  else if (d.after !== null) body.push(d.after === '' ? h('p', { class: 'rq-meta', text: d.kind === 'write' ? 'The file will be empty.' : 'The new text is empty.' }) : box(codeBox('Contents', d.after, { windows: d.windows, language: d.kind === 'write' ? language : null })));
  else if (d.before !== null) body.push(box(diffBox(d.before, '', { windows: d.windows, language, fragment: true })));
  if (d.restText !== null) {
    if (body.length) body.push(h('div', { class: 'rq-label', text: 'Also part of the request' }));
    body.push(d.restText === '{}' ? h('p', { class: 'rq-meta', text: 'Without any input.' }) : box(codeBox(body.length ? 'Rest of the request' : 'Input', d.restText, { json: true })));
  }
  if (d.extraText) body.push(h('div', { class: 'rq-label', text: 'Reported with it' }), box(codeBox('Reported with it', d.extraText, { json: true })));
  const words = (label, text) => text.length > LONG ? box(codeBox(label, text)) : box(scrollBox('rq-words', label, count(text.length, 'character'), (inner) => {
    inner.append(...text.split('\n').map((t) => h('p', { dir: 'auto' }, inline(t))));
    return () => true;
  }));
  if (d.prose) body.push(h('div', { class: 'rq-prose' }, words(d.kind === 'plan' ? 'Plan' : 'Question', d.prose)));
  if (!d.hasInput && !d.prose && !d.reason && request.answerable === true) body.push(h('p', { class: 'rq-meta', text: 'It did not send any details, so this can only be answered in the terminal.' }));
  if (d.says) {
    body.push(h('div', { class: 'rq-says' }, h('div', { class: 'rq-label', text: `${d.tool.short}’s own words` }),
      words(`${d.tool.short}’s own words`, d.says)));
  }
  if (d.meta.length) body.push(h('dl', { class: 'rq-metas' }, d.meta.filter(([, v]) => v.length <= LONG).map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', {}, inline(v, { strict: k === 'Folder' }))))));

  for (const [k, v] of d.meta) if (v.length > LONG) body.push(h('div', { class: 'rq-label', text: k }), box(codeBox(k, v, { strict: true })));

  const inner = h('div', { class: 'rq-in' }, who, heading,
    d.facts.length > 0 && h('ul', { class: 'rq-facts' }, d.facts.map((f) => h('li', {}, f.split(/(\S*xn--\S*)/).flatMap((part, i) => (i % 2 ? h('span', { class: 'rq-whole' }, inline(part)) : inline(part, { end: false })))))), body);
  const el = h('div', { class: 'rq-page' }, inner);
  return { el, inner, heading, session, d, recolor, settle: () => boxes.forEach((b) => b.settle()) };
}

/**
 * The rule that main offers for this request, or null. Main decides; this only refuses what does not fit what is on screen:
 * a rule is for exactly the command that is shown, never for a request with something to be warned of.
 */
export function ruleOf(request, d) {
  const r = request.rule;
  if (!r || typeof r !== 'object' || !d.answerable || d.kind !== 'command' || d.facts.length || d.reason) return null;
  const text = str(r.text);
  const [where, file] = [str(r.where), str(r.file)];
  if (!text || !where || !file || text !== d.command || spoken(text) !== text) return null;
  return { text, where, file };
}

/**
 * mountRequests(root, { edge, onEmpty?, onBack?, getColor? }) -> { set(list), show(id), open(), close(), height(), focus(), recolor() }
 * set(list): the waiting requests, whenever they change. Never moves or replaces the one on screen; the first one shows by itself.
 * show(id): brings this request to the front; the one that was open stays in the list, unanswered. While an answer is on its way or
 *   its result can be read, it comes right after that. False, and nothing changes, when the id is not in the list or was used.
 *   To open the panel with it: set(list), then show(id) in the same task; the oldest is never painted.
 * open(): call when the panel comes (back) into view: the buttons wait again. close(): it is no longer in view; nothing is answered.
 * onEmpty(): nothing left, after the confirmation was seen; go back now rather than when the list becomes empty.
 * getColor(tool): the colour of a tool as the user has it, for the icon; else the usual one of the theme "original".
 * recolor(): asks getColor again for the request on screen; call it when the theme changes. Nothing else changes.
 * onBack(): Esc was pressed inside. The request stays. Without it the key event goes on to the page.
 * request.rule { text, where, file } offers a third, quiet choice: answerRequest(id, 'always'). If that comes back with ok: false while the
 *   request is still in the list, nothing was answered: it stays open. Any other failure (no reply, an error) counts as "not confirmed".
 * Fires `settings:resize` on root when height() changes, which is only between two requests.
 */
export function mountRequests(root, { edge, onEmpty = () => {}, onBack = null, getColor }) {
  let list = [];
  let current = null;
  let page = null;
  // empty -> waiting (not in view yet) -> arming -> ready -> sending -> done | sent | failed; or -> gone
  let phase = 'empty';
  let round = 0;                 // one per request on screen; whatever belongs to an earlier one is ignored
  let passed = 0;                // finished since the panel opened, for "2 of 3"
  let fixed = 0;                 // the height, kept from the first request to the last
  let closed = false;
  const presses = new Map();     // pointerId or key -> how it began. Kept when the request changes: what is held down meanwhile must not count for the next one
  let lastUp = null;
  let readyAt = 0;               // an event that was made before, and only had to wait, does not count
  let flow = 0;                  // timer of the current phase
  let clock = 0;
  let wipe = 0;
  let wanted = null;             // the id that comes next, instead of the oldest
  let speak = 0;
  let step = 'offer';            // below Deny and Allow: 'offer' or 'explain', the second step of "Always allow"
  let steps = 0;                 // counts every change of it
  let stepAt = 0;                // since when its buttons may be pressed; null: not yet
  let stepTimer = 0;
  let room = 0;                  // the height of all that, the same for every request
  const finished = new Set();    // ids are used once, whatever the list still says

  const place = h('div', { class: 'rq-place' });
  const cue = h('button', { type: 'button', class: 'rq-cue', tabindex: '-1', hidden: true, onclick: () => page?.el.scrollBy({ top: page.el.clientHeight * 0.8, behavior: reducedMotion() ? 'auto' : 'smooth' }) },
    h('span', {}, 'More below', svg('chevron')));
  const view = h('div', { class: 'rq-view' }, cue);
  const time = h('div', { class: 'rq-time', 'aria-hidden': 'true', hidden: true }); // "Goes back to the terminal in 0:42"
  const why = h('p', { class: 'rq-why', hidden: true }); // why it can only be answered in the terminal
  const run = h('div', { class: 'rq-run', 'aria-hidden': 'true', hidden: true }, h('i'));
  const pill = (answer, icon, label, doing) => {
    const text = h('span', { text: label });
    const el = h('button', { type: 'button', class: 'rq-pill', 'data-answer': answer, onclick: (e) => pressed(e, el, () => send(answer, el)) },
      h('span', { class: 'rq-fill', 'aria-hidden': 'true' }), h('span', { class: 'rq-lit', 'aria-hidden': 'true' }), icon && svg(icon), text);
    return { el, show: (busy) => setText(text, busy ? doing : label) };
  };
  const deny = pill('deny', 'close', 'Deny', 'Denying…');
  const allow = pill('allow', 'check', 'Allow', 'Allowing…');
  const okay = pill('terminal', null, 'OK', 'OK');
  const buttons = h('div', { class: 'rq-buttons' }, deny.el, allow.el, okay.el);
  const statusTitle = h('span', { class: 'rq-status-title' });
  const statusText = h('span', { class: 'rq-status-text' });
  const status = h('div', { class: 'rq-status', tabindex: '-1' }, statusTitle, statusText);
  // The chosen button grows to the whole width. Two caps and a bar between them: only transforms, and the ends stay round.
  const grownText = h('span');
  const grown = h('div', { class: 'rq-result', 'aria-hidden': 'true', hidden: true }, h('i', { class: 'rq-left' }), h('i', { class: 'rq-bar' }), h('i', { class: 'rq-right' }),
    h('div', { class: 'rq-result-text' }, h('span', { class: 'rq-drawn' }, h('i'), h('i')), grownText));
  const terminal = h('button', { type: 'button', class: 'rq-terminal', onclick: (e) => pressed(e, terminal, () => send('terminal', terminal)) }, h('span', { text: 'Answer in terminal' }));
  const dismiss = h('button', { type: 'button', class: 'rq-terminal rq-dismiss', onclick: () => { if (phase === 'failed' || phase === 'sent') next(); } }, h('span', { text: 'OK' }));
  // The third choice, in two steps: "Always allow npm test in edgemeter", then what that means and the button that does it.
  // Both steps take up the same room, so that nothing above them moves.
  const ruleText = h('span', { class: 'rq-rule-text' });
  const rule = h('button', { type: 'button', class: 'rq-rule', onclick: (e) => pressed(e, rule, () => explain(true)) }, ruleText);
  const ruleFailed = h('p', { class: 'rq-rule-failed', hidden: true });
  const meaning = h('p', { class: 'rq-meaning', id: nextId(), tabindex: '-1' });
  const back = h('button', { type: 'button', class: 'rq-small', onclick: (e) => pressed(e, back, () => explain(false)) }, h('span', { text: 'Not now' }));
  const alwaysText = h('span', { text: 'Always allow' });
  const always = h('button', { type: 'button', class: 'rq-small rq-always', 'aria-describedby': meaning.id, onclick: (e) => pressed(e, always, () => send('always', always)) }, alwaysText);
  const offer = h('div', { class: 'rq-offer' }, ruleFailed, rule, terminal);
  const explained = h('div', { class: 'rq-explained' }, meaning, h('div', { class: 'rq-pair' }, back, always));
  const under = h('div', { class: 'rq-under' }, offer, explained, dismiss);
  const foot = h('footer', { class: 'rq-foot' }, why, time, run, h('div', { class: 'rq-slot' }, buttons, status, grown), under);
  const arrived = h('div', { class: 'rq-sr', role: 'alert' });
  const live = h('div', { class: 'rq-sr', role: 'status' });
  const dialog = h('div', { class: 'rq-dialog', role: 'alertdialog', 'aria-modal': 'false' }, place, view, foot);
  root.classList.add('request');
  root.replaceChildren(dialog, arrived, live);

  /* ---------- small things */

  const inView = () => root.offsetWidth > 0 && (root.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true);
  const waiting = () => list.filter((r) => r.id !== current?.id);
  const later = (ms, fn) => { clearTimeout(flow); const mine = round; flow = setTimeout(() => { if (mine === round) fn(); }, ms); };

  function say(el, text) {
    clearTimeout(speak);
    arrived.textContent = '';
    live.textContent = '';
    speak = setTimeout(() => { el.textContent = text; }, 60);
  }

  function setPhase(name) {
    phase = name;
    foot.dataset.phase = name;
    const armed = name === 'ready';
    for (const b of [deny.el, allow.el, okay.el]) b.setAttribute('aria-disabled', String(!armed));
    if (armed || name === 'sending') showStep(); else setStep('offer');
  }

  /** The buttons below Deny and Allow change places among themselves: whatever stands there now was not there when an earlier press began. */
  function setStep(name) {
    step = name;
    steps += 1;
    clearTimeout(stepTimer);
    stepAt = 0;
    showStep();
  }
  function showStep() {
    foot.dataset.step = step;
    for (const b of [terminal, rule, back, always]) b.setAttribute('aria-disabled', String(phase !== 'ready' || stepAt === null));
  }

  function explain(on) {
    const hadFocus = under.contains(document.activeElement);
    setStep(on ? 'explain' : 'offer');
    stepAt = null;
    showStep();
    const mine = steps;
    // As with the answers: 600 ms from the second frame on.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (mine !== steps || phase !== 'ready') return;
      foot.dataset.step = `${step} arming`;
      stepTimer = setTimeout(() => { if (mine === steps && phase === 'ready') { stepAt = performance.now(); showStep(); } }, ARM_MS);
    }));
    if (hadFocus) (on ? meaning : rule).focus({ preventScroll: true });
    if (on) say(live, spoken(meaning.textContent));
  }

  /* ---------- height: fixed while requests follow each other, so that the buttons stay where they are */

  /** Every request that waits now is measured once, so that its turn changes nothing. */
  function measure() {
    if (!root.offsetWidth || !page) return;
    let tallest = fixed;
    const probes = waiting().slice(0, 6).map((r) => {
      const probe = Object.assign(buildPage(r, getColor), { request: r });
      probe.rule = ruleOf(r, probe.d);
      probe.el.classList.add('probe');
      return probe;
    });
    // First the room for the third choice, which all of them get: Deny and Allow stand above it.
    for (const p of [page, ...probes]) { dressFoot(p); reserve(Math.max(room, under.offsetHeight)); }
    const fits = (p) => { dressFoot(p); tallest = Math.max(tallest, p.inner.offsetHeight + foot.offsetHeight); };
    fits(page);
    for (const probe of probes) {
      view.append(probe.el);
      probe.settle();
      fits(probe);
      probe.el.remove();
    }
    dressFoot(page);
    if (tallest === fixed) return;
    fixed = tallest;
    root.style.setProperty('--rq-height', `${fixed}px`);
    root.dispatchEvent(new CustomEvent('settings:resize', { detail: { height: fixed } }));
  }

  function reserve(px) {
    room = px;
    under.style.minHeight = px ? `${px}px` : '';
  }

  /** On a small screen the panel may be lower than its content. Then that is said, too. */
  function look() {
    if (!page || !root.offsetWidth) return;
    cue.hidden = page.el.scrollHeight - page.el.scrollTop - page.el.clientHeight < 6;
  }
  new ResizeObserver(look).observe(view);

  function dressFoot({ d, request, rule: offered, failure }) {
    rule.hidden = !offered || Boolean(failure);
    ruleFailed.hidden = !failure;
    ruleFailed.replaceChildren(...inline(failure ?? ''));
    explained.hidden = !offered;
    const words = (parent, parts) => parent.replaceChildren(...parts.flatMap((part) => (typeof part === 'string' ? part : h(part.tag, {}, inline(part.text)))));
    if (offered) {
      const [what, where] = [{ tag: 'code', text: offered.text }, { tag: 'b', text: offered.where }];
      words(ruleText, ['Always allow ', what, ' in ', where]);
      // The project is named already, so its own settings file needs no longer path. The whole one is in the tooltip.
      const parts = offered.file.split('/');
      const short = parts.length > 2 && parts.at(-3) === offered.where ? parts.slice(-2).join('/') : offered.file;
      words(meaning, ['Claude Code stops asking for ', what, ' in ', where, '. ', offered.text.startsWith('git ') ? 'With other arguments it still asks. ' : 'It runs your project’s own script, whatever it contains then. ', 'Saved in ', { tag: 'span', text: short }, '.']);
      // A path breaks after a slash rather than in the middle of a name.
      const file = meaning.querySelector('span');
      if (file) file.title = offered.file;
      file?.replaceChildren(...short.split(/(?<=\/)/).flatMap((part, i) => (i ? [document.createElement('wbr'), part] : [part])));
    }
    foot.classList.toggle('alert', !d.answerable);
    why.hidden = !d.reason;
    why.replaceChildren(...inline(d.reason ?? ''));
    time.hidden = d.answerable && !Number.isFinite(request.expiresAt);
    run.hidden = time.hidden || !d.answerable;
  }

  /* ---------- showing */

  function showPlace() {
    const total = passed + 1 + waiting().length;
    setText(place, total > 1 ? `${passed + 1} of ${total}` : '');
    const twin = current && list.some((r) => r.tool === current.tool && r.project === current.project && r.session !== current.session);
    const wanted = twin && str(current.session) ? current.session : '';
    if (page.session.dataset.of !== wanted) { page.session.dataset.of = wanted; page.session.replaceChildren(...inline(wanted)); }
  }

  function show(request, slide, keepHeight = false) {
    clearTimeout(flow);
    clearTimeout(clock);
    clearTimeout(wipe);
    round += 1;
    current = request;
    const old = page;
    const hadFocus = root.contains(document.activeElement);
    const [whole, left] = [request.expiresAt - request.since, request.expiresAt - Date.now()];
    page = Object.assign(buildPage(request, getColor), { request, failure: '', total: whole >= left && whole < 600_000 ? whole : Math.max(1, left) });
    const { d } = page;
    run.firstChild.style.transition = 'none'; // it starts where the time stands
    run.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, left / page.total)) || 0})`;
    void run.offsetWidth;
    run.firstChild.style.transition = '';
    for (const b of [deny, allow, okay]) { b.show(false); b.el.classList.remove('chosen'); }
    for (const b of [terminal, always]) b.classList.remove('chosen');
    setText(alwaysText, 'Always allow');
    grown.hidden = true;
    page.rule = ruleOf(request, d);
    dressFoot(page);
    // The buttons must stay where they are, and there is no room for a third one below them.
    if (keepHeight && page.rule && under.offsetHeight > room) { page.rule = null; dressFoot(page); }
    if (!d.answerable) setText(time, 'Waiting for you in the terminal');
    dialog.setAttribute('aria-labelledby', page.heading.id);
    setPhase('waiting');
    showPlace();
    cue.before(page.el);
    page.settle();
    page.el.addEventListener('scroll', look, { passive: true });
    if (old) {
      if (slide && !reducedMotion() && inView()) {
        old.el.inert = true;
        old.el.classList.add('leaving');
        const out = old.el.animate([{ transform: 'none', opacity: getComputedStyle(old.inner).opacity }, { transform: 'translateX(-28px)', opacity: 0 }], { duration: 190, easing: 'ease-in', fill: 'forwards' });
        out.onfinish = out.oncancel = () => old.el.remove();
        page.el.animate([{ transform: 'translateX(36px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 120, easing: EASE, fill: 'backwards' });
      } else old.el.remove();
    }
    if (!keepHeight) measure();
    look();
    if (hadFocus) focus();
    tick();
    arm();
  }

  /** The 600 ms count from the moment the panel can be seen, not from when the request came in. */
  function arm() {
    if (closed) return;
    if (!inView()) { later(200, arm); return; }
    page.settle();
    if (!fixed) measure();
    // Busy computers paint late. The time starts with the second frame: by then the first one is on screen.
    setPhase('waiting');
    const mine = round;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (mine !== round || closed || phase !== 'waiting') return;
      setPhase('arming');
      later(ARM_MS, () => { setPhase('ready'); readyAt = performance.now(); });
    }));
    if (page.announced) return;
    page.announced = true;
    const { d } = page;
    const what = spoken((d.command ?? d.url ?? d.path ?? '').slice(0, 160));
    say(arrived, `${d.tool.name}${current.project ? ` in ${spoken(current.project)}` : ''}: ${spoken(d.title)}. ${what}${what ? '. ' : ''}${d.facts.join('. ')}${d.facts.length ? '. ' : ''}${
      d.answerable ? (time.hidden ? '' : `Goes back to the terminal in ${Math.max(1, Math.round((current.expiresAt - Date.now()) / 1000))} seconds.`) : `${d.reason ? `${spoken(d.reason)} ` : ''}Waiting in the terminal.`}`);
  }

  function tick() {
    clearTimeout(clock);
    if (time.hidden || !page.d.answerable || !['waiting', 'arming', 'ready'].includes(phase)) return;
    const left = current.expiresAt - Date.now();
    setText(time, `Goes back to the terminal in ${clockText(left)}`);
    for (const el of [time, run]) el.classList.toggle('soon', left <= 10_500);
    // Where it will be in a second; it moves there in just that time.
    run.firstChild.style.transform = `scaleX(${Math.max(0, Math.min(1, (left - 1000) / page.total))})`;
    if (left <= 0) { gone(true); return; }
    clock = setTimeout(tick, left % 1000 || 1000);
  }

  function showStatus(name, title, text) {
    const hadFocus = foot.contains(document.activeElement);
    setText(statusTitle, title);
    status.classList.toggle('two', Boolean(text));
    statusText.replaceChildren(...inline(text ?? ''));
    setPhase(name);
    if (hadFocus) (name === 'failed' || name === 'sent' ? dismiss : status).focus({ preventScroll: true });
    say(name === 'failed' ? arrived : live, `${title}. ${text ?? ''}`);
  }

  /* ---------- answering */

  /**
   * A press counts only if it began on the same button when that was ready, for the request that is still there. A click from a pointer
   * needs its own beginning; one from assistive technology has none (detail is 0) and counts as long as no key is held that began elsewhere.
   */
  function pressed(e, button, act) {
    const pointer = e.detail > 0;
    const began = pointer ? [presses.get(e.pointerId ?? lastUp)] : [...presses].filter(([id]) => typeof id === 'string').map(([, p]) => p);
    if (phase !== 'ready' || !began.every((p) => p && p.round === round && p.phase === 'ready' && p.button === button)) return;
    // Below Deny and Allow the buttons change places: there the step has to be the same one, too, and to have stood for a while.
    if (under.contains(button) && (stepAt === null || !began.every((p) => p.steps === steps && p.at >= stepAt))) return;
    act();
  }
  const begin = (e) => {
    const button = e.target.closest?.('button');
    if (e.type === 'keydown') {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (e.repeat && button) { e.preventDefault(); return; }
    }
    presses.set(e.pointerId ?? `key ${e.code}`, { round, phase: e.timeStamp >= readyAt ? phase : 'early', steps, at: stepAt === null ? -1 : e.timeStamp, button });
  };
  /** Forgotten once the click that may follow has been handled: at once for a key, a little later for a finger. Nothing else forgets a press. */
  const ended = (e) => {
    const id = e.pointerId ?? `key ${e.code}`;
    const p = presses.get(id);
    if (e.type === 'pointerup') lastUp = id;
    if (p) setTimeout(() => { if (presses.get(id) === p) presses.delete(id); }, e.type === 'keyup' ? 0 : 500);
  };
  for (const name of ['pointerup', 'pointercancel', 'keyup']) window.addEventListener(name, ended, true);
  root.addEventListener('pointerdown', begin, true);
  root.addEventListener('keydown', begin, true);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (step === 'explain' && phase === 'ready') { e.preventDefault(); e.stopPropagation(); explain(false); return; }
    if (!onBack) return;
    e.preventDefault();
    e.stopPropagation();
    if (root.contains(document.activeElement)) document.activeElement.blur();
    onBack();
  });

  async function send(answer, button) {
    const mine = round;
    const request = current;
    const alertOnly = !page.d.answerable;
    finished.add(request.id);
    clearTimeout(clock);
    setPhase('sending');
    button.classList.add('chosen');
    ({ deny, allow }[answer])?.show(true);
    if (answer === 'always') setText(alwaysText, 'Saving…');
    let late = 0;
    const result = await Promise.race([
      Promise.resolve().then(() => edge.answerRequest(request.id, answer)).catch(() => ({ ok: false })),
      new Promise((r) => { late = setTimeout(r, REPLY_MS, { ok: false }); }),
    ]);
    clearTimeout(late);
    if (mine !== round) return;
    if (alertOnly) { next(); return; } // only a reminder: nothing was to be decided
    const said = str(result?.message);
    const unused = said && /\balready\b|no longer open|only in the terminal/.test(said);
    // `open`: main says that it saved no rule and gave no answer. The question still stands, and the buttons wait again.
    if (answer === 'always' && result?.open === true && list.some((r) => r.id === request.id)) { again(said); return; }
    if (result?.ok === true && result.confirmed !== true && answer !== 'terminal') {
      showStatus('sent', 'Sent', said?.replace(/^Sent\. /, '') ?? 'Have a look at the terminal.');
      // Codex never confirms anything. With Claude Code it is the exception, and stays until it was read.
      if (request.tool !== 'claude-code') later(SENT_MS, () => next());
    } else if (result?.ok === true) {
      const title = { allow: 'Allowed', always: 'Always allowed', deny: 'Denied', terminal: 'Over to the terminal' }[answer];
      if (answer !== 'terminal') { setText(grownText, title); grown.dataset.result = answer === 'deny' ? 'deny' : 'allow'; grown.hidden = false; }
      showStatus('done', title, said ?? '');
      later(said ? GONE_MS : CONFIRM_MS, () => next());
    } else {
      // Whether it was applied is only claimed when main says so; otherwise nobody knows.
      const name = { allow: 'Allow', always: 'Always allow', deny: 'Deny' }[answer] ?? 'This';
      showStatus('failed', unused ? (answer === 'always' ? 'This one was not allowed here' : `${name} was not applied`) : 'Not confirmed', said ?? 'Have a look at the terminal.');
    }
  }

  /** The rule could not be written, and main says that it answered nothing: the same request once more, without the third choice. */
  function again(said) {
    finished.delete(current.id);
    round += 1;
    always.classList.remove('chosen');
    setText(alwaysText, 'Always allow');
    page.failure = `The rule could not be saved, and nothing was answered.${said ? ` ${said}` : ''}`;
    dressFoot(page);
    setPhase('waiting');
    if (foot.contains(document.activeElement)) focus();
    measure();
    say(arrived, spoken(page.failure));
    tick();
    arm();
  }

  function gone(expired = false) {
    finished.add(current.id);
    clearTimeout(clock);
    if (closed || !inView()) { next(); return; }
    showStatus('gone', expired ? 'Back in the terminal' : 'No longer waiting', expired ? 'The time here is over.' : 'Answered elsewhere, or cancelled.');
    later(GONE_MS, () => next());
  }

  function next({ quiet = false } = {}) {
    list = waiting();
    passed += 1;
    const first = list.find((r) => r.id === wanted) ?? list[0];
    wanted = null;
    if (first) { show(first, true); return; }
    clearTimeout(flow);
    clearTimeout(clock);
    round += 1;
    current = null;
    setPhase('empty');
    foot.dataset.phase = 'done'; // the panel leaves as it is
    // What was asked does not stay in the page.
    wipe = setTimeout(() => { page?.el.remove(); page = null; arrived.textContent = ''; live.textContent = ''; }, 1200);
    if (!quiet) onEmpty();
  }

  /* ---------- outside */

  function set(incoming) {
    list = inOrder(incoming).filter((r) => !finished.has(r.id) || r.id === current?.id);
    if (!current) {
      if (!list.length) return;
      passed = 0;
      fixed = 0;
      reserve(0);
      closed = false;
      show(list[0], false);
      return;
    }
    const reading = ['waiting', 'arming', 'ready'].includes(phase);
    const same = list.find((r) => r.id === current.id);
    if (reading && !same) gone(Number.isFinite(current.expiresAt) && current.expiresAt - Date.now() < 1000);
    else if (reading && JSON.stringify(same) !== JSON.stringify(current)) show(same, false); // must not happen; if it does, it is a new question
    if (current) showPlace();
  }

  function bring(id) {
    const request = list.find((r) => r.id === id);
    if (!request || finished.has(id)) return false;
    if (id === current.id) return true;
    if (!['waiting', 'arming', 'ready'].includes(phase)) { wanted = id; return true; }
    // Someone may be about to press: then the buttons stay where they are, and a longer text scrolls.
    const seen = phase !== 'waiting';
    show(request, seen, seen);
    return true;
  }

  function open() {
    closed = false;
    if (['waiting', 'arming', 'ready'].includes(phase)) { round += 1; arm(); }
  }

  function close() {
    closed = true;
    if (['waiting', 'arming', 'ready'].includes(phase)) { round += 1; clearTimeout(flow); setPhase('waiting'); }
    if (['done', 'sent', 'failed', 'gone'].includes(phase) && current) next({ quiet: true });
    if (root.contains(document.activeElement)) document.activeElement.blur();
  }

  const focus = () => page?.heading.focus({ preventScroll: true });

  setPhase('empty');
  return { set, show: bring, open, close, height: () => fixed, focus, recolor: () => page?.recolor() };
}
