// Reads ~/.codex/config.toml, and changes one word in it: whether a server is `enabled`. Everything else stays as written.
// Strict: what this small reader does not know makes it throw, and then nothing is shown and nothing is changed.

import { sameContent } from '../main/claude-settings.js';

const BARE = /[A-Za-z0-9_-]+/y;
const SCALAR = /[+-]?[A-Za-z0-9_:.+-]+(?: \d\d:\d\d[\d:.Z+-]*)?/y;
const ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\u001b', '"': '"', '\\': '\\' };
/** A number or a date, as written. */
class Scalar {
  constructor(word) { this.word = word; }
}
const isTable = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Scalar);
const table = () => Object.create(null);

/** -> { value, keys: [{ path, start, end }] (where each value stands), headers: [{ path, end }] (end of its line) } */
export function parseToml(text) {
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  const keys = [];
  const headers = [];
  const root = table();
  const closed = new Set();      // written as { … } or [ … ]: nothing may be added from elsewhere
  const defined = new Set();     // tables that have had their header
  const fail = () => { throw new SyntaxError('TOML'); }; // without the text: it can hold keys
  const match = (re) => {
    re.lastIndex = i;
    const m = re.exec(text);
    if (m) i = re.lastIndex;
    return m?.[0] ?? null;
  };
  const blank = () => match(/[ \t]*/y);
  const space = () => match(/(?:[ \t\r\n]|#[^\n]*)*/y);
  const expect = (c) => (text.startsWith(c, i) ? (i += c.length) : fail());
  const lineEnd = () => (match(/[ \t]*(?:#[^\n]*)?(?:\r?\n|$)/y) === null ? fail() : undefined);

  function basic(long) {
    let out = '';
    for (;;) {
      if (i >= text.length || (!long && text[i] === '\n')) fail();
      if (long ? text.startsWith('"""', i) : text[i] === '"') {
        i += long ? 3 : 1;
        while (long && text[i] === '"') { out += '"'; i += 1; }
        return out;
      }
      if (text[i] !== '\\') { out += text[i]; i += 1; continue; }
      i += 1;
      if (long && match(/[ \t]*\r?\n[ \t\r\n]*/y) !== null) continue;
      const c = text[i];
      i += 1;
      if (Object.hasOwn(ESCAPES, c ?? '')) { out += ESCAPES[c]; continue; }
      const size = { x: 2, u: 4, U: 8 }[c] ?? fail();
      const hex = text.slice(i, i + size);
      if (hex.length !== size || !/^[0-9a-f]+$/i.test(hex) || parseInt(hex, 16) > 0x10ffff) fail();
      out += String.fromCodePoint(parseInt(hex, 16));
      i += size;
    }
  }
  function string() {
    for (const [open, long, literal] of [['"""', true, false], ["'''", true, true], ['"', false, false], ["'", false, true]]) {
      if (!text.startsWith(open, i)) continue;
      i += open.length;
      if (long) match(/\r?\n/y);
      if (!literal) return basic(long);
      let end = text.indexOf(open, i);
      while (long && end >= 0 && text[end + 3] === "'") end += 1;
      const out = end < 0 ? fail() : text.slice(i, end);
      if (!long && out.includes('\n')) fail();
      i = end + open.length;
      return out;
    }
    return null;
  }
  function key() {
    const path = [];
    do {
      blank();
      path.push((text[i] === '"' || text[i] === "'" ? string() : match(BARE)) ?? fail());
      blank();
    } while (text[i] === '.' && (i += 1));
    return path;
  }
  function value(path) {
    const start = i;
    let out = string();
    if (out === null && text[i] === '[') {
      i += 1;
      out = [];
      closed.add(out);
      for (space(); text[i] !== ']'; space()) {
        out.push(value(null));
        space();
        if (text[i] !== ',') break;
        i += 1;
      }
      expect(']');
    } else if (out === null && text[i] === '{') {
      i += 1;
      out = table();
      for (space(); text[i] !== '}'; space()) {
        assign(out, path);
        space();
        if (text[i] !== ',') break;
        i += 1;
      }
      expect('}');
      closed.add(out);
    } else if (out === null) {
      const word = match(SCALAR) ?? fail();
      if (!/^(?:true|false|[+-]?(?:inf|nan)|[+-]?\d.*)$/.test(word)) fail();
      out = word === 'true' ? true : word === 'false' ? false : new Scalar(word);
    }
    if (path) keys.push({ path, start, end: i });
    return out;
  }
  function assign(into, base) {
    const path = key();
    expect('=');
    blank();
    let at = into;
    for (const k of path.slice(0, -1)) {
      at[k] ??= table();
      at = at[k];
      if (!isTable(at) || closed.has(at)) fail();
    }
    const last = path.at(-1);
    if (last in at) fail();
    at[last] = value(base && [...base, ...path]);
  }

  let here = root;
  let base = [];
  while (i < text.length) {
    if (match(/[ \t]*(?:#[^\n]*)?(?:\r?\n|$)/y) !== null) continue;
    blank();
    if (text[i] !== '[') {
      assign(here, base);
      lineEnd();
      continue;
    }
    const many = text.startsWith('[[', i);
    i += many ? 2 : 1;
    const path = key();
    expect(many ? ']]' : ']');
    lineEnd();
    let at = root;
    let listed = many;
    path.forEach((k, n) => {
      const last = n === path.length - 1;
      if (last && many) {
        at[k] ??= [];
        if (!Array.isArray(at[k]) || closed.has(at[k])) fail();
        at[k].push(table());
      } else at[k] ??= table();
      at = at[k];
      if (Array.isArray(at)) {
        if (closed.has(at)) fail();
        listed = true;
        at = at.at(-1);
      }
      if (!isTable(at) || closed.has(at)) fail();
    });
    if (!many) {
      if (defined.has(at)) fail();
      defined.add(at);
    }
    here = at;
    base = listed ? null : path;
    if (!listed) headers.push({ path, end: i });
  }
  return { value: root, keys, headers };
}

const same = (a, b) => a.length === b.length && a.every((v, n) => v === b[n]);

/** The text with mcp_servers.<name>.enabled set, or null if the file is written in a way that has no safe place for it. */
export function setEnabled(text, name, enabled) {
  const { value, keys, headers } = parseToml(text);
  const server = value.mcp_servers?.[name];
  if (!isTable(server)) return null;
  const path = ['mcp_servers', name];
  const old = keys.find((k) => same(k.path, [...path, 'enabled']));
  const header = headers.find((h) => same(h.path, path));
  let next;
  if (old) next = `${text.slice(0, old.start)}${enabled}${text.slice(old.end)}`;
  else if (header) {
    const newline = text.includes('\r\n') ? '\r\n' : '\n';
    const before = text.slice(0, header.end);
    next = `${before}${before.endsWith('\n') ? '' : newline}enabled = ${enabled}${newline}${text.slice(header.end)}`;
  } else return null;
  server.enabled = enabled;
  return sameContent(parseToml(next).value, value) ? next : null;
}
