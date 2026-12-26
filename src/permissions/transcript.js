// Finds out from Claude Code's own session log what became of a request.
//
// Why: Claude Code (measured: 2.1.358) shows its question in the terminal while the hook waits. After "Yes" there the
// hook keeps running, nobody tells it. The log does: every tool call has an id, and a line follows as soon as it was
// started ("call-started"), declined ("declined-call"), decided by a hook ("hook_permission_decision") or has a result.
// Calls of subagents are logged in a file of their own.
//
// The format is not documented. So this can only ever take a request away or say that an answer was not confirmed;
// it never answers one. Read only, nothing is kept.

import fs from 'node:fs';
import path from 'node:path';
import { sameContent } from '../main/claude-settings.js';

const LOOK_BACK = 1024 * 1024;
const MAX_READ = 64 * 1024 * 1024;
const TELLING = ['"tool_use"', '"tool_result"', '"call-started"', '"declined-call"', '"hook_permission_decision"'];
const NEWLINE = 10;

export function fileOf({ transcript, session, agent }) {
  if (typeof transcript !== 'string' || !path.isAbsolute(transcript) || !transcript.endsWith('.jsonl')) return null;
  if (!agent) return transcript;
  if (typeof session !== 'string' || !/^[\w-]+$/.test(session) || !/^[\w-]+$/.test(agent)) return null;
  return path.join(path.dirname(transcript), session, 'subagents', `agent-${agent}.jsonl`);
}

/**
 * loose: the input in the log may differ (plans). taken: ids of calls that other open requests stand for.
 * poll() -> null | 'started' | 'declined' | 'allowed' | 'denied' | 'finished'
 */
export function follow({ file, name, input, loose = false, size = 0, taken = new Set() }) {
  let position = null;
  let rest = Buffer.alloc(0);
  let id = null;
  const calls = new Map();      // id -> the input is the same
  const news = new Map();

  const note = (call, what) => {
    if (typeof call !== 'string') return;
    // Who decided says more than the start or the result around it.
    if (!news.has(call) || what === 'allowed' || what === 'denied') news.set(call, what);
  };

  function line(text) {
    if (!TELLING.some((t) => text.includes(t))) return;
    let row;
    try {
      row = JSON.parse(text);
    } catch {
      return;
    }
    if (row?.type === 'call-started') note(row.toolUseId, 'started');
    else if (row?.type === 'declined-call') note(row.call?.id, 'declined');
    else if (row?.attachment?.type === 'hook_permission_decision') note(row.attachment.toolUseID, row.attachment.decision === 'allow' ? 'allowed' : 'denied');
    else if (Array.isArray(row?.message?.content)) {
      for (const part of row.message.content) {
        if (part?.type === 'tool_result') note(part.tool_use_id, 'finished');
        if (part?.type === 'tool_use' && part.name === name && typeof part.id === 'string') calls.set(part.id, sameContent(part.input, input));
      }
    }
  }

  function read() {
    let fd;
    try {
      if (!fs.statSync(file).isFile()) return; // opening a pipe would block
      fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
      const end = fs.fstatSync(fd).size;
      if (position === null) position = Math.max(0, end - LOOK_BACK - size * 3);
      if (end < position) {     // written anew
        position = 0;
        rest = Buffer.alloc(0);
      }
      if (end - position > MAX_READ) position = end - MAX_READ;
      if (end === position) return;
      const part = Buffer.alloc(end - position);
      const got = fs.readSync(fd, part, 0, part.length, position);
      position += got;
      const all = Buffer.concat([rest, part.subarray(0, got)]);
      const last = all.lastIndexOf(NEWLINE);
      rest = Buffer.from(all.subarray(last + 1));
      if (last >= 0) for (const text of all.toString('utf8', 0, last).split('\n')) line(text);
    } catch { /* not there yet or not readable: nothing is known */ } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  }

  function bind() {
    if (id !== null) return;
    const free = [...calls].filter(([call]) => !news.has(call) && !taken.has(call));
    // Of the same calls the oldest: Claude Code asks about the calls of one answer in their order.
    id = (free.find(([, same]) => same) ?? (loose ? free.at(-1) : null))?.[0] ?? null;
    if (id !== null) taken.add(id);
  }

  return {
    poll() {
      if (!file) return null;
      read();
      bind();
      return id === null ? null : news.get(id) ?? null;
    },
    /** Is the call found? Before that, poll() cannot tell anything. */
    known: () => id !== null,
    close() {
      if (id !== null) taken.delete(id);
    },
  };
}
