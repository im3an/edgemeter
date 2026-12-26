import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isPrivateIp, publicUrl, signInUrl } from '../../src/higgsfield/address.js';
import { cleanName, isCleanName, pixels, sniff } from '../../src/higgsfield/files.js';
import { TEXTS, createMedia } from '../../src/higgsfield/media.js';
import { CDN, mp4, nativeImage, png, startFake, tempDir, until } from './fake.mjs';

async function setup(t, more = {}) {
  const fake = await startFake();
  const root = tempDir();
  const dir = path.join(root, 'cache');
  const logs = [];
  let clock = Date.now();
  const all = [];
  const make = (extra) => {
    const m = createMedia({ dir, fetch: fake.fetch, nativeImage, now: () => clock, log: (s) => logs.push(s), onChange: () => {}, lookup: async () => [{ address: '203.0.113.7' }], spare: 0, retry: 1, ...more, ...extra });
    all.push(m);
    return m;
  };
  t.after(async () => {
    all.forEach((m) => m.stop());
    await fake.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const put = (name, answer) => { fake.files[`${CDN}/${name}`] = answer; return { id: name, url: `https://${CDN}/${name}`, type: 'image', fileName: name }; };
  const files = () => fs.readdirSync(path.join(dir, 'files')).sort();
  return { fake, dir, root, logs, make, put, files, pass: (ms) => { clock += ms; } };
}
const settled = (m, id) => until(() => m.info(id).ready || m.info(id).message, id).then(() => m.info(id));

test('a result becomes a private file with a picture under a random name', async (t) => {
  const { dir, make, put, fake } = await setup(t);
  const m = make();
  m.want([put('a.png', png())]);
  const info = await settled(m, 'a.png');
  assert.equal(info.bytes, png().length);
  assert.equal(m.file('a.png'), path.join(dir, 'files', 'a.png'));
  assert.deepEqual(fs.readFileSync(m.file('a.png')), png());
  assert.equal(fs.statSync(m.file('a.png')).mode & 0o777, 0o600);
  for (const folder of ['', 'files', 'thumbs']) assert.equal(fs.statSync(path.join(dir, folder)).mode & 0o777, 0o700);
  assert.match(info.thumb, /^[\w-]{24}$/);
  const thumb = m.byToken(info.thumb);
  assert.equal(thumb.type, 'image/png');
  assert.equal(thumb.file, m.thumb('a.png'));
  for (const token of ['', 'x', null, undefined, '../files/a.png', {}]) assert.equal(m.byToken(token), null);
  assert.equal(m.file('nope'), null);
  m.want([put('a.png', png())]);
  assert.equal(fake.calls.length, 1);
});

test('addresses: every hop is https, public and a name', async (t) => {
  const { make, put, fake, dir } = await setup(t);
  const to = (location) => ({ status: 302, headers: { location } });
  put('end.png', png());
  const items = [
    put('ok.png', to('/end.png')), put('http.png', to(`http://${CDN}/end.png`)), put('local.png', to('https://127.0.0.1/x')),
    put('six.png', to('https://[::1]/x')), put('num.png', to('https://2130706433/x')), put('loop.png', to('/loop.png')), put('file.png', to('file:///etc/passwd')),
    put('bare.png', { status: 302 }), { id: 'direct', url: 'https://localhost/x', type: 'image', fileName: 'x' },
    { id: 'gone', url: `https://${CDN}/404`, type: 'image', fileName: 'x' },
  ];
  const m = make();
  m.want(items);
  assert.equal((await settled(m, 'ok.png')).ready, true);
  for (const { id } of items.slice(1, -1)) assert.deepEqual(await settled(m, id), { ready: false, bytes: 0, thumb: null, message: TEXTS.failed }, id);
  await until(() => { m.want(items); return m.info('gone').message === TEXTS.failed; });
  assert.ok(fake.calls.every((c) => c.host === CDN));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'files')), ['ok.png'], 'no leftovers');

  const inside = make({ lookup: async (host) => [{ address: host === CDN ? '192.168.1.1' : '1.1.1.1' }] });
  inside.want([put('b.png', png())]);
  assert.equal((await settled(inside, 'b.png')).message, TEXTS.failed);
  const offline = make({ lookup: async () => { throw new Error('ENOTFOUND'); } });
  offline.want([put('c.png', png())]);
  assert.equal((await settled(offline, 'c.png')).ready, true);

  for (const ok of ['https://a.example.com/x', 'https://a.example.com:443/']) assert.ok(publicUrl(ok), ok);
  for (const bad of ['http://a.b', 'https://a.b:8443/', 'https://u:p@a.b/', 'https://10.0.0.1/', 'https://0x7f.1/', 'https://nas.local/', 'https://printer/', 'https://a.localhost./', 'data:x', '', null]) assert.equal(publicUrl(bad), null, String(bad));
  for (const ip of ['127.0.0.1', '10.1.1.1', '172.31.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1%en0', 'fd00::1', '::ffff:10.0.0.1', 'nonsense']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['64:ff9b::a00:1', '2002:a00:1::', 'fec0::1', '::a00:1', '192.0.0.8']) assert.ok(isPrivateIp(ip), ip);
  for (const ip of ['1.1.1.1', '172.32.0.1', '198.18.0.5', '2606:4700::1111', '::ffff:1.1.1.1']) assert.ok(!isPrivateIp(ip), ip);
  assert.ok(signInUrl('https://mcp.higgsfield.ai/x', 'https://id.example.com'));
  assert.ok(signInUrl('https://id.example.com/x', 'https://id.example.com/a'));
  for (const bad of ['https://evilhiggsfield.ai/', 'https://higgsfield.ai.evil.com/', 'https://x.id.example.com/']) assert.equal(signInUrl(bad, 'https://id.example.com'), null);
});

test('the content decides, not the name', async (t) => {
  const { make, put, files } = await setup(t);
  const items = [
    put('film.png', mp4()), put('page.png', Buffer.from('<!doctype html><script>alert(1)</script>')), put('draw.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    put('tool.png', Buffer.from('#!/bin/sh\nrm -rf ~\n')), put('empty.png', { body: '' }), put('mach.png', Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.alloc(100)])),
  ];
  const m = make();
  m.want(items);
  assert.equal((await settled(m, 'film.png')).ready, true);
  for (const { id } of items.slice(1)) assert.equal((await settled(m, id)).message, TEXTS.unknown, id);
  assert.deepEqual(files(), ['film.mp4']);

  const kind = (buf) => { const s = sniff(Buffer.concat([buf, Buffer.alloc(40)])); return s && `${s.kind} ${s.ext}`; };
  const zip = (name, method = 0) => {
    const b = Buffer.alloc(30);
    b.write('504b0304', 0, 'hex');
    b.writeUInt16LE(method, 8);
    b.writeUInt16LE(name.length, 26);
    return Buffer.concat([b, Buffer.from(name)]);
  };
  for (const [buf, want] of [
    [png(), 'image png'], [Buffer.from('ffd8ffe0', 'hex'), 'image jpg'], [Buffer.from('RIFF1234WEBP'), 'image webp'], [Buffer.from('RIFF1234WAVE'), 'audio wav'],
    [Buffer.from('GIF89a'), 'image gif'], [Buffer.from('\0\0\0\x18ftypqt  '), 'video mov'], [Buffer.from('\0\0\0\x18ftypM4A '), 'audio m4a'], [Buffer.from('\0\0\0\x18ftypavif'), 'image avif'],
    [Buffer.from('ID3\x04'), 'audio mp3'], [Buffer.from('fffb90', 'hex'), 'audio mp3'], [Buffer.from('glTF'), '3d glb'], [zip('a.usdc'), '3d usdz'], [zip('a.app/x'), null], [zip('a.usdc', 8), null],
    [Buffer.from('%PDF-1.7'), null], [Buffer.from('MZ'), null],
  ]) assert.equal(kind(buf), want);
  assert.deepEqual(pixels(png(30, 20), 'png'), [30, 20]);
  assert.deepEqual(pixels(Buffer.from('ffd8ffe000040000ffc0000b08001400 1e01'.replace(' ', ''), 'hex'), 'jpg'), [30, 20]);
});

test('file names', () => {
  for (const [name, want] of [
    ['hf_1.png', 'hf_1.png'], ['a.jpeg', 'a.png'], ['../../etc/passwd', 'etc passwd.png'], ['..', 'x.png'], ['.bashrc', 'bashrc.png'], ['-rf.png', 'rf.png'], ['~/x.png', 'x.png'],
    ['a\0b\n.png', 'ab.png'], ['photo\u202egnp.exe', 'photognp.png'], ['C:\\dir\\a.png', 'C dir a.png'], ['', 'x.png'], [null, 'x.png'], ['  ', 'x.png'], ['Ein Bär.png', 'Ein Bär.png'], ['a%2f..%2fb.png', 'a 2f.. 2fb.png'],
  ]) {
    assert.equal(cleanName(name, 'png', 'x'), want);
    assert.ok(isCleanName(want));
  }
  const long = cleanName('🐻'.repeat(300), 'png', 'x');
  assert.ok(Buffer.byteLength(long) <= 104 && !/\ufffd/.test(long));
  for (const bad of ['../x.png', '.x.png', '-x.png', 'a/b.png', 'x', 5, 'a\\b.png']) assert.equal(isCleanName(bad), false, String(bad));
});

test('two of the same name, whatever the case', async (t) => {
  const { make, put, files } = await setup(t);
  const m = make();
  m.want([{ ...put('1', png()), fileName: 'Cat.png' }, { ...put('2', png()), fileName: 'cat.png' }]);
  await settled(m, '1');
  await settled(m, '2');
  assert.deepEqual(files().map((f) => f.toLowerCase()).sort(), ['cat 2.png', 'cat.png']);
});

test('size limits, announced or not; a transfer that breaks off is tried again', async (t) => {
  const { make, put, files, fake } = await setup(t, { limits: { image: 20_000, video: 50_000, audio: 1, '3d': 1 } });
  const big = Buffer.concat([png(), Buffer.alloc(200_000)]);
  const m = make();
  m.want([put('told', { body: big, headers: { 'content-length': String(big.length) } }), put('untold', { body: big, headers: { 'transfer-encoding': 'chunked' } }), put('film', mp4(40_000))]);
  assert.equal((await settled(m, 'told')).message, TEXTS.large);
  assert.equal((await settled(m, 'untold')).message, TEXTS.large);
  assert.equal((await settled(m, 'film')).ready, true);
  assert.deepEqual(files(), ['film.mp4']);
  let count = 0;
  const flaky = [put('flaky.png', png())];
  fake.intercept = () => ((count += 1) < 3 ? { status: 500 } : undefined);
  await until(() => { m.want(flaky); return m.info('flaky.png').ready; });
  assert.equal(count, 3);
});

test('the folder stays small, but nothing goes while it is in use', async (t) => {
  const size = 5024;
  const { make, put, files, pass, fake } = await setup(t, { cap: size * 2 + 100, parallel: 1 });
  const film = (n) => put(`${n}.mp4`, mp4(size - 24 + 8));
  const m = make();
  const one = film(1);
  m.want([one]);
  await settled(m, one.id);
  assert.ok(m.file(one.id)); // dragged
  m.want([film(4), film(3), film(2), one]);
  await settled(m, '2.mp4');
  assert.deepEqual(files(), ['1.mp4', '4.mp4']);
  assert.equal(m.info('2.mp4').message, TEXTS.evicted);
  assert.ok(!fake.calls.some((c) => c.path === '/2.mp4'), 'not fetched to be thrown away');
  m.want([film(4)]);
  assert.ok(files().includes('1.mp4'), 'dropped from the list, but still in use');
  const saved = m.saved();
  pass(59 * 60_000);
  make().open(saved);
  assert.ok(files().includes('1.mp4'), 'also after a restart');
  pass(2 * 60_000);
  m.want([film(4)]);
  assert.deepEqual(files(), ['4.mp4']);
});

test('a copy for each drag; a file that was moved away comes back', async (t) => {
  const { make, put, dir, pass, root } = await setup(t);
  const m = make();
  const a = put('a.png', png());
  m.want([a]);
  await settled(m, 'a.png');
  const copy = m.file('a.png', { copy: true });
  assert.equal(path.basename(copy), 'a.png');
  assert.notEqual(copy, m.file('a.png'));
  fs.renameSync(copy, path.join(root, 'taken.png'));
  assert.ok(m.file('a.png'));
  fs.rmSync(m.file('a.png'));
  assert.equal(m.file('a.png'), null);
  m.want([a]);
  assert.ok((await until(() => m.info('a.png').ready && m.info('a.png'))).thumb);
  pass(2 * 3_600_000);
  m.want([a]);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'drag')), []);
});

test('files of the last run are there at once; what the state file claims is checked', async (t) => {
  const { make, put, dir, root, files } = await setup(t);
  const m = make();
  m.want([put('a.png', png()), put('b.png', png())]);
  await settled(m, 'a.png');
  await settled(m, 'b.png');
  const saved = JSON.parse(JSON.stringify(m.saved()));
  assert.doesNotMatch(JSON.stringify(saved), /https|media\.example/);
  fs.writeFileSync(path.join(root, 'secret.png'), 'x');
  fs.symlinkSync(path.join(root, 'secret.png'), path.join(dir, 'files', 'link.png'));
  fs.writeFileSync(path.join(dir, 'files', '.old.part'), 'x');
  const again = make();
  again.open([...saved.slice(0, 1), { id: 'l', name: 'link.png' }, { id: 'p', name: '../../secret.png' }, { id: 5 }, null]);
  assert.equal(again.info('a.png').ready, true);
  assert.ok(again.byToken(again.info('a.png').thumb));
  assert.equal(again.file('l'), null);
  assert.equal(again.file('p'), null);
  assert.deepEqual(files(), ['a.png'], 'whatever does not belong is gone');
  assert.ok(fs.existsSync(path.join(root, 'secret.png')));
  for (const bad of [null, 5, {}]) make().open(bad);
});

test('wiping ends what is on its way', async (t) => {
  const { make, put, dir, fake } = await setup(t);
  const m = make();
  m.want([put('a.png', png())]);
  await settled(m, 'a.png');
  let release;
  let reached;
  const at = new Promise((resolve) => { reached = resolve; });
  fake.before = () => new Promise((resolve) => { release = resolve; reached(); });
  m.want([put('b.png', png()), put('a.png', png())]);
  await at;
  m.wipe();
  release();
  await new Promise((resolve) => { setTimeout(resolve, 50); });
  assert.deepEqual(fs.readdirSync(dir), []);
  assert.deepEqual(m.info('a.png'), { ready: false, bytes: 0, thumb: null, message: '' });
});

test('small pictures: no system picture, no decoder, too many pixels, a full disk', async (t) => {
  const { make, put, dir } = await setup(t);
  const decoder = { createFromPath: () => ({ isEmpty: () => false, resize: () => ({ isEmpty: () => false, toPNG: () => png(1, 1) }) }) };
  const bomb = png();
  bomb.writeUInt32BE(60_000, 16);
  bomb.writeUInt32BE(60_000, 20);
  const linux = make({ nativeImage: decoder });
  linux.want([put('a.png', png()), put('bomb.png', bomb), put('v.mp4', mp4())]);
  assert.ok((await settled(linux, 'a.png')).thumb);
  assert.deepEqual([(await settled(linux, 'bomb.png')).thumb, (await settled(linux, 'v.mp4')).thumb], [null, null]);
  fs.rmSync(dir, { recursive: true });
  const broken = make({ nativeImage: { createThumbnailFromPath: async () => { throw new Error('no'); } } });
  broken.want([put('v.mp4', mp4())]);
  assert.deepEqual(await settled(broken, 'v.mp4'), { ready: true, bytes: mp4().length, thumb: null, message: '' });
  const full = make({ spare: Infinity });
  full.want([put('w.mp4', mp4())]);
  assert.equal((await settled(full, 'w.mp4')).message, TEXTS.full);
});
