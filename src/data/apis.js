// Billed figures from provider APIs. Every function returns
//   { rows: [{ t: ms, usd, model|null, tokens? }], hourly: bool, message, windows, exact?: { day, today, month }, missing? }
// exact: totals to use as they are for these periods; missing: why the other periods cannot be answered.
// or throws a DataError whose message is safe to show (no key, no URL).
import { DataError, httpGet, isObj, toMs, toNum } from './util.js';
import { labelToMs, localLabel, longestStart, utcLabel } from './periods.js';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const MAX_PAGES = 40;

async function getJson(fetchFn, url, headers, who) {
  const res = await httpGet(fetchFn, url, { headers: { accept: 'application/json', 'user-agent': 'EdgeMeter/1.0', ...headers }, maxBytes: 2e7 });
  let data = null;
  try {
    data = JSON.parse(res.text);
  } catch { /* handled below */ }
  if (res.status === 200) {
    if (!isObj(data)) throw new DataError(`${who} sent an answer that cannot be read.`);
    return data;
  }
  if (res.status === 401) throw new DataError(`${who} rejected the key.`, 'auth', 401);
  if (res.status === 403) throw new DataError(`The key is not allowed to read costs at ${who}.`, 'auth', 403);
  if (res.status === 429) throw new DataError(`${who} asks to slow down. Trying again later.`, 'rate', 429);
  throw new DataError(`${who} answered with error ${res.status}.`, 'http', res.status);
}

/** Follows has_more/next_page. A list that never ends is an error, not a partial sum. */
async function pages(load, who) {
  const out = [];
  let page = null;
  for (let i = 0; i < MAX_PAGES; i += 1) {
    const data = await load(page);
    if (!Array.isArray(data.data)) throw new DataError(`${who} sent an answer that cannot be read.`);
    out.push(data);
    if (!data.has_more) return out;
    if (!data.next_page || data.next_page === page) break;
    page = data.next_page;
  }
  throw new DataError(`${who} sent an incomplete report.`);
}

/** Days of a UTC-based bill are put on the local day of the same date. */
const utcDayRow = (label, usd, model) => ({ t: labelToMs(label), usd, model });

function money(value, currency, who) {
  const n = toNum(value);
  if (n === null) throw new DataError(`${who} sent an amount that cannot be read.`);
  if (currency && String(currency).toUpperCase() !== 'USD') throw new DataError(`${who} bills in ${String(currency).toUpperCase().slice(0, 3)}, which is not supported.`);
  return n;
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// --- Anthropic ---------------------------------------------------------------------------------------------------
// Preferred: /v1/organizations/analytics/cost (beta) in hourly buckets, so local days are right.
// Fallback: the older /v1/organizations/cost_report with whole UTC days. Amounts are decimal strings in cents in both.

export async function anthropicCosts({ fetch, key, now }) {
  const who = 'Anthropic';
  const base = 'https://api.anthropic.com/v1/organizations/';
  const auth = { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  const since = longestStart(now);
  try {
    const q = new URLSearchParams({
      starting_at: new Date(since).toISOString(), ending_at: new Date(Math.floor(now / HOUR) * HOUR).toISOString(),
      time_bucket_width: '1h', order_by: 'time', order: 'asc', limit: '1000',
    });
    q.append('group_by[]', 'model');
    const list = await pages((page) => {
      if (page) q.set('page', page);
      return getJson(fetch, `${base}analytics/cost?${q}`, { ...auth, 'anthropic-beta': 'analytics-usage-cost-2026-08-24' }, who);
    }, who);
    const rows = list.flatMap((d) => d.data).map((r) => {
      const t = toMs(r?.starting_at);
      if (t === null) throw new DataError(`${who} sent an answer that cannot be read.`);
      return { t, usd: money(r.cost?.amount, r.cost?.currency, who) / 100, model: r.group?.model || null };
    });
    const fresh = toMs(list[list.length - 1].data_refreshed_at);
    const when = fresh && (now - fresh < DAY ? clock(fresh) : `${localLabel(fresh)}, ${clock(fresh)}`);
    return { rows, hourly: true, windows: [], message: when ? `Billed up to ${when}.` : 'Anthropic has no cost data yet.' };
  } catch (err) {
    if (![400, 403, 404].includes(err.status)) throw err;
  }
  const q = new URLSearchParams({ starting_at: `${localLabel(since)}T00:00:00Z`, bucket_width: '1d', limit: '31' });
  q.append('group_by[]', 'description');
  const list = await pages((page) => {
    if (page) q.set('page', page);
    return getJson(fetch, `${base}cost_report?${q}`, auth, who);
  }, who);
  const rows = [];
  for (const b of list.flatMap((d) => d.data)) {
    const t = toMs(b?.starting_at);
    if (t === null || !Array.isArray(b.results)) throw new DataError(`${who} sent an answer that cannot be read.`);
    for (const r of b.results) rows.push(utcDayRow(utcLabel(t), money(r.amount, r.currency, who) / 100, r.model || null));
  }
  return { rows, hourly: false, windows: [], message: 'Billed per UTC day; the current day may lag.' };
}

// --- OpenAI ------------------------------------------------------------------------------------------------------
// /v1/organization/costs: whole UTC days only, amount.value in dollars.

export async function openaiCosts({ fetch, key, now }) {
  const who = 'OpenAI';
  const q = new URLSearchParams({
    start_time: String(Date.parse(`${localLabel(longestStart(now))}T00:00:00Z`) / 1000), bucket_width: '1d', limit: '40', group_by: 'line_item',
  });
  const list = await pages((page) => {
    if (page) q.set('page', page);
    return getJson(fetch, `https://api.openai.com/v1/organization/costs?${q}`, { authorization: `Bearer ${key}` }, who);
  }, who);
  const rows = [];
  for (const b of list.flatMap((d) => d.data)) {
    const t = toMs(b?.start_time);
    const results = b?.results ?? b?.result;
    if (t === null || !Array.isArray(results)) throw new DataError(`${who} sent an answer that cannot be read.`);
    for (const r of results) {
      if (!isObj(r.amount)) continue;
      const item = typeof r.line_item === 'string' ? r.line_item.split(',')[0].trim() : null;
      rows.push(utcDayRow(utcLabel(t), money(r.amount.value, r.amount.currency, who), item));
    }
  }
  return { rows, hourly: false, windows: [], message: 'Billed per UTC day; the current day may lag.' };
}

// --- OpenRouter --------------------------------------------------------------------------------------------------
// /key: running totals of this key for the current UTC day and month. A management key can also read the whole
// account: /keys (the same totals for every key), /activity (last 30 complete UTC days) and /credits.

export async function openrouterCosts({ fetch, key, now }) {
  const who = 'OpenRouter';
  const get = (p) => getJson(fetch, `https://openrouter.ai/api/v1/${p}`, { authorization: `Bearer ${key}` }, who);
  const info = (await get('key')).data;
  if (!isObj(info)) throw new DataError(`${who} sent an answer that cannot be read.`);
  const day = utcLabel(now);
  const windows = [];
  const limit = toNum(info.limit);
  const remaining = toNum(info.limit_remaining);
  if (limit > 0 && remaining !== null) {
    const d = new Date(now);
    const next = {
      daily: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1),
      weekly: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 7 - ((d.getUTCDay() + 6) % 7)),
      monthly: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1),
    };
    windows.push({ label: 'Key limit', pct: Math.max(0, ((limit - remaining) / limit) * 100), resetsAt: next[info.limit_reset] ?? null });
  }
  let message = 'Counted per UTC day.';
  if (!(info.is_management_key || info.is_provisioning_key)) {
    const today = toNum(info.usage_daily);
    const month = toNum(info.usage_monthly);
    if (today === null || month === null) throw new DataError(`${who} sent an answer that cannot be read.`);
    return {
      rows: [], hourly: false, windows, message, exact: { day, today, month },
      missing: 'This key only reports today and this month. A management key also covers 7 and 30 days.',
    };
  }
  let today = 0;
  let month = 0;
  let offset = 0;
  for (let i = 0; ; i += 1) {
    if (i >= MAX_PAGES) throw new DataError(`${who} sent an incomplete report.`);
    const list = (await get(`keys?include_disabled=true&offset=${offset}`)).data;
    if (!Array.isArray(list)) throw new DataError(`${who} sent an answer that cannot be read.`);
    if (!list.length) break;
    for (const k of list) {
      today += money(k.usage_daily, null, who);
      month += money(k.usage_monthly, null, who);
    }
    offset += list.length;
  }
  const act = (await get('activity')).data;
  if (!Array.isArray(act)) throw new DataError(`${who} sent an answer that cannot be read.`);
  const rows = act.map((a) => {
    const label = String(a?.date).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(label)) throw new DataError(`${who} sent an answer that cannot be read.`);
    const cached = Math.min(toNum(a.cached_tokens) ?? 0, toNum(a.prompt_tokens) ?? 0);
    return {
      ...utcDayRow(label, money(a.usage, null, who), a.model || null),
      label,
      tokens: { input: (toNum(a.prompt_tokens) ?? 0) - cached, output: toNum(a.completion_tokens) ?? 0, cacheRead: cached, cacheWrite: 0 },
    };
  }).filter((r) => r.label !== day);
  // The current day comes from the running totals; /activity only lists complete days.
  rows.push(utcDayRow(day, today, null));
  try {
    const c = (await get('credits')).data;
    const left = toNum(c?.total_credits) - toNum(c?.total_usage);
    if (toNum(c?.total_credits) !== null && Number.isFinite(left)) message = `$${left.toFixed(2)} of credit left. Counted per UTC day.`;
  } catch { /* the balance is an extra */ }
  return { rows, hourly: false, windows, message, exact: { day, today, month } };
}

export const API_KINDS = {
  'anthropic-api': { load: anthropicCosts, setup: 'Add an Anthropic Admin key in the settings.' },
  'openai-api': { load: openaiCosts, setup: 'Add an OpenAI admin key in the settings.' },
  openrouter: { load: openrouterCosts, setup: 'Add an OpenRouter key in the settings.' },
};
