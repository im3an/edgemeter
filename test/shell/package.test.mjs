// What `npm run package` puts into the app: every file that the code imports, loads into a window or opens by name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyApp } from '../../scripts/package-lib.mjs';
import { verifyAppFiles } from '../../scripts/package-verify.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('the packaged app has every file it needs, and the check notices each one that is missing', (t) => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-package-'));
  t.after(() => fs.rmSync(app, { recursive: true, force: true }));
  copyApp(root, app);
  fs.copyFileSync(path.join(root, 'package.json'), path.join(app, 'package.json'));
  assert.ok(verifyAppFiles(app) > 20);
  for (const file of [
    'main/main.js', 'main/preload.cjs', 'main/float-preload.cjs', 'main/floating.js', 'main/quick-actions.js', 'main/awake.js',
    'renderer/index.html', 'renderer/float.html', 'renderer/surfaces/float.css', 'renderer/surfaces/float.js', 'renderer/motion/tear.js', 'renderer/motion/tear-shape.js',
    'renderer/surfaces/notch.js', 'renderer/panels/requests.js', 'renderer/parts/activity-mark.js', 'permissions/index.js', 'sessions/index.js', 'data/engine.js', 'shared/themes.js',
  ]) {
    const full = path.join(app, 'src', file);
    fs.renameSync(full, `${full}.away`);
    assert.throws(() => verifyAppFiles(app), new RegExp(`${path.basename(file).replaceAll('.', '\\.')} is (not in the app|missing)`), file);
    fs.renameSync(`${full}.away`, full);
  }
  verifyAppFiles(app);
});
