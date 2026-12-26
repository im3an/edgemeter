// Stand-in for src/permissions/index.js, driven through globalThis.fakePermissions.
export function createPermissions({ home, env, onChange, onStatus }) {
  let list = [];
  const fake = {
    calls: [], home, env,
    set(next, ended = []) { list = next; onChange(list, ended); },
    say(note) { fake.note = note; onStatus(fake.status()); },
    start() { fake.calls.push('start'); }, stop() { fake.calls.push('stop'); },
    list: () => list,
    note: '',
    status: () => ({ 'claude-code': { state: 'off', message: '', note: fake.note } }),
    async answer(id, answer) { fake.calls.push(`${id} ${answer}`);
      const { tool } = list.find((r) => r.id === id);
      fake.set(list.filter((r) => r.id !== id), [{ id, tool, how: answer === 'terminal' ? 'terminal' : 'answered' }]);
      return { ok: true, confirmed: answer === 'deny', message: `did ${answer}` };
    },
    rules: [{ id: 'rule-1', tool: 'codex', text: 'npm test', where: 'shop', file: '~/.codex/rules/x', at: 1 }],
    getRules: () => fake.rules,
    removeRule(id) { fake.calls.push(`remove ${id}`); fake.rules = fake.rules.filter((r) => r.id !== id); return { ok: true, message: 'gone', rules: fake.rules }; },
    async connect(tool) { fake.calls.push(`connect ${tool}`); return { ok: true, message: '', status: fake.status() }; },
    async disconnect(tool) { fake.calls.push(`disconnect ${tool}`); return { ok: true, message: '', status: fake.status() }; },
  };
  globalThis.fakePermissions = fake;
  return fake;
}
