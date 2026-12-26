#!/usr/bin/env node
// Tries a whole update on a real Mac (GitHub does it with every push): an older EdgeMeter is installed and running, finds the
// zip in dist/ on a small server on this computer, and has to be replaced by it. Replaces the EdgeMeter in /Applications!
//   npm run package -- --arch arm64 && node scripts/try-update.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './package-lib.mjs';

if (process.platform !== 'darwin' || !process.env.CI) throw new Error('Only for the Macs of GitHub Actions: it replaces the installed EdgeMeter.');
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'));
const { arch } = process;
const file = `EdgeMeter-${version}-${arch}.zip`;
const zip = fs.readFileSync(path.join(repo, 'dist', file));
const run = (command, ...args) => execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
const pids = () => { try { return run('pgrep', '-x', 'EdgeMeter'); } catch { return ''; } };
const installed = () => JSON.parse(fs.readFileSync('/Applications/EdgeMeter.app/Contents/Resources/app/package.json', 'utf8')).version;

let base;
const server = http.createServer((req, res) => {
  console.log('asked for', req.url);
  const url = `${base}/download/v${version}/${file}`;
  if (req.url === '/list') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify([{ tag_name: `v${version}`, prerelease: true, assets: [{ name: file, size: zip.length, digest: `sha256:${sha256(zip)}`, browser_download_url: url }] }]));
  } else res.end(zip);
}).listen(0, '127.0.0.1');
await new Promise((r) => { server.once('listening', r); });
base = `http://127.0.0.1:${server.address().port}`;

// The same app, but older, with this server instead of GitHub, and a click as soon as the update is there.
const old = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-old-'));
for (const part of fs.readdirSync(repo)) if (!['node_modules', 'dist', '.git'].includes(part)) fs.cpSync(path.join(repo, part), path.join(old, part), { recursive: true });
const change = (name, from, to) => {
  const at = path.join(old, name);
  const text = fs.readFileSync(at, 'utf8');
  if (!text.includes(from)) throw new Error(`${name}: "${from}" is not there any more`);
  fs.writeFileSync(at, text.replace(from, to));
};
change('package.json', `"version": "${version}"`, '"version": "1.0.0-beta.1"');
change('src/main/updates.js', 'const LIST = `https://api.github.com/repos/${REPO}/releases?per_page=20`', `const LIST = '${base}/list'`);
change('src/main/updates.js', 'export const PAGE = `https://github.com/${REPO}/releases`', `export const PAGE = '${base}'`);
change('src/main/main.js', 'onFound: ({ version }) => {', 'onFound: ({ version }) => { installUpdate();');
run(process.execPath, path.join(repo, 'scripts/package.mjs'), '--arch', arch, '--project', old, '--out', path.join(old, 'dist'));
run('ditto', '-x', '-k', path.join(old, 'dist', `EdgeMeter-1.0.0-beta.1-${arch}.zip`), path.join(old, 'unpacked'));
console.log(run('bash', path.join(old, 'unpacked/EdgeMeter/install.command')));
const before = { version: installed(), pids: pids() };
console.log('before:', before);
if (before.version !== '1.0.0-beta.1') throw new Error('The older version did not get installed.');

let now;
for (let i = 0; i < 90; i++) {
  await new Promise((r) => { setTimeout(r, 1000); });
  now = { version: fs.existsSync('/Applications/EdgeMeter.app') ? installed() : null, pids: pids() };
  if (now.version === version && now.pids && now.pids !== before.pids) break;
}
await new Promise((r) => { setTimeout(r, 5000); });
now.pids = pids();
console.log('after:', now);
const log = path.join(os.homedir(), 'Library/Application Support/EdgeMeter/update/install.log');
if (fs.existsSync(log)) console.log(fs.readFileSync(log, 'utf8'));
server.close();
if (now.version !== version || !now.pids || now.pids === before.pids) throw new Error('The update did not arrive.');
console.log(`Updated itself to ${version} and runs.`);
process.exit(0);
