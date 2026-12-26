// What the coding sessions are doing, on the items of the snapshot (docs/architecture.md). Reads the tools' logs through
// src/sessions while the setting is on and not at all otherwise. Lives in memory only: project names are never logged.

import { activityOf, createSessions } from '../sessions/index.js';

export const SESSION_TOOLS = ['claude-code', 'codex', 'gemini-cli'];

/** Sample sessions, for the sample tools of the demo mode. They begin anew every half hour instead of growing old. */
function demoSessions(now) {
  const begun = now - (now % (30 * 60_000));
  const session = (providerId, n, project, state, minutes, detail = null) => ({ id: `demo:${n}`, providerId, project, state, since: begun - minutes * 60_000, detail });
  return [
    session('claude-code', 1, 'edgemeter', 'waiting', 1, 'permission'),
    session('claude-code', 2, 'landing-page', 'working', 6),
    session('codex', 3, 'shop-api', 'working', 3),
  ];
}

/** onChange(): decorate() gives something new. create: for tests. */
export function createCodeStates({ home, env, now = Date.now, onChange, create = createSessions }) {
  let sessions = null;
  let key = '';
  let demo = false;
  let list = [];
  let requests = [];

  return {
    /** onChange of src/permissions. */
    setRequests(open, ended = []) {
      requests = open;
      // First how they ended, while the sessions still know them: Codex and Gemini CLI do not write into their logs that a
      // question goes on in the terminal.
      for (const { id, how } of ended) sessions?.requestEnded(id, how);
      sessions?.setRequests(requests);
    },
    /** Called with the settings at the start and after every change. */
    configure({ codeStates, mode, providers }) {
      demo = codeStates && mode === 'demo';
      const tools = codeStates && mode !== 'demo' ? SESSION_TOOLS.filter((kind) => providers.some((p) => p.enabled && p.kind === kind)) : [];
      if (tools.join() === key) return;
      key = tools.join();
      sessions?.stop();
      sessions = null;
      list = [];
      if (!tools.length) return;
      const mine = create({
        home, env, now, tools,
        onChange(next) {
          if (sessions !== mine) return;
          list = next;
          onChange();
        },
      });
      sessions = mine;
      sessions.setRequests(requests);
    },
    /** The snapshot with item.sessions, item.activity and item.activityCount. */
    decorate(snapshot) {
      if (!snapshot) return snapshot;
      const all = snapshot.mode !== 'demo' ? list : demo ? demoSessions(now()) : [];
      return {
        ...snapshot,
        items: snapshot.items.map((item) => {
          const own = all.filter((s) => s.providerId === item.kind);
          const { activity, count } = activityOf(own);
          return { ...item, sessions: own, activity, activityCount: count };
        }),
      };
    },
    /**
     * For src/projects, main process only: the sessions with the folders they work in and the request that waits in them.
     * With the setting off nothing is read, but whoever asks for a permission is waiting all the same.
     */
    list() {
      if (demo) return demoSessions(now()).map((s) => ({ ...s, folder: '', start: '', requestId: null }));
      if (sessions?.raw) return sessions.raw();
      return requests.map((r) => ({
        id: `request:${r.id}`, providerId: r.tool, project: r.project ?? '', state: 'waiting', since: r.since ?? now(),
        detail: r.kind === 'question' || r.kind === 'plan' ? r.kind : 'permission', folder: '', start: '', requestId: r.id, thread: r.session ?? '',
      }));
    },
    seen: (id) => sessions?.seen(id),
    stop() {
      key = '';
      list = [];
      sessions?.stop();
      sessions = null;
    },
  };
}
