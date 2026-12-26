// When will a plan limit be used up at the present pace? Pure: readings of a percentage in, a time or nothing out.
//
// Percentages come only while a tool is in use, in steps, late, and sometimes from a session that shows an old value.
// So a forecast needs enough to go on, and it is only given when the limit would run out before the reset even at a
// slower pace. No forecast is better than a wrong one.
//
// A series is { r, s, d? }: r the time of the reset, s the readings [time, percent] with unchanged ones merged,
// d the first reading of a value that is lower than before although nothing was reset.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const WORKDAY = 10 * HOUR; // nobody keeps up the pace of an hour for longer
const LEAST_TIME = 20 * MIN;
const LEAST_POINTS = 3;
const LEAST_STEPS = 2; // a single jump says nothing about a pace
const QUIET = 30 * MIN;
const MARGIN = 0.8; // must also run out at this share of the pace
const MARGIN_ON = 0.95; // … as long as it is already being said, so that it does not come and go
const REST = 0.25; // share of what was used that must be there without the largest step
const JUMP = 8; // points at once, and several times the next largest step: used elsewhere, or an old value put right
const JUMP_TIMES = 4;
const FAST = 1.5; // the last 20 minutes against everything before
const SAME_RESET = 5 * MIN; // resets given as "in n seconds" waver
const LOWER = 1; // points a value may drop by rounding
const DOUBT = 10 * MIN; // a lower value that stays this long is the truth
const KEEP = 4 * DAY;
const MOST = 400;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** The series with one more reading. Never changes the one it got. */
export function addReading(series, { t, pct, resetsAt }) {
  if (!finite(t) || !finite(pct) || pct < 0 || !finite(resetsAt)) return series ?? null;
  const fresh = { r: resetsAt, s: [[t, pct]] };
  if (!series?.s?.length || Math.abs(series.r - resetsAt) > SAME_RESET) return fresh;
  const [lastT, last] = series.s.at(-1);
  if (t < lastT - MIN) return fresh; // the clock was set back
  const time = Math.max(t, lastT);
  if (pct < last - LOWER) {
    // Another session may show what it knew an hour ago. Until that is settled there is no forecast.
    if (!series.d) return { ...series, d: [time, pct] };
    if (pct < series.d[1] - LOWER) return { ...series, d: [time, pct] };
    return time - series.d[0] > DOUBT ? { r: resetsAt, s: [[series.d[0], series.d[1]], [time, Math.max(pct, series.d[1])]] } : series;
  }
  const value = Math.max(pct, last);
  let s = series.s;
  const flat = s.length > 1 && value === last && s.at(-2)[1] === last;
  const soon = s.length > 1 && time - s.at(-2)[0] < MIN;
  if (time === lastT && value === last) return series.d ? { r: resetsAt, s } : series;
  s = [...(flat || soon ? s.slice(0, -1) : s), [time, value]].filter(([at], i, all) => i === all.length - 1 || time - at <= KEEP);
  if (s.length > MOST) s = s.filter((_, i) => i % 2 === 0 || i > s.length / 2);
  return { r: resetsAt, s };
}

/** Points used between `from` and `to`, straight lines between the readings. */
function usedBetween(points, from, to) {
  let sum = 0;
  for (let i = 1; i < points.length; i += 1) {
    const [t0, p0] = points[i - 1];
    const [t1, p1] = points[i];
    const a = Math.max(t0, from);
    const b = Math.min(t1, to);
    if (b > a) sum += ((p1 - p0) * (b - a)) / (t1 - t0);
    else if (t1 === t0 && t0 >= from && t0 <= to) sum += p1 - p0;
  }
  return sum;
}

/** Points per ms, where a stretch counts half for every `half` it lies back. */
function weighted(points, half) {
  const end = points.at(-1)[0];
  const lambda = Math.LN2 / half;
  let sum = 0;
  let weight = 0;
  for (let i = 1; i < points.length; i += 1) {
    const [t0, p0] = points[i - 1];
    const [t1, p1] = points[i];
    if (t1 <= t0) continue;
    const w = (Math.exp(-lambda * (end - t1)) - Math.exp(-lambda * (end - t0))) / lambda;
    sum += ((p1 - p0) / (t1 - t0)) * w;
    weight += w;
  }
  return weight > 0 ? sum / weight : 0;
}

const NONE = { runsOutAt: null, pace: null };

/** Points per ms over whole days, each day counting half as much as the one after it. */
function daily(points, now, days) {
  let sum = 0;
  let weight = 0;
  for (let i = 0; i < days; i += 1) {
    sum += (usedBetween(points, now - (i + 1) * DAY, now - i * DAY) / DAY) * 0.5 ** i;
    weight += 0.5 ** i;
  }
  return sum / weight;
}

/**
 * { runsOutAt: ms | null, pace: 'steady' | 'fast' | null } of a series at the time `now`. on: whether the forecast
 * before this one named a time.
 */
export function forecastOf(series, now, { on = false } = {}) {
  if (!series?.s?.length || series.d || !finite(now)) return NONE;
  const left = series.r - now;
  let points = series.s;
  const [lastT, pct] = points.at(-1);
  if (left <= 0 || pct >= 100 || lastT > now + MIN || now - lastT > QUIET) return NONE;
  const long = left > WORKDAY;
  // What came in one jump did not come at this pace: only what was read since then counts.
  const steps = points.map(([, p], i) => (i ? p - points[i - 1][1] : 0));
  const largest = Math.max(...steps);
  const next = Math.max(0, ...steps.toSpliced(steps.indexOf(largest), 1));
  if (largest >= JUMP && largest > next * JUMP_TIMES) points = points.slice(steps.indexOf(largest));
  // Percent often comes in whole numbers: a week moves too slowly for them to change every half hour.
  const lastRise = points.findLastIndex(([, p], i) => i > 0 && p > points[i - 1][1]);
  if (lastRise < 0 || (!long && now - points[lastRise][0] > QUIET)) return NONE;
  // Nothing was heard since the last reading, so nothing was used.
  if (now > lastT) points = [...points, [now, pct]];

  // Days have nights: a limit with that much time ahead is measured over whole ones.
  let span = now - points[0][0];
  const least = long ? DAY : Math.max(LEAST_TIME, left / 15);
  if (span < least) return NONE;
  if (long) span = Math.floor(span / DAY) * DAY;
  const from = now - span;
  const rises = points.slice(1).map(([t, p], i) => (t > from ? p - points[i][1] : 0)).filter((step) => step > 0);
  const used = usedBetween(points, from, now);
  if (used < LEAST_POINTS - 1e-9 || rises.length < LEAST_STEPS || used - Math.max(...rises) < used * REST) return NONE;

  const start = points.findIndex(([t]) => t > from);
  const first = start > 0 ? [[from, points[start][1] - usedBetween(points, from, points[start][0])]] : [];
  const part = [...first, ...points.slice(Math.max(start, 0))];
  const rate = long ? daily(points, now, span / DAY) : weighted(part, Math.min(HOUR, Math.max(LEAST_TIME, left / 6)));
  if (!(rate > 0) || (100 - pct) / (rate * (on ? MARGIN_ON : MARGIN)) >= left) return NONE;

  const away = (100 - pct) / rate;
  const step = away > HOUR ? 5 * MIN : MIN; // no more exact than it can be known
  const recent = usedBetween(points, now - LEAST_TIME, now) / LEAST_TIME;
  return {
    runsOutAt: Math.min(series.r, Math.max(now + MIN, Math.round((now + away) / step) * step)),
    pace: recent > (used / span) * FAST ? 'fast' : 'steady',
  };
}

/** What a file says, as series; anything else is dropped. */
export function cleanSeries(raw, now) {
  if (!raw || !finite(raw.r) || raw.r <= now || !Array.isArray(raw.s)) return null;
  const s = raw.s.filter((x) => Array.isArray(x) && finite(x[0]) && finite(x[1]) && x[1] >= 0 && x[0] <= now + MIN).slice(-MOST).map(([t, p]) => [t, p]);
  if (!s.length || s.some(([t, p], i) => i > 0 && (t < s[i - 1][0] || p < s[i - 1][1]))) return null;
  return { r: raw.r, s };
}
