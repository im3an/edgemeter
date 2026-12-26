import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PAGE, compareVersions, createUpdates, pickUpdate, placeOf } from '../../src/main/updates.js';

const ZIP = Buffer.from('a zip');
const SUM = createHash('sha256').update(ZIP).digest('hex');
const release = (v, more = {}) => ({
  tag_name: `v${v}`, draft: false, prerelease: v.includes('-'), ...more,
  assets: more.assets ?? ['arm64', 'x64'].map((arch) => {
    const name = `EdgeMeter-${v}-${arch}.zip`;
    return { name, size: ZIP.length, digest: `sha256:${SUM}`, browser_download_url: `${PAGE}/download/v${v}/${name}` };
  }),
});

test('versions are put in order', () => {
  const order = ['1.8.9', '1.9.0-alpha', '1.9.0-beta.1', '1.9.0-beta.2', '1.9.0-beta.10', '1.9.0', '1.9.1', '1.10.0', '2.0.0'];
  for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) assert.equal(Math.sign(compareVersions(a, b)), Math.sign(i - j), `${a} ${b}`);
  assert.equal(compareVersions('v1.9.0', '1.9.0'), 0);
  assert.equal(compareVersions('latest', '1.9.0'), null);
});

test('the newest fitting release is picked, and nothing that cannot be checked', () => {
  const mac = { version: '1.9.0-beta.1', arch: 'arm64' };
  const all = [release('1.9.0-beta.2'), release('1.9.0-beta.10'), release('1.8.0'), release('1.9.0-beta.1')];
  assert.equal(pickUpdate(all, mac).version, '1.9.0-beta.10');
  assert.match(pickUpdate(all, { ...mac, arch: 'x64' }).url, /-x64\.zip$/);
  assert.equal(pickUpdate([release('2.0.0-beta.1')], { ...mac, version: '1.9.0' }), null, 'no beta for others');
  assert.equal(pickUpdate([release('2.0.0', { draft: true })], mac), null);
  for (const change of [{ digest: undefined }, { digest: 'sha256:00' }, { browser_download_url: 'https://example.com/EdgeMeter-2.0.0-arm64.zip' }, { size: 9e9 }, { size: 0 }]) {
    const r = release('2.0.0');
    Object.assign(r.assets[0], change);
    assert.equal(pickUpdate([r], mac), null, JSON.stringify(change));
  }
  for (const odd of [null, {}, [null], [{ tag_name: 7 }], [{ tag_name: 'v2.0.0' }]]) assert.equal(pickUpdate(odd, mac), null);
});

test('only an app that lies in a folder of its own can be replaced', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'em-place-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(placeOf(path.join(dir, 'EdgeMeter.app/Contents/MacOS/EdgeMeter')), path.join(dir, 'EdgeMeter.app'));
  assert.equal(placeOf('/private/var/folders/x/AppTranslocation/1/d/EdgeMeter.app/Contents/MacOS/EdgeMeter'), null);
  assert.equal(placeOf('/Volumes/EdgeMeter/EdgeMeter.app/Contents/MacOS/EdgeMeter'), null);
  assert.equal(placeOf(path.join(dir, 'node_modules/electron')), null);
});

function setup(t, { zip = ZIP, id = 'com.edgemeter.app', inside = '1.9.0-beta.2', codesign = 0, status = 200, app = '/Applications/EdgeMeter.app', version = '1.9.0-beta.1', dir } = {}) {
  dir ??= path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'em-update-')), 'update');
  t.after(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));
  const seen = { found: [], states: [], spawned: [], urls: [], logs: [] };
  const updates = createUpdates({
    version, arch: 'arm64', dir, app, installMs: 30,
    log: (...a) => seen.logs.push(a.join(' ')),
    onChange: () => seen.states.push(updates.state()),
    onFound: (s) => seen.found.push(s.version),
    fetch: async (url) => {
      seen.urls.push(url);
      return url.startsWith('https://api.github.com/') ? Response.json([release('1.9.0-beta.2')], { status }) : new Response(zip);
    },
    run: async (command, args) => {
      if (command.endsWith('ditto')) {
        const at = path.join(args.at(-1), 'EdgeMeter/EdgeMeter.app/Contents/Resources/app');
        fs.mkdirSync(at, { recursive: true });
        fs.writeFileSync(path.join(at, 'package.json'), JSON.stringify({ version: inside }));
      }
      return { code: command.endsWith('codesign') ? codesign : 0, stdout: command.endsWith('plutil') ? `${id}\n` : '' };
    },
    spawn: (...a) => { seen.spawned.push(a); return Object.assign(new EventEmitter(), { unref() {} }); },
  });
  t.after(() => updates.stop());
  return { updates, seen, dir };
}

test('an update is found, told once, downloaded, checked and handed to the script', async (t) => {
  const { updates, seen, dir } = setup(t);
  assert.deepEqual(updates.state(), { state: 'none' });
  updates.configure(true);
  await updates.check();
  await updates.check();
  assert.deepEqual(seen.found, ['1.9.0-beta.2']);
  assert.equal(updates.state().self, true);
  await updates.install();
  assert.equal(updates.state().state, 'installing');
  assert.ok(seen.states.some((s) => s.state === 'loading' && s.percent === 100));
  const [[command, args, options]] = seen.spawned;
  assert.equal(command, '/bin/sh');
  assert.deepEqual(args.slice(3), [path.join(dir, 'EdgeMeter/install.command'), '/Applications', '/Applications/EdgeMeter.app', path.join(dir, 'install.log')]);
  assert.equal(options.detached, true);
  await updates.install();
  assert.equal(seen.spawned.length, 1, 'not twice');
  await new Promise((r) => { setTimeout(r, 60); });
  assert.equal(updates.state().state, 'failed', 'still running long after');
  // The old version starts again: it does not try the same one a second time, but offers the download.
  const again = setup(t, { dir });
  again.updates.configure(true);
  await again.updates.check();
  assert.equal(again.updates.state().self, false);
  await again.updates.install();
  assert.equal(again.seen.spawned.length, 0);
  // The new version starts: nothing is left behind.
  setup(t, { dir, version: '1.9.0-beta.2' });
  assert.equal(fs.existsSync(dir), false);
});

test('nothing is started when something about the download is wrong', async (t) => {
  for (const wrong of [{ zip: Buffer.from('b zip') }, { zip: Buffer.from('a zip and more') }, { id: 'com.example.other' }, { inside: '1.0.0' }, { codesign: 1 }]) {
    const { updates, seen } = setup(t, wrong);
    updates.configure(true);
    await updates.check();
    await updates.install();
    assert.equal(updates.state().state, 'failed', JSON.stringify(wrong));
    assert.equal(seen.spawned.length, 0);
    assert.match(updates.state().message, /stays as it is/);
  }
});

test('switched off, or without an answer, there is no update', async (t) => {
  const off = setup(t);
  await off.updates.check();
  assert.deepEqual(off.updates.state(), { state: 'none' });
  assert.deepEqual(off.seen.found, []);
  const refused = setup(t, { status: 404 });
  refused.updates.configure(true);
  await assert.rejects(refused.updates.check(), /404/);
  assert.deepEqual(refused.updates.state(), { state: 'none' });
});
