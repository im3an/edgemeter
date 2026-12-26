// Periods are whole days in the computer's local time zone. All steps go through the Date
// constructor, so days with 23 or 25 hours come out right.

const HOUR = 3600000;

export function dayStart(ms, offset = 0) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset).getTime();
}

/** Local midnight of a 'YYYY-MM-DD' label. */
export function labelToMs(label) {
  const [y, m, d] = label.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

const pad = (n) => String(n).padStart(2, '0');
export function localLabel(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export const utcLabel = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * @returns {{start:number, end:number, bounds:number[], hourly:boolean, share:number}}
 * bounds: start of each history bucket plus the final end. share: part of the 30-day budget.
 * today has one bucket per real hour (23 or 25 when the clocks change); the others one per day up to today.
 */
export function periodRange(period, now) {
  const tomorrow = dayStart(now, 1);
  const bounds = [];
  if (period === 'today') {
    const start = dayStart(now);
    for (let t = start; t < tomorrow; t += HOUR) bounds.push(t);
    bounds.push(tomorrow);
    return { start, end: tomorrow, bounds, hourly: true, share: 1 / 30 };
  }
  let start;
  let end = tomorrow;
  let share = 1;
  if (period === 'month') {
    const d = new Date(now);
    start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    end = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  } else {
    const days = period === '7d' ? 7 : 30;
    start = dayStart(now, 1 - days);
    share = days / 30;
  }
  for (let i = 0; ; i += 1) {
    const t = dayStart(start, i);
    if (t >= tomorrow) break;
    bounds.push(t);
  }
  bounds.push(tomorrow);
  return { start, end, bounds, hourly: false, share };
}

/** Start of the oldest day any period can ask for. */
export function longestStart(now) {
  return Math.min(periodRange('30d', now).start, periodRange('month', now).start);
}

/** Index of the bucket holding t, or -1. */
export function bucketIndex(bounds, t) {
  if (t < bounds[0] || t >= bounds[bounds.length - 1]) return -1;
  let lo = 0;
  let hi = bounds.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bounds[mid] <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Spend at the end of the period if it goes on at the average pace so far.
 * null until a sixth of today (4 h) or two days of a month have passed: before that one session decides everything.
 */
export function forecast(period, range, now, spent) {
  if (!(spent > 0)) return null;
  const elapsed = now - range.start;
  const total = range.end - range.start;
  if (elapsed <= 0) return null;
  if (period === 'today' && elapsed < total / 6) return null;
  if (period === 'month' && elapsed < 48 * HOUR) return null;
  return Math.max(spent, (spent * total) / elapsed);
}
