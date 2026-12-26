import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRunTool } from '../../src/main/run-tool.js';

const skip = process.platform === 'win32';

test('a command of a tool: found as in the terminal, no shell, limited in time, gone afterwards', { skip }, async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-run-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const program = (rel, text) => {
    const file = path.join(home, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
  };
  program('tools/claude', 'printf "%s|" "$@"; echo "$PWD $HOME $CODEX_HOME" >&2; exit 3');
  program('.local/bin/codex', 'sleep 30 & echo $! > "$HOME/left"; echo done');
  program('.local/bin/gemini', 'echo some; exec sleep 30');
  fs.mkdirSync(path.join(home, 'dir'));
  const run = createRunTool({ home, env: { PATH: `relative:${home}/tools`, CODEX_HOME: '/c' }, base: {} });

  const args = ['a b', '$(touch x)', "'", '', '--x'];
  assert.deepEqual(await run('claude', args, { cwd: path.join(home, 'dir') }), { code: 3, stdout: `${args.join('|')}|`, stderr: `${home}/dir ${home} /c\n` });
  assert.deepEqual(fs.readdirSync(path.join(home, 'dir')), []);
  assert.deepEqual(await run('nobody', []), { code: null, stdout: '', stderr: '' });
  assert.equal((await run('claude', [], { cwd: path.join(home, 'nowhere') })).code, null);

  let begun = Date.now();
  assert.deepEqual(await run('codex', []), { code: 0, stdout: 'done\n', stderr: '' });
  assert.ok(Date.now() - begun < 5000, 'something left behind does not keep it waiting');
  const pid = Number(fs.readFileSync(path.join(home, 'left'), 'utf8'));
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  const alive = () => { try { return !/^State:\s+Z/m.test(fs.readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };
  if (process.platform === 'linux') assert.equal(alive(), false);

  begun = Date.now();
  assert.deepEqual(await run('gemini', [], { timeoutMs: 300 }), { code: null, stdout: 'some\n', stderr: '' });
  assert.ok(Date.now() - begun < 3000);
});
