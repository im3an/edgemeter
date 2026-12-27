#!/usr/bin/env node
// node site/build.mjs -> dist/site: the website, with the live sidebar on its first screen and the full demo in demo/.
// Set ESBUILD to a local esbuild, otherwise npx fetches one.
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist/site');
const at = (...p) => path.join(root, ...p);
const { version, repository, homepage, funding } = JSON.parse(readFileSync(at('package.json'), 'utf8'));
const repo = repository.url.replace(/^git\+|\.git$/g, '');
const file = (arch) => `${repo}/releases/download/v${version}/EdgeMeter-${version}-${arch}.zip`;
const values = { version, repo, site: homepage, arm64: file('arm64'), x64: file('x64'), arm64size: '120 MB', x64size: '126 MB', coffee: funding?.url };

rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, 'demo'), { recursive: true });

// Without "funding" in package.json there is no coffee on the page.
const source = readFileSync(at('site/index.html'), 'utf8').replace(/<!-- coffee -->([^]*?)<!-- \/coffee -->/g, funding ? '$1' : '');
// Every picture of the app twice: on the dark and on the light wallpaper.
const twice = source.replace(/<img src="images\/(\w+)\.jpg"([^>]*)>/g, '<img class="by-night" src="images/$1.jpg"$2><img class="by-day" src="images/$1-light.jpg"$2>');
const page = twice.replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!values[key]) throw new Error(`site/index.html: unknown value ${key}`);
  return values[key];
});
writeFileSync(path.join(out, 'index.html'), page);

const styles = ['surfaces/sidebar', 'surfaces/notch', 'surfaces/float', 'parts/media', ...['settings', 'welcome', 'requests', 'insights', 'prompt', 'mcp', 'project', 'board'].map((name) => `panels/${name}`)];
writeFileSync(path.join(out, 'app.css'), styles.map((name) => readFileSync(at('src/renderer', `${name}.css`), 'utf8')).join('\n'));
const [cmd, ...args] = process.env.ESBUILD ? [process.env.ESBUILD] : ['npx', '--yes', 'esbuild@0.25'];
execFileSync(cmd, [...args, at('site/main.js'), '--bundle', '--minify', '--format=esm', '--target=safari16', `--outfile=${path.join(out, 'main.js')}`, '--log-level=warning'], { stdio: 'inherit' });

copyFileSync(at('site/style.css'), path.join(out, 'style.css'));
for (const name of ['wall.jpg', 'wall-light.jpg']) copyFileSync(at('preview', name), path.join(out, name));
copyFileSync(at('assets/icon.svg'), path.join(out, 'icon.svg'));
cpSync(at('docs/images'), path.join(out, 'images'), { recursive: true });
writeFileSync(path.join(out, '.nojekyll'), ''); // GitHub Pages: serve the files as they are

execFileSync(process.execPath, [at('preview/build.mjs')], { stdio: 'inherit' });
copyFileSync(at('dist/preview/index.html'), path.join(out, 'demo/index.html'));
console.log(`dist/site, EdgeMeter ${version}`);
