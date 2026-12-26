// Reads what the tools answer. The same data comes as structuredContent, as JSON text or as a compact table (TOON):
//   items[2]{id,type,status}:
//     0efa…,image,completed
// Unknown fields are ignored and unreadable rows left out; if nothing fits, the caller gets null, not an empty list.

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const HEAD = /^(?:("(?:[^"\\]|\\.)*"|[\w.$ -]*?))\[#?(\d+)([|\t]?)\](?:\{(.*)\})?:(?:\s+(.*))?$/;
const PAIR = /^("(?:[^"\\]|\\.)*"|[\w.$ -]+):(?:\s+(.*))?$/;
const ESCAPES = { n: '\n', r: '\r', t: '\t' };

/** One line of values. Quotes as in CSV ("") or with backslashes. */
export function cells(line, delimiter = ',') {
  const out = [];
  let i = 0;
  for (;;) {
    while (line[i] === ' ') i += 1;
    let text = '';
    let quoted = false;
    if (line[i] === '"') {
      quoted = true;
      for (i += 1; i < line.length; i += 1) {
        if (line[i] === '\\' && i + 1 < line.length) text += ESCAPES[line[i += 1]] ?? line[i];
        else if (line[i] !== '"') text += line[i];
        else if (line[i + 1] === '"') text += line[i += 1];
        else break;
      }
      i += 1;
    }
    let end = line.indexOf(delimiter, i);
    if (end < 0) end = line.length;
    if (!quoted) text = line.slice(i, end).trim();
    out.push(quoted ? text : plain(text));
    if (end >= line.length) return out;
    i = end + 1;
  }
}

function plain(text) {
  if (text === 'null' || text === '') return null;
  if (text === 'true' || text === 'false') return text === 'true';
  return /^-?(0|[1-9]\d*)(\.\d+)?(e[+-]?\d+)?$/i.test(text) ? Number(text) : text;
}
const put = (target, key, value) => {
  const name = String(key?.startsWith?.('"') ? cells(key)[0] : key).trim();
  if (name && name !== '__proto__') target[name] = value;
};

export function decodeTable(source) {
  const lines = source.split(/\r?\n/).filter((l) => l.trim() && !/^\s*```/.test(l)).map((l) => ({ depth: l.length - l.trimStart().length, text: l.trim() }));
  let i = 0;

  /** The value after a header such as items[2]{a,b}: */
  function array([, , count, delimiter, fields, inline], depth) {
    const n = Number(count);
    const by = delimiter || ',';
    if (inline !== undefined && !fields) return cells(inline, by);
    const out = [];
    if (fields) {
      const names = cells(fields, by);
      while (out.length < n && i < lines.length) {
        const row = cells(lines[i].text, by);
        const fits = row.length === names.length;
        if (!fits && lines[i].depth <= depth) break;
        i += 1;
        if (!fits) continue;
        const item = {};
        names.forEach((name, k) => put(item, String(name), row[k]));
        out.push(item);
      }
      return out;
    }
    while (out.length < n && i < lines.length && /^-(\s|$)/.test(lines[i].text)) {
      const line = lines[i];
      const text = line.text.slice(1).trimStart();
      if (PAIR.test(text) || HEAD.test(text)) {
        lines[i] = { depth: line.depth + line.text.length - text.length, text };
        out.push(object(line.depth + 1));
      } else {
        i += 1;
        if (text) out.push(cells(text)[0]);
      }
    }
    return out;
  }

  function object(min) {
    const out = {};
    while (i < lines.length && lines[i].depth >= min) {
      const { depth, text } = lines[i];
      const head = HEAD.exec(text);
      const pair = head ? null : PAIR.exec(text);
      i += 1;
      if (head) put(out, head[1], array(head, depth));
      else if (pair && pair[2] !== undefined) put(out, pair[1], pair[2] === '[]' ? [] : pair[2].startsWith('"') ? cells(pair[2])[0] : plain(pair[2]));
      else if (pair && i < lines.length && lines[i].depth > depth) put(out, pair[1], object(depth + 1));
    }
    return out;
  }
  return object(0);
}

/** Every reading of a tool result, the most reliable first. */
function* readings(result) {
  if (isObj(result.structuredContent)) yield result.structuredContent;
  for (const part of Array.isArray(result.content) ? result.content : []) {
    if (part?.type !== 'text' || typeof part.text !== 'string') continue;
    const text = part.text.replace(/^\uFEFF/, '').trim();
    try {
      yield JSON.parse(text.replace(/^```\w*\n([\s\S]*?)\n?```$/, '$1'));
    } catch {
      yield decodeTable(text);
    }
  }
}

const LISTS = ['items', 'generations', 'jobs', 'statuses', 'results', 'data'];
/** The first list in it that `fits`; an empty list counts only under a name we know. */
function findList(value, fits, depth = 0) {
  if (Array.isArray(value)) return value.length && value.some(fits) ? value.filter(fits) : null;
  if (!isObj(value) || depth > 2) return null;
  for (const name of LISTS) {
    if (Array.isArray(value[name]) && !value[name].length) return [];
    const found = findList(value[name], fits, depth + 1);
    if (found) return found;
  }
  return depth ? null : findList(value.result, fits, depth + 1);
}

const text = (...all) => all.find((v) => typeof v === 'string' && v.trim()) ?? '';
/** Seconds, milliseconds or a date -> ms. */
export function time(v) {
  const n = typeof v === 'string' && !/^\s*[\d.]+\s*$/.test(v) ? Date.parse(v) : Number(v ?? NaN) * (Number(v) > 1e11 ? 1 : 1000);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}
const TYPES = [['video', /video/i], ['audio', /audio|music|speech|voice|sound/i], ['3d', /3d|mesh/i], ['image', /image|photo|picture/i]];

function readItem(raw) {
  const id = String(raw.id ?? raw.job_id);
  const nested = [raw.results, raw.result].flat().find(isObj) ?? {};
  const kind = text(raw.type, raw.media_type);
  return {
    id,
    type: TYPES.find(([, like]) => like.test(kind))?.[0] ?? null,
    status: text(raw.status, raw.state).trim().toLowerCase(),
    model: text(raw.model, raw.job_set_type),
    url: text(raw.url, raw.result_url, nested.url, nested.rawUrl, nested.raw_url),
    fileName: text(raw.file_name, raw.fileName),
    created: time(raw.createdAt ?? raw.created_at),
    title: text(raw.title, raw.prompt, raw.params?.prompt),
    error: text(raw.error, raw.error?.message),
  };
}

const hasId = (v) => isObj(v) && /^[\w-]{1,80}$/.test(String(v.id ?? v.job_id ?? ''));
/** Rows of show_generations or jobs_wait, or null if this is neither. */
export function readItems(result) {
  for (const reading of readings(result)) {
    const list = findList(reading, hasId);
    if (list) return list.map(readItem);
  }
  return null;
}

/** { left, plan } or null. */
export function readBalance(result) {
  for (const reading of readings(result)) {
    const from = isObj(reading) ? (isObj(reading.result) ? reading.result : reading) : {};
    const left = typeof from.credits === 'string' && from.credits.trim() ? Number(from.credits) : from.credits;
    if (typeof left === 'number' && Number.isFinite(left)) return { left: Math.max(0, left), plan: text(from.subscription_plan_type) };
  }
  return null;
}
