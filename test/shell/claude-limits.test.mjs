// Everything here happens in temporary homes. The real ~/.claude is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeWindows } from '../../src/data/providers/claude.js';
import { COMMAND, SNIPPET, createClaudeLimits } from '../../src/main/claude-limits.js';
import { createClaudeSettings } from '../../src/main/claude-settings.js';
import { getPath, getRaw, raw, removeMember, removePath, setMember, setPath } from '../../src/main/json-edit.js';

const INPUT = JSON.stringify({
  model: { display_name: 'Opus "5.6" $HOME `x` \\ é' }, context_window: { used_percentage: 8 },
  rate_limits: { five_hour: { used_percentage: 23.5, resets_at: 4000000000 }, seven_day: { used_percentage: 41.2, resets_at: 4000000000 } },
});

function setup(t, settings, options = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "edgemeter it's a home "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const folder = path.join(home, options.folder ?? '.claude');
  const file = path.join(folder, 'settings.json');
  if (settings !== null) fs.mkdirSync(folder, { recursive: true });
  if (typeof settings === 'string') fs.writeFileSync(file, settings);
  const logged = [];
  const limits = createClaudeLimits({ home, env: options.env?.(home) ?? {}, log: (m) => logged.push(m) });
  const at = (...p) => path.join(home, '.edgemeter', ...p);
  return {
    home, file, limits, at, logged,
    text: () => fs.readFileSync(file, 'utf8'),
    json: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    backups: () => (fs.existsSync(at()) ? fs.readdirSync(at()).filter((f) => f.includes('backup')) : []),
    leftovers: () => [...fs.readdirSync(at()), ...fs.readdirSync(folder)].filter((f) => /tmp|limits\.\d/.test(f)),
    /** Runs the status line as Claude Code does. */
    run(input = INPUT, { env = {}, shell = 'sh' } = {}) {
      const { command } = JSON.parse(fs.readFileSync(file, 'utf8')).statusLine;
      const r = spawnSync(shell, ['-c', command], { input, env: { PATH: process.env.PATH, HOME: home, COLUMNS: '77', ...env }, cwd: os.tmpdir(), timeout: 10000 });
      return { out: r.stdout.toString(), err: r.stderr.toString(), code: r.status };
    },
  };
}
const connected = (h) => {
  const r = h.limits.connect();
  assert.equal(r.ok, true, r.message);
  assert.equal(r.state, 'on');
  assert.deepEqual(h.logged, []);
  return r;
};
const refused = (h, pattern) => {
  const before = fs.existsSync(h.file) ? h.text() : null;
  const r = h.limits.connect();
  assert.equal(r.ok, false);
  assert.match(r.message, pattern);
  assert.equal(r.state, 'off');
  assert.equal(fs.existsSync(h.file) ? h.text() : null, before);
  assert.equal(fs.existsSync(h.at('statusline.sh')), false);
  assert.deepEqual(h.logged, []);
};
const withLine = (command, more = {}) => JSON.stringify({ statusLine: { type: 'command', command, ...more } });

// --- text edits

test('one member of a JSON text is changed and nothing else', () => {
  const v = { type: 'command', command: 'c "q" [ a ] { b }' };
  const parse = (s) => JSON.parse(s.replace(/^\uFEFF/, ''));
  for (const text of [
    '{}', '{ }\n', '{"a":1}', '{ "a": 1 }', '{\n  "a": 1\n}\n', '{\r\n\t"a": [1, {"statusLine": 2}],\r\n\t"b": "}\\"{,"\r\n}', '\uFEFF{\n    "a": 1e400,\n\n    "n": 12345678901234567890\n}',
    '{"z":{"a":[[],{}]},"1":null,"0":true}',
  ]) {
    const next = setMember(text, 'statusLine', v);
    assert.deepEqual(parse(next), { ...parse(text), statusLine: v }, text);
    const back = removeMember(next, 'statusLine');
    if (Object.keys(parse(text)).length) assert.equal(back, text);
    else assert.deepEqual(parse(back), {});
  }
  assert.equal(setMember('{\n    "a": 1\n}\n', 's', { type: 'x' }), '{\n    "a": 1,\n    "s": {\n        "type": "x"\n    }\n}\n');
  assert.equal(setMember('{"s": 1, "b" : "x", "s" :  [2, 3]  }', 's', raw('9.0')), '{"s": 1, "b" : "x", "s" :  9.0  }'); // the last one counts
  assert.equal(getRaw('{"a": {"s": 1}, "\\u0073": -2.5e3}', 's'), '-2.5e3');
  assert.equal(getRaw('{"a": 1}', 's'), null);
  assert.equal(removeMember('{"s": 1, "b": 2}', 's'), '{"b": 2}');
});

test('nested members', () => {
  const hook = [{ matcher: '*', hooks: [{ type: 'command', command: 'x y' }] }];
  const path_ = ['hooks', 'PermissionRequest'];
  const pretty = '{\n  "hooks": {\n    "Stop": [\n      1\n    ]\n  },\n  "z": 1\n}\n';
  const next = setPath(pretty, path_, hook);
  assert.equal(next, `${JSON.stringify({ hooks: { Stop: [1], PermissionRequest: hook }, z: 1 }, null, 2)}\n`);
  assert.equal(removePath(next, path_), pretty);
  for (const text of ['{}', '{"a": 1}', '{\n  "a": 1\n}', '{\n\t"hooks": {},\n\t"a": 1\n}', '{"hooks":{"Stop":[]}}', '{\n  "hooks": {"Stop": []}\n}']) {
    const changed = setPath(text, path_, hook);
    const value = JSON.parse(text);
    assert.deepEqual(JSON.parse(changed), { ...value, hooks: { ...value.hooks, PermissionRequest: hook } });
    assert.deepEqual(JSON.parse(getPath(changed, path_)), hook);
    if (text.includes('\n')) assert.ok(!text.includes('{}') || changed === JSON.stringify(JSON.parse(changed), null, '\t'), changed);
    if (!text.includes('{}')) assert.equal(removePath(changed, path_), text);
  }
  assert.equal(getPath('{"hooks": 5}', path_), null);
  assert.equal(removePath('{"hooks": 5}', path_), '{"hooks": 5}');
});

test('a file that changes between reading and writing is not overwritten', (t) => {
  const h = setup(t, '{"a":1}');
  const s = createClaudeSettings({ home: h.home });
  const was = s.read();
  fs.writeFileSync(h.file, '{"a":2}');
  assert.throws(() => s.write(was, '{"a":3}'), /changed by somebody else/);
  assert.equal(h.text(), '{"a":2}');
  assert.deepEqual(fs.readdirSync(path.dirname(h.file)), ['settings.json']);
  s.backUp(was);
  s.backUp(was);
  assert.equal(h.backups().length, 2);
});

// --- connecting

test('no settings file: created, works, and gone again afterwards', async (t) => {
  const h = setup(t, undefined);
  assert.equal(h.limits.state(), 'off');
  connected(h);
  assert.deepEqual(h.json(), { statusLine: { type: 'command', command: COMMAND } });
  assert.equal(fs.statSync(h.file).mode & 0o777, 0o600);
  assert.deepEqual(h.backups(), []);
  assert.deepEqual(h.run(), { out: '', err: '', code: 0 });
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
  assert.equal(fs.statSync(h.at('claude-limits.json')).mode & 0o777, 0o600);
  assert.equal(fs.statSync(h.at()).mode & 0o777, 0o700);
  assert.deepEqual((await claudeWindows(h.home)).map((w) => [w.label, w.pct]), [['5h', 23.5], ['Week', 41.2]]);
  assert.deepEqual(h.leftovers(), []);
  assert.deepEqual(h.limits.disconnect(), { ok: true, message: 'Disconnected.', state: 'off' });
  assert.equal(fs.existsSync(h.file), false);
  assert.deepEqual(fs.readdirSync(h.at()), []);
  assert.deepEqual(await claudeWindows(h.home), []);
  assert.equal(h.limits.disconnect().message, 'Not connected.');
});

test('no ~/.claude: refused, nothing created', (t) => {
  const h = setup(t, null);
  refused(h, /no folder ~\/\.claude/);
  assert.deepEqual(fs.readdirSync(h.home), []);
});

test('an empty file counts as empty settings', (t) => {
  for (const text of ['', ' \n']) {
    const h = setup(t, text);
    connected(h);
    assert.equal(h.json().statusLine.command, COMMAND);
    h.limits.disconnect();
    assert.deepEqual(h.json(), {});
  }
});

test('other settings stay byte for byte, there and back', (t) => {
  for (const text of [
    '{\n    "model": "opus",\n    "permissions": {"allow": ["Bash(npm test)",  "x"]},\n    "big": 12345678901234567890\n}\n',
    '{"env":{"A":"\\u00e9"},"hooks":{}}',
    '{\r\n\t"theme": "dark"\r\n}\r\n',
  ]) {
    const h = setup(t, text);
    fs.chmodSync(h.file, 0o640);
    connected(h);
    assert.ok(h.text().startsWith(text.slice(0, text.lastIndexOf('}')).trimEnd()), h.text());
    assert.equal(fs.statSync(h.file).mode & 0o777, 0o640);
    assert.equal(h.backups().length, 1);
    assert.equal(fs.readFileSync(h.at(h.backups()[0]), 'utf8'), text);
    assert.equal(fs.statSync(h.at(h.backups()[0])).mode & 0o777, 0o600);
    assert.equal(h.limits.disconnect().ok, true);
    assert.equal(h.text(), text);
  }
});

test('an existing status line keeps its fields, output and exit code', (t) => {
  const command = `printf '%s\\n' "it's $COLUMNS" 'two \\ "lines"' | sed 's/two/2/'; cat | tr -d '\\n' | wc -c; printf '\\033[32mno newline'; echo oops >&2; exit 3`;
  const old = { type: 'command', command, padding: 2, refreshInterval: 5, hideVimModeIndicator: true, future: { a: [1] } };
  const text = `{\n  "statusLine": ${JSON.stringify(old)},\n  "model": "opus"\n}\n`;
  const h = setup(t, text);
  const plain = h.run();
  assert.equal(plain.code, 3);
  assert.match(plain.out, /^it's 77\n2 \\ "lines"\n/);
  assert.match(connected(h).message, /Your own status line stays/);
  assert.deepEqual(h.json().statusLine, { ...old, command: COMMAND });
  assert.deepEqual(h.run(), plain);
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
  assert.match(h.limits.disconnect().message, /former status line is back/);
  assert.equal(h.text(), text);
});

test('the former command sees the same input, environment and folder', (t) => {
  for (const command of [
    'cat', 'cat\n', 'echo a\necho b # comment', "awk '{print length($0)}'", 'pwd; echo "$#|$tmp|$input|$dir"', 'umask', 'env | grep -c edgemeter_', ':', 'read -r x; echo "$x"',
    '~/my\\ line.sh', '"$HOME/my line.sh" x',
  ]) {
    const h = setup(t, withLine(command));
    fs.writeFileSync(path.join(h.home, 'my line.sh'), '#!/bin/bash\n[[ -n $1 ]] && echo "$1"; cat\n', { mode: 0o755 });
    const env = { tmp: 'T', input: 'I', dir: 'D' };
    const inputs = [INPUT, `${INPUT}\n\n`, '{"no":"limits"}', '', 'x'.repeat(100000)];
    const plain = inputs.map((i) => h.run(i, { env }));
    connected(h);
    inputs.forEach((input, i) => assert.deepEqual(h.run(input, { env }), plain[i], `${command} (${i})`));
    assert.deepEqual(h.leftovers(), []);
  }
});

test('works with bash as sh, as on macOS', { skip: spawnSync('bash', ['-c', ':']).error ? 'no bash' : false }, (t) => {
  const h = setup(t, withLine('wc -c; exit 4'));
  const bin = path.join(h.home, 'bin');
  fs.mkdirSync(bin);
  fs.symlinkSync(spawnSync('bash', ['-c', 'command -v bash']).stdout.toString().trim(), path.join(bin, 'sh'));
  connected(h);
  const r = h.run(INPUT, { env: { PATH: `${bin}:${process.env.PATH}` }, shell: path.join(bin, 'sh') });
  assert.deepEqual([r.out.trim(), r.err, r.code], [String(Buffer.byteLength(INPUT)), '', 4]);
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
});

test('a missing former command fails as before, and the limits are saved', (t) => {
  const h = setup(t, withLine('~/.claude/gone.sh'));
  assert.equal(h.run().code, 127);
  connected(h);
  assert.equal(h.run().code, 127);
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
});

test('a slow former command does not delay the limits, and ends when Claude Code cancels it', async (t) => {
  const h = setup(t, withLine('echo $$ > "$HOME/pid"; sleep 5; echo late'));
  connected(h);
  const child = spawn('sh', [h.at('statusline.sh')], { env: { PATH: process.env.PATH, HOME: h.home }, stdio: ['pipe', 'ignore', 'ignore'] });
  const gone = new Promise((resolve) => { child.once('exit', (_code, signal) => resolve(signal)); });
  child.stdin.end(INPUT);
  const pid = () => Number(fs.existsSync(path.join(h.home, 'pid')) && fs.readFileSync(path.join(h.home, 'pid'), 'utf8'));
  for (let i = 0; i < 100 && !pid(); i += 1) await new Promise((r) => { setTimeout(r, 30); });
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
  assert.equal(pid(), child.pid, 'one process: the former command took the place of ours');
  child.kill('SIGTERM');
  assert.equal(await gone, 'SIGTERM');
});

test('input without limits does not touch the last known ones', (t) => {
  const h = setup(t, '{}');
  connected(h);
  h.run();
  h.run('{"session_name":"about \\"rate_limits\\" in quotes"}');
  assert.equal(fs.readFileSync(h.at('claude-limits.json'), 'utf8'), INPUT);
});

test('if the limits cannot be saved, the former command still runs', (t) => {
  const h = setup(t, withLine('cat; exit 2'));
  connected(h);
  // Root may write anywhere, so the script is pointed to a place where nobody can.
  fs.writeFileSync(h.at('statusline.sh'), fs.readFileSync(h.at('statusline.sh'), 'utf8').replaceAll('$edgemeter_dir/', '/dev/null/'));
  assert.deepEqual(h.run(), { out: INPUT, err: '', code: 2 });
});

// --- refusals

test('files that are not valid JSON are left alone', (t) => {
  for (const text of ['{ "a": 1, }', '// mine\n{}', '{"a": 1', '[]', '"x"', 'null']) refused(setup(t, text), /not valid JSON/);
  const h = setup(t, '');
  fs.writeFileSync(h.file, Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]));
  assert.match(h.limits.connect().message, /not valid JSON/);
});

test('a byte order mark stays', (t) => {
  const h = setup(t, '\uFEFF{"a":1}');
  connected(h);
  assert.ok(h.text().startsWith('\uFEFF{"a":1,'));
  h.limits.disconnect();
  assert.equal(h.text(), '\uFEFF{"a":1}');
});

test('write-protected, a folder, a dangling link, an unknown kind, hooks switched off', (t) => {
  const locked = setup(t, '{"a":1}');
  fs.chmodSync(locked.file, 0o444);
  refused(locked, /write-protected/);
  assert.equal(fs.statSync(locked.file).mode & 0o777, 0o444);

  const folder = setup(t, undefined);
  fs.mkdirSync(folder.file);
  assert.match(folder.limits.connect().message, /not a file/);

  const dangling = setup(t, undefined);
  fs.symlinkSync('../dotfiles/none.json', dangling.file);
  refused(dangling, /link to a file that does not exist/);

  for (const value of ['"x"', '[]', '7', '{"type":"plugin","command":"x"}', '{"type":"command","command":["x"]}']) {
    refused(setup(t, `{"statusLine":${value}}`), /does not understand/);
  }
  refused(setup(t, '{"disableAllHooks":true}'), /switched off/);
});

test('a symlink stays one, and its target is changed', (t) => {
  const h = setup(t, undefined);
  const real = path.join(h.home, 'dotfiles', 'claude.json');
  fs.mkdirSync(path.dirname(real));
  fs.writeFileSync(real, '{\n  "a": 1\n}\n');
  fs.symlinkSync('../dotfiles/claude.json', h.file);
  connected(h);
  assert.ok(fs.lstatSync(h.file).isSymbolicLink());
  assert.equal(JSON.parse(fs.readFileSync(real, 'utf8')).statusLine.command, COMMAND);
  assert.deepEqual(fs.readdirSync(path.dirname(real)), ['claude.json']);
  h.limits.disconnect();
  assert.ok(fs.lstatSync(h.file).isSymbolicLink());
  assert.equal(fs.readFileSync(real, 'utf8'), '{\n  "a": 1\n}\n');
});

test('CLAUDE_CONFIG_DIR is followed, and found again without it', (t) => {
  const h = setup(t, '{}', { folder: 'work claude', env: (home) => ({ CLAUDE_CONFIG_DIR: path.join(home, 'work claude') }) });
  fs.mkdirSync(path.join(h.home, '.claude'));
  connected(h);
  assert.equal(fs.existsSync(path.join(h.home, '.claude/settings.json')), false);
  const other = createClaudeLimits({ home: h.home });
  assert.equal(other.state(), 'on');
  assert.equal(other.connect().message, 'Already connected.');
  assert.equal(other.disconnect().ok, true);
  assert.equal(h.text(), '{}');
  connected(setup(t, '{}', { env: () => ({ CLAUDE_CONFIG_DIR: 'relative' }) }));
});

test('odd but harmless status lines', (t) => {
  for (const text of ['{"statusLine": null, "a": 1}', '{"statusLine":{}}', '{"statusLine":{"command":"echo hi"}}', withLine('  ', { padding: 1 })]) {
    const h = setup(t, text);
    connected(h);
    const { statusLine } = h.json();
    assert.deepEqual([statusLine.type, statusLine.command], ['command', COMMAND]);
    assert.equal(h.run().code, 0);
    h.limits.disconnect();
    assert.equal(h.text(), text);
  }
});

// --- doing it twice, and changes by others

test('connecting twice changes nothing', (t) => {
  const h = setup(t, withLine('echo mine'));
  connected(h);
  const files = () => [h.text(), fs.readFileSync(h.at('statusline.sh'), 'utf8'), h.backups()];
  const before = files();
  assert.equal(connected(h).message, 'Already connected.');
  assert.deepEqual(files(), before);
  assert.equal(h.run().out, 'mine\n');
  fs.appendFileSync(h.at('statusline.sh'), 'an old version'); // is brought up to date
  connected(h);
  assert.deepEqual(files(), before);
});

test('a status line changed since is respected', (t) => {
  const original = JSON.stringify({ statusLine: { type: 'command', command: 'echo old' }, a: 1 });
  const theirs = JSON.stringify({ a: 1, statusLine: { type: 'command', command: 'echo new', padding: 3 } });
  const h = setup(t, original);
  connected(h);
  fs.writeFileSync(h.file, theirs);
  assert.equal(h.limits.state(), 'broken');
  const r = h.limits.disconnect();
  assert.deepEqual([r.ok, r.state], [true, 'off']);
  assert.match(r.message, /left it as it is/);
  assert.equal(h.text(), theirs);

  connected(h);
  fs.writeFileSync(h.file, original);
  assert.equal(h.limits.state(), 'broken');
  connected(h); // again: wraps what is there now
  assert.equal(h.run().out, 'old\n');
  fs.writeFileSync(h.file, '{"a": 1}'); // removed by the user
  assert.equal(h.limits.state(), 'broken');
  h.limits.disconnect();
  assert.equal(h.text(), '{"a": 1}');
});

test('other fields changed since stay; Claude Code may have rewritten the file', (t) => {
  const h = setup(t, withLine('echo old', { padding: 1 }));
  connected(h);
  const now = h.json();
  now.statusLine.padding = 9;
  now.theme = 'dark';
  fs.writeFileSync(h.file, JSON.stringify(now, null, 2));
  assert.equal(h.limits.state(), 'on');
  h.limits.disconnect();
  assert.deepEqual(h.json(), { statusLine: { type: 'command', command: 'echo old', padding: 9 }, theme: 'dark' });

  const none = setup(t, '{"a":1}');
  connected(none);
  fs.writeFileSync(none.file, JSON.stringify({ ...none.json(), b: 2 }, null, 2));
  none.limits.disconnect();
  assert.deepEqual(none.json(), { a: 1, b: 2 });
});

test('our script inside a longer command of the user stays there', (t) => {
  const h = setup(t, '{"a":1}');
  connected(h);
  const text = withLine(`${COMMAND} | cat; echo more`);
  fs.writeFileSync(h.file, text);
  assert.equal(h.limits.state(), 'on');
  assert.equal(h.limits.connect().ok, true);
  const r = h.limits.disconnect();
  assert.equal(r.ok, false);
  assert.match(r.message, /still runs ~\/\.edgemeter\/statusline\.sh/);
  assert.equal(h.text(), text);
  assert.ok(fs.existsSync(h.at('statusline.sh')));
});

test('settings broken since: nothing is touched', (t) => {
  const h = setup(t, withLine('echo old'));
  connected(h);
  fs.writeFileSync(h.file, '{ oops');
  assert.equal(h.limits.state(), 'broken');
  for (const r of [h.limits.connect(), h.limits.disconnect()]) {
    assert.deepEqual([r.ok, r.state], [false, 'broken']);
    assert.match(r.message, /not valid JSON/);
  }
  assert.equal(h.text(), '{ oops');
  assert.ok(fs.existsSync(h.at('statusline.sh')));
});

test('the script was deleted', (t) => {
  const h = setup(t, '{"a":1}');
  connected(h);
  fs.rmSync(h.at(), { recursive: true });
  assert.equal(h.limits.state(), 'broken');
  assert.match(connected(h).message, /Connected again/);
  assert.equal(h.run().code, 0);
  fs.rmSync(h.at(), { recursive: true });
  const r = h.limits.disconnect();
  assert.deepEqual([r.ok, r.state], [true, 'off']);
  assert.equal(h.text(), '{"a":1}');
});

test('a file of the same name that is not ours is left alone', (t) => {
  const h = setup(t, withLine('~/.edgemeter/statusline.sh'));
  fs.mkdirSync(h.at());
  fs.writeFileSync(h.at('statusline.sh'), 'echo mine');
  assert.equal(h.limits.state(), 'off');
  for (const r of [h.limits.connect(), h.limits.disconnect()]) {
    assert.equal(r.ok, false);
    assert.match(r.message, /not from EdgeMeter/);
  }
  assert.equal(fs.readFileSync(h.at('statusline.sh'), 'utf8'), 'echo mine');
});

test('a failed write leaves no trace of a connection', (t) => {
  const h = setup(t, '{"a":1}');
  connected(h);
  const script = fs.readFileSync(h.at('statusline.sh'), 'utf8');
  fs.writeFileSync(h.file, withLine('echo x'));
  fs.chmodSync(h.file, 0o444);
  assert.equal(h.limits.connect().state, 'broken');
  assert.equal(fs.readFileSync(h.at('statusline.sh'), 'utf8'), script);
});

test('the lines the README of 1.0 gave out', (t) => {
  const line = String.raw`{"statusLine":{"type":"command","command":"i=$(cat); d=\"$HOME/.edgemeter\"; case \"$i\" in *'\"rate_limits\"'*) mkdir -p \"$d\" && printf '%s' \"$i\" > \"$d/limits.$$\" && mv \"$d/limits.$$\" \"$d/claude-limits.json\";; esac"}}`;
  assert.equal(JSON.parse(line).statusLine.command, SNIPPET);
  const h = setup(t, line);
  assert.equal(h.limits.state(), 'on');
  h.run();
  assert.ok(fs.existsSync(h.at('claude-limits.json')));
  assert.match(connected(h).message, /Already connected/);
  assert.equal(h.text(), line);
  assert.deepEqual([h.limits.disconnect().state, h.text(), h.backups().length], ['off', '{}', 1]);

  const own = setup(t, withLine(`${SNIPPET}; echo mine`));
  assert.equal(own.limits.state(), 'on');
  const r = own.limits.disconnect();
  assert.deepEqual([r.ok, r.state], [false, 'on']);
  assert.match(r.message, /Your own status line command/);
});
