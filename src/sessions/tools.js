// Where each tool keeps its logs and how they are read.
import path from 'node:path';
import { claudeRoots } from '../data/providers/claude.js';
import { codexRoots } from '../data/providers/codex.js';
import { geminiRoots } from '../data/providers/gemini.js';
import { projectRoot } from '../data/regular.js';
import { ClaudeParser, CodexParser, GeminiParser } from './parsers.js';

export const TOOLS = {
  'claude-code': {
    roots: claudeRoots,
    registers: (o) => claudeRoots(o).map((dir) => path.join(path.dirname(dir), 'sessions')),
    quickDepth: 1,
    enter: (p) => p.length === 1 || (p.length === 2 && p[1] !== 'memory') || p[2] === 'subagents',
    accept(p) {
      const name = p.at(-1);
      if (!name.endsWith('.jsonl')) return null;
      if (p.length === 2) return { id: name.slice(0, -6) };
      return p[2] === 'subagents' ? { id: p[1], sub: true } : null;
    },
    parser: (hit) => new ClaudeParser(hit.id, hit.sub),
    settle: 1200, // an answer may be followed by a message that was waiting, or by a hook that asks for more
  },
  codex: {
    // Archived sessions are over.
    roots: (o) => codexRoots(o).slice(0, 1),
    quickDepth: 2,
    enter: (p) => p.length <= 3,
    accept(p) {
      const m = /^rollout-.*?-([0-9a-f]{8}-[0-9a-f-]{27})(?:_.*)?\.jsonl$/.exec(p.at(-1));
      return m && { id: m[1] };
    },
    parser: () => new CodexParser(),
    settle: 400,
    // The log stays open while Codex runs. macOS reports a change to a folder's watcher only when a file is closed,
    // so the newest logs are watched one by one.
    watchFiles: true,
    alive: (processes, s) => processes.codex(s.file, s.id),
  },
  'gemini-cli': {
    roots: geminiRoots,
    quickDepth: 2,
    enter: (p) => p.length === 1 || (p.length === 2 && p[1] === 'chats'),
    accept: (p) => (p.length === 3 && p[1] === 'chats' && /^session-.*\.jsonl$/.test(p[2]) ? { id: p[2].slice(8, -6) } : null),
    parser: () => new GeminiParser(),
    settle: 1500, // the text of an answer is written before its tool calls
    folder: (file) => projectRoot(path.join(path.dirname(file), '..')),
    alive: (processes, s) => processes.gemini(s.root),
  },
};
