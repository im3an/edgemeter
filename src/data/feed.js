// Custom feed: a small JSON document from an https URL, http://localhost, or an absolute file path.
//
//   {
//     "spent": 12.5,                        required, >= 0, for the period shown
//     "currency": "USD",                    ISO code; default: the display currency
//     "tokens": 1200000,                    number, or { "input", "output", "cacheRead", "cacheWrite" }
//     "budget": 50,                         for the same period; used if no budget is set in EdgeMeter
//     "title": "My gateway",                up to 60 characters
//     "period": "today",                    today | 7d | 30d | month; if given, must be the period shown
//     "history": [{ "t": "2026-12-26T09:00:00Z", "spent": 1.2 }]   t: ISO text or epoch; up to 1000 points
//   }
//
// "{period}" in the source is replaced by the period shown, e.g. https://example.com/usage?p={period}
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { DataError, httpGet, isObj, toMs } from './util.js';

const MAX = 1 << 20;
const PERIODS = ['today', '7d', '30d', 'month'];
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

function allowedUrl(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  return u.protocol === 'https:' || (u.protocol === 'http:' && LOCAL.has(u.hostname)) ? u : null;
}

const bad = (what) => new DataError(`The feed is not valid: ${what}.`, 'invalid');

function amount(v, name) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1e12) throw bad(`"${name}" must be a number of at least 0`);
  return v;
}

export function parseFeed(text, { period, now, isCurrency }) {
  let d;
  try {
    d = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw bad('it is not JSON');
  }
  if (!isObj(d)) throw bad('it must be a JSON object');
  if (d.spent === undefined) throw bad('"spent" is missing');
  const out = { spent: amount(d.spent, 'spent'), currency: null, tokens: null, budget: null, title: null, history: [] };
  if (d.currency != null) {
    if (typeof d.currency !== 'string' || !/^[A-Za-z]{3}$/.test(d.currency)) throw bad('"currency" must be a code like USD');
    out.currency = d.currency.toUpperCase();
    if (!isCurrency(out.currency)) throw bad(`there is no exchange rate for ${out.currency}`);
  }
  if (d.period != null) {
    if (!PERIODS.includes(d.period)) throw bad('"period" must be today, 7d, 30d or month');
    if (d.period !== period) {
      const names = { today: 'today', '7d': '7 days', '30d': '30 days', month: 'this month' };
      throw new DataError(`This feed only covers ${names[d.period]}.`, 'period');
    }
  }
  if (d.tokens != null) {
    if (isObj(d.tokens)) {
      out.tokens = {};
      for (const f of ['input', 'output', 'cacheRead', 'cacheWrite']) out.tokens[f] = amount(d.tokens[f] ?? 0, `tokens.${f}`);
    } else {
      out.tokens = { total: amount(d.tokens, 'tokens') };
    }
  }
  if (d.budget != null) out.budget = amount(d.budget, 'budget') || null;
  if (d.title != null) {
    if (typeof d.title !== 'string') throw bad('"title" must be text');
    // eslint-disable-next-line no-control-regex
    out.title = d.title.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 60) || null;
  }
  if (d.history != null) {
    if (!Array.isArray(d.history) || d.history.length > 1000) throw bad('"history" must be a list of at most 1000 points');
    out.history = d.history.map((p) => {
      const t = toMs(p?.t);
      if (t === null) throw bad('a history point needs "t"');
      return { t, spent: amount(p.spent, 'history.spent') };
    }).filter((p) => p.t <= now + 86400000).sort((a, b) => a.t - b.t);
  }
  return out;
}

export async function readFeed(source, { fetch, period, now, isCurrency }) {
  const src = String(source || '').replaceAll('{period}', period).trim();
  if (!src) throw new DataError('Enter the address or file of the feed in the settings.', 'setup');
  let text;
  if (path.isAbsolute(src)) {
    try {
      const s = await stat(src);
      if (!s.isFile()) throw new DataError('The feed is not a file.', 'invalid');
      if (s.size > MAX) throw new DataError('The feed is larger than 1 MB.', 'size');
      text = await readFile(src, 'utf8');
    } catch (err) {
      if (err instanceof DataError) throw err;
      throw new DataError(err.code === 'ENOENT' ? 'The feed file does not exist.' : 'The feed file cannot be read.', 'missing');
    }
  } else {
    const url = allowedUrl(src);
    if (!url) throw new DataError('The feed needs an https address or an absolute file path.', 'setup');
    const res = await httpGet(fetch, url.href, { timeout: 10000, maxBytes: MAX, redirect: 'follow', headers: { accept: 'application/json' } });
    if (!allowedUrl(res.url)) throw new DataError('The feed redirects to an address without encryption.', 'invalid');
    if (res.status !== 200) throw new DataError(`The feed answered with error ${res.status}.`, 'http', res.status);
    text = res.text;
  }
  return parseFeed(text, { period, now, isCurrency });
}
