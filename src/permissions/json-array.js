// Changes one element of a JSON array as text; the rest stays as written. The counterpart to json-edit.js, which does the
// same for objects. Works on text that JSON.parse has accepted.

const SPACE = /\s/;
const skipSpace = (text, i) => {
  while (i < text.length && SPACE.test(text[i])) i += 1;
  return i;
};
function skipValue(text, i) {
  let depth = 0;
  for (; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      for (i += 1; text[i] !== '"'; i += 1) if (text[i] === '\\') i += 1;
    } else if (c === '{' || c === '[') depth += 1;
    else if (c === '}' || c === ']') {
      if (depth === 0) return i;
      depth -= 1;
    } else if (depth === 0 && (c === ',' || SPACE.test(c))) return i;
    if (depth === 0 && (c === '"' || c === '}' || c === ']')) return i + 1;
  }
  return i;
}

/** [{ start, end }] */
export function elements(text) {
  if (text[0] !== '[') throw new TypeError('not a list');
  const out = [];
  let i = skipSpace(text, 1);
  while (text[i] !== ']') {
    const start = i;
    i = skipValue(text, i);
    out.push({ start, end: i });
    i = skipSpace(text, i);
    if (text[i] === ',') i = skipSpace(text, i + 1);
  }
  return out;
}

const oneLine = (v) => {
  if (Array.isArray(v)) return `[${v.map(oneLine).join(', ')}]`;
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  return `{ ${Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}: ${oneLine(x)}`).join(', ')} }`;
};

/** How the elements are set: { newline, indent, unit }, or null when they are on one line. */
function styleOf(text, list) {
  if (!list.length) return null;
  const lead = /(\r?\n)([ \t]*)$/.exec(text.slice(0, list[0].start));
  if (!lead) return null;
  const close = /\n([ \t]*)\]$/.exec(text)?.[1] ?? '';
  const indent = lead[2];
  return { newline: lead[1], indent, unit: indent.startsWith(close) && indent.length > close.length ? indent.slice(close.length) : '  ' };
}
const print = (value, style) => (style ? JSON.stringify(value, null, style.unit).replaceAll('\n', style.newline + style.indent) : oneLine(value));

export function addElement(text, value) {
  const list = elements(text);
  if (!list.length) return `[${oneLine(value)}]`;
  const style = styleOf(text, list);
  const { end } = list.at(-1);
  return `${text.slice(0, end)},${style ? style.newline + style.indent : ' '}${print(value, style)}${text.slice(end)}`;
}

export function replaceElement(text, index, value) {
  const list = elements(text);
  const { start, end } = list[index];
  return text.slice(0, start) + print(value, styleOf(text, list)) + text.slice(end);
}

export function removeElement(text, index) {
  const list = elements(text);
  if (list.length === 1) return '[]';
  if (index > 0) return text.slice(0, list[index - 1].end) + text.slice(list[index].end);
  return text.slice(0, list[0].start) + text.slice(list[1].start);
}
