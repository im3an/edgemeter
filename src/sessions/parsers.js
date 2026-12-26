// What a log says about the turn of a session. One small state per file, nothing of the conversation is kept.
//   phase: null     cannot tell
//          'open'   the tool has the turn
//          'ask'    it asked the user something and got no answer yet
//          'end'    the turn finished with an answer
//          'fail'   the turn ended in an error
//          'stop'   the turn is over, but nothing says that the work is done (interrupted, taken back, no answer)
// at: time of the line that changed the phase, turn: when the turn began (both ms, as the log says).
import path from 'node:path';
import { isObj, toMs } from '../data/util.js';

class Parser {
  constructor() {
    this.phase = null;
    this.at = null;
    this.turn = null;
    this.detail = null;
    this.loose = false; // open, but this version does not say when an answer is final
    this.calls = 0; // tool calls without a result
    this.last = null; // time of the newest line
    this.cwd = '';
    this.hidden = false; // not a session of the user's own
  }

  get known() {
    return this.phase !== null;
  }

  time(rec) {
    const at = toMs(rec.timestamp);
    if (at !== null) this.last = at;
    return at;
  }

  to(phase, at, detail = null, loose = false) {
    if (phase === 'open' && this.phase !== 'open' && this.phase !== 'ask') this.turn = at;
    if (phase !== this.phase) this.at = at;
    this.phase = phase;
    this.detail = detail;
    this.loose = loose;
  }
}

const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
const starts = (text, ...heads) => heads.some((h) => text.startsWith(h));

/* ------------------------------------------------------------------ Claude Code
 * Checked against 2.1.358: finished, permission, interrupted while thinking / in a tool, declined, API error, question,
 * !shell, /compact, killed. An interruption before the first word of an answer leaves no line at all: only the session
 * register (register.js) tells. */
const CLAUDE_ASKS = { AskUserQuestion: 'question', ExitPlanMode: 'plan' };
const CLAUDE_ERRORS = { rate_limit: 'limit', billing_error: 'limit', authentication_failed: 'login', oauth_org_not_allowed: 'login' };

export class ClaudeParser extends Parser {
  /** @param {string} id of the session @param {boolean} sub a subagent's own file */
  constructor(id, sub = false) {
    super();
    this.id = id;
    this.sub = sub;
    this.open = new Set();
  }

  line(rec) {
    // Older versions copied the lines of a resumed session into the new file.
    if (typeof rec.sessionId === 'string' && rec.sessionId !== this.id) return;
    if (rec.isSidechain === true && !this.sub) return;
    if (!this.cwd && typeof rec.cwd === 'string') this.cwd = rec.cwd;
    const at = this.time(rec);
    if (rec.type === 'assistant') this.answer(rec, isObj(rec.message) ? rec.message : {}, at);
    else if (rec.type === 'user') this.input(rec, isObj(rec.message) ? rec.message.content : null, at);
    else if (rec.type === 'system' && rec.subtype === 'turn_duration' && this.phase === 'open' && this.loose) this.to('end', at);
    this.calls = this.open.size;
  }

  answer(rec, msg, at) {
    if (rec.isApiErrorMessage === true) {
      this.open.clear();
      this.to('fail', at, CLAUDE_ERRORS[rec.error] ?? null);
      return;
    }
    if (msg.model === '<synthetic>') return;
    let ask = null;
    let handed = false;
    for (const part of list(msg.content)) {
      if (part.type !== 'tool_use') continue;
      if (typeof part.id === 'string') this.open.add(part.id);
      if (CLAUDE_ASKS[part.name] && !this.sub) {
        ask = CLAUDE_ASKS[part.name];
        this.asked = part.id;
      }
      handed ||= this.sub && part.name === 'SubagentHandback';
    }
    if (handed) {
      this.over = true;
      this.open.clear();
    }
    if (this.over) this.to('end', at);
    else if (ask) this.to('ask', at, ask);
    else if (this.phase === 'ask' && this.open.has(this.asked)) return; // further calls of the same answer
    else if (msg.stop_reason === 'end_turn' || msg.stop_reason === 'stop_sequence') {
      this.open.clear();
      this.to('end', at);
    } else if (msg.stop_reason === 'tool_use' || msg.stop_reason === 'pause_turn') this.to('open', at);
    else if (msg.stop_reason) this.to('stop', at); // cut off or refused: over, but not done
    else this.to('open', at, null, !list(msg.content).some((p) => p.type === 'tool_use'));
  }

  input(rec, content, at) {
    const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : list(content);
    let result = false;
    let text = '';
    for (const part of parts) {
      if (part.type === 'tool_result') {
        result = true;
        this.open.delete(part.tool_use_id);
      } else if (part.type === 'text' && typeof part.text === 'string') text ||= part.text;
    }
    if (this.over) return;
    if (starts(text, '[Request interrupted by user')) {
      this.open.clear();
      this.to('stop', at);
    } else if (result) {
      if (this.phase !== 'ask' || !this.open.has(this.asked)) this.to('open', at);
    } else if (rec.isMeta !== true && rec.isCompactSummary !== true && rec.isVisibleInTranscriptOnly !== true
      && !starts(text.trimStart(), '<command-', '<local-command', '<bash-')) {
      this.open.clear();
      this.to('open', at);
    }
  }
}

/* ------------------------------------------------------------------ Codex
 * From openai/codex, Dec 2026 (rollout/src/policy.rs says what is written): the start and end of a turn are, requests for
 * approval and errors on the way are not. A failed turn ends with task_complete and `error`; older versions left that
 * out, but then there is no last message either. */
const CODEX_ASKS = { request_user_input: 'question', request_permissions: 'permission' };
const CODEX_LIMITS = /limit_exceeded|budget_exceeded|flex_unavailable|too_many_denials/;
const CODEX_CALLS = new Set(['function_call', 'custom_tool_call', 'local_shell_call', 'reasoning', 'web_search_call', 'function_call_output', 'custom_tool_call_output']);
/** Copied history is written in one go; the first line of a new turn comes later than this. */
const BURST_GAP = 400;

export class CodexParser extends Parser {
  constructor() {
    super();
    this.thread = '';
    this.burst = false;
    this.open = new Set();
  }

  head(rec) {
    if (rec.type !== 'session_meta' || !isObj(rec.payload) || this.thread) return;
    const p = rec.payload;
    this.thread = typeof p.id === 'string' ? p.id : '-';
    if (typeof p.cwd === 'string') this.cwd = p.cwd;
    // Subagents, reviews of approvals, memory: they work for a session of the user's.
    this.hidden = isObj(p.source) ? 'subagent' in p.source || 'internal' in p.source
      : ['subagent', 'guardian_review', 'memory_consolidation'].includes(p.thread_source);
    this.forked = Boolean(p.forked_from_id);
  }

  line(rec) {
    if (!isObj(rec.payload)) return;
    const p = rec.payload;
    const before = this.last;
    const at = this.time(rec);
    if (this.burst && at !== null && before !== null && at - before > BURST_GAP) this.burst = false;
    if (rec.type === 'session_meta') {
      if (!this.thread) {
        this.head(rec);
        this.burst = this.forked;
      } else if (p.id !== this.thread) this.burst = true;
      return;
    }
    if (this.burst) return;
    if (rec.type === 'turn_context') {
      if (!this.cwd && typeof p.cwd === 'string') this.cwd = p.cwd;
      return;
    }
    if (rec.type === 'event_msg') this.event(p, at);
    else if (rec.type === 'response_item') this.item(p, at);
    this.calls = this.open.size;
  }

  event(p, at) {
    switch (p.type) {
      case 'task_started':
      case 'turn_started':
        this.open.clear();
        this.phase = null; // a new turn, even when the last one never ended
        this.to('open', at);
        break;
      case 'task_complete':
      case 'turn_complete': {
        this.open.clear();
        const why = isObj(p.error) ? kindOf(p.error.codex_error_info) : null;
        if (isObj(p.error) && !['thread_rollback_failed', 'active_turn_not_steerable'].includes(why)) this.to('fail', at, codexError(why));
        else this.to(typeof p.last_agent_message === 'string' && p.last_agent_message.trim() ? 'end' : 'stop', at);
        break;
      }
      case 'turn_aborted':
        this.open.clear();
        if (p.reason === 'budget_limited') this.to('fail', at, 'limit');
        else if (isObj(p.error)) this.to('fail', at, codexError(kindOf(p.error.codex_error_info)));
        else this.to('stop', at);
        break;
      case 'thread_rolled_back':
        this.open.clear();
        this.to('stop', at);
        break;
      default:
    }
  }

  item(p, at) {
    if (p.type === 'function_call' && CODEX_ASKS[p.name] && typeof p.call_id === 'string') {
      this.open.add(p.call_id);
      this.to('ask', at, CODEX_ASKS[p.name]);
    } else if (p.type === 'function_call_output' && this.open.delete(p.call_id)) {
      if (!this.open.size && this.phase === 'ask') this.to('open', at);
    } else if (this.phase === null && CODEX_CALLS.has(p.type)) this.to('open', at); // a turn longer than what was read
  }
}

const kindOf = (info) => (typeof info === 'string' ? info : isObj(info) ? Object.keys(info)[0] ?? '' : '');
const codexError = (why) => (CODEX_LIMITS.test(why ?? '') ? 'limit' : why === 'unauthorized' ? 'login' : null);

/* ------------------------------------------------------------------ Gemini CLI
 * From google-gemini/gemini-cli, Dec 2026 (chatRecordingService.ts): a message is appended again whenever it changes.
 * There is no line for the end of a turn: an answer with text and without tool calls is one. Tool calls are recorded as
 * `scheduled` and again when finished; that one waits for approval is not written. */
const GEMINI_ASKS = { ask_user: 'question', exit_plan_mode: 'plan' };
const OVER = new Set(['success', 'error', 'cancelled']);

export class GeminiParser extends Parser {
  head(rec) {
    this.hidden = rec.kind === 'subagent';
  }

  line(rec) {
    if ('sessionId' in rec && 'kind' in rec) this.head(rec);
    if ('$rewindTo' in rec) {
      this.calls = 0;
      this.to('stop', null);
      return;
    }
    const at = this.time(rec);
    if (rec.type === 'user') {
      this.calls = 0;
      this.to('open', at);
    } else if (rec.type === 'gemini') this.answer(rec, at);
    else if (rec.type === 'error' && this.phase === 'open') this.to('fail', at);
    else if (rec.type === 'info' && this.phase !== null && textOf(rec.content).trim() === 'Request cancelled.') {
      this.calls = 0;
      this.to('stop', at);
    }
  }

  answer(rec, at) {
    const calls = list(rec.toolCalls);
    const open = calls.filter((c) => !OVER.has(c.status));
    this.calls = open.length;
    const ask = open.find((c) => GEMINI_ASKS[c.name]);
    if (ask) this.to('ask', at, GEMINI_ASKS[ask.name]);
    else if (open.some((c) => c.status === 'awaiting_approval')) this.to('ask', at, 'permission');
    else if (open.length) this.to('open', at);
    else if (calls.length) this.to(calls.every((c) => c.status === 'cancelled') ? 'stop' : 'open', at);
    else this.to(textOf(rec.content).trim() ? 'end' : 'open', at);
  }
}

function textOf(content) {
  if (typeof content === 'string') return content;
  const parts = Array.isArray(content) ? content : [content];
  return parts.map((p) => (typeof p === 'string' ? p : isObj(p) && !p.thought && typeof p.text === 'string' ? p.text : '')).join('');
}

/** Only the last part of a path is ever kept. */
export function folderName(dir, home) {
  if (typeof dir !== 'string' || !dir) return '';
  const clean = dir.replace(/[\\/]+$/, '');
  if (!clean) return '/';
  if (clean === home) return 'Home'; // its real name is the user's
  // eslint-disable-next-line no-control-regex
  return path.basename(clean.replaceAll('\\', '/')).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g, '').slice(0, 80);
}
