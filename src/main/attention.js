// Says when a coding session begins to wait for somebody: which tool, in which folder, and what for. Never what it asks.

const TOOLS = { 'claude-code': 'Claude Code', codex: 'Codex', 'gemini-cli': 'Gemini CLI' };
const WORDS = { permission: 'It needs your permission.', question: 'It has a question.', plan: 'It has a plan to approve.' };
export const HOLD = 1500; // whoever answers at once, or a tool that goes on by itself, needs no notification

/**
 * list(): the sessions with requestId, see createCodeStates().list(). changed() is called whenever it may be different.
 * What has waited since before the start is old news. A request that EdgeMeter shows itself opens its own panel.
 */
export function createAttention({ list, getSettings, notify, now = Date.now, later = setTimeout, cancel = clearTimeout }) {
  const begun = now();
  const known = new Map(); // id of a session that waits -> its timer, or null once it was said

  const waiting = () => list().filter((s) => s.state === 'waiting');
  const wanted = () => { const s = getSettings(); return s.notifications && s.welcomed && s.codeStates && s.mode !== 'demo'; };

  function say(id) {
    known.set(id, null);
    const s = waiting().find((x) => x.id === id);
    if (!s || s.requestId || !wanted()) return;
    notify({ title: `${TOOLS[s.providerId] ?? 'A session'} needs you${s.project ? ` in ${s.project}` : ''}`, body: WORDS[s.detail] ?? 'It is waiting for you.' });
  }

  return {
    changed() {
      const open = waiting();
      for (const [id, timer] of known) {
        if (open.some((s) => s.id === id)) continue;
        if (timer !== null) cancel(timer);
        known.delete(id);
      }
      for (const s of open) {
        if (known.has(s.id)) continue;
        known.set(s.id, s.since < begun ? null : later(() => say(s.id), HOLD));
      }
    },
  };
}
