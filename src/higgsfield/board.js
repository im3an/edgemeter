// What is being made and what is finished, worked out from one list after the other. No network, no files.
// All times in here are times of the server; the caller converts them for this Mac.

const MAX_RESULTS = 12;
const DONE = new Set(['completed', 'complete', 'succeeded', 'success', 'done', 'finished', 'ready']);
const FAILED = new Set(['failed', 'failure', 'error', 'errored', 'cancelled', 'canceled', 'aborted', 'expired', 'rejected', 'timeout', 'timed_out', 'refunded', 'deleted']);
const BLOCKED = new Set(['nsfw', 'ip_detected', 'blocked', 'moderated', 'content_moderated']);
const QUEUED = new Set(['queued', 'pending', 'waiting', 'scheduled', 'created', 'submitted', 'in_queue']);
const MAKING = new Set(['in_progress', 'processing', 'running', 'started', 'generating', 'making', 'rendering']);
const HOUR = 3_600_000;
/** After this long a job is not being made any more, whatever the list says. An unknown word gets less trust. */
const LONGEST = 12 * HOUR;
const LONGEST_UNKNOWN = 2 * HOUR;
/** Seen at least this often, a job was watched: its end is known to a few seconds. */
const WATCHED = 25_000;
/** Longer than this without a look, and what is finished counts as old news. */
const RECENT = 3 * 60_000;
const SAMPLES = 15;
const MAX_KINDS = 80;

const BLOCKED_TEXT = {
  nsfw: 'Blocked by Higgsfield: its filter saw adult content.',
  ip_detected: 'Blocked by Higgsfield: its filter saw something protected, such as a brand or a known character.',
};
const NO_FILE = 'Higgsfield gave no file for this one. Open it there.';

/** 'done' | 'failed' | 'blocked' | 'queued' | 'making' */
export function stateOf(status, url) {
  if (DONE.has(status) || (!status && url)) return 'done';
  if (BLOCKED.has(status)) return 'blocked';
  if (FAILED.has(status)) return 'failed';
  return QUEUED.has(status) ? 'queued' : 'making';
}

export function median(list) {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export const readable = (model) => model.replace(/[_-]+/g, ' ').trim().replace(/(^| )([a-z])/g, (m) => m.toUpperCase());

export function createBoard({ oneLine }) {
  const making = new Map(); // id -> { id, type, model, title, created, state, seen, missed }
  let results = []; // { id, type, model, title, created, at, state, message, live, url, fileName }
  let durations = new Map(); // 'type model' -> seconds of the latest ones
  let looked = null; // time of the last list
  let clearedAt = 0;

  const sort = () => {
    results.sort((a, b) => b.at - a.at || b.created - a.created);
    results = results.slice(0, MAX_RESULTS);
  };
  const kindOf = ({ type, model }) => `${type} ${model}`;

  function learn(job, t) {
    const gap = t - job.seen;
    const seconds = (t - gap / 2 - job.created) / 1000;
    if (!job.dated || !(gap >= 0 && gap <= WATCHED) || !(seconds > 0.5 && seconds < LONGEST / 1000)) return;
    const list = [...(durations.get(kindOf(job)) ?? []), Math.round(seconds * 10) / 10].slice(-SAMPLES);
    durations.delete(kindOf(job));
    durations.set(kindOf(job), list);
    if (durations.size > MAX_KINDS) durations.delete(durations.keys().next().value);
  }

  function take(item, t) {
    const job = making.get(item.id);
    const state = stateOf(item.status, item.url);
    const type = item.type ?? job?.type ?? 'image';
    const model = oneLine(item.model, 80) || job?.model || '';
    const title = oneLine(item.title, 120) || job?.title || readable(model);
    const dated = Number.isFinite(item.created);
    const created = Math.min(t, dated ? item.created : job?.created ?? t);
    const facts = { id: item.id, type, model, title, created };
    if (state === 'queued' || state === 'making') {
      if (results.some((r) => r.id === item.id)) return;
      if (t - created > (QUEUED.has(item.status) || MAKING.has(item.status) ? LONGEST : LONGEST_UNKNOWN)) making.delete(item.id);
      else making.set(item.id, { ...facts, state, seen: t, missed: 0, dated: dated || Boolean(job?.dated) });
      return;
    }
    making.delete(item.id);
    const old = results.find((r) => r.id === item.id);
    const message = state === 'done' ? (item.url || old ? '' : NO_FILE) : oneLine(item.error) || BLOCKED_TEXT[item.status]
      || (state === 'blocked' ? 'Blocked by Higgsfield.' : /^cancell?ed$/.test(item.status) ? 'Cancelled.' : 'Higgsfield could not make this one.');
    if (old) {
      Object.assign(old, { type, model: model || old.model, title: title || old.title, state, message, url: item.url || old.url, fileName: item.fileName || old.fileName });
      return;
    }
    if (created <= clearedAt && !job) return;
    const recent = looked !== null && t - looked <= RECENT && t >= looked - 5000;
    const live = Boolean(recent && (job || (dated && created >= looked - 5000)));
    if (live && job && state === 'done') learn(job, t);
    results.push({ ...facts, at: live ? t : created, state, message, live, url: item.url, fileName: item.fileName });
  }

  return {
    /**
     * A list of show_generations. Returns the ids that were being made and are not in it.
     * strange: the first list of a new sign-in, maybe of another account, so what it does not contain goes.
     */
    update(items, t, { strange = false } = {}) {
      if (strange) {
        const mine = new Set(items.map(({ id }) => id));
        results = results.filter(({ id }) => mine.has(id));
        for (const id of making.keys()) if (!mine.has(id)) making.delete(id);
      }
      for (const item of items) take(item, t);
      sort();
      looked = t;
      const listed = new Set(items.map(({ id }) => id));
      return [...making.keys()].filter((id) => !listed.has(id));
    },
    /** What jobs_wait says about ids that a list did not contain. Whatever nobody knows for a while is gone. */
    settle(asked, items, t) {
      const known = new Map(items.map((item) => [item.id, item]));
      for (const id of asked) {
        const job = making.get(id);
        const item = known.get(id);
        if (!job) continue;
        if (item?.status && !/not_found|missing|unknown|lookup/.test(item.status)) take(item, t);
        else if ((job.missed += 1) >= 3) making.delete(id);
      }
      sort();
    },
    making: () => [...making.values()].sort((a, b) => a.created - b.created)
      .map((job) => ({ ...job, expect: durations.has(kindOf(job)) ? Math.round(median(durations.get(kindOf(job))) * 1000) : null })),
    results: () => results,
    clear(t) {
      clearedAt = Math.max(t, ...results.map((r) => r.created));
      results = [];
    },
    reset() {
      making.clear();
      results = [];
      durations = new Map();
      looked = null;
      clearedAt = 0;
    },
    /** For the disk: no addresses, and no titles or messages, which can quote a prompt. */
    saved: () => ({
      results: results.map(({ id, type, model, created, at, state }) => ({ id, type, model, created, at, state })),
      durations: Object.fromEntries(durations),
      clearedAt,
    }),
    open(saved) {
      const time = (v) => Number.isFinite(v) && v > 0;
      for (const r of Array.isArray(saved?.results) ? saved.results : []) {
        if (typeof r?.id !== 'string' || !time(r.created) || !time(r.at) || !['done', 'failed', 'blocked'].includes(r.state) || !['image', 'video', 'audio', '3d'].includes(r.type)) continue;
        const model = oneLine(r.model, 80);
        results.push({ id: r.id, type: r.type, model, title: readable(model), created: r.created, at: r.at, state: r.state, message: { failed: 'Higgsfield could not make this one.', blocked: 'Blocked by Higgsfield.' }[r.state] ?? '', live: false, url: '', fileName: '' });
      }
      sort();
      for (const [kind, list] of Object.entries(saved?.durations ?? {}).slice(0, MAX_KINDS)) {
        const numbers = (Array.isArray(list) ? list : []).filter((n) => Number.isFinite(n) && n > 0).slice(-SAMPLES);
        if (numbers.length) durations.set(kind, numbers);
      }
      if (time(saved?.clearedAt)) clearedAt = saved.clearedAt;
    },
  };
}
