// API list prices in USD per 1M tokens, taken from LiteLLM's public table.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { httpGet, isObj, readJson, writeAtomic } from './util.js';

export const PRICES_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
const DAY = 86400000;
const RETRY = 3600000;

// First-party prices only, in order of precedence when two providers list the same model.
const PROVIDERS = ['anthropic', 'openai', 'gemini', 'xai', 'deepseek', 'mistral', 'codestral', 'moonshot', 'zai',
  'minimax', 'xiaomi_mimo', 'dashscope'];
const SKIP = /(^ft:)|lyria|genie|robotics|container|-tts|audio|-image/;

/**
 * Compact entry: i input, o output, r cache read, w cache write (5 min), h cache write (1 h), s one web search,
 * f fast-mode factor, u US-only-inference factor, t = same fields for requests with more than t.k thousand prompt tokens.
 */
export function compactFromLiteLLM(raw, asOf) {
  const best = new Map();
  for (const [key, v] of Object.entries(raw)) {
    if (!isObj(v) || !['chat', 'responses'].includes(v.mode)) continue;
    const rank = PROVIDERS.indexOf(v.litellm_provider);
    if (rank < 0 || SKIP.test(key)) continue;
    const usd = (name) => {
      const n = v[name];
      return typeof n === 'number' && n >= 0 && n < 0.01 ? Number((n * 1e6).toPrecision(10)) : null;
    };
    const i = usd('input_cost_per_token');
    const o = usd('output_cost_per_token');
    if (i === null || o === null) continue;
    const e = { i, o };
    const put = (obj, f, n) => { if (n !== null && (n > 0 || i === 0)) obj[f] = n; };
    put(e, 'r', usd('cache_read_input_token_cost'));
    put(e, 'w', usd('cache_creation_input_token_cost'));
    put(e, 'h', usd('cache_creation_input_token_cost_above_1hr'));
    if (rank === 0) {
      e.w ??= i * 1.25;
      e.h ??= i * 2;
      const search = v.search_context_cost_per_query?.search_context_size_medium;
      if (typeof search === 'number' && search >= 0 && search < 1) e.s = search;
      const factor = (n) => (typeof n === 'number' && n >= 1 && n <= 10 ? n : null);
      const us = factor(v.provider_specific_entry?.us);
      const fast = factor(v.provider_specific_entry?.fast);
      if (us) e.u = us;
      if (fast) e.f = fast;
    }
    const tier = Object.keys(v).map((k) => /^input_cost_per_token_above_(\d+)k_tokens$/.exec(k)?.[1]).find(Boolean);
    if (tier) {
      const t = { k: Number(tier), i: usd(`input_cost_per_token_above_${tier}k_tokens`) };
      put(t, 'o', usd(`output_cost_per_token_above_${tier}k_tokens`));
      put(t, 'r', usd(`cache_read_input_token_cost_above_${tier}k_tokens`));
      put(t, 'w', usd(`cache_creation_input_token_cost_above_${tier}k_tokens`));
      put(t, 'h', usd(`cache_creation_input_token_cost_above_1hr_above_${tier}k_tokens`));
      if (t.i !== null) e.t = t;
    }
    const id = key.slice(key.lastIndexOf('/') + 1).toLowerCase();
    const old = best.get(id);
    if (!old || rank < old.rank) best.set(id, { rank, e });
  }
  const models = {};
  for (const id of [...best.keys()].sort()) models[id] = best.get(id).e;
  return { asOf, source: PRICES_URL, models };
}

function validTable(t) {
  if (!isObj(t) || !isObj(t.models) || !/^\d{4}-\d{2}-\d{2}$/.test(t.asOf || '')) return false;
  const keys = Object.keys(t.models);
  if (keys.length < 100) return false;
  if (!['claude-', 'gpt-', 'gemini-'].every((f) => keys.filter((k) => k.startsWith(f)).length >= 5)) return false;
  return keys.every((k) => {
    const e = t.models[k];
    return isObj(e) && ['i', 'o'].every((f) => typeof e[f] === 'number' && e[f] >= 0 && e[f] < 10000);
  });
}

/** Refuses a table in which many known prices moved by more than a factor of ten: a broken upstream edit. */
export function saneUpdate(next, prev) {
  if (!validTable(next)) return false;
  let shared = 0;
  let wild = 0;
  for (const [id, e] of Object.entries(prev.models)) {
    const n = next.models[id];
    if (!n || !e.i || !e.o) continue;
    shared += 1;
    if (n.i < e.i / 10 || n.i > e.i * 10 || n.o < e.o / 10 || n.o > e.o * 10) wild += 1;
  }
  return shared >= 50 && wild / shared < 0.05;
}

const DATE_TAIL = /-20\d{2}-?\d{2}-?\d{2}$/;

/** Spellings of the same model, most literal first. Never drops a word that names a different model. */
export function idCandidates(model) {
  let s = String(model).trim().toLowerCase().replace(/\s*\[[^\]]*\]$/, '');
  const out = [];
  const add = (x) => { if (x && !out.includes(x)) out.push(x); };
  add(s);
  s = s.slice(s.lastIndexOf('/') + 1);
  add(s);
  s = s.replace(/^(?:[a-z]{2,6}\.)?(?:anthropic|openai|google|mistral|deepseek|xai|moonshotai|zai)\./, '');
  s = s.replace(/:(?:thinking|beta|nitro|floor|exacto|extended)$/, '');
  s = s.replace(/@(20\d{6})$/, '-$1').replace(/@(?:default|latest)$/, '');
  add(s);
  if (/^claude-/.test(s)) {
    s = s.replace(/-v\d+(?::\d+)?$/, '').replace(/(\d)\.(\d)/g, '$1-$2');
    add(s);
  }
  add(s.replace(/-latest$/, ''));
  add(s.replace(DATE_TAIL, ''));
  return out;
}

export function createPrices({ cacheDir, fetch, now, log, bundled }) {
  let table = bundled || JSON.parse(readFileSync(new URL('./prices.json', import.meta.url), 'utf8'));
  const base = table;
  let version = 1;
  let memo = new Map();
  let dated = null;
  let lastTry = 0;
  let checkedAt = 0;
  let loaded = false;
  const file = cacheDir ? path.join(cacheDir, 'prices.json') : null;

  const use = (t) => {
    table = t;
    memo = new Map();
    dated = null;
    version += 1;
  };

  /** @returns {{id:string, price:object|null}} id is the canonical model id used in snapshots and overrides. */
  function resolve(model) {
    let hit = memo.get(model);
    if (hit) return hit;
    const cands = idCandidates(model);
    let id = cands.find((c) => Object.hasOwn(table.models, c));
    if (!id) {
      // The id has no date but the table only knows dated releases of exactly this model: take the newest.
      if (!dated) {
        dated = new Map();
        for (const k of Object.keys(table.models).sort()) if (DATE_TAIL.test(k)) dated.set(k.replace(DATE_TAIL, ''), k);
      }
      id = cands.filter((c) => !DATE_TAIL.test(c)).map((c) => dated.get(c)).find(Boolean);
    }
    if (id) {
      // Dated and undated spellings are one model for the user, if they cost the same.
      const plain = id.replace(DATE_TAIL, '');
      if (plain !== id && table.models[plain] && JSON.stringify(table.models[plain]) === JSON.stringify(table.models[id])) id = plain;
      hit = { id, price: table.models[id] };
    } else {
      hit = { id: cands[cands.length - 1] || 'unknown', price: null };
    }
    memo.set(model, hit);
    return hit;
  }

  function findOverride(id, overrides) {
    if (Object.hasOwn(overrides, id)) return overrides[id];
    const key = Object.keys(overrides).find((k) => resolve(k).id === id);
    return key === undefined ? null : overrides[key];
  }

  /** Effective rates per 1M tokens for a canonical id; null when the model cannot be priced. */
  function effective(id, overrides = {}) {
    const p = Object.hasOwn(table.models, id) ? table.models[id] : null;
    const ov = findOverride(id, overrides);
    if (!p && !(ov && ov.input !== undefined && ov.output !== undefined)) return null;
    const tier = (q) => {
      const input = q ? q.i : ov.input;
      return {
        input: ov?.input ?? input,
        output: ov?.output ?? q.o,
        cacheRead: ov?.cacheRead ?? q?.r ?? ov?.input ?? input,
        cacheWrite: ov?.cacheWrite ?? q?.w ?? ov?.input ?? input,
        // A custom write price is the 5-minute one; the 1-hour price keeps the model's own ratio.
        cacheWrite1h: ov?.cacheWrite !== undefined
          ? ov.cacheWrite * (q?.h && q?.w ? q.h / q.w : 1) : q?.h ?? q?.w ?? ov?.input ?? input,
      };
    };
    const normal = tier(p);
    return {
      ...normal,
      above: p?.t ? tier({ ...p, ...p.t }) : normal,
      search: p?.s ?? 0,
      us: p?.u ?? 1,
      fast: p?.f ?? 2,
      overridden: ov ? new Set(Object.keys(ov)) : null,
      known: Boolean(p),
    };
  }

  const threshold = (price) => (price?.t ? price.t.k * 1000 : Infinity);

  async function refresh() {
    if (!loaded) {
      loaded = true;
      const cached = file && await readJson(file);
      if (cached && cached.asOf >= base.asOf && saneUpdate(cached, base)) {
        use(cached);
        checkedAt = Number(cached.checkedAt) || 0;
      }
    }
    const t = now();
    if (Math.abs(t - checkedAt) < DAY || Math.abs(t - lastTry) < RETRY) return;
    lastTry = t;
    try {
      const res = await httpGet(fetch, PRICES_URL, { timeout: 30000, maxBytes: 4e7 });
      if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
      const next = compactFromLiteLLM(JSON.parse(res.text), new Date(t).toISOString().slice(0, 10));
      if (!saneUpdate(next, base)) throw new Error('the new table looks wrong');
      checkedAt = t;
      use(next);
      if (file) await writeAtomic(file, JSON.stringify({ ...next, checkedAt: t }));
    } catch (err) {
      log(`prices: keeping the table of ${table.asOf} (${err.message})`);
    }
  }

  /** Every price for a prompt of ordinary length, USD per 1M tokens: [{ id, input, output, above: { k, input, output } | null, own }] */
  const list = (overrides = {}) => {
    const ids = new Set([...Object.keys(table.models), ...Object.keys(overrides).map((id) => resolve(id).id)]);
    return [...ids].map((id) => {
      const eff = effective(id, overrides);
      const t = table.models[id]?.t;
      return eff && { id, input: eff.input, output: eff.output, above: t ? { k: t.k, input: eff.above.input, output: eff.above.output } : null, own: Boolean(eff.overridden) };
    }).filter(Boolean);
  };

  return { resolve, effective, threshold, refresh, list, asOf: () => table.asOf, version: () => version };
}

/** USD for a bucket of tokens. Factors for fast mode and US inference do not apply to rates the user typed in. */
export function costOf(b, rate) {
  const r = b.above ? rate.above : rate;
  const factor = (b.fast ? rate.fast : 1) * (b.us ? rate.us : 1);
  const part = (tokens, field, price) => (tokens * price * (rate.overridden?.has(field) ? 1 : factor)) / 1e6;
  return part(b.input, 'input', r.input) + part(b.output, 'output', r.output) + part(b.cacheRead, 'cacheRead', r.cacheRead)
    + part(b.write5m, 'cacheWrite', r.cacheWrite) + part(b.write1h, 'cacheWrite', r.cacheWrite1h) + b.searches * rate.search;
}
