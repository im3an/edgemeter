// When a recap is due. Pure: (setting, time, remembered state) -> what to send and the new state.

const HOUR = 8; // not in the middle of the night, and before most people start

const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * daily: once a day from 8 in the morning, about the day before. weekly: once a week from Monday 8 o'clock, about the
 * week before; a Mac that was off on Monday gets it on the next day it is on. Switching a recap on does not send one
 * for the time before.
 * state: { kind, sent } as returned last time, or null. at: a moment inside the time the recap is about.
 * @returns {{ due: { kind: 'day'|'week', at: number } | null, state: object | null }}
 */
export function dueRecap({ recap, now, state }) {
  if (recap !== 'daily' && recap !== 'weekly') return { due: null, state: null };
  const t = new Date(now - HOUR * 3600000);
  const weekday = recap === 'weekly' ? (t.getDay() + 6) % 7 : 0;
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate() - weekday, 12); // noon: safe from clock changes
  const sent = key(start);
  const next = { kind: recap, sent };
  if (state?.kind !== recap) return { due: null, state: next };
  if (state.sent >= sent) return { due: null, state }; // also after the clock was set back
  return { due: { kind: recap === 'daily' ? 'day' : 'week', at: start.getTime() - 24 * 3600000 }, state: next };
}
