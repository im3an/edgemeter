import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MCP, until, uuid } from './fake.mjs';
import { connected, on, setup } from './setup.mjs';

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const mcpCalls = (fake) => fake.calls.filter((c) => c.host === MCP).length;

test('from queued to a finished file, by itself', async (t) => {
  let changes = 0;
  const { h, fake } = await connected(t, { onChange: () => { changes += 1; } });
  await until(() => fake.tools.includes('show_generations'));
  assert.deepEqual([h.view().making, h.view().results], [[], []]);
  fake.items = [fake.made(1, 'queued')];
  const [job] = await until(() => h.view().making.length && h.view().making);
  assert.deepEqual({ ...job, since: 0 }, { id: uuid(1), type: 'image', model: 'nano_banana_3', title: 'Nano Banana 3', since: 0, state: 'queued', expect: null });
  assert.ok(Math.abs(job.since - Date.now()) < 2500);
  fake.items = [{ ...fake.finished(1), createdAt: fake.items[0].createdAt }];
  fake.credits = 1830;
  const result = await until(() => h.view().results.find((r) => r.ready));
  assert.deepEqual([h.view().making.length, result.state, result.live, result.message], [0, 'done', true, '']);
  assert.match(result.thumb, /^edge:\/\/app\/media\/[\w-]{24}$/);
  assert.equal(h.media(result.thumb.split('/').pop()).type, 'image/png');
  assert.ok(fs.existsSync(h.file(result.id)));
  await until(() => h.view().credits.left === 1830);
  assert.equal(h.view().credits.of, 1840);
  assert.doesNotMatch(JSON.stringify(h.view()), /https|media\.example|\/files\//);
  assert.ok(changes > 3);
});

test('credits: top-up, refund, a number of the user', async (t) => {
  const { h, fake } = await connected(t, { timing: { balance: 0 } });
  const see = async (credits) => {
    fake.credits = credits;
    await h.refresh();
    return [h.view().credits.left, h.view().credits.of];
  };
  assert.deepEqual(await see(1740), [1740, 1840]);
  assert.deepEqual(await see(1790), [1790, 1840], 'a refund');
  assert.deepEqual(await see(100), [100, 1840]);
  assert.deepEqual(await see(1100), [1100, 1100], 'a new, smaller month');
  assert.deepEqual(await see(5000), [5000, 5000]);
  h.configure(on({ credits: 6000 }));
  assert.equal(h.view().credits.of, 6000);
  h.configure(on({ credits: 'x' }));
  assert.equal(h.view().credits.of, 5000);
  fake.credits = 0;
  await h.refresh();
  assert.equal(h.view().credits.left, 0);
});

test('silence while the ring is off or the Mac is away', async (t) => {
  let away = false;
  const { h, fake } = await connected(t, { isAway: () => away });
  await until(() => fake.tools.includes('show_generations'));
  away = true;
  await sleep(60);
  let before = mcpCalls(fake);
  await sleep(100);
  assert.equal(mcpCalls(fake), before);
  away = false;
  await until(() => mcpCalls(fake) > before);
  h.configure({ providers: [{ kind: 'higgsfield', enabled: false }] });
  await sleep(40);
  before = mcpCalls(fake);
  await h.refresh();
  await sleep(100);
  assert.equal(mcpCalls(fake), before);
  h.configure(on());
  await until(() => mcpCalls(fake) > before);
  await h.stop();
  await sleep(40);
  before = mcpCalls(fake);
  await sleep(100);
  assert.equal(mcpCalls(fake), before);
});

test('trouble: slower, with a sentence, and what was known stays', async (t) => {
  const { h, fake } = await connected(t);
  fake.items = [fake.finished(1)];
  await until(() => h.view().results[0]?.ready);
  fake.intercept = ({ host }) => (host === MCP ? { status: 503 } : undefined);
  await until(() => h.status().message);
  assert.deepEqual(h.status(), { state: 'on', message: 'Higgsfield cannot be reached at the moment.', host: 'higgsfield.ai' });
  await sleep(250);
  const before = mcpCalls(fake);
  await sleep(200);
  assert.ok(mcpCalls(fake) - before <= 2, 'backs off');
  assert.equal(h.view().results.length, 1);
  assert.equal(h.view().credits.left, 1840);
  fake.intercept = null;
  await h.refresh();
  assert.equal(h.status().message, '');

  fake.intercept = ({ host }) => (host === MCP ? { status: 429, headers: { 'retry-after': '60' } } : undefined);
  await h.refresh();
  assert.match(h.status().message, /asked for a pause/);
  const paused = mcpCalls(fake);
  await h.refresh();
  await sleep(100);
  assert.equal(mcpCalls(fake), paused, 'not even by hand');
});

test('a dead sign-in: broken, also after a restart; signing in again helps', async (t) => {
  const { h, fake, make } = await connected(t);
  fake.items = [fake.finished(1)];
  await until(() => h.view().results[0]?.ready);
  fake.access.clear();
  fake.refreshTokens.clear();
  await until(() => h.status().state === 'broken');
  assert.match(h.status().message, /Sign in again/);
  assert.equal(h.view().results.length, 1);
  await h.stop();
  const next = make();
  next.configure(on());
  next.start();
  assert.equal(next.status().state, 'broken');
  assert.equal(next.view().results[0].ready, true);
  fake.items = [fake.finished(7)]; // this time with another account
  assert.equal((await next.connect()).ok, true);
  await until(() => next.view().results[0]?.id === uuid(7));
  assert.equal(next.view().results.length, 1);
  assert.equal(next.status().state, 'on');
});

test('fresh tokens that are turned down count only when it goes on', async (t) => {
  const { h, fake } = await connected(t);
  fake.intercept = ({ host }) => (host === MCP ? { status: 401 } : undefined);
  await h.refresh();
  assert.equal(h.status().state, 'on');
  await until(() => h.status().state === 'broken');
});

test('restart: files of last time at once, without the network, and no renewed sign-in', async (t) => {
  const { h, fake, make } = await connected(t);
  fake.items = [fake.finished(1, { prompt: 'x' }), fake.made(2, 'nsfw')];
  await until(() => h.view().results.length === 2 && h.view().results.some((r) => r.ready));
  await h.stop();
  const { length } = fake.calls;
  const next = make();
  next.start(); // the ring is off
  const { credits, results } = next.view();
  assert.equal(credits.left, 1840);
  assert.deepEqual(results.map((r) => [r.state, r.ready, Boolean(r.thumb)]).sort(), [['blocked', false, false], ['done', true, true]]);
  assert.notEqual(results.find((r) => r.ready).thumb, h.view().results.find((r) => r.ready).thumb);
  assert.equal(next.status().state, 'on');
  await sleep(50);
  assert.equal(fake.calls.length, length);
});

test('disconnecting removes the cache, and a leftover of a crash goes, too', async (t) => {
  const { h, fake, make, cacheDir, secrets } = await connected(t);
  fake.items = [fake.finished(1)];
  await until(() => h.view().results[0]?.ready);
  assert.ok(fs.existsSync(path.join(cacheDir, 'state.json')));
  await h.disconnect();
  assert.deepEqual(fs.readdirSync(cacheDir), []);
  await h.connect();
  await until(() => h.view().results[0]?.ready);
  await h.stop();
  secrets.value = null;
  const next = make();
  next.start();
  await sleep(20);
  assert.deepEqual(fs.readdirSync(cacheDir), []);
  assert.equal(next.view().credits, null);
});

test('clear: files gone, not fetched again, new ones still come', async (t) => {
  const { h, fake } = await connected(t);
  fake.items = [fake.finished(1, { createdAt: Date.now() / 1000 - 100 })];
  await until(() => h.view().results[0]?.ready);
  assert.equal(h.clear().ok, true);
  await h.refresh();
  assert.deepEqual(h.view().results, []);
  await sleep(1100); // the server's clock has whole seconds
  fake.items.push(fake.finished(2, { createdAt: Date.now() / 1000 + 1 }));
  await until(() => h.view().results[0]?.id === uuid(2));
});

test('an account without anything, and answers that make no sense', async (t) => {
  const { h, fake, logs } = await connected(t);
  await h.refresh();
  assert.deepEqual([h.view().making, h.view().results, h.status().message], [[], [], '']);
  fake.onTool = () => ({ content: [{ type: 'text', text: 'SECRET words' }] });
  await h.refresh();
  assert.match(h.status().message, /does not understand/);
  assert.equal(h.view().credits.left, 1840);
  assert.doesNotMatch(logs.join('\n'), /SECRET/);
});

test('100 jobs at once', async (t) => {
  const { h, fake } = await connected(t);
  fake.items = Array.from({ length: 100 }, (_, i) => fake.made(i, 'queued', { createdAt: Date.now() / 1000 - i }));
  await until(() => h.view().making.length === 100);
  fake.items = fake.items.map((item, i) => ({ ...fake.finished(i), createdAt: item.createdAt }));
  await until(() => h.view().results.length === 12 && h.view().results.every((r) => r.ready));
  assert.equal(h.view().making.length, 0);
  assert.equal(fake.calls.filter((c) => /\.png$/.test(c.path)).length, 12);
});

test('a wrong clock on this Mac does not make jobs look old, and a jump does no harm', async (t) => {
  let shift = 0;
  const { h, fake } = await connected(t, { now: () => Date.now() + shift });
  fake.skew = -3 * 3_600_000; // the Mac is 3 hours ahead
  fake.items = [fake.made(1, 'in_progress')];
  const [job] = await until(() => h.view().making.length && h.view().making);
  assert.ok(Math.abs(job.since - Date.now()) < 3000);
  for (const jump of [86_400_000 * 400, -86_400_000 * 400, 0]) {
    shift = jump;
    await h.refresh();
    assert.equal(h.status().state, 'on');
    const [now] = h.view().making;
    assert.ok(Math.abs(now.since - (Date.now() + shift)) < 5000);
  }
});

test('a stored sign-in that cannot be read, or is damaged', async (t) => {
  const { make, secrets } = await setup(t);
  secrets.value = '{"v":1,"token":"https://evil.example.com"}';
  const h = make();
  h.start();
  assert.equal(h.status().state, 'broken');
  secrets.value = null;
  secrets.flags = () => ({ higgsfield: true }); // started before secrets.load() is done
  const early = make();
  early.start();
  assert.equal(early.status().state, 'off');
  secrets.problems = () => ({ higgsfield: 'x' });
  const other = make();
  other.start();
  assert.match(other.status().message, /cannot be read/);
});
