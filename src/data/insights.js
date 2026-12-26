// What the history says: heatmaps, totals, models, what a flat plan would cost at API prices, and a recap in words.
// Tokens come from archive.js; money is worked out here, each time, from the present prices and the user's own rates.
// Days and hours are those of the computer's time zone at the moment of asking.
import { MONEYLESS_KINDS } from '../shared/defaults.js';
import { SLOT, isAbove } from './archive.js';
import { demoParts } from './demo.js';
import { bucketIndex, dayStart, labelToMs, localLabel } from './periods.js';
import { costOf } from './prices.js';
import { modelTitle } from './titles.js';

const DAY = 86400000;
const SPANS = { week: 7, month: 30, year: 365 };
/** A plan is paid per month; like the budgets, that means per 30 days. */
const PLAN_DAYS = 30;
/** With less history than this, one good evening would decide what a plan is worth. */
const PLAN_MIN_DAYS = 3;
const LOCAL_TOOLS = new Set(['claude-code', 'codex', 'gemini-cli']);

const FIELDS = ['input', 'output', 'cacheRead', 'cacheWrite'];
const zero = () => ({ spent: 0, tokens: 0 });
const rowTokens = (r) => r.input + r.output + r.cacheRead + r.write5m + r.write1h;
/** A number per calendar day that goes up by one from day to day, whatever the clocks do. */
const dayNumber = (ms) => {
  const d = new Date(ms);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY);
};
/** The same time of day, `days` later. */
const shift = (ms, days) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, d.getHours(), d.getMinutes(), d.getSeconds()).getTime();
};

const KINDS_OF_COST = ['input', 'output', 'cacheRead', 'write5m', 'write1h', 'searches'];

/**
 * Money for the rows of the archive. costOf() is asked once per kind of token, model and prompt size; a year has a
 * hundred thousand rows, but only a handful of those.
 */
function createPricing(priceOf, rate) {
  const memo = new Map();
  /** { p: model and price, cost: [per input token, output, cache read, 5m write, 1h write, search] or null } */
  return function pricing(r) {
    let list = memo.get(r.model);
    if (!list) memo.set(r.model, list = []);
    const k = r.size * 4 + (r.fast ? 1 : 0) + (r.us ? 2 : 0);
    if (!list[k]) {
      const p = priceOf(r.model);
      const none = { input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0, fast: r.fast, us: r.us, above: isAbove(r.size, p.threshold) };
      list[k] = { p, cost: p.rate ? KINDS_OF_COST.map((f) => costOf({ ...none, [f]: 1 }, p.rate) * rate) : null };
    }
    return list[k];
  };
}
const priceRow = (r, c) => r.input * c[0] + r.output * c[1] + r.cacheRead * c[2] + r.write5m * c[3] + r.write1h * c[4] + r.searches * c[5];
/**
 * What caching saved on a row: its cached tokens at the normal input price, less what they cost as cache reads and
 * cache writes. Writing costs more than normal input, so this is negative where a cache was written and hardly used.
 */
const savedOn = (r, c) => r.cacheRead * (c[0] - c[2]) + r.write5m * (c[0] - c[3]) + r.write1h * (c[0] - c[4]);

/** Sums the rows of one slot into `sum`, and per model and price into `parts` if given. The one loop that runs often. */
function addRows(rows, pricing, parts, sum) {
  let spent = 0;
  let tokens = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    const x = pricing(r);
    tokens += rowTokens(r);
    if (x.cost) spent += priceRow(r, x.cost);
    if (!parts) continue;
    let o = parts.get(x);
    if (!o) parts.set(x, o = { input: 0, output: 0, cacheRead: 0, write5m: 0, write1h: 0, searches: 0 });
    o.input += r.input;
    o.output += r.output;
    o.cacheRead += r.cacheRead;
    o.write5m += r.write5m;
    o.write1h += r.write1h;
    o.searches += r.searches;
  }
  sum.spent = spent;
  sum.tokens = tokens;
}

/**
 * Reads the history once and adds up a span of whole days.
 * span: { start, end, prevStart, prevEnd, now }: [start, end) are local midnights; prevEnd may lie within a day.
 */
function survey(sources, span, { priceOf, rate, amountIn }) {
  const pricing = createPricing(priceOf, rate);
  const { start, end, prevStart, prevEnd, now } = span;
  const bounds = [];
  for (let i = 0, t = start; t < end; i += 1, t = dayStart(start, i)) bounds.push(t);
  const count = bounds.length;
  bounds.push(end);
  const horizon = dayStart(now, 1);
  const today = localLabel(now);
  const oneDay = count === 1;

  const days = bounds.slice(0, -1).map((t) => ({ date: localLabel(t), known: false, spent: 0, tokens: 0, by: {} }));
  const hours = Array.from({ length: 7 }, () => Array.from({ length: 24 }, zero));
  const totals = { spent: 0, tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const before = zero();
  const sum = zero();
  const models = new Map();
  const active = new Set(); // every day of the whole history with any use
  let since = null;
  let saved = 0;
  let cached = false;
  let torn = false; // the span before ends within a day of which only the whole amount is known

  const byDay = (i, id) => (days[i].by[id] ||= zero());
  const modelOf = (e, id, title, priced) => {
    const key = `${e.id}|${id}`;
    if (!models.has(key)) models.set(key, { model: id, title, providerId: e.id, spent: priced ? 0 : null, tokens: 0, share: 0, priced });
    return models.get(key);
  };
  const add = (e, i, spent, tokens) => {
    const day = days[i];
    const mine = byDay(i, e.id);
    day.spent += spent;
    day.tokens += tokens;
    mine.spent += spent;
    mine.tokens += tokens;
    totals.spent += spent;
    totals.tokens += tokens;
    e.spent += spent;
    e.tokens += tokens;
  };

  for (const e of sources) {
    e.spent = 0;
    e.tokens = 0;
    e.first = null;
    e.used = new Set(); // days of the two spans on which something was used
    const mine = new Map(); // model and price as kept -> sums
    let lo = 0;
    let hi = 0;
    let number = 0;
    let i = 0;
    let weekday = 0;
    for (const [slot, rows] of e.slots) {
      if (slot >= horizon || !rows.length) continue;
      if (slot < lo || slot >= hi) { // the slots mostly come in order: a new day is rare
        lo = dayStart(slot);
        hi = dayStart(slot, 1);
        number = dayNumber(slot);
        i = bucketIndex(bounds, slot);
        weekday = (new Date(slot).getDay() + 6) % 7;
      }
      if (e.first === null || slot < e.first) e.first = slot;
      active.add(number);
      if (i < 0) {
        if (slot < prevStart || slot >= prevEnd) continue;
        e.used.add(lo);
        addRows(rows, pricing, null, sum);
        before.spent += sum.spent;
        before.tokens += sum.tokens;
        continue;
      }
      e.used.add(lo);
      const hour = hi - lo === DAY ? Math.floor((slot - lo) / 3600000) : new Date(slot).getHours();
      const cell = hours[weekday][hour];
      addRows(rows, pricing, mine, sum);
      add(e, i, sum.spent, sum.tokens);
      cell.spent += sum.spent;
      cell.tokens += sum.tokens;
    }
    for (const [{ p, cost }, x] of mine) {
      const m = modelOf(e, p.id, p.title, Boolean(cost));
      m.tokens += x.input + x.output + x.cacheRead + x.write5m + x.write1h;
      totals.input += x.input;
      totals.output += x.output;
      totals.cacheRead += x.cacheRead;
      totals.cacheWrite += x.write5m + x.write1h;
      if (!cost) continue;
      m.spent += priceRow(x, cost);
      if (x.cacheRead + x.write5m + x.write1h > 0) {
        saved += savedOn(x, cost);
        cached = true;
      }
    }
    for (const [label, rows] of e.days) {
      // West of UTC the next day of a bill begins in the evening: it still belongs to the present one.
      const day = labelToMs(label > today ? today : label);
      if (e.first === null || day < e.first) e.first = day;
      active.add(dayNumber(day));
      const inside = day >= start && day < end;
      if (!inside && (day < prevStart || day >= prevEnd)) continue;
      e.used.add(day);
      // Of a day that is cut short only the whole amount is known; it is shared out evenly.
      const part = inside ? 1 : Math.min(1, (prevEnd - day) / (dayStart(day, 1) - day));
      if (part < 1 && oneDay) torn = true;
      for (const r of rows) {
        const spent = amountIn(r.amount, r.currency);
        if (!inside) {
          before.spent += (spent ?? 0) * part;
          before.tokens += Math.round(r.total * part);
          continue;
        }
        const m = modelOf(e, r.model, r.model ? modelTitle(r.model) : e.name, spent !== null);
        m.tokens += r.total;
        if (m.priced) m.spent += spent ?? 0;
        add(e, bucketIndex(bounds, day), spent ?? 0, r.total);
        for (const f of FIELDS) totals[f] += r[f];
      }
    }
    if (e.first !== null && (since === null || e.first < since)) since = e.first;
  }

  // Whether the history vouches for a day of one tool, used or not.
  const covers = (e, a, b) => e.used.has(a) || e.covered.some(([x, y]) => x < Math.min(b, now) && y > a);
  const knows = (e, a, b) => e.used.has(a)
    || (e.first !== null && a >= dayStart(e.first) && (covers(e, a, b) || (a <= now && now < b)));
  days.forEach((d, i) => { d.known = sources.some((e) => knows(e, bounds[i], bounds[i + 1])); });

  let previous = null;
  if (since !== null && dayStart(since) <= prevStart && !torn) {
    let covered = true;
    for (let i = 0, a = prevStart; covered && a < prevEnd; i += 1, a = dayStart(prevStart, i)) {
      covered = sources.every((e) => e.first === null || covers(e, a, dayStart(prevStart, i + 1)));
    }
    if (covered) previous = before;
  }

  const list = [...models.values()].filter((m) => m.tokens > 0 || m.spent).sort((a, b) => b.tokens - a.tokens || (b.spent ?? 0) - (a.spent ?? 0));
  for (const m of list) m.share = totals.tokens > 0 ? m.tokens / totals.tokens : totals.spent > 0 ? (m.spent ?? 0) / totals.spent : 0;

  const plans = sources.filter((e) => e.plan?.price > 0 && LOCAL_TOOLS.has(e.kind)).map((e) => {
    let covered = 0;
    for (let i = 0; i < count; i += 1) {
      const [a, b] = [bounds[i], bounds[i + 1]];
      if (knows(e, a, b)) covered += Math.max(0, (Math.min(b, now) - a) / (b - a)); // of today only what has passed
    }
    const mine = list.filter((m) => m.providerId === e.id);
    const priced = mine.some((m) => m.priced);
    const apiEquivalent = covered === 0 || (mine.length && !priced) ? null : e.spent;
    const proratedPrice = (e.plan.price * covered) / PLAN_DAYS;
    return {
      id: e.id, name: e.name, planName: e.plan.name || '', price: e.plan.price, apiEquivalent,
      factor: apiEquivalent === null || covered < PLAN_MIN_DAYS ? null : apiEquivalent / proratedPrice,
      days: covered, proratedPrice, unpriced: mine.some((m) => !m.priced), tokens: e.tokens,
    };
  });

  // Streaks look at the whole history: a week's view must not cut a streak of forty days down to seven.
  const last = dayNumber(bounds[count - 1]);
  let streak = 0;
  let n = active.has(last) || end <= now ? last : last - 1; // today is not over: it does not break a streak yet
  while (active.has(n)) {
    streak += 1;
    n -= 1;
  }
  let longestStreak = 0;
  for (const d of active) {
    if (active.has(d - 1)) continue;
    let length = 1;
    while (active.has(d + length)) length += 1;
    longestStreak = Math.max(longestStreak, length);
  }
  const busiest = days.reduce((a, d) => (d.tokens > (a?.tokens ?? 0) ? d : a), null);
  const perHour = Array.from({ length: 24 }, (_, h) => hours.reduce((a, row) => a + row[h].tokens, 0));
  const most = Math.max(...perHour);
  return {
    since, days, hours, totals, previous, models: list, plans,
    unpriced: { models: [...new Set(list.filter((m) => !m.priced).map((m) => m.title))], tokens: list.reduce((a, m) => a + (m.priced ? 0 : m.tokens), 0) },
    facts: {
      activeDays: days.filter((d) => d.tokens > 0 || d.spent > 0).length, streak, longestStreak,
      busiestDay: busiest && { date: busiest.date, tokens: busiest.tokens },
      busiestHour: most > 0 ? perHour.indexOf(most) : null,
      cacheSaved: cached ? saved : null,
    },
  };
}

// --- demo mode -------------------------------------------------------------------------------------------------------

const noise = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** One of the tools of the demo has a plan, so that its value can be seen. Name and price are as made up as the rest. */
const DEMO_PLANS = { 'claude-code': { name: 'Pro', price: 20 } };

/** A made-up year that agrees with the figures the sidebar shows in demo mode. */
function demoSources(now, rate) {
  const month = demoParts({ period: '30d', now, rate });
  const today = demoParts({ period: 'today', now, rate });
  const rates = new Map(month.rates.map((r) => [r.model, r]));
  const sources = month.items.map((item, k) => {
    const [model] = item.breakdown;
    const slots = new Map();
    const place = (t, spent) => {
      if (!(spent > 0) || t > now) return;
      const row = { model: model.model, size: 0, fast: false, us: false, n: 1, write1h: 0, searches: 0 };
      for (const f of FIELDS) row[f === 'cacheWrite' ? 'write5m' : f] = Math.round((model[f] / model.spent) * spent);
      slots.set(Math.floor(t / SLOT) * SLOT, [row]);
    };
    const count = item.history.length;
    for (let back = 400; back > 0; back -= 1) {
      const start = dayStart(now, -back);
      // Before the month the sidebar knows, the same weekdays again, and now and then a day off.
      const day = item.history[back < count ? count - 1 - back : count - 2 - ((back - 1) % 28)].spent;
      const older = back < count ? 1 : noise(back + k * 7) < 0.12 ? 0 : (1.15 - back / 700) * (0.7 + 0.6 * noise(back * 3 + k));
      const weights = Array.from({ length: 24 }, (_, h) => (h >= 8 && h <= 23 ? 0.15 + noise(back * 31 + h + k * 1000) * (h === 13 || h > 20 ? 0.4 : 1) : 0));
      const sum = weights.reduce((a, b) => a + b, 0);
      const d = new Date(start);
      weights.forEach((w, h) => place(new Date(d.getFullYear(), d.getMonth(), d.getDate(), h).getTime(), (day * older * w) / sum));
    }
    for (const h of today.items[k].history) place(h.t, h.spent);
    const { id, name, kind } = item.provider;
    return { id, name, kind, plan: DEMO_PLANS[kind] ?? null, slots, days: new Map(), covered: [[dayStart(now, -400), now]] };
  });
  const priceOf = (id) => {
    const r = rates.get(id);
    return { id, title: r.title, threshold: Infinity, rate: { ...r, cacheWrite1h: r.cacheWrite, search: 0, us: 1, fast: 1, overridden: null } };
  };
  return { sources, priceOf };
}

// --- in words ----------------------------------------------------------------------------------------------------------

const plural = (n, one, many = `${one}s`) => (n === 1 ? one : many);

function words(locale, currency) {
  const number = (v, options) => new Intl.NumberFormat(locale, options).format(v);
  return {
    money(v) {
      const options = { style: 'currency', currency, currencyDisplay: 'narrowSymbol' };
      const format = new Intl.NumberFormat(locale, options);
      const least = 10 ** -format.resolvedOptions().maximumFractionDigits;
      return v > 0 && v < least ? `less than ${format.format(least)}` : format.format(v);
    },
    tokens(v) {
      const [from, unit] = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']].find(([div]) => v >= div * 0.9995) || [1, ''];
      const n = v / from;
      return number(n, { maximumFractionDigits: unit && n < 99.95 ? 1 : 0 }) + unit;
    },
    percent: (v) => number(v, { style: 'percent', maximumFractionDigits: 0 }),
    times: (v) => `${v > 0 && v < 0.01 ? `less than ${number(0.01)}` : number(v, { maximumFractionDigits: v >= 99.95 ? 0 : v >= 0.95 ? 1 : 2 })}×`,
    number,
    date: (ms, options = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat(locale, options).format(ms),
    range: (a, b, options = { day: 'numeric', month: 'short' }) => new Intl.DateTimeFormat(locale, options).formatRange(a, b),
  };
}

const planOf = ({ planName }) => (!planName ? 'your plan' : /\bplan$/i.test(planName) ? `your ${planName}` : `your ${planName} plan`);

/** More or less than before, in tokens. */
function compared(now, then, say) {
  if (then === 0) return 'nothing used then';
  const ratio = now / then;
  if (ratio >= 3) return `${say.times(ratio)} the tokens`;
  const by = Math.round(Math.abs(ratio - 1) * 100);
  return by < 1 ? 'about the same' : `${say.percent(by / 100)} ${ratio > 1 ? 'more' : 'fewer'} tokens`;
}

function recapLines(s, { sources, start, end, now, over, say }) {
  const lines = [];
  const line = (label, value, note = '') => lines.push({ label, value, note });
  const count = s.days.length;
  const { totals, facts } = s;
  const isPlan = (e) => e.plan?.price > 0 && LOCAL_TOOLS.has(e.kind);
  const used = sources.filter((e) => e.tokens > 0 || e.spent > 0);
  const hasPrice = (e) => s.models.some((m) => m.providerId === e.id && m.priced);

  const paid = used.filter((e) => !isPlan(e) && hasPrice(e));
  if (paid.length) {
    const guess = paid.filter((e) => LOCAL_TOOLS.has(e.kind));
    line('Spent', say.money(paid.reduce((a, e) => a + e.spent, 0)),
      !guess.length ? '' : guess.length === paid.length ? 'estimated from the tokens' : 'partly estimated from the tokens');
  }
  const flat = used.filter((e) => isPlan(e) && hasPrice(e));
  for (const e of flat) {
    const plan = s.plans.find((p) => p.id === e.id);
    line(flat.length + paid.length > 1 ? `${e.name} at API prices` : 'At API prices', say.money(e.spent),
      plan.factor === null ? `covered by ${planOf(plan)}` : `${say.times(plan.factor)} the price of ${planOf(plan)} for the same time`);
  }
  if (totals.tokens > 0) {
    const reused = totals.cacheRead / totals.tokens;
    line('Tokens', say.tokens(totals.tokens), reused >= 0.005 ? `${say.percent(Math.min(reused, 0.99))} read from the cache` : '');
    if (s.previous) {
      line(count > 1 ? `Compared with the ${say.number(count)} days before` : over ? 'Compared with the day before' : 'Compared with yesterday at this time',
        compared(totals.tokens, s.previous.tokens, say));
    }
    const [top] = s.models;
    if (top?.model && top.tokens > 0) {
      const share = top.tokens / totals.tokens;
      line('Most used model', top.title, s.models.length > 1 ? `${share < 0.01 ? `less than ${say.percent(0.01)}` : say.percent(Math.min(share, 0.99))} of the tokens` : '');
    }
  }
  if (count > 1) {
    const known = s.days.filter((d) => d.known).length;
    line(plural(facts.activeDays, 'Active day'), `${say.number(facts.activeDays)} of ${say.number(known)}`, facts.streak > 1 ? `${say.number(facts.streak)} days in a row` : '');
    if (facts.activeDays > 1 && facts.busiestDay) {
      line('Busiest day', say.date(labelToMs(facts.busiestDay.date), { weekday: 'short', day: 'numeric', month: 'short' }), `${say.tokens(facts.busiestDay.tokens)} tokens`);
    }
  }
  if (facts.cacheSaved >= 0.01) line(flat.length ? 'Saved by the cache, at API prices' : 'Saved by the cache', say.money(facts.cacheSaved), 'compared with the full input price');
  const { models, tokens } = s.unpriced;
  if (models.length) {
    line('No price known', models.length > 2 ? `${models.slice(0, 2).join(', ')} and ${say.number(models.length - 2)} more` : models.join(', '),
      tokens > 0 ? `${say.tokens(tokens)} tokens, not in the money above` : 'not in the money above');
  }
  if (count > 1 && dayStart(s.since) > start) line('History since', say.date(s.since), `not all of the ${say.number(count)} days`);
  return lines;
}

/**
 * @param {{ archive: object, prices: object, fx: object, getSettings: () => object, now?: () => number, locale?: string }} options
 * locale: for the numbers and dates of the recap; default: the system's.
 */
export function createInsights({ archive, prices, fx, getSettings, now = Date.now, locale }) {
  /** Reads the history for one moment and one choice of tools; `use` gets it with everything needed for the money. */
  async function look(providerId, spanAt) {
    const settings = getSettings();
    const t = now();
    const span = spanAt(t);
    const money = fx.display(settings, t);
    const memo = new Map();
    const about = {
      rate: money.rate,
      amountIn(amount, currency) {
        if (currency === money.currency) return amount;
        const per = fx.perUsd(currency);
        return per ? (amount * money.rate) / per : null;
      },
      priceOf(model) {
        let p = memo.get(model);
        if (!p) {
          const { id, price } = prices.resolve(model);
          p = { id, title: modelTitle(id), threshold: prices.threshold(price), rate: prices.effective(id, settings.rates) };
          memo.set(model, p);
        }
        return p;
      },
    };
    if (settings.mode === 'demo') {
      const demo = demoSources(t, money.rate);
      // The demo has tools of its own; who asks for a tool of the settings means its counterpart.
      const kind = settings.providers.find((p) => p.id === providerId)?.kind;
      const sources = demo.sources.filter((e) => providerId === null || e.id === providerId || e.kind === kind);
      return { t, span, currency: money.currency, sources, result: survey(sources, { ...span, now: t }, { ...about, priceOf: demo.priceOf }) };
    }
    return archive.read(({ logs, billed }) => {
      const taken = new Set();
      const sources = [];
      for (const p of settings.providers) {
        if (MONEYLESS_KINDS.includes(p.kind) || (providerId === null ? !p.enabled : p.id !== providerId)) continue;
        const local = LOCAL_TOOLS.has(p.kind);
        // Two entries for one tool read the same logs: they count once.
        if (local && taken.has(p.kind)) continue;
        if (local) taken.add(p.kind);
        const from = local ? logs.get(p.kind) : billed.get(p.id);
        sources.push({
          id: p.id, name: p.name, kind: p.kind, plan: p.plan ?? null,
          slots: (local && from?.slots) || new Map(), days: (!local && from?.days) || new Map(), covered: from?.covered ?? [],
        });
      }
      return { t, span, currency: money.currency, sources, result: survey(sources, { ...span, now: t }, about) };
    });
  }

  /** The last `count` days including today, and the same stretch of time before. */
  const rolling = (count) => (t) => {
    const start = dayStart(t, 1 - count);
    return { start, end: dayStart(t, 1), prevStart: dayStart(t, 1 - 2 * count), prevEnd: shift(t, -count) };
  };

  /** The calendar day, week (from Monday) or month that `at` lies in, and as many days before it. */
  const containing = (kind, at) => (t) => {
    const d = new Date(at);
    const start = kind === 'day' ? dayStart(at) : kind === 'week' ? dayStart(at, -((d.getDay() + 6) % 7)) : new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const full = kind === 'day' ? dayStart(start, 1) : kind === 'week' ? dayStart(start, 7) : new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    const end = Math.min(full, dayStart(t, 1));
    const count = dayNumber(end) - dayNumber(start);
    return { start, end, prevStart: dayStart(start, -count), prevEnd: end > t ? shift(t, -count) : start };
  };

  /**
   * range: the last 7, 30 or 365 days including today. `from` and `to` are times in ms, `to` is now. In addition:
   * models[].priced (false: `spent` is null), unpriced { models, tokens }, plans[].days / proratedPrice / unpriced.
   */
  async function getInsights({ range = 'week', providerId = null } = {}) {
    if (!Object.hasOwn(SPANS, range)) throw new Error('Unknown range.');
    const { t, span, currency, result } = await look(providerId, rolling(SPANS[range]));
    const { since, days, hours, totals, previous, models, plans, unpriced, facts } = result;
    return {
      range, from: span.start, to: t, currency, since, days, hours, totals, previous, models,
      plans: plans.map(({ tokens, ...p }) => p), unpriced, facts,
    };
  }

  /**
   * The present day, or the last 7 or 30 days. With `at` (a time) the calendar day, week or month it lies in: what a
   * notification on the next morning is about. Without any use there are no lines, and the text says so.
   */
  async function getRecap(kind = 'day', { at = null, providerId = null } = {}) {
    if (!['day', 'week', 'month'].includes(kind)) throw new Error('Unknown span.');
    const about = Number.isFinite(at) ? Math.min(at, now()) : null;
    const { t, span, currency, sources, result } = await look(providerId,
      about === null ? rolling({ day: 1, week: 7, month: 30 }[kind]) : containing(kind, about));
    const { start, end } = span;
    const say = words(locale, currency);
    const over = end <= t;
    const lastDay = dayStart(end, -1);
    let when;
    if (kind === 'day') when = !over ? 'today' : end === dayStart(t) ? 'yesterday' : `on ${say.date(start)}`;
    else if (about === null) when = `in the last ${say.number(result.days.length)} days`;
    else if (kind === 'week') when = !over ? 'this week' : dayStart(end, 7) > t ? 'last week' : `in the week from ${say.date(start)}`;
    else when = over ? `in ${say.date(start, { month: 'long', year: 'numeric' })}` : 'this month';
    const title = `AI usage ${when}`;
    const dates = start === lastDay ? say.date(start) : say.range(start, lastDay);
    const { totals } = result;
    const lines = totals.tokens > 0 || totals.spent > 0 ? recapLines(result, { sources, start, end, now: t, over, say }) : [];
    const none = result.days.some((d) => d.known) ? `Nothing used${over ? '' : ' so far'}.` : 'No history for this time.';
    const text = [`${title} (${dates})`, ...(lines.length ? lines.map((l) => `${l.label}: ${l.value}${l.note ? ` (${l.note})` : ''}`) : [none])].join('\n');
    return { title, from: start, to: Math.min(end, t), lines, text };
  }

  return { getInsights, getRecap, clearHistory: () => archive.clear() };
}
