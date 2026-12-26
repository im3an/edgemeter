// The words of the answers. Pure functions: data of the app in, a few short lines out.
//
// What leaves here is read by a language model of somebody else's company. So: numbers, times, names of models and of
// tools, nothing more. No text of the user or of a log goes in as it is: names of tools are our own words (a name
// typed in by the user may be that of a client), names of models and limits have to look like one.
//
// Honest: a plan limit is not a budget, "no budget set" is said, amounts at API prices are called that, unknown is
// unknown, and the age of the figures is given.
//
//   budget          { snapshot }                                              the snapshot as it is (docs/architecture.md), or null.
//                                                                             windows[].at (when measured) is used if there.
//   usage           { mode, currency, generatedAt, since: ms|null,            since: first hour the history covers
//                     tools: [{ kind, flat, estimated, models: [{ model, tokens, spent, priced }] }] }
//   cheaper_models  { asOf: 'yyyy-mm-dd', id: string|null,                    id: canonical id of the asked model, null = no price
//                     prices: [{ id, input, output, above: { k, input, output }|null, own }] }     USD per 1M tokens, whole table;
//                                                                             above: beyond k thousand prompt tokens; own: the user's rate

import { modelTitle } from '../data/titles.js';

const TOOLS = {
  'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI', 'anthropic-api': 'Anthropic API',
  'openai-api': 'OpenAI API', openrouter: 'OpenRouter', feed: 'Other costs',
};
const MIN = 60_000;
const HOUR = 60 * MIN;
const MOST_MODELS = 8;
const MOST_PRICES = 6;
const MOST_PER_MAKER = 3;       // when several makers are asked for
const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

// --- numbers and times -----------------------------------------------------------------------------------------------

export function money(amount, currency) {
  if (!isNum(amount)) return 'an unknown amount';
  const code = /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
  const format = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(n);
  return amount > 0 && amount < 0.01 ? `less than ${format(0.01)}` : format(amount);
}
const price = (n) => (n >= 1 || n === 0 ? String(Number(n.toFixed(2))) : String(Number(n.toPrecision(3))));

export function count(n) {
  if (!isNum(n)) return 'an unknown number of';
  for (const [size, unit] of [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']]) if (n >= size * 0.9995) return `${Number((n / size).toPrecision(3))}${unit}`;
  return String(Math.round(n));
}
/** Never "100%" for something that is not quite used up, nor "0%" for something that has begun. */
const percent = (n) => (n > 0 && n < 1 ? 'less than 1%' : n > 99 && n < 100 ? '99%' : `${Math.round(n)}%`);

export function span(ms) {
  const min = Math.max(1, Math.round(ms / MIN));
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
  return `${Math.round(min / 1440)} days`;
}
const two = (n) => String(n).padStart(2, '0');
/** Local time, with the day if it is another one. */
export function clock(at, now) {
  const d = new Date(at);
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.toDateString() === new Date(now).toDateString()) return time;
  const [week, month, day] = d.toDateString().split(' ');
  return `${week} ${Number(day)} ${month} ${time}`;
}
const soon = (at, now) => `in ${span(at - now)} (${clock(at, now)})`;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._:+@-]{0,59}$/;
/** An id out of a log can be anything, even the path of a file. */
export function modelName(id) {
  const last = String(id ?? '').replace(/\[[^\]]*\]$/, '').split(/[/\\]/).at(-1);
  return NAME.test(last) ? modelTitle(last) : 'another model';
}
const toolNames = (items) => {
  const seen = new Map();
  return items.map(({ kind }) => {
    const n = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, n);
    return n > 1 ? `${TOOLS[kind]} (${n})` : TOOLS[kind];
  });
};
const known = (item) => Object.hasOwn(TOOLS, item?.kind);
const list = (value) => (Array.isArray(value) ? value : []);

// --- budget ----------------------------------------------------------------------------------------------------------

const LABEL = /^(?:(\S+) )?(\d{1,4}[hdm]|Week|Month|Limit 2|Limit|Spend limit|Key limit)$/;
function windowName(label) {
  const [, whose, what] = LABEL.exec(String(label)) ?? [];
  if (!what) return 'Limit';
  const name = { Week: 'Weekly limit', Month: 'Monthly limit', Limit: 'Limit', 'Limit 2': 'Second limit', 'Spend limit': 'Spend limit', 'Key limit': 'Key limit' }[what] ?? `${what} limit`;
  return whose && NAME.test(whose) ? `${name} of ${whose}` : name;
}

function windowText(w, now) {
  if (!isNum(w?.pct)) return null;
  let text = `${windowName(w.label)}: ${w.pct >= 100 ? 'used up' : `${percent(w.pct)} used`}`;
  if (isNum(w.resetsAt) && w.resetsAt > now) text += `, resets ${soon(w.resetsAt, now)}`;
  if (w.pct < 100 && isNum(w.runsOutAt) && w.runsOutAt > now) text += `, at this pace used up ${soon(w.runsOutAt, now)}`;
  if (isNum(w.at) && now - w.at > 10 * MIN) text += `, measured ${span(now - w.at)} ago`;
  return `${text}.`;
}

const PERIOD = { today: 'today', '7d': 'the last 7 days', '30d': 'the last 30 days', month: 'this month' };

function budgetText(item, { currency, period }) {
  const when = PERIOD[period] ?? 'the period';
  const at = item.estimated ? ' at API prices' : '';
  if (item.status === 'error') return 'The figures cannot be read right now.';
  if (item.status === 'setup') return 'No figures yet.';
  if (item.flat) {
    if (list(item.windows).length) return null; // the limits say it; an amount next to them would look like a bill
    return 'Flat plan; EdgeMeter does not know its limits.';
  }
  if (isNum(item.budget)) {
    const head = `Budget for ${when} ${money(item.budget, currency)}`;
    if (!isNum(item.left)) return `${head}; what is left is not known (no price for the models used).`;
    const used = `${money(item.spent, currency)} used${at}${isNum(item.pct) && item.budget > 0 ? ` (${percent((item.spent / item.budget) * 100)})` : ''}`;
    return `${head}: ${used}, ${item.left >= 0 ? `${money(item.left, currency)} left` : `${money(-item.left, currency)} over`}.`;
  }
  const unpriced = list(item.breakdown).length > 0 && item.breakdown.every((b) => !b.priced);
  const spent = unpriced ? 'cost not known' : item.spent > 0 ? `${money(item.spent, currency)} used${at}, ${when}` : `nothing used, ${when}`;
  // Measured by its plan limit, an item keeps its budget to itself: we can not know whether there is one.
  if (list(item.windows).length && !isNum(item.left) && item.pct !== null) return null;
  return `No budget set; ${spent}.`;
}

function budget({ snapshot } = {}, now) {
  if (!snapshot) return 'EdgeMeter has just started and has no figures yet. Go on without them.';
  if (snapshot.mode === 'demo') return 'EdgeMeter shows demo data at the moment, so there are no real figures.';
  const items = list(snapshot.items).filter(known);
  if (!items.length) return 'No tool is switched on in EdgeMeter, so nothing is known about limits or budgets.';
  const names = toolNames(items);
  const lines = items.map((item, i) => {
    const parts = [...list(item.windows).map((w) => windowText(w, now)), budgetText(item, snapshot)].filter(Boolean);
    return `${names[i]}: ${parts.join(' ') || 'nothing known.'}`;
  });
  if (snapshot.mode === 'manual') lines.unshift('Typed in by the user, not measured:');
  lines.push(age(snapshot.generatedAt, now));
  return lines.join('\n');
}
const age = (at, now) => `Local time ${clock(now, now)}${isNum(at) ? `, figures ${now - at < MIN ? 'less than a minute' : span(now - at)} old` : ''}.`;

// --- usage -----------------------------------------------------------------------------------------------------------

function usage(data, now, { period = 'today' } = {}) {
  if (!data) return 'EdgeMeter has no usage figures yet.';
  if (data.mode === 'demo') return 'EdgeMeter shows demo data at the moment, so there are no real figures.';
  if (data.mode === 'manual') return 'The user types in the figures by hand at the moment, so there are none by model.';
  const { currency } = data;
  const when = PERIOD[period];
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - { today: 0, '7d': 6, '30d': 29 }[period]);
  const tools = list(data.tools).filter(known);
  const names = toolNames(tools);
  const rows = tools.flatMap((t, i) => list(t.models).filter((m) => m.tokens > 0 || m.spent > 0).map((m) => ({ ...m, tool: names[i], billed: !t.estimated })))
    .sort((a, b) => (b.spent ?? 0) - (a.spent ?? 0) || (b.tokens ?? 0) - (a.tokens ?? 0));
  const lines = [];
  if (!rows.length) lines.push(`Nothing used ${when === 'today' ? when : `in ${when}`}, as far as EdgeMeter knows.`);
  else {
    const cost = (r) => (!r.priced ? 'price not known' : `${money(r.spent, currency)}${r.billed ? ' billed' : ''}`);
    const text = (r) => `${r.tool}, ${r.tokens > 0 ? `${count(r.tokens)} tokens, ` : ''}${cost(r)}`;
    const equivalent = rows.some((r) => !r.billed);
    lines.push(`Usage ${when === 'today' ? when : `of ${when}`}, tokens with cache reads${equivalent ? ', amounts at API prices unless billed' : ''}:`);
    for (const r of rows.slice(0, MOST_MODELS)) lines.push(`${modelName(r.model)}: ${text(r)}`);
    const rest = rows.slice(MOST_MODELS);
    const sum = (of, field) => of.reduce((a, r) => a + (isNum(r[field]) ? r[field] : 0), 0);
    if (rest.length) lines.push(`${rest.length} more: ${count(sum(rest, 'tokens'))} tokens, ${money(sum(rest, 'spent'), currency)}`);
    if (rows.length > 1) lines.push(`Together: ${count(sum(rows, 'tokens'))} tokens, ${money(sum(rows, 'spent'), currency)}${rows.some((r) => !r.priced) ? ' without those of unknown price' : ''}`);
    if (tools.some((t) => t.flat && list(t.models).length)) lines.push('On a flat plan these amounts are only a comparison, nobody pays them.');
  }
  if (isNum(data.since) && data.since > start.getTime() + HOUR) lines.push(`The history begins only ${clock(data.since, now)}.`);
  lines.push(age(data.generatedAt, now));
  return lines.join('\n');
}

// --- cheaper models --------------------------------------------------------------------------------------------------

const MAKERS = [
  [/^claude-/, 'Anthropic'], [/^(gpt-|chatgpt-|codex-|o\d)/, 'OpenAI'], [/^(gemini|gemma)-/, 'Google'], [/^grok-/, 'xAI'], [/^deepseek-/, 'DeepSeek'],
  [/^(open-)?(mistral|mixtral|codestral|devstral|magistral|ministral|pixtral)-/, 'Mistral'], [/^(kimi|moonshot)-/, 'Moonshot'], [/^glm-/, 'Z.ai'],
  [/^minimax-/i, 'MiniMax'], [/^mimo-/, 'Xiaomi'], [/^(qwen|qwq)/, 'Alibaba'],
];
/** Those of the three tools. Models of all others would bury them, and none of the tools offers them by itself. */
const OWN_MAKERS = ['Anthropic', 'OpenAI', 'Google'];
export const makerOf = (id) => MAKERS.find(([is]) => is.test(id))?.[1] ?? null;

// Made for one purpose, a trial, or a name that points to another model. Not a judgement: they would only be in the way.
const SPECIAL = /-(preview|exp|latest|chat|search|cyber|law|healthcare|rosalind|discovery|research|computer|customtools|instruct|vision|omni|realtime|it)(?=-|$)|-omni-|daybreak/;
const DATED = /-(20\d{2}-?\d{2}-?\d{2}|\d{4})$/;
const versionOf = (id) => (/\d+(?:[.-]\d{1,2}(?!\d))*/.exec(id)?.[0] ?? '').split(/[.-]/).filter(Boolean).map(Number);
const lineOf = (id) => id.replace(/\d+(?:[.-]\d{1,2}(?!\d))*/, '#');
const newer = (a, b) => {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (b[i] ?? 0) - (a[i] ?? 0);
  return 0;
};

/** The newest model of each line ("claude-sonnet-#") of the current and the previous generation of every maker. */
function offered(rows) {
  const lines = new Map();
  for (const r of rows) {
    const key = `${r.maker} ${lineOf(r.id)}`;
    const old = lines.get(key);
    if (!old || newer(r.version, old.version) < 0) lines.set(key, r);
  }
  const top = {};
  for (const r of lines.values()) top[r.maker] = Math.max(top[r.maker] ?? 0, r.version[0] ?? 0);
  return [...lines.values()].filter((r) => !r.version.length || r.version[0] >= top[r.maker] - 1);
}

const rate = (r) => `$${price(r.input)} in / $${price(r.output)} out${r.above ? ` ($${price(r.above.input)} / $${price(r.above.output)} above ${r.above.k}k prompt tokens)` : ''}${r.own ? ' (rate set by the user)' : ''}`;

function cheaper(data, now, { model = '', allMakers = false } = {}) {
  if (!data) return 'EdgeMeter has no price table right now.';
  const all = list(data.prices).filter((r) => typeof r?.id === 'string' && NAME.test(r.id) && isNum(r.input) && isNum(r.output));
  const base = all.find((r) => r.id === data.id);
  // What was asked for is not repeated: it can be anything.
  if (!base) return 'EdgeMeter knows no price for this model, so it cannot compare. Use the exact id, e.g. claude-opus-5-6.';
  const maker = makerOf(base.id);
  const rows = all.filter((r) => r.id !== base.id && r.input > 0 && r.output > 0 && !SPECIAL.test(r.id) && !DATED.test(r.id))
    .map((r) => ({ ...r, maker: makerOf(r.id), version: versionOf(r.id) }))
    .filter((r) => r.maker && (r.maker === maker || (allMakers && OWN_MAKERS.includes(r.maker))));
  const found = offered(rows)
    .filter((r) => r.input <= base.input && r.output <= base.output && (r.input < base.input || r.output < base.output))
    .sort((a, b) => a.output - b.output || a.input - b.input || newer(a.version, b.version) || (a.id < b.id ? -1 : 1));
  const lines = [`API list prices in USD per 1M tokens. ${base.id}: ${rate(base)}.`];
  const whose = allMakers ? '' : ` of ${maker ?? 'the same maker'}`;
  if (!found.length) lines.push(`No current model${whose} in the price table costs less.`);
  else {
    lines.push(`Cheaper models${whose}, cheapest first:`);
    const nth = {};
    const few = allMakers ? found.filter((r) => { nth[r.maker] = (nth[r.maker] ?? 0) + 1; return nth[r.maker] <= MOST_PER_MAKER; }) : found.slice(0, MOST_PRICES);
    for (const r of few) lines.push(`${r.id}: ${rate(r)}`);
    if (found.length > few.length) lines.push(`${found.length - few.length} more cost less than ${base.id}.`);
  }
  lines.push(`Prices${/^\d{4}-\d{2}-\d{2}$/.test(data.asOf) ? ` of ${data.asOf}` : ''} only: this says nothing about quality, or whether your tool offers the model.`);
  return lines.join('\n');
}

const ANSWERS = { budget, usage, cheaper_models: cheaper };
/** The answer to one question. `data` is what getAnswer() has given for it. */
export const answerText = (tool, args, data, now) => ANSWERS[tool](data ?? undefined, now, args);
