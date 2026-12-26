// Stand-in for src/main/quick-actions.js, driven through globalThis.fakeActions.
export function createQuickActions(options) {
  const calls = [];
  globalThis.fakeActions = { calls, options };
  return {
    async openTool(id) { calls.push(`open ${id}`); return { ok: true, message: '' }; },
    showMenu({ providerId, pinned }) { calls.push(`menu ${providerId}${pinned ? ' pinned' : ''}`); },
    closeMenu() {},
    async terminalFor(kind) { calls.push(`terminal ${kind}`); return { id: 'terminal', label: 'Terminal', file: '/x/Terminal.app' }; },
    async openFolder({ folder, name }) { calls.push(`folder ${folder}`); return { ok: true, message: `Opened ${name}.` }; },
    async openEditor({ folder, name }) { calls.push(`editor ${folder}`); return { ok: true, message: `Opened ${name}.` }; },
    async bringUp() { return false; },
    async warm() { calls.push('warm'); },
    async listOpeners() { return [{ type: 'app', target: '/Applications/X.app', label: 'X' }]; },
  };
}
