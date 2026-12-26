// Which project an answer counts for, that it counts once, and what is kept of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { claudeLine } from '../data/helpers.mjs';
import { DAY, HOUR, NOON, uuid, world } from './helpers.mjs';

test('worktrees and subfolders count for their repository, other folders for where the session began', async (t) => {
  const w = world(t);
  const shop = w.repo('dev', 'shop');
  w.git(shop, 'worktree', 'add', '-q', '../shop-fix');
  w.git(shop, 'worktree', 'add', '-q', '.claude/worktrees/x');
  const bare = w.dir('dev', 'api');
  w.git(shop, 'clone', '-q', '--bare', '.', path.join(bare, '.bare'));
  w.git(path.join(bare, '.bare'), 'worktree', 'add', '-q', '../main', 'main');
  w.git(shop, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', path.join(bare, '.bare'), 'lib');
  const notes = w.dir('notes', '2026');
  const session = uuid();
  w.claude(shop, 1);
  w.claude(w.dir('dev', 'shop', 'src', 'deep'), 1, { start: shop });
  w.claude(path.join(home(w), 'dev', 'shop-fix'), 1);
  w.claude(path.join(shop, '.claude/worktrees/x'), 1);
  w.claude(path.join(shop, 'lib'), 1);
  w.codex(shop, 3);
  w.claude(path.join(bare, 'main'), 2);
  w.claude(notes, 4, { start: path.dirname(notes), session });
  w.claude(path.dirname(notes), 1, { session });
  w.gemini(path.dirname(notes), 2);
  w.claude(w.home, 5);
  w.claude('/', 7);
  await w.start();
  assert.deepEqual(w.spent(), { shop: 8, api: 2, notes: 7, 'Home folder': 5 });
  assert.equal(w.loose(), 7 * 50_000);
  const shown = w.projects.list();
  assert.deepEqual(Object.fromEntries(shown.projects.map((p) => [p.name, p.hint])), { shop: 'dev', api: 'dev', notes: '~', 'Home folder': '' });
  assert.ok(!JSON.stringify(shown).includes(w.home) && !JSON.stringify(shown).includes('/dev'), 'no path');
  assert.ok(shown.projects.every((p) => /^p-[0-9a-f-]{36}$/.test(p.id) && /^#[0-9a-f]{6}$/.test(p.color) && p.icon === null));
});
const home = (w) => w.home;

test('the sum over the projects and "no project" is the total of each tool, today and this month', async (t) => {
  const w = world(t);
  const [a, b, c] = [w.repo('a'), w.dir('b'), w.dir('c')];
  const session = uuid();
  for (let i = 0; i < 40; i += 1) {
    const ts = NOON - (i % 14) * DAY - (i % 5) * HOUR;
    w.claude([a, b, c, '/', path.join(w.home, 'gone')][i % 5], 0.3 + i / 7, { ts, start: a, session: i % 2 ? session : uuid(), model: i % 3 ? 'claude-opus-5-6' : 'claude-haiku-5-5', usage: { input_tokens: 90_000 + i * 900, cache_read_input_tokens: 9000, output_tokens: 1000 + i, cache_creation_input_tokens: 777 } });
    if (i % 4 === 0) w.codex([a, b, '/'][i % 3], 1 + i, { ts });
    if (i % 6 === 0) w.gemini(c, i, { ts, name: `n${i}` });
  }
  // A session that was taken up again brings the old lines along in a new file.
  const old = path.join(w.home, '.claude/projects', a.replace(/[^A-Za-z0-9]/g, '-'), `${session}.jsonl`);
  fs.copyFileSync(old, path.join(path.dirname(old), `${uuid()}.jsonl`));
  await w.start();
  const { engine } = w.engine();
  await engine.refresh({ force: true });
  for (const [period, when] of [['today', 'today'], ['month', 'month']]) {
    const { tools } = engine.answer('usage', { period });
    const total = tools.flatMap((x) => x.models).reduce((s, m) => ({ spent: s.spent + m.spent, tokens: s.tokens + m.tokens }), { spent: 0, tokens: 0 });
    const mine = w.projects.list().projects.reduce((s, p) => ({ spent: s.spent + p[when].spent, tokens: s.tokens + p[when].tokens }), { spent: 0, tokens: 0 });
    let loose = 0;
    for (const [day, cells] of w.projects.counts().days(null)) {
      if (when === 'month' ? day.startsWith('2026-12') : day === '2026-12-16') for (const x of cells.values()) loose += x.slice(0, 5).reduce((p, q) => p + q, 0);
    }
    assert.ok(total.tokens > 0 && loose > 0);
    assert.equal(mine.tokens + loose, total.tokens, when);
    assert.ok(mine.spent < total.spent);
  }
  // Without anything outside of projects the money is the same, too.
  const x = world(t);
  x.claude(x.repo('a'), 1.7, { model: 'claude-haiku-5-5', usage: { input_tokens: 120_000, output_tokens: 500 } });
  x.codex(x.dir('b'), 2);
  await x.start();
  const other = x.engine().engine;
  const { totals } = await other.refresh({ force: true });
  const sum = x.projects.list().projects.reduce((s, p) => s + p.today.spent, 0);
  assert.ok(Math.abs(sum - totals.spent) < 1e-9 && sum > 2, `${sum} ${totals.spent}`);
});

test('a restart, a log that is gone, one that was rewritten: nothing counts twice, nothing goes down', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  const log = w.claude(shop, 1);
  w.claude(shop, 2, { ts: NOON - 3 * DAY, session: uuid() });
  await w.start();
  assert.deepEqual([w.spent(), w.spent('today')], [{ shop: 3 }, { shop: 1 }]);
  w.projects.stop();
  assert.equal(fs.statSync(w.file).mode & 0o777, 0o600);
  await w.start();
  await w.projects.look();
  assert.deepEqual([w.spent(), w.spent('today')], [{ shop: 3 }, { shop: 1 }], 'read again');
  w.claude(shop, 4);
  await w.projects.look();
  assert.deepEqual(w.spent(), { shop: 7 });
  fs.rmSync(log);
  await w.projects.look();
  assert.deepEqual(w.spent(), { shop: 7 }, 'the log is gone, the money too');
  w.projects.stop();
  await w.start();
  assert.deepEqual(w.spent(), { shop: 7 });
  // An answer that is still being written: the last state counts, not the sum of all.
  const id = 'msg_growing';
  w.claude(shop, 10, { id });
  w.claude(shop, 11, { id });
  await w.projects.look();
  assert.equal(w.spent().shop, 18, 'what is new comes on top of what was kept, even though the log of that is gone');
  // Days later nothing that was kept is read again, and it is still there.
  w.projects.stop();
  w.time += 5 * DAY;
  await w.start();
  assert.deepEqual([w.spent(), w.spent('today')], [{ shop: 18 }, { shop: 0 }]);
  w.claude(shop, 1);
  await w.pass(DAY);
  w.claude(shop, 1);
  await w.pass(DAY);
  await w.pass(DAY);
  assert.deepEqual(w.spent(), { shop: 20 });
  await w.pass(25 * DAY);
  assert.deepEqual(w.spent(), { shop: 0 }, 'a new month');
});

test('a session that changes its folder counts where each message was; one that is cloned out of nothing later stays put', async (t) => {
  const w = world(t);
  const [a, b] = [w.repo('a'), w.repo('b')];
  const session = uuid();
  w.claude(a, 1, { session });
  w.claude(b, 2, { session, start: a });
  const thread = uuid();
  w.codex(a, 3, { session: thread });
  w.codex(b, 6, { session: thread, start: a, head: false });
  const sub = w.dir('notes', 'book');
  w.claude(sub, 1, { start: path.dirname(sub) });
  await w.start();
  assert.deepEqual(w.spent(), { a: 4, b: 8, notes: 1 });
  // `git init` in there: from now on a project of its own. What was before is not moved, and not counted in both.
  w.git(sub, 'init', '-q');
  w.time += HOUR;
  w.projects.stop();
  await w.start();
  w.claude(sub, 2, { start: path.dirname(sub) });
  await w.projects.look();
  assert.deepEqual(w.spent(), { a: 4, b: 8, notes: 1, book: 2 });
  w.projects.stop();
  await w.start();
  assert.deepEqual(w.spent(), { a: 4, b: 8, notes: 1, book: 2 }, 'the same after a restart');
  // And one around a project swallows it.
  w.git(path.dirname(sub), 'init', '-q');
  w.projects.stop();
  await w.start();
  assert.deepEqual(w.spent(), { a: 4, b: 8, notes: 1, book: 2 });
});

test('a repository made around a project takes it in, with its budget', async (t) => {
  const w = world(t);
  const app = w.dir('work', 'app');
  w.claude(app, 2);
  const p = await w.start();
  await p.set(p.list().projects[0].id, { budget: 20, color: '#112233' });
  w.git(w.dir('work'), 'init', '-q');
  p.stop();
  await w.start();
  const [only, ...rest] = w.projects.list().projects;
  assert.deepEqual([rest.length, only.name, only.month.spent, only.budget, only.color], [0, 'work', 2, 20, '#112233']);
  w.claude(app, 1);
  await w.projects.look();
  assert.deepEqual(w.spent(), { work: 3 });
});

test('renamed, deleted and missing folders', async (t) => {
  const w = world(t);
  const [old, dead, disk] = [w.repo('old'), w.repo('dead'), w.dir('Volumes', 'usb', 'film')];
  w.claude(old, 1);
  w.claude(dead, 2);
  w.claude(disk, 3);
  const p = await w.start();
  const before = Object.fromEntries(p.list().projects.map((x) => [x.name, x]));
  await p.set(before.old.id, { name: 'My shop', budget: 50 });
  fs.renameSync(old, path.join(w.home, 'new'));
  fs.rmSync(dead, { recursive: true });
  fs.renameSync(path.join(w.home, 'Volumes'), path.join(w.home, 'away'));
  p.stop();
  w.claude(path.join(w.home, 'new'), 4);
  await w.start();
  assert.deepEqual(w.spent(), { 'My shop': 5, dead: 2, film: 3 });
  const now = Object.fromEntries(w.projects.list().projects.map((x) => [x.name, x]));
  assert.equal(now['My shop'].budget, 50);
  assert.equal(now['My shop'].color, before.old.color, 'the colour stays');
  assert.equal((await w.projects.open(now.dead.id, 'folder')).ok, false);
  assert.deepEqual(w.opened, []);
  fs.renameSync(path.join(w.home, 'away'), path.join(w.home, 'Volumes'));
  w.claude(disk, 1);
  await w.projects.look();
  assert.equal(w.spent().film, 4);
});

test('deleted before it was ever seen: the repository that is still around it, else no project', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(path.join(shop, '.claude/worktrees/gone'), 1);
  w.claude(path.join(w.home, 'nowhere'), 2);
  await w.start();
  assert.deepEqual(w.spent(), { shop: 1 });
  assert.equal(w.loose(), 100_000);
  // It comes back (a disk that is connected again): then it counts, once.
  w.dir('nowhere');
  w.projects.stop();
  await w.start();
  assert.deepEqual(w.spent(), { shop: 1, nowhere: 2 });
});

test('travelling does not make an answer count on two days', async (t) => {
  const zone = process.env.TZ;
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  process.env.TZ = 'Asia/Tokyo';
  const time = Date.UTC(2026, 11, 16, 16); // 01:00 of the 17th in Tokyo
  const w = world(t, { time });
  const shop = w.repo('shop');
  w.claude(shop, 1);
  await w.start();
  assert.deepEqual(w.spent('today'), { shop: 1 });
  w.projects.stop();
  process.env.TZ = 'America/Los_Angeles'; // the 16th, 09:00 in the morning
  w.time += HOUR;
  await w.start();
  assert.deepEqual([w.spent(), w.spent('today')], [{ shop: 1 }, { shop: 0 }]);
  w.claude(shop, 2);
  await w.projects.look();
  assert.deepEqual([w.spent(), w.spent('today')], [{ shop: 3 }, { shop: 2 }]);
  w.projects.stop();
  await w.start();
  assert.deepEqual(w.spent(), { shop: 3 });
  assert.deepEqual(Object.keys(w.saved().projects[0].days), ['2026-12-16', '2026-12-17']);
});

test('the file has folders, days, tools, models and numbers, and nothing of what was said', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.log('.claude/projects/x/cccc1111-1111-4222-8333-444455556666.jsonl', [
    { type: 'user', cwd: shop, message: { role: 'user', content: 'SECRET PROMPT' } }, { type: 'ai-title', aiTitle: 'SECRET TITLE' },
    claudeLine({ ts: w.time, cwd: shop, usage: { output_tokens: 50_000 } })]);
  const p = await w.start();
  const { id } = p.list().projects[0];
  assert.equal((await p.get(id)).resume[0].title, 'SECRET TITLE');
  p.stop();
  const text = fs.readFileSync(w.file, 'utf8');
  assert.ok(!/SECRET|cccc1111|msg_|req_/.test(text), text);
  const { projects: [saved], ...rest } = w.saved();
  assert.deepEqual(Object.keys(rest).sort(), ['lately', 'places', 'read', 'since', 'vague', 'version', 'zones']);
  assert.deepEqual(saved.days, { '2026-12-16': { 'claude-code': [['claude-opus-5-6', 0, 0, 0, 50000, 0, 0, 0, 0]] } });
  assert.deepEqual(rest.lately.filter((l) => l.answers.length).map((l) => [l.tool, l.answers.map(([p, day, ids]) => [p, day, ids.map((id) => typeof id)])]), [['claude-code', [[saved.key, '2026-12-16', ['number']]]]]);
  assert.deepEqual(fs.readdirSync(w.dataDir), ['projects.json']);
  assert.ok(!w.logged.join().includes(w.home));
});

test('a file that is damaged is put aside, one of a newer version is left alone', async (t) => {
  const w = world(t);
  w.claude(w.repo('shop'), 1);
  fs.mkdirSync(w.dataDir, { recursive: true });
  fs.writeFileSync(w.file, '{"version":1,"projects":[{"key":1,"folder":"/x","days":{"2026');
  const p = await w.start();
  assert.deepEqual(w.spent(), { shop: 1 });
  p.stop();
  assert.equal(fs.readdirSync(w.dataDir).length, 2);
  assert.equal((await p.clear()).ok, true);
  assert.deepEqual(fs.readdirSync(w.dataDir), ['projects.json'], 'the damaged copy is deleted, too');
  p.configure({ ...w.settings, projects: false });
  fs.writeFileSync(w.file, '{"version":99,"x":1}');
  await w.start();
  assert.deepEqual(w.spent(), { shop: 1 });
  w.projects.stop();
  assert.equal(fs.readFileSync(w.file, 'utf8'), '{"version":99,"x":1}');
  // Nonsense in a file of this version does no harm.
  fs.writeFileSync(w.file, JSON.stringify({ version: 1, since: 'x', zones: [[0, 'Mars/Base'], 5], read: { codex: 'x' }, places: [[1], ['/a', '', 0, 77]], projects: [null, { key: 1, folder: 'rel' }, { key: 2, folder: '/ok', name: 5, budget: { amount: -1 }, days: { x: 1, '2026-12-16': { codex: [['m', 0, 0, 'x', 5], 'y'] } } }] }));
  await w.start();
  assert.deepEqual(Object.keys(w.spent()).sort(), ['ok', 'shop']);
});

test('two hundred projects', async (t) => {
  const w = world(t);
  for (let i = 0; i < 200; i += 1) {
    const dir = w.dir('dev', `team-${i % 20}`, `p${i}`);
    for (let k = 0; k < 10; k += 1) w.claude(dir, 0.1, { ts: NOON - (k % 5) * DAY, session: uuid() });
  }
  const begun = performance.now();
  await w.start();
  const read = performance.now() - begun;
  const at = performance.now();
  const { projects } = w.projects.list();
  const listed = performance.now() - at;
  assert.equal(projects.length, 200);
  assert.ok(projects.every((p) => Math.abs(p.month.spent - 1) < 1e-9));
  assert.deepEqual(new Set((await w.projects.targets()).map((p) => p.id)), new Set(projects.map((p) => p.id)), 'a prompt can start in every one');
  assert.ok(listed < 100, `list ${listed} ms`);
  assert.ok(read < 10_000, `reading ${read} ms`);
});
