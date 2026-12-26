// What pages get: lists, budgets, names, sessions that go on, and what happens when it is all switched off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { STOCK } from '../../src/shared/themes.js';
import { clean } from '../../src/projects/names.js';
import { claudeLine } from '../data/helpers.mjs';
import { DAY, HOUR, NOON, uuid, world } from './helpers.mjs';

const OFF = { ok: false, message: 'Projects are switched off in the settings.' };
const only = (w) => w.projects.list().projects[0];
const budgeted = (w, usd) => w.projects.set(only(w).id, { budget: usd });

test('switched off: nothing is read, nothing is written, every question has an answer', async (t) => {
  const w = world(t, { settings: { projects: false } });
  w.claude(w.repo('shop'), 1);
  const used = [];
  const p = await w.start({ recent: { folders: async () => { used.push('recent'); return []; } }, sessions: { list: () => { used.push('sessions'); return []; } } });
  const log = path.join(w.home, '.claude/projects');
  fs.chmodSync(log, 0o000);
  p.logsChanged();
  p.sessionsChanged();
  await p.look();
  assert.deepEqual(p.list(), { enabled: false, since: null, projects: [], kept: false });
  assert.equal(await p.get('p-1'), null);
  assert.deepEqual(await p.resume('p-1', 's-1'), OFF);
  assert.deepEqual(await p.open('p-1', 'folder'), OFF);
  assert.deepEqual(await p.set('p-1', { name: 'x' }), { ...OFF, project: null });
  assert.equal(await p.targets(), null);
  assert.equal(p.place('p-1'), null);
  assert.equal((await p.clear()).ok, true);
  p.stop();
  fs.chmodSync(log, 0o700);
  assert.equal(p.counts(), null);
  assert.deepEqual(used, []);
  assert.equal(fs.existsSync(w.dataDir), false);
  assert.deepEqual([w.logged, w.notes, w.opened], [[], [], []]);
});

test('switching off writes nothing more and says that something is kept; clear deletes it and does not bring it back', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 1);
  const p = await w.start();
  await budgeted(w, 30);
  const before = fs.readFileSync(w.file, 'utf8');
  w.claude(shop, 5);
  await p.look();
  w.change({ projects: false });
  p.stop();
  assert.equal(fs.readFileSync(w.file, 'utf8'), before);
  assert.deepEqual(p.list(), { enabled: false, since: null, projects: [], kept: true });
  p.start();
  w.change({ projects: true });
  await p.look();
  assert.deepEqual([w.spent().shop, only(w).budget], [6, 30], 'on again: the logs have what was missed');
  w.time += HOUR;
  const { ok, message } = await p.clear();
  assert.deepEqual([ok, message], [true, 'The project data was deleted. Counting starts again from now.']);
  await p.look();
  assert.deepEqual([p.list().projects, p.list().since], [[], w.time]);
  assert.ok(!fs.readFileSync(w.file, 'utf8').includes('shop'));
  p.stop();
  await w.start();
  assert.deepEqual(w.projects.list().projects, [], 'not after a restart either');
  w.time += HOUR;
  w.claude(shop, 2);
  await w.projects.look();
  assert.deepEqual([w.spent(), only(w).budget], [{ shop: 2 }, null]);
  w.change({ projects: false });
  assert.equal((await w.projects.clear()).message, 'The project data was deleted.');
  assert.deepEqual(fs.readdirSync(w.dataDir), []);
});

test('clear in the middle of a reading: what was being read does not come back', async (t) => {
  const w = world(t);
  for (let i = 0; i < 30; i += 1) w.claude(w.dir(`p${i}`), 1);
  const p = await w.start();
  w.claude(w.dir('late'), 1);
  w.time += HOUR;
  const running = p.look();
  await p.clear();
  await running;
  await p.look();
  p.stop();
  assert.deepEqual([p.list().projects, w.saved().projects], [[], []]);
});

test('names, colours, icons and budgets: automatic, set, taken back, refused', async (t) => {
  const w = world(t);
  w.claude(w.repo('shop'), 1);
  const p = await w.start();
  const auto = only(w);
  assert.ok(STOCK.includes(auto.color));
  assert.deepEqual(auto.own, { name: false, color: false, icon: false });
  const { ok, project } = await p.set(auto.id, { name: '  Pa\u202eypal\u200b\n x ', color: '#ABCDEF', icon: 'bolt', budget: 4 });
  assert.ok(ok && Array.isArray(project.resume));
  assert.deepEqual([project.name, project.color, project.icon, project.budget, project.own], ['Paypal x', '#abcdef', 'bolt', 4, { name: true, color: true, icon: true }]);
  assert.deepEqual([project.pct, project.status], [25, 'ok']);
  for (const bad of [{ name: 5 }, { color: 'red' }, { icon: '../x' }, { icon: 'Bolt' }, { budget: NaN }, { budget: '5' }, { folder: '/' }, { __proto__: null, key: 1 }]) {
    const r = await p.set(auto.id, bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.equal(r.project.name, 'Paypal x');
  }
  assert.equal((await p.set('p-0', { name: 'x' })).project, null);
  p.stop();
  await w.start();
  const next = only(w);
  assert.deepEqual([next.name, next.color, next.icon, next.budget], ['Paypal x', '#abcdef', 'bolt', 4]);
  const back = await w.projects.set(next.id, { name: ' \u200b ', color: null, icon: null, budget: 0 });
  assert.deepEqual([back.project.name, back.project.color, back.project.icon, back.project.budget, back.project.pct, back.project.status], ['shop', auto.color, null, null, null, null]);
});

test('hidden characters in the name of a folder, the same name twice, long names', async (t) => {
  const w = world(t);
  for (const f of ['a/x/shop', 'b/x/shop', 'c/shop', 'gpj\u202e.\u200bexe', `long-${'w'.repeat(200)}`, '\u200b']) w.claude(w.dir(...f.split('/')), 1);
  await w.start();
  const { projects } = w.projects.list();
  assert.deepEqual(projects.filter((p) => p.name === 'shop').map((p) => p.hint).sort(), ['a/x', 'b/x', 'c']);
  assert.ok(projects.some((p) => p.name === 'gpj.exe') && projects.some((p) => p.name === 'Folder without a name'));
  assert.ok(projects.every((p) => p.name.length <= 80 && !/[\p{Cc}\p{Cf}]/u.test(p.name + p.hint)));
  assert.equal(clean('a\tb\u2028c \u{1f468}\u200d\u{1f469}\u200d\u{1f467} \u2066x\u2069 \ud800', 40), 'a b c \u{1f468}\u200d\u{1f469}\u200d\u{1f467} x \ufffd');
  assert.equal(clean('e\u0301'.repeat(9), 5), `${'e\u0301'.repeat(4)}…`);
});

test('budget: one note at the threshold, one at the end, each once a month, none for what is old news', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 1);
  const p = await w.start();
  await budgeted(w, 10);
  const use = async (usd) => {
    w.time += 60_000;
    w.claude(shop, usd);
    await p.look();
    return w.notes.splice(0).map((m) => m.title);
  };
  assert.deepEqual(await use(6), []);
  w.time += 60_000;
  w.claude(shop, 1.5);
  await p.look();
  const [note] = w.notes.splice(0);
  assert.deepEqual([note.title, note.opens], ['shop: 85% of its budget used', `project:${only(w).id}`]);
  assert.match(note.body, /^About \$8\.50 of \$10\.00 this month\.$/);
  assert.equal(only(w).status, 'warn');
  assert.deepEqual(await use(0.5), []);
  assert.deepEqual(await use(2), ['shop: budget reached']);
  assert.deepEqual(await use(2), []);
  p.stop();
  await w.start();
  assert.deepEqual(w.notes, [], 'not again after a restart');
  // Setting a budget that is used up already, or another threshold, is no news.
  await budgeted(w, 12);
  await budgeted(w, 100);
  w.change({ warnAt: 5 });
  await w.projects.look();
  assert.deepEqual(w.notes, []);
  await budgeted(w, 10);
  // A new month, everything at once: only the more important one.
  w.time += 20 * DAY;
  w.claude(shop, 11);
  await w.projects.look();
  await w.projects.look();
  assert.deepEqual(w.notes.splice(0).map((m) => m.title), ['shop: budget reached']);
  // Switched off: remembered, not said later.
  w.time += 31 * DAY;
  w.change({ notifications: false });
  w.claude(shop, 20);
  await w.projects.look();
  w.change({ notifications: true });
  await w.projects.look();
  assert.deepEqual(w.notes, []);
});

test('money: the display currency, budgets in another one, plans, models without a price', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 5);
  w.claude(shop, 1, { model: 'somebody-elses-model-1' });
  const p = await w.start();
  await budgeted(w, 20);
  const { rate } = w.engine().engine.rates.fx.display({ currency: 'EUR' }, w.time);
  w.change({ currency: 'EUR' });
  const eur = only(w);
  assert.ok(Math.abs(eur.month.spent - 5 * rate) < 1e-9 && Math.abs(eur.budget - 20 * rate) < 0.006 && Math.abs(eur.pct - 25) < 0.05, JSON.stringify(eur));
  w.change({ currency: 'USD' });
  assert.equal(only(w).budget, 20, 'exact again');
  assert.equal(only(w).flat, false);
  w.change({ providers: w.settings.providers.map((x) => ({ ...x, plan: x.kind === 'claude-code' ? { name: 'Max', price: 100 } : null })) });
  assert.equal(only(w).flat, true);
  const full = await p.get(only(w).id);
  assert.deepEqual(full.byModel, [{ title: 'Claude Opus 5.6', spent: 5, tokens: 250_000 }, { title: 'Somebody Elses Model 1', spent: null, tokens: 50_000 }]);
  assert.deepEqual([full.tools, full.days.length, full.days.at(-1), full.days[0].spent], [['claude-code'], 30, { date: '2026-12-16', spent: 5 }, 0]);
});

test('what runs in a project: sessions, requests, the most urgent first, and none that nobody can place', async (t) => {
  const w = world(t);
  const [shop, site] = [w.repo('shop'), w.repo('site')];
  w.git(shop, 'worktree', 'add', '-q', '../tree');
  const thread = 'abcd1111-1111-4222-8333-444455556666';
  w.claude(shop, 1);
  w.claude(site, 1, { session: thread });
  const s = (id, state, folder, more) => ({ id, providerId: 'claude-code', project: folder && path.basename(folder), state, since: w.time - 1000, detail: null, folder, start: folder, requestId: null, ...more });
  w.sessions = [
    s('1', 'done', shop), s('2', 'working', path.join(w.home, 'tree')), s('3', 'working', w.dir('fresh')),
    s('request:r1', 'waiting', '', { requestId: 'r1', project: 'other', thread: 'abcd1111', detail: 'permission' }),
    s('request:r2', 'waiting', '', { requestId: 'r2', project: 'nobody', thread: '' }),
  ];
  const p = await w.start();
  p.list(); // asks where they are; the answer comes with the next news
  await new Promise((r) => { setTimeout(r, 100); });
  const by = Object.fromEntries(p.list().projects.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(by).sort(), ['fresh', 'shop', 'site'], 'a folder without any usage yet is there while something runs in it');
  assert.deepEqual([by.shop.activity, by.shop.sessions.map((x) => x.id), by.shop.requestId], ['working', ['2', '1'], null]);
  assert.deepEqual([by.site.activity, by.site.requestId, by.site.sessions[0]], ['waiting', 'r1', { id: 'request:r1', providerId: 'claude-code', state: 'waiting', since: w.time - 1000, detail: 'permission' }]);
  assert.ok(!JSON.stringify(p.list()).includes(w.home));
  w.sessions = [];
  assert.deepEqual(p.list().projects.map((x) => x.name).sort(), ['shop', 'site']);
});

test('news come at most once a second, and only when there are some', async (t) => {
  const w = world(t);
  w.claude(w.repo('shop'), 1);
  const p = await w.start();
  for (let i = 0; i < 20; i += 1) p.sessionsChanged();
  await new Promise((r) => { setTimeout(r, 60); });
  assert.equal(w.told.length, 1);
  for (let i = 0; i < 5; i += 1) {
    await p.set(only(w).id, { name: `n${i}` });
    await new Promise((r) => { setTimeout(r, 20); });
  }
  assert.equal(w.told.length, 1);
  await new Promise((r) => { setTimeout(r, 1100); });
  assert.deepEqual([w.told.length, w.told.at(-1).projects[0].name], [2, 'n4']);
});

test('the quick prompt uses the same ids and starts at the main checkout', async (t) => {
  const w = world(t);
  const shop = w.repo('dev', 'shop');
  w.git(shop, 'worktree', 'add', '-q', '../tree');
  w.claude(path.join(w.home, 'dev', 'tree'), 1);
  w.claude(w.dir('dev', 'shop', 'src'), 1, { ts: NOON - HOUR });
  w.codex(w.dir('notes'), 1, { ts: NOON - 2 * HOUR });
  w.log('.claude/projects/x/dddd1111-1111-4222-8333-444455556666.jsonl', [{ type: 'user', cwd: w.dir('silent') }], NOON - 3 * HOUR);
  const p = await w.start();
  const targets = await p.targets();
  assert.deepEqual(targets.map((x) => [x.name, x.hint, x.tools]), [['shop', 'dev', ['claude-code']], ['notes', '~', ['codex']], ['silent', '~', ['claude-code']]]);
  assert.ok(!JSON.stringify(targets).includes(w.home));
  assert.deepEqual(p.list().projects.map((x) => x.id), targets.slice(0, 2).map((x) => x.id));
  assert.deepEqual(p.place(targets[0].id), { folder: shop, name: 'shop' });
  assert.equal(p.place(shop), null);
  await p.set(targets[0].id, { name: 'My shop' });
  assert.deepEqual([(await p.targets())[0].name, p.place(targets[0].id).name], ['My shop', 'My shop']);
  p.stop();
  assert.equal(w.saved().projects.some((x) => x.folder.endsWith('silent')), false, 'only looked at: not kept');
});

test('open: folder, editor, terminal; a sample in the demo mode', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 1);
  const p = await w.start();
  const { id } = only(w);
  for (const how of ['folder', 'editor', 'terminal']) assert.equal((await p.open(id, how)).ok, true);
  assert.deepEqual(w.opened, ['openFolder', 'openEditor', 'shell'].map((k) => [k, { folder: shop, name: 'shop' }]));
  assert.equal((await p.open('p-1', 'folder')).ok, false);
  w.change({ mode: 'demo' });
  const samples = p.list();
  assert.ok(samples.enabled && samples.projects.length === 4 && !samples.projects.some((x) => x.id === id));
  const [sample] = samples.projects;
  const full = await p.get(sample.id);
  assert.ok(full.resume.length && full.days.length === 30 && full.byModel.length);
  assert.ok(Math.abs(full.days.reduce((a, d) => a + d.spent, 0) - full.month.spent) < 1e-6);
  assert.deepEqual((await p.set(sample.id, { name: 'Mine', budget: 7 })).project.budget, 7);
  assert.equal((await p.open(sample.id, 'folder')).ok, false);
  assert.equal((await p.resume(sample.id, full.resume[0].id)).ok, false);
  assert.equal(w.opened.length, 3);
  w.change({ mode: 'live' });
  await p.look();
  assert.deepEqual(w.spent(), { shop: 1 });
});

test('sessions: titles and times from the logs of each tool, newest first, helpers and other folders left out', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.git(shop, 'worktree', 'add', '-q', '../tree');
  const tree = path.join(w.home, 'tree');
  const other = w.repo('other');
  const line = (cwd, i) => claudeLine({ ts: NOON - i * HOUR, cwd, usage: { output_tokens: 50 } });
  const say = (cwd, content, more) => ({ type: 'user', cwd, message: { role: 'user', content }, ...more });
  const talk = (cwd, i, ...lines) => {
    const id = uuid();
    w.log(`.claude/projects/${cwd.replace(/[^A-Za-z0-9]/g, '-')}/${id}.jsonl`, [...lines, line(cwd, i)], NOON - i * HOUR);
    return id;
  };
  const first = talk(shop, 1, say(shop, 'x', { isMeta: true }), say(shop, '<command-name>/clear</command-name>'), say(shop, [{ type: 'text', text: 'Fix the\n\u202ecart ' }]));
  talk(tree, 2, say(tree, 'words'), { type: 'ai-title', aiTitle: 'Generated' }, { type: 'custom-title', customTitle: 'My own' }, { type: 'ai-title', aiTitle: 'Generated later' });
  talk(shop, 3, say(shop, 'words'), { type: 'padding', x: 'y'.repeat(600_000) }, { type: 'ai-title', aiTitle: 'At the end' });
  talk(shop, 4, say(shop, 'run by a program', { entrypoint: 'sdk-cli' }));
  talk(shop, 5, say(shop, 'helper', { isSidechain: true }));
  talk(other, 0, say(other, 'elsewhere'));
  w.log(`.claude/projects/${shop.replace(/[^A-Za-z0-9]/g, '-')}/agent-x.jsonl`, [say(shop, 'no id')]);
  const named = uuid();
  const at = new Date(NOON - 6 * HOUR).toISOString();
  const rollout = (id, more, text) => w.log(`.codex/sessions/2026/12/16/rollout-2026-12-16T06-00-00-${id}.jsonl`, [
    { timestamp: at, type: 'session_meta', payload: { id, cwd: shop, base_instructions: { text: 'i'.repeat(300_000) }, ...more } },
    { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
    ...(text ? [{ timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } }] : []),
  ], NOON - 6 * HOUR);
  rollout(named, {}, 'words');
  rollout(uuid(), { source: 'cli' }, 'Only words');
  rollout(uuid(), { source: 'exec' }, 'a script');
  rollout(uuid(), { source: { subagent: 'review' } }, 'a helper');
  rollout(uuid(), {}, null);
  w.log('.codex/session_index.jsonl', [{ id: named, thread_name: 'Old name' }, { id: named, thread_name: 'New name' }]);
  w.gemini(shop, 1, { ts: NOON - 7 * HOUR });
  const p = await w.start();
  const full = await p.get(p.list().projects.find((x) => x.name === 'shop').id);
  assert.deepEqual(full.resume.map((r) => [r.tool, r.title, (NOON - r.at) / HOUR]).sort((a, b) => a[2] - b[2] || (a[1] < b[1] ? -1 : 1)), [
    ['claude-code', 'Fix the cart', 1], ['claude-code', 'My own', 2], ['claude-code', 'At the end', 3], ['codex', 'New name', 6], ['codex', 'Only words', 6], ['gemini-cli', 'Sort the notes', 7],
  ]);
  assert.ok(full.resume.every((r) => r.resumable && !r.running && r.why === '' && /^s-/.test(r.id)));
  assert.ok(!JSON.stringify(full).includes(w.home) && !JSON.stringify(full).includes(first));
  assert.deepEqual((await p.get(full.id)).resume.map((r) => r.id), full.resume.map((r) => r.id), 'ids stay');

  // Going on: the real id, in the folder the session belongs to.
  for (const r of full.resume) assert.equal((await p.resume(full.id, r.id)).ok, true);
  const got = w.opened.map(([, x]) => [x.tool, x.folder, x.name]);
  assert.deepEqual(got.filter(([tool]) => tool === 'claude-code'), [['claude-code', shop, 'shop'], ['claude-code', tree, 'shop'], ['claude-code', shop, 'shop']]);
  assert.equal(w.opened[0][1].session, first);
  assert.ok(w.opened.every(([, x]) => /^[0-9a-f-]{36}$/.test(x.session)));
  // A second click finds it opened.
  const again = await p.resume(full.id, full.resume[0].id);
  assert.deepEqual([again.ok, w.opened.length], [false, 6]);
  assert.equal((await p.get(full.id)).resume[0].why, 'Was just opened');
  // Only what was named, and only for its project.
  const elsewhere = p.list().projects.find((x) => x.name === 'other');
  w.time += 2 * 60_000;
  assert.equal((await p.resume(elsewhere.id, full.resume[1].id)).ok, false);
  assert.equal((await p.resume(full.id, first)).ok, false);
  assert.equal(w.opened.length, 6);
});

test('a session that is open somewhere is never opened a second time', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  const [mine, thread, chat] = [uuid(), uuid(), uuid()];
  const say = { type: 'user', cwd: shop, message: { role: 'user', content: 'Hello' } };
  w.log(`.claude/projects/${shop.replace(/[^A-Za-z0-9]/g, '-')}/${mine}.jsonl`, [say, claudeLine({ ts: NOON, cwd: shop, usage: { output_tokens: 5 } })]);
  const rollout = w.log(`.codex/sessions/2026/12/16/rollout-2026-12-16T06-00-00-${thread}.jsonl`, [
    { timestamp: new Date(NOON).toISOString(), type: 'session_meta', payload: { id: thread, cwd: shop } }, { timestamp: new Date(NOON).toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'Hi' } }]);
  w.gemini(shop, 1, { session: chat, ts: NOON });
  const say2 = { status: 'free' };
  const up = [];
  const processes = {
    alive: (pid) => say2.status === 'busy' && pid === 4242, startedAt: async () => say2.begun ?? NOON - HOUR,
    openFiles: async () => (say2.status === 'unknown' ? null : say2.status === 'busy' ? [{ pid: 7, names: ['/x', rollout] }] : [{ pid: 7, names: ['/x'] }]),
    foldersOf: async () => (say2.status === 'unknown' ? null : say2.status === 'busy' ? [{ pid: 9, names: [shop] }] : []),
    appOf: async (pid) => (pid === 4242 ? { name: 'Ghostty', file: '/Applications/Ghostty.app' } : null),
  };
  fs.mkdirSync(path.join(w.home, '.claude/sessions'), { recursive: true });
  fs.writeFileSync(path.join(w.home, '.claude/sessions/4242.json'), JSON.stringify({ pid: 4242, sessionId: mine, cwd: shop, startedAt: NOON, status: 'idle' }));
  const p = await w.start({ processes, platform: 'darwin', open: { bringUp: async (a) => { up.push(a.file); return true; } } });
  const { id } = only(w);
  const look = async () => Object.fromEntries((await p.get(id)).resume.map((r) => [r.tool, r]));
  const free = await look();
  assert.deepEqual(Object.values(free).map((r) => r.resumable), [true, true, true]);

  // Opened in the meantime: asked again right before.
  say2.status = 'busy';
  assert.deepEqual(await p.resume(id, free['claude-code'].id), { ok: true, message: 'It is still open in Ghostty.' });
  assert.deepEqual(await p.resume(id, free.codex.id), { ok: false, message: 'Still open somewhere else. Go on there, or close it first.' });
  assert.equal((await p.resume(id, free['gemini-cli'].id)).ok, false);
  assert.deepEqual([w.opened, up], [[], ['/Applications/Ghostty.app']]);
  const busy = await look();
  assert.deepEqual(['claude-code', 'codex', 'gemini-cli'].map((k) => [busy[k].running, busy[k].resumable, busy[k].why]), [
    [true, false, 'Still open in Ghostty'], [true, false, 'Still open somewhere else'], [false, false, 'Gemini CLI may still have it open']]);
  // A server in node that was started after the last word cannot have the session open.
  say2.begun = NOON + HOUR;
  assert.equal((await look())['gemini-cli'].resumable, true);
  // When it cannot be known, nothing is opened.
  say2.status = 'unknown';
  const unsure = await look();
  assert.deepEqual([unsure.codex.resumable, unsure['gemini-cli'].resumable], [false, false]);
  assert.equal((await p.resume(id, unsure.codex.id)).ok, false);
  assert.deepEqual(w.opened, []);
  // Two clicks at once open one terminal.
  say2.status = 'free';
  const both = await Promise.all([p.resume(id, unsure.codex.id), p.resume(id, unsure.codex.id)]);
  assert.deepEqual([both.map((r) => r.ok), w.opened.length], [[true, false], 1]);
});
