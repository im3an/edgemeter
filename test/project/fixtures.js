// Projects as main would say them, and a bridge that records every call. For the project card and the board.
const MIN = 60e3; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const day = (ago, now) => { const d = new Date(now - ago * DAY); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const talk = (id, tool, title, ago, more = {}) => ({ id, tool, title, at: Date.now() - ago, running: false, resumable: true, why: '', ...more });
export const session = (id, providerId, state, ago, detail = null) => ({ id, providerId, state, since: Date.now() - ago, detail });

export function project(id, name, more = {}) {
  const now = Date.now();
  const p = {
    id, name, hint: 'Developer', color: '#6cb6ff', icon: null, own: { name: false, color: false, icon: false }, lastUsed: now - HOUR, activity: null, sessions: [], requestId: null,
    today: { spent: 1.94, tokens: 2.1e6 }, month: { spent: 41.8, tokens: 5.2e7 }, flat: false, budget: null, pct: null, status: 'ok', resume: [], tools: ['claude-code'], byModel: [], days: [],
    ...more,
  };
  p.activity = p.sessions[0]?.state ?? null;
  if (p.budget) { p.pct = (100 * p.month.spent) / p.budget; p.status = p.pct >= 100 ? 'over' : p.pct >= 80 ? 'warn' : 'ok'; }
  return p;
}
const wave = (n) => Array.from({ length: n }, (_, i) => ({ date: day(n - 1 - i, Date.now()), spent: Math.round((1.4 + 1.2 * Math.sin(i / 2.3) + (i % 5) * 0.3) * 100) / 100 }));

const talks = () => [
  talk('t1', 'claude-code', 'Make the rings move like liquid', 2 * HOUR), talk('t2', 'codex', 'Release notes for version 1.7', 22 * HOUR),
  talk('t3', 'claude-code', 'Why does the card jump when a session ends, and can it be tested without waiting?', 2 * DAY), talk('t4', 'claude-code', 'Permission rules', 4 * DAY),
];
const ODD = 'pay\u202eload\u200b';
/** One card per state. */
export const cards = {
  full: () => project('p1', 'edgemeter', { icon: 'bolt', own: { name: false, color: false, icon: true }, budget: 60, resume: talks(), days: wave(30) }),
  flat: () => project('p1', 'edgemeter', { flat: true, resume: talks(), days: wave(12) }),
  warn: () => project('p1', 'website', { color: '#4ff0b7', icon: 'globe', budget: 50, resume: talks().slice(0, 2), days: wave(30) }),
  over: () => project('p1', 'shop-api', { color: '#f0a35e', budget: 40, resume: talks().slice(0, 1), days: wave(5) }),
  waiting: () => project('p1', 'edgemeter', { icon: 'code', requestId: 'r1', resume: [talk('t0', 'claude-code', 'Permission rules', 3 * MIN, { running: true }), ...talks()],
    sessions: [session('s1', 'claude-code', 'waiting', 4 * MIN, 'permission'), session('s2', 'codex', 'error', 9 * MIN, 'limit')] }),
  running: () => project('p1', 'edgemeter', { resume: [talk('t0', 'claude-code', 'Permission rules', 3 * MIN, { running: true, resumable: false }), ...talks()], sessions: [session('s1', 'claude-code', 'working', 11 * MIN)] }),
  many: () => project('p1', 'edgemeter', { budget: 60, days: wave(30), resume: Array.from({ length: 30 }, (_, i) => talk(`t${i}`, i % 3 ? 'claude-code' : 'codex', `Session number ${i + 1}`, (i + 1) * 5 * HOUR)) }),
  none: () => project('p1', 'new-idea', { today: { spent: 0, tokens: 0 }, month: { spent: 0, tokens: 0 } }),
  gone: () => project('p1', 'notes', { resume: [talk('t1', 'gemini-cli', 'Sort the meeting notes by customer', HOUR, { resumable: false, why: 'Gemini CLI has no record of it any more.' }), talk('t2', 'claude-code', '', DAY, { resumable: false, why: 'Its folder is gone.' })] }),
  odd: () => project('p1', `${ODD}-<b>with</b>-a-very-long-name-that-does-not-fit-anywhere`, { hint: `Deve\u202eloper/${'very/'.repeat(12)}`, budget: 123456, month: { spent: 123999.5, tokens: 1e12 }, today: { spent: 12345.67, tokens: 1 }, days: wave(30),
    resume: [talk('t1', 'claude-code', `<img src=x onerror=alert(1)> ${ODD} ${'and more words '.repeat(20)}`, HOUR), talk('t2', 'codex', `${ODD}${'x'.repeat(300)}`, DAY)] }),
};

/** What stands on the board. */
export const boards = {
  mixed: () => [
    project('b1', 'edgemeter', { icon: 'bolt', requestId: 'r1', sessions: [session('s1', 'claude-code', 'waiting', 4 * MIN, 'permission'), session('s9', 'codex', 'working', 2 * MIN)] }),
    project('b2', 'website', { color: '#4ff0b7', icon: 'globe', sessions: [session('s2', 'codex', 'error', 9 * MIN, 'limit')] }),
    project('b3', 'shop-api', { color: '#f0a35e', icon: 'box', sessions: [session('s3', 'codex', 'working', 11 * MIN)], budget: 40 }),
    project('b4', 'handbook', { color: '#a78bfa', sessions: [session('s4', 'claude-code', 'working', 3 * MIN)], today: { spent: 0.4, tokens: 1e5 } }),
    project('b5', 'notes', { color: '#e8636f', sessions: [session('s5', 'claude-code', 'done', 6 * MIN)] }),
    project('b6', 'shop-api', { hint: 'Archive', color: '#c4c4cc', lastUsed: Date.now() - 3 * DAY, today: { spent: 0, tokens: 0 } }),
    project('b7', 'infra', { color: '#ffd166', lastUsed: Date.now() - 8 * DAY, today: { spent: 0, tokens: 0 } }),
  ],
  quiet: () => [project('b6', 'shop-api', { lastUsed: Date.now() - 3 * HOUR }), project('b7', 'infra', { color: '#ffd166', lastUsed: Date.now() - 8 * DAY, today: { spent: 0, tokens: 0 } })],
  many: () => Array.from({ length: 200 }, (_, i) => project(`m${i}`, `project-${i + 1}`, { color: ['#a78bfa', '#4ff0b7', '#f0a35e', '#6cb6ff'][i % 4], lastUsed: Date.now() - (i + 1) * 5 * HOUR,
    sessions: i < 24 ? [session(`x${i}`, i % 2 ? 'codex' : 'claude-code', ['waiting', 'error', 'working', 'done'][i % 4], (i + 1) * MIN, i % 4 === 1 ? 'limit' : null)] : [] })),
  odd: () => [cards.odd(), project('o2', ODD), project('o3', '…')],
  empty: () => [],
};

/** t: { calls, delay, result, enabled, since, projects, settings, fail, gate }. */
export function bridge(t) {
  const answer = async (name, args, ok) => {
    t.calls.push([name, ...args]);
    await wait(t.delay);
    if (t.result === 'throw') throw new Error(`Error invoking remote method 'edge:${name}': Error: gone`);
    return t.result ?? ok();
  };
  const find = (id) => t.projects.find((p) => p.id === id) ?? null;
  return {
    getState: async () => ({ settings: structuredClone(t.settings) }),
    saveSettings: (s) => answer('saveSettings', [s], () => { t.settings = s; t.enabled = s.projects === true; return { settings: structuredClone(s) }; }),
    getProjects: async () => { t.reads = (t.reads ?? 0) + 1; await t.gate; if (t.fail) throw new Error("Error invoking remote method 'edge:get-projects': Error: Too many open files"); return structuredClone({ enabled: t.enabled, since: t.since, reading: Boolean(t.reading), projects: t.enabled ? t.projects : [] }); },
    getProject: async (id) => { t.calls.push(['getProject', id]); await t.gate; if (t.fail) throw new Error("Error invoking remote method 'edge:get-project': Error: Too many open files"); return structuredClone(t.enabled ? find(id) : null); },
    resumeSession: (what) => answer('resumeSession', [what], () => ({ ok: true, message: '' })),
    setProject: (id, change) => answer('setProject', [id, change], () => {
      const p = find(id);
      for (const [k, v] of Object.entries(change)) if (k === 'budget') p.budget = v; else { p.own[k] = v !== null; p[k] = v ?? { name: 'folder', color: '#6cb6ff', icon: null }[k]; }
      p.pct = p.budget ? (100 * p.month.spent) / p.budget : null;
      return { ok: true, message: '', project: structuredClone(p) };
    }),
    openProject: (id, how) => answer('openProject', [id, how], () => ({ ok: true, message: '' })),
    clearProjects: () => answer('clearProjects', [], () => ({ ok: true, message: '' })),
  };
}
