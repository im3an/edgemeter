// Overviews as src/mcp/overview.js reports them (docs/architecture.md).
const min = 60e3;
const server = (id, name, target, over = {}) => ({ id, name, kind: /\./.test(target) ? 'web' : 'local', target, scope: 'user', state: 'on', message: null, seenAt: null, switchable: true, why: null, ...over });
const EACH = { switchable: false, why: 'Claude Code switches servers for each project.' };
const tool = (name, servers = [], projects = [], over = {}) => ({ tool: name, found: true, message: null, servers, projects, ...over });
const absent = (name) => ({ tool: name, found: false, message: null, servers: [], projects: [] });

export const overviews = {
  two: () => ({ tools: [
    tool('claude-code', [server('g1', 'browser', 'npx', EACH), server('g2', 'design', 'design.example.com', EACH)], [
      { id: 'p1', name: 'edgemeter', servers: [server('m1', 'browser', 'npx', { seenAt: Date.now() - 12 * min }), server('m2', 'design', 'design.example.com', { state: 'off' }), server('m3', 'database', 'uvx', { scope: 'project', state: 'trouble', message: 'Its program was not found.', seenAt: Date.now() - 90 * min }), server('m4', 'calendar', 'mcp.calendar.example', { scope: 'plugin', state: 'signin', message: 'Sign in with /mcp in Claude Code.' })] },
      { id: 'p2', name: 'shop-api', servers: [server('m5', 'browser', 'npx'), server('m6', 'orders', 'node', { scope: 'shared', state: 'unapproved', switchable: false, why: 'Approve it in Claude Code first.' })] },
    ]),
    tool('codex', [server('c1', 'docs', 'node'), server('c2', 'tickets', 'tickets.example.com', { state: 'unknown' })], [{ id: 'q1', name: 'edgemeter', servers: [server('c3', 'team', 'node', { scope: 'shared', switchable: false, why: 'It is in the file .codex/config.toml of the project, which others may share. "enabled" switches it there.' })] }]),
    absent('gemini-cli'),
  ] }),
  one: () => ({ tools: [tool('claude-code', [], [{ id: 'p1', name: 'edgemeter', servers: [server('m1', 'browser', 'npx')] }]), absent('codex'), absent('gemini-cli')] }),
  none: () => ({ tools: [absent('claude-code'), absent('codex'), absent('gemini-cli')] }),
  empty: () => ({ tools: [tool('claude-code'), tool('codex'), absent('gemini-cli')] }),
  broken: () => ({ tools: [tool('claude-code', [], [], { message: '~/.claude.json has a mistake in it, so nothing can be shown.' }), tool('codex', [server('c1', 'docs', 'node')])] }),
  many: () => ({ tools: [tool('claude-code', [], [{ id: 'p1', name: 'edgemeter', servers: Array.from({ length: 40 }, (_, i) => server(`m${i}`, `server-${i}`, i % 3 ? 'npx' : `mcp-${i}.example.com`, i === 33 ? { state: 'trouble', message: 'The address cannot be reached.' } : i % 7 ? {} : { state: 'off' })) }])] }),
  same: () => ({ tools: [tool('claude-code', [], Array.from({ length: 5 }, (_, i) => ({ id: `p${i}`, name: i > 3 ? 'app-1' : `app-${i}`, servers: [server(`m${i}`, 'browser', 'npx', { state: 'trouble', message: 'Its program was not found.' })] })))] }),
  odd: () => ({ tools: [tool('claude-code', [], [{ id: 'p1', name: 'proj\u202eect\u200b-with-a-very-long-name-that-does-not-fit', servers: [
    server('m1', `a-very-long-server-name-${'that-goes-on-'.repeat(8)}`, `${'sub.'.repeat(20)}example.com`), server('m2', 'inv\u200bisible\u202etxt', 'npx'), server('m3', '<img src=x onerror=alert(1)>', '<b>x</b>'), server('m4', 'خادم', 'npx'),
  ] }])] }),
};
export const statuses = (over = {}) => ({ 'claude-code': { state: 'on', message: '', lastAsked: Date.now() - 5 * min }, codex: { state: 'off', message: '', lastAsked: null }, 'gemini-cli': { state: 'missing', message: '', lastAsked: null }, ...over });
