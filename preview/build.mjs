// node preview/build.mjs -> dist/preview/index.html, one self-contained page with the real sidebar code in it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const read = (...p) => readFileSync(path.join(root, ...p), 'utf8');
const picture = (name) => `data:image/jpeg;base64,${readFileSync(path.join(root, 'preview', name)).toString('base64')}`;
const [cmd, ...args] = process.env.ESBUILD ? [process.env.ESBUILD] : ['npx', '--yes', 'esbuild@0.25'];
const js = execFileSync(cmd, [...args, path.join(here, 'main.js'), '--bundle', '--format=iife', '--target=safari16', '--charset=utf8'], { encoding: 'utf8', maxBuffer: 1e8 });
const page = read('preview', 'page.html')
  .replace('<!-- APP_CSS -->', () => `<style>\n${['surfaces/sidebar', 'surfaces/notch', 'panels/settings', 'panels/welcome', 'panels/requests', 'panels/insights', 'surfaces/float', 'parts/media', 'panels/prompt', 'panels/mcp', 'panels/project', 'panels/board']
    .map((name) => read('src', 'renderer', `${name}.css`)).join('\n')}</style>`)
  // A finished picture: live SVG blurs behind the moving silhouette were redrawn on every frame and made phones stutter.
  .replace('<!-- WALL -->', () => picture('wall.jpg'))
  .replace('<!-- WALL LIGHT -->', () => picture('wall-light.jpg'))
  .replace('<!-- APP_JS -->', () => `<script>\n${js.replace(/<\/script/gi, '<\\/script')}</script>`);
mkdirSync(path.join(root, 'dist', 'preview'), { recursive: true });
writeFileSync(path.join(root, 'dist', 'preview', 'index.html'), page);
console.log(`dist/preview/index.html, ${Math.round(page.length / 1024)} KB`);
