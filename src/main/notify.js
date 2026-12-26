// Which notifications about budgets and plan limits are due. Pure: (snapshot, settings, remembered state) -> messages + new state.

import { MONEYLESS_KINDS } from '../shared/defaults.js';

const dayKey = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const SOON = 60 * 60_000; // a limit that will be used up within this time is announced
const SAME_RESET = 10 * 60_000; // resets given as "in n seconds" waver
const REARM_DROP = 5; // percentage points below a threshold before it can notify again in a rolling window
const PERIOD_WORDS = { today: 'today', '7d': 'in the last 7 days', '30d': 'in the last 30 days', month: 'this month' };

/** Start of a calendar period, or null for a window that rolls and so never starts afresh. */
export function periodStart(period, at) {
  const d = new Date(at);
  if (period === 'today') return dayKey(d);
  if (period === 'month') return dayKey(d).slice(0, 7);
  return null;
}

function money(value, currency) {
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function describe(item, level, plan, snapshot) {
  const title = level === 'over'
    ? `${item.name}: ${plan ? 'plan limit' : 'budget'} reached`
    : `${item.name}: ${Math.floor(item.pct)}% of your ${plan ? 'plan limit' : 'budget'} used`;
  if (plan) {
    const window = (item.windows ?? []).reduce((a, b) => (a && a.pct >= b.pct ? a : b), null);
    const resets = window?.resetsAt ? ` It resets ${new Date(window.resetsAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}.` : '';
    return { title, body: `${Math.floor(item.pct)}% of the ${window ? `${window.label} ` : ''}limit is used.${resets}` };
  }
  const when = PERIOD_WORDS[snapshot.period] ?? '';
  const about = item.estimated ? 'About ' : '';
  const of = Number.isFinite(item.budget) ? ` of ${money(item.budget, snapshot.currency)}` : '';
  return { title, body: `${about}${money(item.spent ?? 0, snapshot.currency)}${of} spent ${when}.`.replace(/\s+\./, '.') };
}

const clock = (at) => new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** Once per window of a plan: it will be used up within the hour, before it resets. */
function dueForecasts(snapshot, settings, state) {
  const said = Object.fromEntries(Object.entries(state ?? {}).filter(([, reset]) => reset > snapshot.generatedAt));
  const messages = [];
  if (!settings.notifications || !settings.welcomed) return { said, messages };
  for (const item of snapshot.items ?? []) {
    for (const w of item.windows ?? []) {
      const key = `${item.kind}|${w.label}`;
      if (!w.runsOutAt || !w.resetsAt || w.pct >= 100 || w.runsOutAt - snapshot.generatedAt >= SOON) continue;
      if (Math.abs((said[key] ?? 0) - w.resetsAt) < SAME_RESET) continue;
      said[key] = w.resetsAt;
      messages.push({
        id: item.id, level: 'forecast', title: `${item.name}: ${w.label} limit used up at about ${clock(w.runsOutAt)}`,
        body: `At this pace. ${Math.floor(w.pct)}% is used, it resets at ${clock(w.resetsAt)}.`,
      });
    }
  }
  return { said, messages };
}

/**
 * state: { items: { [id]: { key, warn, over } }, forecasts: { [tool and window]: its reset } } as returned last time (or
 * null on the first ever start).
 * An item seen for the first time, or under a new meaning (other period, mode, budget, threshold), is only remembered:
 * whatever it has already passed is old news.
 */
export function dueNotifications({ snapshot, settings, state }) {
  const items = { ...(state?.items ?? {}) };
  const messages = [];
  if (!snapshot || snapshot.mode === 'demo' || settings.mode === 'demo') return { messages, state: { items, ...(state?.forecasts ? { forecasts: state.forecasts } : {}) } };

  for (const item of snapshot.items ?? []) {
    if (typeof item.pct !== 'number' || !Number.isFinite(item.pct) || MONEYLESS_KINDS.includes(item.kind)) continue;
    const config = settings.providers.find((p) => p.id === item.id);
    const plan = (config?.ringSource === 'plan' || Boolean(item.plan)) && item.windows?.length > 0;
    const key = [snapshot.mode, plan ? 'plan' : snapshot.period, settings.warnAt, config?.budget ?? '', snapshot.currency].join('|');
    const start = plan ? null : periodStart(snapshot.period, snapshot.generatedAt);
    const before = items[item.id];
    const known = before?.key === key;
    const same = known && before.start === start;
    const past = { warn: item.pct >= settings.warnAt, over: item.pct >= 100 };
    const still = (fired, threshold) => Boolean(same && fired && (start !== null || item.pct > threshold - REARM_DROP));
    const next = {
      key, start,
      warn: past.warn || still(before?.warn, settings.warnAt),
      over: past.over || still(before?.over, 100),
    };
    items[item.id] = next;
    if (!known || !settings.notifications || !settings.welcomed) continue; // before the welcome panel nobody has set a budget
    if (next.over && !(same && before.over)) messages.push({ id: item.id, level: 'over', ...describe(item, 'over', plan, snapshot) });
    else if (next.warn && !(same && before.warn)) messages.push({ id: item.id, level: 'warn', ...describe(item, 'warn', plan, snapshot) });
  }
  const { said, messages: soon } = dueForecasts(snapshot, settings, state?.forecasts);
  // "Limit reached" and "will soon be reached" in one breath would be one too many.
  messages.push(...soon.filter((m) => !messages.some((x) => x.id === m.id && x.level === 'over')));
  return { messages, state: { items, ...(Object.keys(said).length ? { forecasts: said } : {}) } };
}
