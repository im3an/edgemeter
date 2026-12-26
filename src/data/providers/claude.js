// Claude Code writes one JSON line per content block of an answer, so the same message (message.id + requestId)
// and its usage appear several times; the last one is final. Resumed and forked sessions copy old lines into new files.
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { count, hash53, isObj, toMs, toNum } from '../util.js';

export function claudeRoots({ home, env }) {
  const list = (env.CLAUDE_CONFIG_DIR || '').split(',').map((s) => s.trim()).filter((s) => path.isAbsolute(s));
  list.push(path.join(home, '.claude'), path.join(home, '.config', 'claude'));
  return [...new Set(list)].map((d) => path.join(d, 'projects'));
}

function tokensOf(u) {
  const write = count(u.cache_creation_input_tokens);
  let write1h = 0;
  let write5m = write;
  if (isObj(u.cache_creation)) {
    const h = count(u.cache_creation.ephemeral_1h_input_tokens);
    const m = count(u.cache_creation.ephemeral_5m_input_tokens);
    if (h + m > 0) {
      write1h = h;
      // Whatever the split leaves out is a write all the same.
      write5m = Math.max(m, write - h);
    }
  }
  return { input: count(u.input_tokens), output: count(u.output_tokens), cacheRead: count(u.cache_read_input_tokens), write5m, write1h };
}
const promptOf = (t) => t.input + t.cacheRead + t.write5m + t.write1h;

export const claudeParser = {
  kind: 'claude-code',
  exts: ['.jsonl'],
  // A quoted key inside tool output is escaped (\"usage\":), so these only match real records.
  want: (buf) => buf.includes('"usage":') && buf.includes('"assistant"'),
  init: () => ({ n: 0 }),
  line(rec, st, emit) {
    const msg = rec?.type === 'assistant' ? rec.message : null;
    if (!isObj(msg) || !isObj(msg.usage) || typeof msg.model !== 'string' || msg.model === '<synthetic>') return;
    const ts = toMs(rec.timestamp);
    if (ts === null) return;
    const u = msg.usage;
    const t = tokensOf(u);
    const id = msg.id ? `${msg.id}|${rec.requestId || ''}` : `line|${rec.uuid || `${rec.sessionId}|${ts}|${st.n}`}`;
    st.n += 1;
    const fast = u.speed === 'fast';
    const us = u.inference_geo === 'us';
    const steps = Array.isArray(u.iterations) ? u.iterations.filter(isObj) : [];
    // A long-context tier depends on the size of each prompt, not on the sum of a server-side loop.
    const sizes = steps.filter((s) => s.type === 'message').map((s) => promptOf(tokensOf(s)));
    emit({
      key: hash53(id), ts, model: msg.model, ...t, fast, us,
      searches: count(u.server_tool_use?.web_search_requests), prompt: sizes.length > 1 ? Math.max(...sizes) : promptOf(t),
    });
    // Advisor and compaction passes are billed but not part of the top-level sums.
    steps.forEach((s, i) => {
      if (s.type !== 'advisor_message' && s.type !== 'compaction') return;
      const x = tokensOf(s);
      emit({
        key: hash53(`${id}|${i}`), ts, model: typeof s.model === 'string' ? s.model : msg.model, ...x, fast, us, searches: 0, prompt: promptOf(x),
      });
    });
  },
};

export const LIMITS_FILE = 'claude-limits.json';
/** Where the status line script leaves the limits (see src/main/claude-limits.js). */
export const limitsDir = (home) => path.join(home, '.edgemeter');

/**
 * Plan limits. Claude Code hands them only to its statusLine command; if that command saves its input to
 * ~/.edgemeter/claude-limits.json they are shown as windows. [] without such a file, null if it says nothing usable.
 */
export async function claudeWindows(home) {
  let data;
  let at;
  try {
    const file = path.join(limitsDir(home), LIMITS_FILE);
    at = (await stat(file)).mtimeMs;
    data = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    return err.code === 'ENOENT' || err.code === 'ENOTDIR' ? [] : null;
  }
  const limits = isObj(data) && isObj(data.rate_limits) ? data.rate_limits : null;
  if (!limits) return null;
  const out = [];
  for (const [key, label] of [['five_hour', '5h'], ['seven_day', 'Week'], ['spend_limit', 'Spend limit']]) {
    const pct = toNum(limits[key]?.used_percentage);
    const resetsAt = toMs(limits[key]?.resets_at);
    if (pct !== null && pct >= 0 && resetsAt !== null) out.push({ label, pct, resetsAt, at });
  }
  return out;
}
