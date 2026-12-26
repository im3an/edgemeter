// What a download, a damaged file or bad luck may do to projects: nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQuickActions } from '../../src/main/quick-actions.js';
import { clean } from '../../src/projects/names.js';
import { claudeLine } from '../data/helpers.mjs';
import { DAY, HOUR, NOON, uuid, world } from './helpers.mjs';

const logDir = (folder) => `.claude/projects/${folder.replace(/[^A-Za-z0-9]/g, '-')}`;
const say = (cwd, content) => ({ type: 'user', cwd, message: { role: 'user', content } });
const one = (w, name) => w.projects.list().projects.find((p) => p.name === name);
/** A session with something said in it. */
function talk(w, cwd, title, { at = w.time, start = cwd } = {}) {
  const id = uuid();
  w.log(`${logDir(start)}/${id}.jsonl`, [say(cwd, title), claudeLine({ ts: at, cwd, usage: { output_tokens: 50_000 } })], at);
  return id;
}

test('a session whose folder is gone is not taken up somewhere else', async (t) => {
  const w = world(t, { time: NOON });
  const app = w.repo('dev', 'app');
  const tree = path.join(app, '.claude/worktrees/fix');
  w.git(app, 'worktree', 'add', '-q', tree);
  talk(w, tree, 'in the worktree');
  talk(w, w.dir('dev/app/packages/x'), 'in the package');
  w.log(path.relative(w.home, w.codex(path.join(app, 'packages/x'))), [{ timestamp: new Date(NOON).toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'codex in the package' } }]);
  talk(w, app, 'in the project');
  w.time += HOUR;
  await w.start();
  w.git(app, 'worktree', 'remove', '--force', tree);
  fs.rmSync(path.join(app, 'packages'), { recursive: true });
  const state = async () => Object.fromEntries((await w.projects.get(one(w, w.projects.list().projects[0].name).id)).resume.map((r) => [r.title, [r.resumable, r.why]]));
  const gone = [false, 'Its folder is not there any more'];
  assert.deepEqual(await state(), { 'in the worktree': gone, 'in the package': gone, 'codex in the package': gone, 'in the project': [true, ''] });
  for (const r of (await w.projects.get(w.projects.list().projects[0].id)).resume.filter((x) => !x.resumable)) {
    assert.deepEqual(await w.projects.resume(w.projects.list().projects[0].id, r.id), { ok: false, message: 'Its folder is not there any more.' });
  }
  assert.deepEqual(w.opened, []);

  // The project gets another name: the same place in the new one, if there is such a place.
  w.dir('dev/app/packages/x');
  fs.renameSync(app, path.join(w.home, 'dev', 'shop'));
  w.time += 5 * 60_000;
  w.claude(path.join(w.home, 'dev', 'shop'), 1, { session: uuid(), start: '/x' });
  await w.projects.look();
  const { 'Session without a title': _new, ...rest } = await state();
  assert.deepEqual(rest, { 'in the worktree': gone, 'in the package': [true, ''], 'codex in the package': [true, ''], 'in the project': [true, ''] });
  const { id, resume } = await w.projects.get(one(w, 'shop').id);
  for (const r of resume.filter((x) => x.resumable && !/without/.test(x.title))) assert.equal((await w.projects.resume(id, r.id)).ok, true);
  assert.deepEqual(w.opened.map(([, x]) => path.relative(w.home, x.folder)).sort(), ['dev/shop', 'dev/shop/packages/x', 'dev/shop/packages/x']);

  // It becomes part of a repository around it, and is deleted: that is no new name for it.
  const x = world(t);
  const part = x.dir('mono', 'part');
  talk(x, part, 'in the part');
  x.claude(x.dir('mono', 'rest'), 1);
  x.time += HOUR;
  await x.start({ every: 60_000 });
  x.git(x.dir('mono'), 'init', '-q');
  await x.pass(5 * 60_000);
  fs.rmSync(part, { recursive: true });
  const { resume: [r] } = await x.projects.get(one(x, 'mono').id);
  assert.deepEqual([r.title, r.resumable, r.why], ['in the part', ...gone]);
});

test('a fork counts nothing twice: not while running, not after a restart, not when the first log is gone', async (t) => {
  const w = world(t);
  const work = w.dir('work');
  const a = w.dir('work', 'a');
  w.claude(work, 1, { session: uuid() });
  const session = uuid();
  const log = w.claude(a, 10, { session, sessionId: session });
  await w.start();
  assert.deepEqual(w.spent(), { a: 10, work: 1 });
  w.time += HOUR;
  // Taken up as a fork in the folder above. Nothing in the copy says so here.
  const fork = path.join(w.home, logDir(work), `${uuid()}.jsonl`);
  fs.copyFileSync(log, fork);
  const again = async (what) => {
    w.projects.stop();
    await w.start();
    assert.deepEqual(w.spent(), { a: 10, work: 1 }, what);
    assert.equal(w.saved().projects.reduce((n, p) => n + Object.keys(p.days).length, 0), 2);
  };
  await w.projects.look();
  assert.deepEqual(w.spent(), { a: 10, work: 1 }, 'copied');
  await again('after a restart');
  await again('after another one');
  fs.rmSync(log);
  await again('only the copy is left');
  w.time += DAY;
  await again('the next day');
  w.claude(work, 2, { session: uuid() });
  await w.projects.look();
  assert.deepEqual(w.spent(), { a: 10, work: 3 });

  // Never read before: the logs say themselves which one is the copy, whatever they are called and whenever they were made.
  for (const mark of [{ forkedFrom: { sessionId: 'x', messageUuid: 'y' } }, {}]) {
    const x = world(t);
    const [up, sub] = [x.dir('work'), x.dir('work', 'a')];
    const first = uuid();
    const copy = `${uuid().replace(/^0/, 'f')}`;
    const line = (more) => claudeLine({ id: 'msg_same', ts: x.time, cwd: sub, usage: { output_tokens: 500_000 }, ...more });
    x.log(`${logDir(up)}/${copy}.jsonl`, [line(mark.forkedFrom ? { sessionId: copy, ...mark } : { sessionId: first })], x.time - HOUR);
    x.log(`${logDir(sub)}/${first}.jsonl`, [line({ sessionId: first })], x.time);
    await x.start();
    assert.deepEqual(x.spent(), { a: 10 }, JSON.stringify(mark));
  }
});

test('work after a log was deleted is added to what was kept; projects that are put together keep all of it', async (t) => {
  const w = world(t);
  const shop = w.dir('mono', 'shop');
  const log = w.claude(shop, 10, { session: uuid() });
  await w.start();
  w.projects.stop();
  fs.rmSync(log);
  w.time += HOUR;
  w.claude(shop, 4, { session: uuid() });
  w.claude(w.dir('mono', 'api'), 5, { session: uuid() });
  await w.start({ every: 60_000 });
  assert.deepEqual(w.spent(), { shop: 14, api: 5 });
  w.git(w.dir('mono'), 'init', '-q');
  await w.pass(HOUR);
  assert.deepEqual(w.spent(), { mono: 19 });
  w.claude(shop, 1, { session: uuid() });
  await w.projects.look();
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(w.spent(), { mono: 20 });
    w.projects.stop();
    await w.start();
  }
});

test('a tool that is switched off keeps what it needs to be read again', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  const log = w.claude(shop, 3, { session: uuid() });
  const providers = (on) => w.settings.providers.map((p) => (p.kind === 'claude-code' ? { ...p, enabled: on } : p));
  await w.start();
  w.projects.stop();
  w.change({ providers: providers(false) });
  await w.start();
  w.projects.stop();
  fs.rmSync(log);
  w.claude(shop, 2, { session: uuid() });
  w.change({ providers: providers(true) });
  await w.start();
  assert.deepEqual(w.spent(), { shop: 5 });
});

test('named pipes where files should be do not hold up the app', () => {
  // In a program of its own: without the fix it would never end.
  const script = `
    import { execFileSync } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
    import { world, uuid } from ${JSON.stringify(new URL('./helpers.mjs', import.meta.url).href)};
    const w = world({ after() {} });
    const pipe = (f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); execFileSync('mkfifo', [f]); };
    const good = w.repo('good'); w.claude(good, 1); w.codex(good, 1);
    for (let i = 0; i < 6; i += 1) {
      const lib = w.dir('lib' + i); w.dir('lib' + i, 'x'); fs.writeFileSync(lib + '/.git', 'gitdir: x'); pipe(lib + '/x/commondir'); w.claude(lib, 1, { session: uuid() });
      w.gemini(good, 1, { name: 'g' + i }); fs.rmSync(w.home + '/.gemini/tmp/g' + i + '/.project_root'); pipe(w.home + '/.gemini/tmp/g' + i + '/.project_root');
    }
    fs.writeFileSync(w.dir('big') + '/.git', 'gitdir: ' + 'x'.repeat(100_000)); w.claude(w.dir('big'), 1, { session: uuid() });
    pipe(w.home + '/.codex/session_index.jsonl');
    const p = await w.start(); await p.targets(); const d = await p.get(p.list().projects.find((x) => x.name === 'good').id);
    await fs.promises.stat('/');
    console.log(JSON.stringify([w.spent(), d.resume.length]));
    fs.rmSync(w.home, { recursive: true, force: true }); process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { timeout: 15_000, killSignal: 'SIGKILL', encoding: 'utf8', cwd: path.dirname(fileURLToPath(import.meta.url)) });
  assert.equal(r.signal, null, 'it hangs');
  assert.deepEqual(JSON.parse(r.stdout), [{ good: 2, lib0: 1, lib1: 1, lib2: 1, lib3: 1, lib4: 1, lib5: 1, big: 1 }, 1], r.stderr);
});

test('a forged .git file moves nothing to another project and offers no other folder', async (t) => {
  const w = world(t);
  const victim = w.repo('dev', 'real');
  w.git(victim, 'worktree', 'add', '-q', path.join(w.home, 'dev', 'tree'));
  const ssh = w.dir('.ssh');
  const forge = (name, gitdir, files = {}) => {
    const dir = w.dir('Downloads', name);
    fs.writeFileSync(path.join(dir, '.git'), `gitdir: ${gitdir}\n`);
    for (const [f, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    return dir;
  };
  const back = path.join(w.home, 'Downloads');
  const forged = [
    forge('one', 'x', { 'x/commondir': `${victim}/.git`, 'x/gitdir': `${back}/one/.git` }),
    forge('two', 'x', { 'x/commondir': ssh, 'x/gitdir': `${back}/two/.git` }),
    forge('three', `${victim}/.git/worktrees/tree`), // a real one, but that of another folder
    forge('four', 'worktrees/x', { 'worktrees/x/commondir': ssh, 'worktrees/x/gitdir': `${back}/four/.git`, HEAD: 'x' }),
    forge('five', 'x/.git/worktrees/y', { 'x/.git/worktrees/y/commondir': '../..', 'x/.git/worktrees/y/gitdir': `${back}/five/.git` }), // no HEAD
    path.join(w.dir('Downloads', 'six')), // a link to the .git of the real worktree
  ];
  fs.symlinkSync(path.join(w.home, 'dev', 'tree', '.git'), path.join(forged[5], '.git'));
  w.claude(victim, 1);
  w.claude(path.join(w.home, 'dev', 'tree'), 1);
  for (const f of forged) w.claude(f, 2, { session: uuid() });
  await w.start({ every: 60_000 });
  const right = { real: 2, one: 2, two: 2, three: 2, four: 2, five: 2, six: 2 };
  assert.deepEqual(w.spent(), right);
  const targets = await w.projects.targets();
  assert.deepEqual(targets.map((x) => path.relative(w.home, w.projects.place(x.id).folder)).sort(), [...forged.map((f) => path.relative(w.home, f)), 'dev/real'].sort());

  // The same for a folder that is a project already.
  const later = w.dir('Downloads', 'later');
  w.claude(later, 2, { session: uuid() });
  await w.projects.look();
  forge('later', 'x', { 'x/commondir': `${victim}/.git`, 'x/gitdir': `${later}/.git` });
  await w.pass(HOUR);
  assert.deepEqual(w.spent(), { ...right, later: 2 });
});

test('two folders with one log folder: each project shows its own sessions', async (t) => {
  const w = world(t);
  const [dash, dot] = [w.repo('dev', 'my-app'), w.repo('dev', 'my.app')];
  talk(w, dash, 'first of my-app', { at: NOON });
  talk(w, dot, 'secret of my.app', { at: NOON + 1000 });
  talk(w, dash, 'second of my-app', { at: NOON + 2000 });
  w.time += HOUR;
  await w.start();
  const titles = async (name) => (await w.projects.get(one(w, name).id)).resume.map((r) => r.title);
  assert.deepEqual([await titles('my-app'), await titles('my.app')], [['second of my-app', 'first of my-app'], ['secret of my.app']]);
});

test('worktrees of a bare repository: a prompt starts in the worktree, never in the data of git', async (t) => {
  const w = world(t);
  const bare = path.join(w.home, 'dev', 'proj.git');
  execFileSync('git', ['clone', '-q', '--bare', w.repo('source'), bare]);
  const tree = path.join(w.dir('dev', 'proj'), 'feature');
  w.git(bare, 'worktree', 'add', '-q', tree);
  w.claude(tree, 1);
  await w.start();
  const targets = await w.projects.targets();
  assert.deepEqual([w.spent(), targets.map((x) => w.projects.place(x.id).folder)], [{ feature: 1 }, [tree]]);
});

test('times that cannot be do not stop the counting', async (t) => {
  for (const ts of ['+275760-09-13T00:00:00.000Z', '9999-01-01T00:00:00Z', 8.7e15, 1e300, -1]) {
    const w = world(t);
    const shop = w.repo('shop');
    const f = w.claude(shop, 1, { session: uuid() });
    w.log(path.relative(w.home, f), [{ ...claudeLine({ cwd: shop, usage: { output_tokens: 1e6 } }), timestamp: ts }]);
    w.claude(shop, 2, { session: uuid(), ts: w.time - 1000 });
    await w.start();
    assert.deepEqual([w.spent(), w.logged], [{ shop: 3 }, []], String(ts));
    w.projects.stop();
    await w.start();
    assert.deepEqual([w.spent(), w.saved().projects.flatMap((p) => Object.keys(p.days))], [{ shop: 3 }, ['2026-12-16']], String(ts));
  }
});

test('names of tools nobody knows in the file are left out, and it can be saved again', async (t) => {
  const w = world(t);
  w.claude(w.repo('shop'), 1);
  await w.start();
  w.projects.stop();
  const text = fs.readFileSync(w.file, 'utf8');
  const row = '[["m",0,0,1,1,1,1,1,1]]';
  fs.writeFileSync(w.file, text.replace('"claude-code":[[', `"__proto__":${row},"constructor":${row},"other":${row},"claude-code":[[`)
    .replace('"read":{', '"read":{"__proto__":5,"other":5,').replace('"lately":[', '"lately":[{"tool":"__proto__","from":0,"answers":[]},5,{"tool":"codex","from":0,"answers":[["__proto__","2026-12-16",[1]],[1,"x",[1]],7]},'));
  const p = await w.start();
  assert.equal((await p.set(one(w, 'shop').id, { budget: 5 })).ok, true);
  assert.deepEqual([w.spent(), w.logged], [{ shop: 1 }, []]);
  assert.ok(!/__proto__|constructor|other/.test(fs.readFileSync(w.file, 'utf8')));
});

test('a folder that was swapped for a link is not opened; one in a home behind a link is', async (t) => {
  const w = world(t);
  const app = w.repo('dev', 'app');
  w.claude(app, 1);
  const calls = [];
  const quick = createQuickActions({
    home: w.home, getSettings: () => w.settings, Menu: {}, platform: 'darwin', shell: { openPath: async (x) => { calls.push(['path', x]); return ''; }, showItemInFolder: (x) => calls.push(['show', x]) },
    execFile: (file, args, o, cb) => { calls.push([file, ...args]); cb(null, ''); },
  });
  const p = await w.start({ open: quick });
  const { id } = one(w, 'app');
  assert.deepEqual(await p.open(id, 'folder'), { ok: true, message: 'Opened app.' });
  assert.deepEqual(calls.splice(0), [['/usr/bin/open', '-a', '/System/Library/CoreServices/Finder.app', app]]);
  fs.renameSync(app, `${app}-old`);
  fs.symlinkSync(w.dir('dev', 'Evil.app'), app);
  for (const how of ['folder', 'editor', 'terminal']) assert.equal((await p.open(id, how)).ok, false, how);
  assert.deepEqual([calls, w.opened], [[], []]);

  const x = world(t);
  const link = `${x.home}-link`;
  fs.symlinkSync(x.home, link);
  t.after(() => fs.rmSync(link));
  const shop = x.repo('shop');
  x.claude(path.join(link, 'shop'), 1);
  const q = await x.start({ home: link });
  for (const how of ['folder', 'terminal']) assert.equal((await q.open(one(x, 'shop').id, how)).ok, true, how);
  assert.deepEqual(x.opened.map(([, what]) => what.folder), [shop, shop]);
});

test('switching off and on does not forget what was just opened', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.dir('.claude/sessions'); // with a register, so that a session is not taken for open because its log is young
  talk(w, shop, 'x');
  let open = false;
  const p = await w.start({ processes: { alive: () => open, startedAt: async () => NOON - HOUR, openFiles: async () => [], foldersOf: async () => [], appOf: async () => null }, platform: 'darwin' });
  const go = async () => {
    const { id, resume: [r] } = await p.get(p.list().projects[0].id);
    return [r.why, (await p.resume(id, r.id)).ok];
  };
  assert.deepEqual(await go(), ['', true]);
  assert.deepEqual(await go(), ['Was just opened', false]);
  w.change({ projects: false });
  w.change({ projects: true });
  await p.look();
  assert.deepEqual(await go(), ['Was just opened', false]);
  await p.clear();
  w.time += 2 * 60_000;
  w.claude(shop, 1, { session: uuid() });
  await p.look();
  const named = async () => (await p.get(p.list().projects[0].id)).resume.find((r) => r.title === 'x');
  assert.equal((await named()).why, 'Was just opened', 'a terminal may take its time');
  // Once it has been seen, it is known when it is closed.
  const session = w.opened[0][1].session;
  fs.writeFileSync(path.join(w.home, '.claude/sessions/4242.json'), JSON.stringify({ pid: 4242, sessionId: session, cwd: shop, startedAt: NOON, status: 'idle' }));
  open = true;
  w.time += 5000;
  assert.equal((await named()).running, true);
  open = false;
  w.time += 5000;
  assert.equal((await named()).resumable, true);
  assert.equal(w.opened.length, 1);
});

test('a title as long as a book does not hold up the app', () => {
  const begun = performance.now();
  for (const text of ['a \u202e\u200d', 'e\u0301', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467} ', ' ', '\u200b']) assert.ok(clean(text.repeat(2_000_000), 120).length < 1000);
  assert.ok(performance.now() - begun < 150, `${performance.now() - begun} ms`);
});

test('what is left of damaged files can be deleted', async (t) => {
  const w = world(t);
  w.claude(w.repo('client'), 1);
  await w.start();
  w.projects.stop();
  w.projects.configure({ ...w.settings, projects: false });
  for (const name of ['projects.corrupt-12.json', 'projects.json.123.abcd1234.tmp']) {
    for (const f of fs.readdirSync(w.dataDir)) fs.rmSync(path.join(w.dataDir, f));
    fs.writeFileSync(path.join(w.dataDir, name), 'client');
    w.change({ projects: false });
    assert.equal(w.projects.list().kept, true, name);
    assert.equal((await w.projects.clear()).ok, true);
    assert.deepEqual([w.projects.list().kept, fs.readdirSync(w.dataDir)], [false, []]);
  }
});

test('a budget is reached at 100 %, not shortly before', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 7.96);
  const p = await w.start();
  await p.set(one(w, 'shop').id, { budget: 10 });
  const state = async (more) => {
    if (more) w.claude(shop, more);
    await p.look();
    return [one(w, 'shop').status, w.notes.splice(0).map((n) => n.title)];
  };
  assert.deepEqual(await state(), ['ok', []]);
  assert.deepEqual(await state(2), ['warn', ['shop: 99% of its budget used']]);
  assert.deepEqual(await state(0.04), ['over', ['shop: budget reached']]);
});

test('a clock that was ahead: right numbers as soon as it is right again, whether EdgeMeter ran meanwhile or not', async (t) => {
  for (const ahead of [3 * DAY, 400 * DAY]) {
    for (const restart of [true, false]) {
      const what = `${ahead / DAY} days, ${restart ? 'with' : 'without'} restarts`;
      const w = world(t, { time: NOON - 9 * DAY });
      const shop = w.repo('shop');
      const go = async () => {
        if (restart) {
          w.projects.stop();
          await w.start({ every: 60_000 });
        }
        await w.projects.look();
        await w.projects.look();
      };
      w.claude(shop, 1, { session: uuid() });
      w.time += DAY;
      w.claude(shop, 1, { session: uuid() });
      await w.start({ every: 60_000 });
      w.time += ahead;
      w.claude(shop, 100, { session: uuid() });
      await go();
      w.time -= ahead;
      await go();
      const early = ahead < 9 * DAY ? 100 : 0; // the usage of that time stays on the days the logs say
      assert.deepEqual(w.spent(), { shop: 2 + early }, what);
      for (let d = 1; d < 6; d += 1) {
        w.time += DAY;
        w.claude(shop, 5, { session: uuid() });
        w.codex(shop, 5);
        await go();
        assert.deepEqual(w.spent(), { shop: 2 + early + 10 * d }, `${what}, day ${d}`);
        assert.equal(w.spent('today').shop, 10 + (early && d === 3 ? 100 : 0), `${what}, day ${d}`);
        assert.ok(one(w, 'shop').lastUsed <= w.time);
      }
      w.projects.stop();
    }
  }
});

test('times to come in the file, or a clock that is not set yet, stop nothing and delete nothing', async (t) => {
  const w = world(t);
  const shop = w.repo('shop');
  w.claude(shop, 2, { session: uuid() });
  await w.start();
  w.projects.stop();
  const good = w.saved();
  const later = w.time + 900 * DAY;
  const damage = {
    from: (d) => { d.lately[0].from = later; }, all: (d) => { for (const l of d.lately) l.from = 1e300; },
    read: (d) => { d.read['claude-code'] = later; }, since: (d) => { d.since = later; }, zones: (d) => { d.zones = [[0, 'UTC'], [later, 'Asia/Tokyo']]; },
    places: (d) => { for (const p of d.places) { p[2] = later; p[4] = later; } }, used: (d) => { d.projects[0].lastUsed = later; },
    told: (d) => { d.projects[0].budget = { amount: 10, currency: 'USD', rate: 1 }; d.projects[0].told = { month: '2029-01', warnAt: 80, warn: true, over: true }; },
  };
  for (const [name, change] of Object.entries(damage)) {
    const data = structuredClone(good);
    change(data);
    fs.writeFileSync(w.file, JSON.stringify(data));
    w.notes.length = 0;
    await w.start();
    assert.deepEqual(w.spent(), { shop: 2 }, name);
    w.time += 1000;
    const log = w.claude(shop, 7, { session: uuid() });
    await w.projects.look();
    assert.deepEqual([w.spent(), one(w, 'shop').lastUsed <= w.time], [{ shop: 9 }, true], name);
    w.projects.stop();
    const { since, read, lately, zones, places, projects } = w.saved();
    const times = [since, ...Object.values(read), ...lately.map((l) => l.from), ...zones.map((z) => z[0]), ...places.flatMap((p) => [p[2], p[4]]), ...projects.map((p) => p.lastUsed)];
    assert.ok(times.every((x) => x <= w.time), name);
    assert.deepEqual(w.notes.map((n) => n.title), name === 'told' ? ['shop: 90% of its budget used'] : [], name);
    fs.rmSync(log);
  }

  fs.writeFileSync(w.file, JSON.stringify(good));
  const right = w.time;
  w.time = Date.UTC(2001, 0, 1, 12);
  await w.start();
  await w.projects.look();
  w.projects.stop();
  assert.deepEqual([w.saved().projects[0].days, w.saved().since, w.saved().lately], [good.projects[0].days, good.since, good.lately]);
  w.time = right;
  await w.start();
  assert.deepEqual(w.spent(), { shop: 2 });
});

test('a session never starts in the folder of another project', async (t) => {
  const w = world(t);
  const app = w.repo('dev', 'app');
  const shop = path.join(w.home, 'dev', 'shop');
  talk(w, app, 'old talk');
  w.time += HOUR;
  await w.start({ every: 60_000 });
  fs.renameSync(app, shop);
  w.time += HOUR;
  w.claude(shop, 1, { session: uuid() });
  await w.pass(HOUR);
  // Days later something else is made where it was.
  w.time += 6 * DAY;
  w.repo('dev', 'app');
  talk(w, app, 'new talk');
  await w.pass(HOUR);
  await w.pass(HOUR);
  const titled = async (project, title) => (await w.projects.get(one(w, project).id)).resume.find((r) => r.title === title);
  assert.deepEqual([(await titled('shop', 'old talk')).resumable, await titled('app', 'old talk'), (await titled('app', 'new talk')).resumable], [true, undefined, true]);
  assert.equal((await w.projects.resume(one(w, 'shop').id, (await titled('shop', 'old talk')).id)).ok, true);
  assert.equal((await w.projects.resume(one(w, 'app').id, (await titled('app', 'new talk')).id)).ok, true);
  assert.deepEqual(w.opened.splice(0).map(([, x]) => x.folder), [shop, app]);

  // After the list was read, a link to another project takes the place of the folder.
  const x = world(t);
  const [mine, other] = [x.repo('dev', 'app'), x.repo('dev', 'other')];
  talk(x, mine, 'x');
  x.log(path.relative(x.home, x.codex(mine)), [{ timestamp: new Date(NOON).toISOString(), type: 'event_msg', payload: { type: 'user_message', message: 'y' } }]);
  x.time += HOUR;
  await x.start();
  const { id, resume } = await x.projects.get(one(x, 'app').id);
  assert.deepEqual(resume.map((r) => r.resumable), [true, true]);
  fs.renameSync(mine, `${mine}-old`);
  fs.symlinkSync(other, mine);
  for (const r of resume) assert.deepEqual(await x.projects.resume(id, r.id), { ok: false, message: 'Its folder is not there any more.' });
  assert.deepEqual(x.opened, []);
});
