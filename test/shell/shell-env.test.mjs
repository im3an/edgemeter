import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseAnswer, readShellEnv } from '../../src/main/shell-env.js';

const skip = process.platform === 'win32' ? 'no shell' : false;
function sandbox(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-env-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const script = (text) => {
    const file = path.join(home, 'shell');
    fs.writeFileSync(file, `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    return file;
  };
  return { home, script, env: { PATH: '/usr/bin:/bin', HOME: home } };
}

test('only the values between the marks, absolute paths', () => {
  const answer = (a, b, c = '') => parseAnswer(`Welcome!\nedgemeter-env-0\n${a}edgemeter-env-1\n${b}edgemeter-env-2\n${c}edgemeter-env-end\nbye`);
  assert.deepEqual(answer('/a b/ü\n', '/c\n'), { CLAUDE_CONFIG_DIR: '/a b/ü', CODEX_HOME: '/c' });
  assert.deepEqual(answer('', ''), {});
  const long = Array.from({ length: 90 }, (_, i) => `/opt/tools/number-${i}/bin`).join(':');
  assert.deepEqual(answer('', '', `${long}\n`), { PATH: long });
  assert.deepEqual(answer('', '/c\r\n'), { CODEX_HOME: '/c' });
  for (const bad of ['relative', '~/x', '', '/a\u001b[0m', `/${'x'.repeat(2000)}`]) assert.deepEqual(answer(`${bad}\n`, '/c\n'), { CODEX_HOME: '/c' }, bad.slice(0, 20));
  assert.equal(answer('/a\n/b\n', ''), null, 'two lines are no path');
  assert.equal(parseAnswer('edgemeter-env-0\n/a\n'), null);
});

for (const [name, file, lines] of [['bash', '.bash_profile', 'export CLAUDE_CONFIG_DIR="$HOME/my claude"'], ['zsh', '.zshrc', 'export CLAUDE_CONFIG_DIR="$HOME/my claude"'], ['fish', '.config/fish/config.fish', 'set -gx CLAUDE_CONFIG_DIR "$HOME/my claude"']]) {
  const shell = skip ? null : ['/bin', '/usr/bin', '/opt/homebrew/bin'].map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
  test(`${name}: what the start-up file exports, not what it prints`, { skip: shell ? false : `no ${name}` }, async (t) => {
    const { home, env } = sandbox(t);
    fs.mkdirSync(path.dirname(path.join(home, file)), { recursive: true });
    fs.writeFileSync(path.join(home, file), `echo hello; echo oops >&2\n${lines}\nprintf no-newline\n`);
    const { PATH, ...rest } = await readShellEnv({ shell, home, env });
    assert.deepEqual(rest, { CLAUDE_CONFIG_DIR: `${home}/my claude` });
    assert.match(PATH, /\/usr\/bin/);
  });
}

test('a shell that hangs is ended with what it started; one that fails or is missing means unset', { skip }, async (t) => {
  const { home, env, script } = sandbox(t);
  const logged = [];
  const log = (text) => logged.push(text);
  const began = Date.now();
  assert.deepEqual(await readShellEnv({ shell: script('echo secret; sleep 61.25 & sleep 61.25'), home, env, log, limitMs: 200 }), {});
  assert.ok(Date.now() - began < 3000);
  await sleep(200);
  assert.doesNotMatch(spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout ?? '', /sleep 61\.25/);
  assert.deepEqual(await readShellEnv({ shell: script('exit 3'), home, env, log }), {});
  assert.deepEqual(await readShellEnv({ shell: '/nowhere/zsh', home, env, log }), {});
  assert.deepEqual(await readShellEnv({ shell: null, home, env, log }), {});
  assert.doesNotMatch(logged.join(), /secret/);
});

test('something left running in the background does not hold up the answer', { skip }, async (t) => {
  const { home, env, script } = sandbox(t);
  const began = Date.now();
  const got = await readShellEnv({ shell: script('sleep 3 &\nCODEX_HOME=/x; export CODEX_HOME\nshift 3; eval "$1"'), home, env });
  assert.equal(got.CODEX_HOME, '/x');
  assert.ok(Date.now() - began < 2000);
});
