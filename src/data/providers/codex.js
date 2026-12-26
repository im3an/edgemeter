// Codex rollouts. Two sources of usage, both checked against openai/codex (Dec 2026):
//  - token_usage_record lines: one per API response with response_id, thread_id, model and exact usage. Preferred.
//  - event_msg/token_count: running totals of the session; may repeat unchanged. Older versions have only these.
// cached_input_tokens and cache_write_input_tokens are part of input_tokens, reasoning is part of output_tokens.
import path from 'node:path';
import { count, hash53, isObj, toMs, toNum } from '../util.js';

export function codexRoots({ home, env }) {
  const base = path.isAbsolute(env.CODEX_HOME || '') ? env.CODEX_HOME : path.join(home, '.codex');
  return [path.join(base, 'sessions'), path.join(base, 'archived_sessions')];
}

const FIELDS = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens'];
const pick = (u) => FIELDS.map((f) => count(u[f]));

function usageTokens([input, cached, write, output]) {
  const cacheRead = Math.min(cached, input);
  const write5m = Math.min(write, input - cacheRead);
  return { input: input - cacheRead - write5m, output, cacheRead, write5m, write1h: 0, prompt: input };
}

/** Copied history is written in one go; the first answer of a new turn takes far longer than this to arrive. */
const BURST_GAP = 400;

function windowLabel(minutes, fallback) {
  if (!minutes) return fallback;
  if (minutes === 10080) return 'Week';
  if (minutes >= 40000 && minutes <= 45000) return 'Month';
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  return minutes >= 60 ? `${Math.round(minutes / 60)}h` : `${minutes}m`;
}

function readLimits(raw, ts, st) {
  const windows = [];
  for (const [key, fallback] of [['primary', 'Limit'], ['secondary', 'Limit 2']]) {
    const w = raw[key];
    const pct = toNum(w?.used_percent);
    if (pct === null || pct < 0) continue;
    const minutes = toNum(w.window_minutes);
    const inSec = toNum(w.resets_in_seconds);
    const resetsAt = toMs(w.resets_at) ?? (inSec !== null ? ts + inSec * 1000 : null);
    windows.push({ label: windowLabel(minutes, fallback), pct, resetsAt, until: resetsAt ?? ts + (minutes || 60) * 60000 });
  }
  const id = typeof raw.limit_id === 'string' ? raw.limit_id : 'codex';
  if (windows.length) st.limits[id] = { ts, name: typeof raw.limit_name === 'string' ? raw.limit_name : null, windows };
}

export const codexParser = {
  kind: 'codex',
  exts: ['.jsonl', '.jsonl.zst'],
  /** A rollout keeps its name when it is archived or compressed. */
  fileKey: (file) => path.basename(file).replace(/\.zst$/, ''),
  want: (buf, st) => st.burst || !st.thread || ['"token_count"', '"token_usage_record"', '"turn_context"', '"raw_response_completed"',
    '"session_meta"']
    .some((m) => buf.includes(m)),
  init: () => ({ n: 0, thread: '', model: '', total: null, records: false, burst: false, last: 0, limits: {} }),
  line(rec, st, emit, file) {
    if (!isObj(rec) || !isObj(rec.payload)) return;
    const p = rec.payload;
    const ts = toMs(rec.timestamp);
    if (ts === null) return;
    if (st.burst && ts - st.last > BURST_GAP) st.burst = false;
    st.last = ts;

    if (rec.type === 'session_meta') {
      // The first one describes this file; further ones come with copied history.
      const id = String(p.id || p.session_id || '-');
      if (!st.thread) {
        st.thread = id;
        st.burst = Boolean(p.forked_from_id);
      } else if (id !== st.thread) {
        st.burst = true;
      }
      return;
    }
    if (rec.type === 'turn_context') {
      if (typeof p.model === 'string' && p.model) st.model = p.model;
      return;
    }
    const add = (key, usage, model) => {
      const t = usageTokens(usage);
      if (t.prompt + t.output > 0) emit({ key: hash53(key), ts, model: model || st.model || 'unknown', ...t, fast: false, us: false, searches: 0 });
    };
    if (rec.type === 'token_usage_record') {
      if (p.thread_id && st.thread !== '-' && p.thread_id !== st.thread) return; // copied from the parent thread
      if (st.burst || !isObj(p.usage)) return;
      st.records = true;
      add(p.response_id ? `response|${p.response_id}` : `${file}|${st.n++}`, pick(p.usage), p.model);
      return;
    }
    if (rec.type !== 'event_msg') return;
    if (p.type === 'raw_response_completed') {
      // Automatic approval reviews run in a thread without a file of its own.
      if (isObj(p.guardian) && isObj(p.token_usage) && p.response_id && !st.burst) {
        add(`response|${p.response_id}`, pick(p.token_usage), p.guardian.model);
      }
      return;
    }
    if (p.type !== 'token_count') return;
    if (isObj(p.rate_limits) && !st.burst) readLimits(p.rate_limits, ts, st);
    if (!isObj(p.info) || !isObj(p.info.total_token_usage)) return;
    const total = pick(p.info.total_token_usage);
    const last = isObj(p.info.last_token_usage) ? pick(p.info.last_token_usage) : null;
    const prev = st.total;
    st.total = total;
    if (st.burst || st.records) return;
    let delta;
    if (!prev || total.some((v, i) => v < prev[i])) {
      // Start of the file or a counter reset. A total above the last answer includes turns of an earlier file.
      delta = last && last.every((v, i) => v <= total[i]) ? last : total;
    } else {
      delta = total.map((v, i) => v - prev[i]);
    }
    if (delta.some((v) => v > 0)) add(`${file}|${st.n++}`, delta);
  },
  /** Newest report per limit over all files. */
  windows(states, now) {
    const newest = {};
    for (const st of states) {
      for (const [id, l] of Object.entries(st.limits || {})) if (!newest[id] || l.ts > newest[id].ts) newest[id] = l;
    }
    const ids = Object.keys(newest).sort((a, b) => (b === 'codex') - (a === 'codex') || a.localeCompare(b));
    return ids.flatMap((id) => newest[id].windows.filter((w) => w.until > now).map((w) => ({
      label: id === 'codex' ? w.label : `${newest[id].name || id} ${w.label}`, pct: w.pct, resetsAt: w.resetsAt, at: newest[id].ts,
    })));
  },
};
