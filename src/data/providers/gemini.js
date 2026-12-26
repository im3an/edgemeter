// Gemini CLI chat recordings (packages/core/src/services/chatRecordingService.ts, Dec 2026):
// tmp/<project>/chats/session-*.jsonl, subagents in chats/<parent>/<id>.jsonl, older versions one session-*.json.
// A message is appended again, with the same id, whenever it changes. A rewind does not undo what was billed.
import path from 'node:path';
import { count, hash53, isObj, toMs } from '../util.js';

export function geminiRoots({ home, env }) {
  const base = path.isAbsolute(env.GEMINI_CLI_HOME || '') ? env.GEMINI_CLI_HOME : home;
  return [path.join(base, '.gemini', 'tmp')];
}

function message(m, emit) {
  if (!isObj(m) || m.type !== 'gemini' || !isObj(m.tokens)) return;
  const ts = toMs(m.timestamp);
  if (ts === null || !m.id) return;
  const t = m.tokens;
  const prompt = count(t.input);
  const cacheRead = Math.min(count(t.cached), prompt); // cached is part of input
  const tool = count(t.tool); // tool results are input on top of the prompt
  emit({
    key: hash53(`gemini|${m.id}`), ts, model: typeof m.model === 'string' && m.model ? m.model : 'unknown',
    input: prompt - cacheRead + tool, output: count(t.output) + count(t.thoughts), cacheRead, write5m: 0, write1h: 0,
    searches: 0, fast: false, us: false, prompt: prompt + tool,
  });
}

export const geminiParser = {
  kind: 'gemini-cli',
  exts: ['.jsonl', '.json'],
  accept: (file) => file.split(path.sep).includes('chats'),
  whole: (file) => file.endsWith('.json'),
  want: (buf) => buf.includes('"tokens":'),
  init: () => ({}),
  line(rec, st, emit) {
    if (!isObj(rec)) return;
    if (rec.type === 'gemini') message(rec, emit);
    const list = Array.isArray(rec.messages) ? rec.messages : Array.isArray(rec.$set?.messages) ? rec.$set.messages : [];
    for (const m of list) message(m, emit);
  },
};
