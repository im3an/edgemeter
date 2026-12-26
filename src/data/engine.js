// Collects usage from all providers and turns it into snapshots (see docs/architecture.md).
//
// Collecting (slow, asynchronous, one run at a time) and building (fast, synchronous) are separate. A snapshot is
// always built from the settings of that very moment, so a settings change shows at once and nothing old can overwrite it.
import { watch } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { MAX_RAIL, MONEYLESS_KINDS, normalizeSettings } from '../shared/defaults.js';
import { API_KINDS } from './apis.js';
import { createArchive } from './archive.js';
import { creditsItem } from './credits.js';
import { demoParts } from './demo.js';
import { readFeed } from './feed.js';
import { createFx } from './fx.js';
import { createInsights } from './insights.js';
import { LogSource } from './logs.js';
import { bucketIndex, forecast, longestStart, periodRange, utcLabel } from './periods.js';
import { createPaceBook } from './pace-book.js';
import { costOf, createPrices } from './prices.js';
import { LIMITS_FILE, claudeParser, claudeRoots, claudeWindows, limitsDir } from './providers/claude.js';
import { codexParser, codexRoots } from './providers/codex.js';
import { geminiParser, geminiRoots } from './providers/gemini.js';
import { modelTitle } from './titles.js';
import { DataError, createYielder, hash53 } from './util.js';
import { friendlyBudget } from './welcome.js';

const LOG_EVERY = 20000;
const API_EVERY = 300000;
const API_FORCED = 5000; // even a forced refresh asks an API at most this often
const NETWORK_WAIT = 4000; // what a refresh waits for the network; later answers are published when they arrive
const WELCOME_FRESH = 60000; // figures this young are good enough for the welcome panel
const KEEP_OLD = 6 * 3600000; // how long billed figures stay in use when an API stops answering

const LOG_KINDS = {
  'claude-code': { parser: claudeParser, roots: claudeRoots, tool: 'Claude Code' },
  codex: { parser: codexParser, roots: codexRoots, tool: 'Codex' },
  'gemini-cli': { parser: geminiParser, roots: geminiRoots, tool: 'Gemini CLI' },
};
const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const zeroTokens = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function createEngine({
  home = homedir(), cacheDir = null, historyDir = null, getSettings, getSecret = () => null, fetch = globalThis.fetch, now = Date.now, log = () => {},
  env = home === homedir() ? process.env : {}, bundledPrices, locale, getCredits = () => null,
  onLogs = () => {},
} = {}) {
  const prices = createPrices({ cacheDir, fetch, now, log, bundled: bundledPrices });
  const fx = createFx({ cacheDir, fetch, now, log });
  const archive = createArchive({ dir: historyDir, now, log });
  const pace = createPaceBook({ dir: cacheDir, now, log });
  const logs = new Map(); // kind -> { source, ready, error, loaded, at, reading, lane }
  const remote = new Map(); // provider id -> { tag, at, tried, data, error }
  const asking = new Map(); // provider id -> { tag, work } of the newest request that is still running
  let planWindows = null;
  let snapshot = null;
  let signature = '';
  let listener = null;
  let timer = null;
  let current = null; // running collection
  let queued = null; // the one after it

  const settingsNow = () => normalizeSettings(getSettings?.());
  const insights = createInsights({ archive, prices, fx, getSettings: settingsNow, now, locale });
  /** A history that cannot be kept must not take the present figures with it. */
  const remember = (work) => work.catch((err) => log(`history: ${err.message}`));
  const shown = (settings) => settings.providers.filter((p) => p.enabled).slice(0, MAX_RAIL);
  /** Kinds with credits instead of money are read by a part of their own: nothing here collects, adds up or keeps them. */
  const moneyless = (p) => MONEYLESS_KINDS.includes(p.kind);

  // --- collecting ------------------------------------------------------------------------------------------------

  /** One thing at a time per tool: neither a scan nor a sum may run into another one. */
  function exclusive(entry, work) {
    const run = entry.lane.then(work);
    entry.lane = run.catch(() => {});
    return run;
  }

  /** Reads the logs of one tool. Whoever asks while that is going on gets the same reading. */
  function collectLogs(kind) {
    let entry = logs.get(kind);
    if (!entry) {
      const { parser, roots } = LOG_KINDS[kind];
      entry = {
        source: new LogSource({ parser, roots: roots({ home, env }), log }), ready: false, error: null, reading: null, lane: Promise.resolve(),
      };
      logs.set(kind, entry);
    }
    entry.reading ||= exclusive(entry, () => readLogs(kind, entry)).finally(() => { entry.reading = null; });
    return entry.reading;
  }

  async function readLogs(kind, entry) {
    const pause = createYielder();
    try {
      if (!entry.loaded) {
        entry.loaded = true;
        if (cacheDir) await entry.source.load(cacheDir);
      }
      if (await entry.source.scan(longestStart(now()), pause)) onLogs(kind);
      await entry.source.aggregate(prices, pause);
      await remember(archive.observe(kind, entry.source, pause));
      if (kind === 'claude-code') planWindows = (await claudeWindows(home)) ?? planWindows;
      await pace.loaded;
      pace.observe(kind, windowsOf(kind, now()));
      entry.error = null;
      if (cacheDir) entry.source.save(cacheDir, now(), pause).catch(() => {});
    } catch (err) {
      entry.error = err;
      log(`${kind}: ${err.message}`);
    }
    entry.at = now();
    entry.ready = true;
  }

  /** What a cached answer depends on besides time. The key itself is not kept. */
  function remoteTag(p, settings, secret) {
    return p.kind === 'feed' ? `feed|${p.options.source}|${settings.period}` : `${p.kind}|${hash53(String(secret))}|${utcLabel(now())}`;
  }

  async function collectRemote(p, settings, force) {
    const old = remote.get(p.id);
    let secret = null;
    if (p.kind !== 'feed') {
      let setup = API_KINDS[p.kind].setup;
      try {
        secret = await getSecret(p.id);
      } catch (err) {
        // The owner of the keys may know why, in words made for the user.
        if (err instanceof DataError || err?.code === 'secret') setup = err.message;
        else log(`${p.kind}: the stored key could not be read`);
      }
      if (typeof secret !== 'string' || !secret.trim()) {
        asking.delete(p.id);
        remote.set(p.id, { tag: null, data: null, error: new DataError(setup, 'setup'), at: 0, tried: 0 });
        return;
      }
      secret = secret.trim();
      if (!/^[\x21-\x7e]+$/.test(secret)) {
        asking.delete(p.id);
        remote.set(p.id, { tag: null, data: null, error: new DataError('The key contains characters that no key has. Enter it again.', 'setup'), at: 0, tried: 0 });
        return;
      }
    }
    const tag = remoteTag(p, settings, secret);
    const same = old?.tag === tag;
    const t = now();
    const age = Math.abs(t - (old?.tried ?? 0));
    // A local file costs nothing to read again.
    const every = force ? API_FORCED : p.kind === 'feed' && path.isAbsolute(p.options.source) ? 0 : API_EVERY;
    if (same && age < every) return;
    if (asking.get(p.id)?.tag === tag) {
      await asking.get(p.id).work;
      return;
    }
    const request = { tag, work: ask(p, settings, { tag, t, old, same, secret }) };
    asking.set(p.id, request);
    const entry = await request.work;
    // An answer for an earlier key or address must not replace that of the present one.
    if (asking.get(p.id) !== request) return;
    asking.delete(p.id);
    remote.set(p.id, entry);
    if (entry.data && !entry.error) await remember(archive.observeRemote(p, entry.data, { at: entry.at, period: settings.period, currency: settings.currency }));
  }

  async function ask(p, settings, { tag, t, old, same, secret }) {
    const entry = { tag, tried: t, at: t, data: null, error: null };
    try {
      entry.data = p.kind === 'feed'
        ? await readFeed(p.options.source, { fetch, period: settings.period, now: t, isCurrency: (c) => fx.perUsd(c) !== null || c === settings.currency })
        : await API_KINDS[p.kind].load({ fetch, key: secret, now: t });
    } catch (err) {
      entry.error = err instanceof DataError ? err : new DataError('Something went wrong while reading the costs.');
      if (!(err instanceof DataError)) log(`${p.kind}: ${secret ? String(err?.message).replaceAll(secret, '***') : err?.message}`);
      // An outage does not make the last figures wrong; a rejected key or an invalid feed does.
      const outage = ['network', 'timeout', 'rate', 'http'].includes(entry.error.code);
      const sameSource = old?.data && old.tag?.split('|').slice(0, 2).join() === tag.split('|').slice(0, 2).join() && (p.kind !== 'feed' || same);
      if (outage && sameSource && t - old.at < KEEP_OLD) {
        entry.data = old.data;
        entry.at = old.at;
      }
    }
    return entry;
  }

  /** One pass over everything. Resolves when the logs are read and the network had its chance. */
  async function collectOnce(force) {
    const settings = settingsNow();
    if (settings.mode !== 'live') {
      if (settings.mode === 'manual') await Promise.race([Promise.all([prices.refresh(), fx.refresh()]), wait(NETWORK_WAIT)]);
      return;
    }
    const providers = shown(settings).filter((p) => !moneyless(p));
    const kinds = [...new Set(providers.map((p) => p.kind).filter((k) => LOG_KINDS[k]))];
    const reading = (async () => {
      for (const kind of kinds) await collectLogs(kind);
      if (kinds.length) publish();
    })();
    const priceVersion = prices.version();
    const network = Promise.all([
      prices.refresh(), fx.refresh(),
      ...providers.filter((p) => !LOG_KINDS[p.kind]).map((p) => collectRemote(p, settings, force)),
    ]);
    let late = false;
    const settled = network.then(async () => {
      await reading;
      if (late) {
        publish();
        if (prices.version() !== priceVersion) collect(false).then(publish);
      } else if (prices.version() !== priceVersion) {
        // New prices can change which bucket a request belongs to.
        for (const l of logs.values()) await exclusive(l, () => l.source.aggregate(prices));
      }
    });
    settled.catch((err) => log(`network: ${err.message}`));
    await reading;
    await Promise.race([settled, wait(force ? 30000 : NETWORK_WAIT).then(() => { late = true; })]);
  }

  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

  /** Never two at a time: callers arriving during a run share the next one. */
  function collect(force) {
    if (current) {
      queued ||= { force: false, promise: null };
      queued.force ||= force;
      queued.promise ||= current.then(() => {
        const next = queued;
        queued = null;
        return collect(next.force);
      });
      return queued.promise;
    }
    current = collectOnce(force).catch((err) => log(`refresh: ${err.message}`)).finally(() => { current = null; });
    return current;
  }

  // --- building --------------------------------------------------------------------------------------------------

  function finishItem(p, part, ctx) {
    const { settings, range, period, t } = ctx;
    const { spent = 0, windows = [], breakdown = [], history = [], estimated = false } = part;
    const tokens = { ...zeroTokens(), ...part.tokens };
    tokens.total = part.tokens?.total ?? FIELDS.reduce((a, f) => a + tokens[f], 0);
    const active = windows.filter((w) => isActive(w, t));
    // Measured by its plan limit, an item has no budget: "12%" beside "€16 over" would be two answers to one question.
    // With a subscription the amount is only what the tokens would cost at API prices. It cannot use up a budget.
    // Without a price for it, choosing the plan's limits for the ring says the same.
    const flat = (Boolean(p.plan) || p.ringSource === 'plan') && estimated;
    const onPlan = (p.ringSource === 'plan' || flat) && active.length > 0;
    const budget = onPlan || flat ? null : part.budget !== undefined ? part.budget : p.budget === null ? null : p.budget * range.share;
    const usable = !part.status || part.status === 'empty';
    let pct = usable && budget ? (spent / budget) * 100 : null;
    // Tokens without any price must not show as a reassuring 0 %.
    const unpriced = breakdown.length > 0 && breakdown.every((b) => !b.priced);
    if (unpriced) pct = null;
    let top = null;
    if (onPlan) {
      top = active.reduce((a, b) => (b.pct > a.pct ? b : a));
      pct = top.pct;
    }
    let status = part.status || (tokens.total > 0 || spent > 0 ? 'ok' : 'empty');
    let message = part.message || '';
    if (status === 'ok' || (status === 'empty' && top)) {
      status = 'ok';
      // Compared as displayed, so that "100%" and "over" appear together.
      const seen = pct === null ? 0 : Math.round(pct);
      const what = top ? `the ${top.label} limit` : 'the budget';
      if (seen >= 100) {
        status = 'over';
        message = [seen > 100 ? `Over ${what}.` : `All of ${what} is used.`, message].filter(Boolean).join(' ');
      } else if (seen >= settings.warnAt) {
        status = 'warn';
        message = [`${seen}% of ${what} is used.`, message].filter(Boolean).join(' ');
      }
    } else if (status === 'empty' && !part.status) {
      const none = { today: 'No usage today.', '7d': 'No usage in the last 7 days.', '30d': 'No usage in the last 30 days.', month: 'No usage this month.' }[period];
      message = [none, message].filter(Boolean).join(' ');
    }
    const left = budget === null || !usable || unpriced ? null : budget - spent;
    const perToken = tokens.total > 0 && spent > 0 ? spent / tokens.total : 0;
    return {
      id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color,
      title: part.title || p.name,
      status, message, pct, spent, budget, left, tokens,
      tokensLeft: left !== null && perToken ? Math.max(0, Math.round(left / perToken)) : null,
      estimated,
      flat,
      plan: flat ? p.plan : null,
      forecast: usable && !flat ? forecast(period, range, t, spent) : null,
      history,
      windows: active.map((w) => ({
        label: w.label, pct: w.pct, resetsAt: w.resetsAt, runsOutAt: w.runsOutAt ?? null, pace: w.pace ?? null,
      })),
      breakdown,
    };
  }

  const emptyHistory = (range) => range.bounds.slice(0, -1).map((t) => ({ t, spent: 0 }));

  const windowsOf = (kind, t) => (kind === 'claude-code' ? planWindows || [] : logs.get(kind)?.source.windows(t) || []);
  const isActive = (w, t) => w.resetsAt === null || w.resetsAt > t;

  /** Tokens and cost at API prices of one tool, per model and per point of the range. */
  function sumLogs(source, { settings, range, rate }) {
    const history = emptyHistory(range);
    const models = new Map();
    for (const b of source.buckets) {
      const i = bucketIndex(range.bounds, b.t);
      if (i < 0) continue;
      let m = models.get(b.model);
      if (!m) {
        const eff = prices.effective(b.model, settings.rates);
        m = { model: b.model, title: modelTitle(b.model), ...zeroTokens(), spent: 0, priced: Boolean(eff), eff };
        models.set(b.model, m);
      }
      m.input += b.input;
      m.output += b.output;
      m.cacheRead += b.cacheRead;
      m.cacheWrite += b.write5m + b.write1h;
      if (m.eff) {
        const spent = costOf(b, m.eff) * rate;
        m.spent += spent;
        history[i].spent += spent;
      }
    }
    const sum = (o) => FIELDS.reduce((a, f) => a + o[f], 0);
    const breakdown = [...models.values()].map(({ eff, ...m }) => m)
      .filter((m) => sum(m) > 0).sort((a, b) => b.spent - a.spent || sum(b) - sum(a));
    const tokens = zeroTokens();
    for (const m of breakdown) for (const f of FIELDS) tokens[f] += m[f];
    return { history, breakdown, tokens };
  }

  function logPart(p, ctx) {
    const { t } = ctx;
    const entry = logs.get(p.kind);
    const { tool } = LOG_KINDS[p.kind];
    if (!entry?.ready) return { status: 'empty', message: 'Reading the usage logs…', estimated: true };
    const { source } = entry;
    const windows = windowsOf(p.kind, t).map((w) => ({ ...w, ...pace.forecast(p.kind, w.label) }));
    if (entry.error) return { status: 'error', message: `The logs of ${tool} could not be read.`, windows, estimated: true };
    if (!source.found) {
      if (source.unreadable) return { status: 'error', message: `EdgeMeter may not read the logs of ${tool}.`, windows, estimated: true };
      return { status: 'setup', message: `No ${tool} logs found. Use ${tool} once on this Mac.`, windows, estimated: true };
    }
    const { history, breakdown, tokens } = sumLogs(source, ctx);
    const unpriced = breakdown.filter((m) => !m.priced).map((m) => m.model);
    const notes = [];
    if (unpriced.length) {
      const names = unpriced.slice(0, 3).join(', ') + (unpriced.length > 3 ? ` and ${unpriced.length - 3} more` : '');
      notes.push(`No price known for ${names}: not included in the cost.`);
    }
    if (source.unreadable) notes.push('Some log files could not be read.');
    const spent = breakdown.reduce((a, m) => a + m.spent, 0);
    return { spent, tokens, breakdown, history, windows, title: breakdown[0]?.title, message: notes.join(' '), estimated: true };
  }

  function apiPart(p, ctx) {
    const { range, rate, period, t } = ctx;
    const entry = remote.get(p.id);
    if (!entry) return { status: 'empty', message: 'Asking for the costs…' };
    if (!entry.data) return { status: entry.error.code === 'setup' ? 'setup' : 'error', message: entry.error.message };
    const { data } = entry;
    const windows = data.windows || [];
    const stale = entry.error ? `${entry.error.message} Figures of ${new Date(entry.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
    const message = stale || data.message || '';
    let exact;
    if (data.exact && (period === 'today' || period === 'month')) {
      // Running totals start again at midnight UTC; an older answer says nothing about the new day.
      const len = period === 'today' ? 10 : 7;
      if (data.exact.day.slice(0, len) !== utcLabel(t).slice(0, len)) {
        return entry.error ? { status: 'error', message: entry.error.message, windows } : { status: 'empty', message: 'Asking for the costs…', windows };
      }
      exact = data.exact[period];
    }
    if (data.missing && exact === undefined) return { status: 'setup', message: data.missing, windows };
    const byModel = new Map();
    const hist = emptyHistory(range);
    let total = 0;
    for (const r of data.rows) {
      // West of UTC the next UTC day begins in the evening. Its costs are already spent, so they go on the current day.
      const i = bucketIndex(range.bounds, range.hourly ? r.t : Math.min(r.t, range.bounds.at(-1) - 1));
      if (i < 0) continue;
      const spent = r.usd * rate;
      total += spent;
      hist[i].spent += spent;
      if (!r.model) continue;
      let m = byModel.get(r.model);
      if (!m) {
        m = { model: r.model, title: modelTitle(r.model), ...zeroTokens(), spent: 0, priced: true };
        byModel.set(r.model, m);
      }
      m.spent += spent;
      if (r.tokens) for (const f of FIELDS) m[f] += r.tokens[f];
    }
    const breakdown = [...byModel.values()].filter((m) => m.spent !== 0 || FIELDS.some((f) => m[f])).sort((a, b) => b.spent - a.spent);
    const tokens = zeroTokens();
    for (const m of breakdown) for (const f of FIELDS) tokens[f] += m[f];
    // Whole-day figures say nothing about hours, and running totals nothing about days.
    const history = (range.hourly && !data.hourly) || !data.rows.length ? [] : hist;
    return { spent: exact === undefined ? total : exact * rate, tokens, breakdown, history, windows, title: breakdown[0]?.title, message };
  }

  function feedPart(p, ctx) {
    const { settings, range, currency, rate } = ctx;
    const entry = remote.get(p.id);
    if (!p.options.source) return { status: 'setup', message: 'Enter the address or file of the feed in the settings.' };
    if (!entry || entry.tag !== remoteTag(p, settings)) return { status: 'empty', message: 'Reading the feed…' };
    if (!entry.data) return { status: entry.error.code === 'setup' ? 'setup' : 'error', message: entry.error.message };
    const d = entry.data;
    let factor = 1;
    if (d.currency && d.currency !== currency) {
      const from = fx.perUsd(d.currency);
      if (!from) return { status: 'error', message: `There is no exchange rate for ${d.currency}.` };
      factor = rate / from;
    }
    const history = d.history.length ? emptyHistory(range) : [];
    for (const h of d.history) {
      const i = bucketIndex(range.bounds, h.t);
      if (i >= 0) history[i].spent += h.spent * factor;
    }
    return {
      spent: d.spent * factor, tokens: d.tokens || {}, history, title: d.title,
      budget: p.budget === null && d.budget ? d.budget * factor : undefined,
      message: entry.error ? entry.error.message : '',
    };
  }

  function manualPart(p) {
    return { spent: p.manual.spent, tokens: { total: p.manual.tokens } };
  }

  /** What an overridden model costs without the user's rates; null if there is no price for it. */
  function standardOf(model) {
    const eff = prices.effective(model, {});
    return eff && { input: eff.input, output: eff.output, cacheRead: eff.cacheRead, cacheWrite: eff.cacheWrite };
  }

  function ratesTable(settings) {
    const ids = new Set();
    for (const p of shown(settings)) for (const b of logs.get(p.kind)?.source.buckets || []) ids.add(b.model);
    for (const id of Object.keys(settings.rates)) ids.add(prices.resolve(id).id);
    return [...ids].map((model) => {
      const eff = prices.effective(model, settings.rates);
      return {
        model, title: modelTitle(model),
        input: eff?.input ?? null, output: eff?.output ?? null, cacheRead: eff?.cacheRead ?? null, cacheWrite: eff?.cacheWrite ?? null,
        overridden: Boolean(eff?.overridden), known: Boolean(prices.resolve(model).price),
        ...(eff?.overridden ? { standard: standardOf(model) } : {}),
      };
    }).sort((a, b) => a.title.localeCompare(b.title, 'en', { numeric: true }));
  }

  function build() {
    const settings = settingsNow();
    const t = now();
    const { period, mode } = settings;
    const money = fx.display(settings, t);
    const ctx = { settings, period, t, range: periodRange(period, t), rate: money.rate, currency: money.currency };
    let items;
    let rates;
    if (mode === 'demo') {
      const demo = demoParts({ period, now: t, rate: money.rate });
      items = demo.items.map((part) => finishItem(part.provider, part, ctx));
      rates = demo.rates;
    } else {
      items = shown(settings).map((p) => {
        try {
          if (moneyless(p)) return creditsItem(p, getCredits(), settings);
          const part = mode === 'manual' ? manualPart(p) : LOG_KINDS[p.kind] ? logPart(p, ctx) : p.kind === 'feed' ? feedPart(p, ctx) : apiPart(p, ctx);
          return finishItem(p, part, ctx);
        } catch (err) {
          log(`${p.kind}: ${err.message}`);
          if (moneyless(p)) return creditsItem(p, null, settings);
          return finishItem(p, { status: 'error', message: 'Something went wrong with this provider.' }, ctx);
        }
      });
      rates = ratesTable(settings);
    }
    // Budget totals are about the providers held to a budget, so not those measured by a plan limit.
    const budgeted = items.filter((i) => i.budget !== null && i.left !== null);
    const priced = items.filter((i) => i.spent !== null);
    const budget = budgeted.length ? budgeted.reduce((a, i) => a + i.budget, 0) : null;
    const used = budgeted.reduce((a, i) => a + i.spent, 0);
    return {
      generatedAt: t, mode, period, currency: money.currency,
      fx: { rate: money.rate, source: money.source, asOf: money.asOf },
      pricesAsOf: prices.asOf(),
      items,
      totals: {
        spent: priced.reduce((a, i) => a + i.spent, 0),
        budget, left: budget === null ? null : budget - used, pct: budget ? (used / budget) * 100 : null,
        tokens: priced.reduce((a, i) => a + i.tokens.total, 0),
      },
      rates,
    };
  }

  function publish() {
    snapshot = build();
    // The forecast creeps with the clock; that alone is not news.
    const sig = JSON.stringify({ ...snapshot, generatedAt: 0, items: snapshot.items.map((i) => ({ ...i, forecast: Math.round((i.forecast || 0) * 100) })) });
    if (sig !== signature) {
      signature = sig;
      try {
        listener?.(snapshot);
      } catch (err) {
        log(`snapshot listener: ${err.message}`);
      }
    }
    return snapshot;
  }

  /** Whether everything these settings show has been collected at least once. */
  function collected(settings) {
    if (settings.mode !== 'live') return true;
    return shown(settings).every((p) => moneyless(p) || (LOG_KINDS[p.kind] ? logs.get(p.kind)?.ready
      : p.kind === 'feed' ? remote.get(p.id)?.tag === remoteTag(p, settings) || !p.options.source : remote.has(p.id)));
  }

  /** What each tool has used in a period, by model, whatever period is on show. Only from what is already known. */
  function usageOf(period) {
    const settings = { ...settingsNow(), period };
    const t = now();
    const money = fx.display(settings, t);
    const about = { mode: settings.mode, currency: money.currency, generatedAt: snapshot?.generatedAt ?? null, since: null, tools: [] };
    if (settings.mode !== 'live') return about;
    const ctx = { settings, period, t, range: periodRange(period, t), rate: money.rate, currency: money.currency };
    for (const p of shown(settings)) {
      if (moneyless(p)) continue;
      const part = LOG_KINDS[p.kind] ? logPart(p, ctx) : p.kind === 'feed' ? feedPart(p, ctx) : apiPart(p, ctx);
      const { flat, estimated, breakdown } = finishItem(p, part, ctx);
      about.tools.push({
        kind: p.kind, flat, estimated,
        models: breakdown.map((m) => ({ model: m.model, tokens: FIELDS.reduce((a, f) => a + m[f], 0), spent: m.spent, priced: m.priced })),
      });
    }
    return about;
  }

  /** Data for the questions that coding tools ask EdgeMeter (src/mcp/server-answers.js). Reads and asks nothing anew. */
  function answer(question, { period = 'today', model = '' } = {}) {
    if (question === 'budget') {
      if (!snapshot) return { snapshot: null };
      const items = snapshot.items.map((i) => {
        if (snapshot.mode !== 'live' || !LOG_KINDS[i.kind]) return i;
        const measured = new Map(windowsOf(i.kind, now()).map((w) => [w.label, w.at]));
        return { ...i, windows: i.windows.map((w) => ({ ...w, at: measured.get(w.label) ?? null })) };
      });
      return { snapshot: { ...snapshot, items } };
    }
    if (question === 'usage') return usageOf(period);
    if (question === 'cheaper_models') {
      const { rates } = settingsNow();
      const { id } = prices.resolve(model);
      return { asOf: prices.asOf(), id: prices.effective(id, rates) ? id : null, prices: prices.list(rates) };
    }
    return null;
  }

  let settingsKey = '';

  /**
   * Resolves to a snapshot for the present settings. After a settings change it answers from what is already known
   * and brings the figures up to date in the background.
   */
  async function refresh({ force = false } = {}) {
    const settings = settingsNow();
    const key = JSON.stringify(settings);
    const changed = key !== settingsKey;
    settingsKey = key;
    if (changed && snapshot) {
      publish();
      if (!force && collected(settings)) {
        collect(false).then(publish);
        return snapshot;
      }
    }
    await collect(Boolean(force));
    return publish();
  }

  // --- the welcome panel -----------------------------------------------------------------------------------------

  /** What each local tool used in the last 30 days, whatever the settings show. Waits for the logs, not for the network. */
  async function welcome() {
    for (const kind of Object.keys(LOG_KINDS)) {
      const entry = logs.get(kind);
      if (!entry?.ready || Math.abs(now() - entry.at) > WELCOME_FRESH) await collectLogs(kind);
    }
    const settings = settingsNow();
    const t = now();
    const money = fx.display(settings, t);
    const ctx = { settings, range: periodRange('30d', t), rate: money.rate };
    const seen = new Set();
    const tools = settings.providers.filter((p) => LOG_KINDS[p.kind] && !seen.has(p.kind) && seen.add(p.kind)).map((p) => {
      const { source } = logs.get(p.kind);
      const { breakdown, tokens } = sumLogs(source, ctx);
      const tokens30 = FIELDS.reduce((a, f) => a + tokens[f], 0);
      const spent30 = breakdown.length && !breakdown.some((m) => m.priced) ? null : breakdown.reduce((a, m) => a + m.spent, 0);
      return {
        id: p.id, kind: p.kind, name: p.name, icon: p.icon, color: p.color, found: source.found,
        spent30, tokens30, suggested: friendlyBudget(spent30), hasLimits: windowsOf(p.kind, t).some((w) => isActive(w, t)),
      };
    });
    return { currency: money.currency, tools };
  }

  // --- plan limits as they arrive ----------------------------------------------------------------------------------

  let watcher = null;
  let limitsTimer = null;

  async function readLimits() {
    const next = await claudeWindows(home);
    if (!next) return;
    planWindows = next;
    await pace.loaded;
    pace.observe('claude-code', next);
    if (snapshot) publish();
  }

  /** The status line writes the file every few seconds while Claude Code works: no need to wait for the next pass. */
  function watchLimits() {
    if (watcher) return;
    try {
      const mine = watch(limitsDir(home), { persistent: false }, (_event, name) => {
        if (name && name !== LIMITS_FILE) return;
        limitsTimer ||= setTimeout(() => {
          limitsTimer = null;
          if (watcher) readLimits().catch((err) => log(`plan limits: ${err.message}`));
        }, 150);
      });
      mine.on('error', () => {
        mine.close();
        if (watcher === mine) watcher = null;
      });
      watcher = mine;
    } catch { /* no such folder yet: tried again with the next pass, which reads the file anyway */ }
  }
  function unwatchLimits() {
    clearTimeout(limitsTimer);
    limitsTimer = null;
    watcher?.close();
    watcher = null;
  }

  /** Asked right after the start: the history on disk lacks what the logs say about today. */
  async function firstReading() {
    if (!snapshot && settingsNow().mode === 'live') await collect(false);
  }

  function tick() {
    const mine = setTimeout(async () => {
      try {
        await refresh();
      } catch (err) {
        log(`refresh: ${err.message}`);
      }
      if (timer === mine) watchLimits();
      if (timer === mine) tick(); // stopped, or stopped and started again meanwhile: another timer runs, or none
    }, LOG_EVERY);
    timer = mine;
    timer.unref?.();
  }

  return {
    /** For src/projects, which counts for itself but must not price differently. */
    rates: { prices, fx },
    refresh,
    /** Calls cb with every new snapshot, the first one as soon as the logs are read. */
    start(cb) {
      clearTimeout(timer);
      listener = cb;
      signature = '';
      refresh().catch((err) => log(`refresh: ${err.message}`));
      unwatchLimits();
      watchLimits();
      tick();
    },
    stop() {
      clearTimeout(timer);
      timer = null;
      listener = null;
      unwatchLimits();
      remember(archive.flush());
      pace.flush();
    },
    welcome,
    /** Heatmaps, totals and models of a range; see src/data/insights.js. */
    async insights(query) {
      await firstReading();
      return insights.getInsights(query);
    },
    async recap(span, options) {
      await firstReading();
      return insights.getRecap(span, options);
    },
    async clearHistory() {
      await pace.clear();
      return insights.clearHistory();
    },
    /** Something that is not collected here has changed (credits): a new snapshot, if there already is one. */
    changed() {
      if (snapshot && listener) publish();
    },
    /** The status line was connected or disconnected: look at once, and watch the folder that may be new. */
    async limitsChanged() {
      if (timer) {
        unwatchLimits();
        watchLimits();
      }
      await readLimits();
    },
    last: () => snapshot,
    answer,
    /** Tries one provider now, enabled or not. */
    async test(providerId) {
      const settings = settingsNow();
      const p = settings.providers.find((x) => x.id === providerId);
      if (!p) return { ok: false, message: 'Save the settings first.' };
      if (moneyless(p)) {
        const { status, message, credits } = creditsItem(p, getCredits(), settings);
        if (!credits) return { ok: false, message };
        return { ok: status !== 'error', message: `Works: ${new Intl.NumberFormat().format(credits.left)} credits left.` };
      }
      try {
        if (LOG_KINDS[p.kind]) {
          while (current) await current;
          await (current = collectLogs(p.kind).finally(() => { current = null; }));
        } else {
          await collectRemote(p, settings, true);
        }
        const t = now();
        const money = fx.display(settings, t);
        const ctx = { settings, period: settings.period, t, range: periodRange(settings.period, t), rate: money.rate, currency: money.currency };
        const part = LOG_KINDS[p.kind] ? logPart(p, ctx) : p.kind === 'feed' ? feedPart(p, ctx) : apiPart(p, ctx);
        const item = finishItem(p, part, ctx);
        const failed = item.status === 'error' || item.status === 'setup' || Boolean(remote.get(p.id)?.error);
        if (settings.mode === 'live') publish();
        if (failed) return { ok: false, message: item.message };
        const amount = new Intl.NumberFormat(undefined, { style: 'currency', currency: money.currency }).format(item.spent);
        const span = { today: 'today', '7d': 'in the last 7 days', '30d': 'in the last 30 days', month: 'this month' }[settings.period];
        return { ok: true, message: `Works: ${amount} ${span}.` };
      } catch (err) {
        log(`test ${p.kind}: ${err.message}`);
        return { ok: false, message: 'The test failed.' };
      }
    },
  };
}
