// Changes one member of a JSON file as text, so that everything else in it stays as its owner wrote it: order,
// indentation, number formats. Works on text that JSON.parse has accepted; that is the caller's job.

const SPACE = /[ \t\r\n]/;
const skipSpace = (text, i) => {
  while (i < text.length && SPACE.test(text[i])) i += 1;
  return i;
};
function skipString(text, i) {
  for (i += 1; text[i] !== '"'; i += 1) if (text[i] === '\\') i += 1;
  return i + 1;
}
function skipValue(text, i) {
  if (text[i] === '"') return skipString(text, i);
  if (text[i] !== '{' && text[i] !== '[') {
    while (i < text.length && !/[,\]}\s]/.test(text[i])) i += 1;
    return i;
  }
  for (let depth = 0; ;) {
    if (text[i] === '"') {
      i = skipString(text, i);
      continue;
    }
    if (text[i] === '{' || text[i] === '[') depth += 1;
    if (text[i] === '}' || text[i] === ']') depth -= 1;
    i += 1;
    if (depth === 0) return i;
  }
}

/** The outermost object of `text`: { open, close, members: [{ key, start, valueStart, end }] }. */
export function scanObject(text) {
  const open = skipSpace(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (text[open] !== '{') throw new TypeError('not an object');
  const members = [];
  let i = skipSpace(text, open + 1);
  while (text[i] !== '}') {
    const start = i;
    i = skipString(text, i);
    const key = JSON.parse(text.slice(start, i));
    i = skipSpace(text, skipSpace(text, i) + 1); // over the colon
    const valueStart = i;
    i = skipValue(text, i);
    members.push({ key, start, valueStart, end: i });
    i = skipSpace(text, i);
    if (text[i] === ',') i = skipSpace(text, i + 1);
  }
  return { open, close: i, members };
}

/** Of members with the same name the last one counts, as in JSON.parse. */
const find = (scan, key) => scan.members.findLast((m) => m.key === key);

/** The value of a member as written, or null. */
export function getRaw(text, key) {
  const m = find(scanObject(text), key);
  return m ? text.slice(m.valueStart, m.end) : null;
}

/** How the file is written: { newline, unit, base } or, all on one line, { newline: null }. */
function styleOf(text, scan, inherited) {
  const first = scan.members[0];
  if (!first) return inherited ?? { newline: '\n', unit: '  ', base: '' };
  const lead = /(\r?\n)([ \t]*)$/.exec(text.slice(scan.open + 1, first.start));
  if (!lead) return { newline: null, gap: text.slice(scan.open + 1, first.start) };
  const [, newline, indent] = lead;
  const unit = inherited?.unit ?? (indent || '  ');
  return { newline, unit, base: inherited ? indent.slice(0, Math.max(0, indent.length - unit.length)) : '' };
}

const RAW = Symbol('raw');
/** A value that is put in exactly as written. */
export const raw = (text) => ({ [RAW]: text });

function print(value, { newline, unit, base }) {
  if (value !== null && typeof value === 'object' && RAW in value) return value[RAW];
  if (newline !== null) return JSON.stringify(value, null, unit).replaceAll('\n', `${newline}${base}${unit}`);
  return oneLine(value);
}
function oneLine(value) {
  if (Array.isArray(value)) return `[${value.map(oneLine).join(', ')}]`;
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${oneLine(v)}`).join(', ')}}`;
}

/** Sets a member, written in the style of the file, or as it is with raw(). New members go to the end. */
export function setMember(text, key, value, inherited = null) {
  const scan = scanObject(text);
  const style = styleOf(text, scan, inherited);
  const old = find(scan, key);
  if (old) return text.slice(0, old.valueStart) + print(value, style) + text.slice(old.end);
  const member = `${JSON.stringify(key)}: ${print(value, style)}`;
  if (style.newline === null) {
    if (!scan.members.length) return `${text.slice(0, scan.open)}{${member}${text.slice(scan.close)}`;
    const { end } = scan.members.at(-1);
    return `${text.slice(0, end)},${style.gap || ' '}${member}${text.slice(end)}`;
  }
  const line = `${style.newline}${style.base}${style.unit}`;
  if (!scan.members.length) return `${text.slice(0, scan.open)}{${line}${member}${style.newline}${style.base}${text.slice(scan.close)}`;
  const { end } = scan.members.at(-1);
  return `${text.slice(0, end)},${line}${member}${text.slice(end)}`;
}

/** setMember for a member of nested objects, e.g. ['hooks', 'PermissionRequest']. Missing objects are added. */
export function setPath(text, [key, ...rest], value, inherited = null) {
  if (!rest.length) return setMember(text, key, value, inherited);
  const inner = getRaw(text, key);
  if (inner === null) return setMember(text, key, rest.reduceRight((v, k) => ({ [k]: v }), value), inherited);
  const style = styleOf(text, scanObject(text), inherited);
  const deeper = style.newline === null ? style : { ...style, base: style.base + style.unit };
  return setMember(text, key, raw(setPath(inner, rest, value, deeper)), inherited);
}

/** The text of a nested member, or null. */
export function getPath(text, [key, ...rest]) {
  const inner = getRaw(text, key);
  if (!rest.length || inner === null) return inner;
  return inner.startsWith('{') ? getPath(inner, rest) : null;
}

/** Removes a nested member, and with it the objects around it that have become empty. */
export function removePath(text, [key, ...rest]) {
  if (!rest.length) return removeMember(text, key);
  const inner = getRaw(text, key);
  if (!inner?.startsWith('{') || getPath(inner, rest) === null) return text;
  const next = removePath(inner, rest);
  return Object.keys(JSON.parse(next)).length ? setMember(text, key, raw(next)) : removeMember(text, key);
}

export function removeMember(text, key) {
  const scan = scanObject(text);
  const m = find(scan, key);
  if (!m) return text;
  const i = scan.members.indexOf(m);
  if (i > 0) return text.slice(0, scan.members[i - 1].end) + text.slice(m.end);
  if (scan.members.length > 1) return text.slice(0, m.start) + text.slice(scan.members[1].start);
  return text.slice(0, scan.open + 1) + text.slice(scan.close); // the only one
}
