import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parse, toRequest } from '../../src/permissions/request.js';
import { createRules, placeOf, ruleFor } from '../../src/permissions/rules.js';
import { ACCEPTED } from './rules-accepted.mjs';
import { bash, codex, hook, makeApp, makeHome, nothing, quiet, sessionLog, until } from './helpers.mjs';

const requestOf = (p, tool = 'claude-code') => {
  const { payload, ...rest } = parse(Buffer.from(JSON.stringify(p)));
  return toRequest(tool, payload, rest).request;
};
const rule = (command, input = {}) => ruleFor(requestOf({ ...bash(command), tool_input: { command, ...input } }))?.rule ?? null;

test('offered: exactly the command, without a wildcard', () => {
  for (const c of ACCEPTED) assert.equal(rule(c, { description: 'x', timeout: 1000 }), `Bash(${c})`);
  assert.deepEqual(ruleFor(requestOf(bash('npm test'))), { rule: 'Bash(npm test)', text: 'npm test', where: 'my project' });
});

test('not offered: everything else', () => {
  const bad = `
npm test && rm -rf x|npm test; id|npm test | sh|npm test & id|npm test > x|npm test 2>&1|npm test $(id)|npm test \`id\`|npm test $X|npm test *|npm test:*|npm run test:*|npm test ?|npm test #x|npm test "a"|npm test 'a'|npm te\\st|(npm test)|{ npm test; }|!npm test
FOO=1 npm test|NODE_OPTIONS=--require=./x npm test|env npm test|time npm test|command npm test|exec npm test|sudo npm test|nohup npm test|timeout 5 npm test|cd x && npm test|xargs npm test|npm test ~|npm test %x
npm test -- --foo|npm test --prefix ../..|npm --prefix ../.. test|npm test --prefix=/tmp|npm test --script-shell=./x|npm test --node-options=--require=./x|npm test --registry=http://x|npm --registry=http://x test|npm test --userconfig=x|npm test --workspace=x|npm test -w x|npm test --ignore-scripts=false|npm test foo|npm run test foo|npm run|npm|npm t|npm tst
npm run deploy|npm run postinstall|npm run preinstall|npm run prepare|npm run prepublishOnly|npm run release|npm run build:deploy|npm run build:publish|npm run build:push|npm run build:docker|npm run test:update|npm run lint:fix|npm run format|npm run fix|npm run start|npm run clean|npm run dev|npm run tests:run:x|npm run Test|npm run test:|npm run :test|npm run ../test|npm run test.sh|npm run-script test
npm install|npm i|npm ci|npm publish|npm exec tsc|npm x tsc|npx x|npx tsc|npx vitest run|npx --yes eslint .|bunx tsc|bun x tsc|bun run x.ts|bun x.ts|bun build x|bun install|pnpm install|pnpm dlx x|pnpm exec tsc|pnpm add x|pnpm -C ../x test|pnpm -r test|yarn|yarn install|yarn add x|yarn dlx x|yarn node x|yarn --cwd ../x test|yarn publish|corepack yarn test
node x.js|node --test x.js|node -e 1|node --require ./x --test|node --test --import=./x|deno test|deno run x|python x.py|python -c 1|python -m http.server|python -m pytest deploy.py|python -m pip install x|python3 -m pytest -p evil|python -m|python|ruby x|perl x|bash x.sh|sh test.sh|./test.sh|/bin/npm test|./npm test|bin/npm test|x/../npm test
pytest deploy.py|pytest ../tests|pytest /tmp/tests|pytest -p evil|pytest -c x.ini|pytest --rootdir=..|pytest -o addopts=x|pytest --basetemp=tests|pytest --junitxml=tests|pytest --override-ini=x|pytest -W error|pytest tests/../../x|pytest tests/.hidden|pytest .git/tests|pytest -k|pytest -n -1|pytest tests/a.py::a::b::c::d
git -c core.pager=./x log|git -c alias.status=!x status|git diff --output=x|git diff --ext-diff|git log --ext-diff|git log --textconv|git diff --no-index a b|git log -p --output=x|git --git-dir=x status|git -C .. status|git --exec-path=. status|git st|git s|git lg|git push|git commit|git checkout .|git branch x|git branch -D x|git branch -d x|git branch -m x|git stash|git clean -fdx|git reset --hard|git fetch|git pull|git config -l|git log origin/main|git diff main|git show|git blame x|git grep -O./x y|git|git status .|git log -n|git log -n x|git status --ignored=x|git -p log|git --paginate log
make|make deploy|make install|make clean|make test SHELL=./x|make -f x test|make -C .. test|make test deploy|make -j8 test|make all|gmake test|cmake --build .|ninja
cargo test --config x|cargo test --config=net.git-fetch-with-cli=true|cargo --config x test|cargo +nightly test|cargo test --manifest-path ../x|cargo test --target-dir=x|cargo test -Z x|cargo install x|cargo publish|cargo run|cargo clippy --fix|cargo fmt|cargo fmt --all|cargo test -- --ignored|cargo test foo|cargo clean|cargo update|cargo bench|cargo|cargo test -p ../x|cargo test -p|cargo clippy -- -D|cargo xtask
go test -exec ./x ./...|go test -toolexec=./x ./...|go build -o /tmp/x ./...|go build -ldflags=x .|go run .|go generate ./...|go install ./...|go get x|go test github.com/x/y|go test ../...|go test ./../x|go test -c ./...|go mod tidy|go test -overlay=x|go test -modfile=x|go vet -vettool=x ./...|go fmt ./...|gofmt -w .|gofmt .|go test ...
eslint . --fix|eslint --fix .|eslint -c x .|eslint --config=x .|eslint --rulesdir x .|eslint -o x .|eslint --resolve-plugins-relative-to .. .|eslint ..|eslint /|eslint --stdin|eslint --init|prettier .|prettier --write .|prettier --check --write .|prettier --check --plugin=./x .|prettier --check --config x .|biome check --write .|biome check --apply .|biome format .|biome|ruff check --fix .|ruff check --unsafe-fixes .|ruff format .|ruff check --config x .|black .|black --check --config x .|isort .|mypy --python-executable x .|mypy --config-file x .|mypy --install-types|pylint --init-hook=x .|flake8 --append-config x .
tsc -w|tsc --outDir ../x|tsc --outDir=/tmp|tsc -p ../x|tsc -p evil.json|tsc x.ts|tsc --plugins x|jest --config x|jest -c x|jest --updateSnapshot|jest -u|jest deploy.js|jest --globalSetup=x|jest --rootDir=..|vitest|vitest --run --config x|vitest run --config=x|vitest run -r ..|vitest run --reporter=./x|mocha -r x|mocha --require x|mocha deploy.js|rspec -r x|rspec spec/a -I x|rspec deploy.rb
./gradlew|./gradlew test publish|./gradlew test -Pevil=x|./gradlew test -I x|../gradlew test|/gradlew test|./mvnw test|gradle publish|dotnet run|dotnet test ../x|swift run|swift test --package-path ..|docker build .|terraform plan|kubectl get pods|curl x|wget x|rm x|ls|cat x|echo x|tox|nox|uv run pytest|poetry run pytest|hatch run test|composer test|bundle exec rspec
constructor|toString|__proto__|__proto__ x|hasOwnProperty test|git constructor|git __proto__|cargo toString|python -m constructor|ruff valueOf|go __proto__`.split(/[|\n]/).filter(Boolean);
  const withPipe = ['npm test | sh', 'npm test || rm x', 'git status | sh'];
  for (const c of [...bad, ...withPipe]) assert.equal(rule(c), null, c);
  for (const c of ['npm test\nrm x', 'npm test\r', 'npm test\n', '\nnpm test', 'npm\ttest', 'npm  test', ' npm test', 'npm test ', '', ' ', 'npm\u00a0test', 'npm\u2003test', 'n\u200bpm test', 'npm test\u200b', 'npm te\u00adst', '\u202enpm test', 'npm test\u0000', 'npm test\u001b[2K', 'np\u043c test', 'npm t\u0435st', '\uff4e\uff50\uff4d test', 'NPM test', 'npm Test', '\ufeffnpm test', 'npm te\u0301st', `npm test${' '.repeat(200)}`, `npm run test ${'-s '.repeat(60)}-s`, 'npm test\u2028rm x', 'npm test\\\nrm', 'eslint \u2215etc']) assert.equal(rule(c), null, JSON.stringify(c));
});

test('not offered: another tool, another field, anything the panel warns about', () => {
  for (const extra of [{ dangerouslyDisableSandbox: true }, { run_in_background: true }, { something_new: 1 }, { cwd: '/' }, { env: {} }, { command: ['npm', 'test'] }]) assert.equal(rule('npm test', extra), null, JSON.stringify(extra));
  assert.equal(rule('npm test', { run_in_background: false, dangerouslyDisableSandbox: false }), 'Bash(npm test)');
  for (const name of ['Monitor', 'PowerShell', 'mcp__x__bash']) assert.equal(ruleFor(requestOf({ ...bash('npm test'), tool_name: name })), null, name);
  assert.equal(ruleFor(requestOf(codex('Bash', { command: 'npm test' }), 'codex')), null);
  const r = requestOf(bash('npm test'));
  for (const wrong of [null, undefined, {}, { ...r, answerable: false }, { ...r, kind: 'other' }, { ...r, detail: null }, { ...r, detail: { ...r.detail, command: 'npm run test' } }, { ...r, detail: { ...r.detail, meta: { reason: 'x' } } }]) assert.equal(ruleFor(wrong), null);
});

const names = (p) => p.replace(/[^A-Za-z0-9]/g, '-');
const transcriptOf = (p) => `/h/.claude/projects/${names(p)}/x.jsonl`;
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: { PATH: process.env.PATH, HOME: cwd, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x', GIT_CONFIG_NOSYSTEM: '1' }, stdio: 'pipe' });

test('the folder is the one Claude Code reads: start of the session, root of the repository, main checkout of a worktree', (t) => {
  const home = fs.realpathSync(makeHome(t));
  const at = (p) => path.join(home, p);
  const place = (cwd, start = cwd) => { const p = placeOf({ cwd: at(cwd), transcript: transcriptOf(at(start)), home }); return p && path.relative(home, p.folder); };
  for (const d of ['plain/sub', 'repo/a/b', 'other/.git/worktrees/x', 'liar', 'sub/m', 'linked']) fs.mkdirSync(at(d), { recursive: true });
  assert.equal(place('plain'), 'plain');
  assert.equal(place('plain/sub', 'plain'), 'plain');
  assert.equal(place('plain/sub'), 'plain/sub');
  assert.equal(place('plain', 'plain/sub'), null, 'not clear');
  assert.equal(place('.'), null, 'home is no project');
  assert.equal(placeOf({ cwd: '/', transcript: transcriptOf('/'), home }), null);
  assert.equal(placeOf({ cwd: path.dirname(home), transcript: transcriptOf(path.dirname(home)), home }), null);
  assert.equal(placeOf({ cwd: null, transcript: transcriptOf('/x'), home }), null);
  assert.equal(placeOf({ cwd: at('plain'), transcript: null, home }), null);

  git(at('repo'), 'init', '-q');
  fs.writeFileSync(at('repo/f'), '');
  git(at('repo'), 'add', 'f');
  git(at('repo'), 'commit', '-qm', 'x');
  assert.equal(place('repo/a/b', 'repo/a'), 'repo');
  git(at('repo'), 'worktree', 'add', '-q', at('tree'));
  assert.equal(place('tree'), 'repo');
  fs.writeFileSync(at('liar/.git'), `gitdir: ${at('repo/.git/worktrees/tree')}\n`);
  assert.equal(place('liar'), null, 'a file that points into the repository of another project');
  fs.writeFileSync(at('sub/m/.git'), 'gitdir: ../.git/modules/m\n');
  assert.equal(place('sub/m'), null);
  fs.symlinkSync(at('repo'), at('sub/link'));
  fs.symlinkSync(at('repo/.git'), at('linked/.git'));
  assert.equal(place('linked'), null);

  fs.symlinkSync(at('other'), at('plain/.claude'));
  assert.equal(place('plain'), null, 'leads out');
  fs.mkdirSync(at('repo/.claude'));
  fs.symlinkSync(at('other/x.json'), at('repo/.claude/settings.local.json'));
  assert.equal(place('repo'), null, 'the file leads out');
  fs.rmSync(at('repo/.claude/settings.local.json'));
  fs.writeFileSync(at('repo/.claude/settings.json'), '{}');
  fs.symlinkSync('settings.json', at('repo/.claude/settings.local.json'));
  assert.equal(place('repo'), null, 'another name for the file everybody shares');
  fs.rmSync(at('repo/.claude/settings.local.json'));
  fs.rmSync(at('repo/.claude/settings.json'));
  assert.equal(place('repo'), 'repo');
  fs.writeFileSync(at('repo/.claude/settings.local.json'), '{}');
  assert.equal(place('repo'), 'repo');
  git(at('repo'), 'add', '-f', '.claude/settings.local.json');
  assert.equal(place('repo'), null, 'checked in');
  fs.writeFileSync(at('repo/.claude/settings.json'), '{}');
  git(at('repo'), 'add', '-f', '.claude');
  git(at('repo'), 'update-index', '--index-version', '4');
  assert.equal(fs.readFileSync(at('repo/.git/index')).includes('settings.local.json'), false);
  assert.equal(place('repo'), null, 'checked in, in the short form');
  // The home folder as a repository (dotfiles): its rules would hold everywhere.
  fs.mkdirSync(at('.git'));
  assert.equal(place('plain/sub'), null);
});

test('a new file with a rule stays out of git', (t) => {
  const home = fs.realpathSync(makeHome(t));
  const folder = path.join(home, 'dev/shop');
  fs.mkdirSync(folder, { recursive: true });
  const run = (...args) => execFileSync('git', ['-C', folder, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home } });
  run('init', '-q');
  const exclude = path.join(folder, '.git/info/exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.writeFileSync(exclude, 'mine.txt');
  const rules = createRules({ home });
  const place = { folder, file: path.join(folder, '.claude/settings.local.json') };
  rules.add('Bash(npm test)', place);
  fs.writeFileSync(path.join(folder, 'a.txt'), '');
  run('add', '-A');
  assert.equal(run('diff', '--cached', '--name-only'), 'a.txt\n');
  assert.equal(fs.readFileSync(exclude, 'utf8'), 'mine.txt\n/.claude/settings.local.json\n');
  rules.add('Bash(npm run lint)', place);
  assert.equal(fs.readFileSync(exclude, 'utf8').match(/settings/g).length, 1, 'once');
});

test('writing, listing, removing: what was there comes back byte for byte', (t) => {
  const home = fs.realpathSync(makeHome(t));
  const folder = path.join(home, 'dev/shop');
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, '.claude/settings.local.json');
  const place = { folder, file };
  const rules = createRules({ home, now: () => 5 });
  assert.deepEqual(rules.list(), []);
  rules.add('Bash(npm test)', place);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { permissions: { allow: ['Bash(npm test)'] } });
  assert.equal(fs.statSync(path.join(home, '.edgemeter/rules.json')).mode & 0o777, 0o600);
  const [r] = rules.list();
  assert.deepEqual({ ...r, id: 0 }, { id: 0, tool: 'claude-code', text: 'npm test', where: 'shop', file: '~/dev/shop/.claude/settings.local.json', at: 5 });
  rules.add('Bash(npm test)', place); // once is enough
  assert.equal(rules.list().length, 1);
  assert.match(rules.remove(r.id), /asks again about npm test in shop/);
  assert.equal(fs.existsSync(path.dirname(file)), false, 'made by us, empty again');
  assert.match(rules.remove(r.id), /not there any more/);

  fs.mkdirSync(path.dirname(file));
  for (const text of [
    '{\n    "permissions": {\n        "allow": [\n            "Bash(ls:*)",\n            "WebSearch"\n        ],\n        "deny": []\n    },\n    "x": 1.50\n}\n',
    '{"env":{"A":"b"}}', '{\r\n\t"permissions": {\r\n\t\t"deny": ["Read(.env)"]\r\n\t}\r\n}', '{}\n',
  ]) {
    fs.writeFileSync(file, text);
    rules.add('Bash(npm test)', place);
    rules.add('Bash(npm run lint)', place);
    const { allow } = JSON.parse(fs.readFileSync(file, 'utf8')).permissions;
    assert.deepEqual(allow.slice(-2), ['Bash(npm test)', 'Bash(npm run lint)']);
    assert.deepEqual(rules.list().map((x) => x.text), ['npm run lint', 'npm test']);
    for (const x of rules.list()) rules.remove(x.id);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
  }
  // Taken out by hand: gone from the list. Written by the user: not in it.
  rules.add('Bash(npm test)', place);
  fs.writeFileSync(file, '{"permissions":{"allow":["Bash(make test)"]}}');
  assert.deepEqual(rules.list(), []);
  rules.add('Bash(make test)', place);
  assert.deepEqual(rules.list(), []);
});

test('what is not understood or cannot be written is left alone, and is not in the list', (t) => {
  const home = fs.realpathSync(makeHome(t));
  const folder = path.join(home, 'shop');
  const file = path.join(folder, '.claude/settings.local.json');
  const place = { folder, file };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const rules = createRules({ home });
  for (const text of ['{ // x\n}', '[]', '{"permissions":[]}', '{"permissions":{"allow":"x"}}', 'null']) {
    fs.writeFileSync(file, text);
    assert.throws(() => rules.add('Bash(npm test)', place), /not valid JSON|does not understand/, text);
    assert.equal(fs.readFileSync(file, 'utf8'), text);
    assert.deepEqual(rules.list(), []);
  }
  fs.writeFileSync(file, '{}');
  fs.chmodSync(file, 0o444);
  assert.throws(() => rules.add('Bash(npm test)', place), /write-protected/);
  fs.rmSync(path.dirname(file), { recursive: true });
  fs.symlinkSync(home, path.dirname(file)); // exchanged since it was offered
  assert.throws(() => rules.add('Bash(npm test)', place), /leads out/);
  fs.rmSync(path.dirname(file));
  fs.writeFileSync(path.join(home, '.edgemeter/rules.json'), 'x');
  assert.throws(() => rules.add('Bash(npm test)', place), /damaged/);
  assert.equal(fs.existsSync(path.dirname(file)), false);
  // A book that somebody has written to: only whole entries count, and removing never leaves the project.
  fs.mkdirSync(path.join(home, 'secret/.claude'), { recursive: true });
  fs.symlinkSync(path.join(home, 'secret/.claude'), path.dirname(file));
  fs.writeFileSync(path.join(home, 'secret/.claude/settings.local.json'), '{"permissions":{"allow":["Bash(npm test)"]}}');
  fs.writeFileSync(path.join(home, '.edgemeter/rules.json'), JSON.stringify({ rules: [null, 1, { id: 'a' }, { id: 'b', rule: 'Read(x)', folder, at: 1 }, { id: 'c', rule: 'Bash(npm test)', folder, at: 1 }] }));
  assert.deepEqual(rules.list().map((r) => r.id), ['c']);
  assert.throws(() => rules.remove('c'), /leads out/);
});

test('"always": the rule first, then this request; and each failure says what happened', async (t) => {
  const { app, home, logs } = await makeApp(t, { connect: ['claude-code', 'codex'], tuning: { pollMs: 100_000 } });
  const folder = path.join(fs.realpathSync(home), 'shop');
  fs.mkdirSync(folder);
  const file = path.join(folder, '.claude/settings.local.json');
  const dir = path.join(home, 'logs', names(folder));
  fs.mkdirSync(dir, { recursive: true });
  const ask = async (command, more = {}) => {
    const log = sessionLog(dir, `s${Math.random()}`);
    log.call('t1', 'Bash', { command, description: 'say hi' });
    const h = hook(home, 'claude-code', bash(command, { cwd: folder, transcript_path: log.file, ...more }));
    return { log, h, r: await until(() => app.list()[0], 'request') };
  };
  let { log, h, r } = await ask('npm test');
  assert.deepEqual(r.rule, { text: 'npm test', where: 'shop', file: path.join(folder, '.claude/settings.local.json').replace(home, '~') });
  assert.equal(fs.existsSync(file), false, 'offering changes nothing');
  let answer = app.answer(r.id, 'always');
  assert.match(fs.readFileSync(file, 'utf8'), /Bash\(npm test\)/, 'before the answer');
  assert.match((await h.done).stdout, /"allow"/);
  log.decided('t1', 'allow');
  assert.deepEqual(await answer, { ok: true, confirmed: true, message: 'From now on npm test is always allowed in shop.' });
  const [mine] = app.getRules();
  assert.deepEqual(Object.keys(mine), ['id', 'tool', 'text', 'where', 'file', 'at']);
  const removed = app.removeRule(mine.id);
  assert.deepEqual([removed.ok, removed.rules, fs.existsSync(file)], [true, [], false]);

  // Cannot be written: nothing is answered, and it can still be answered.
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{ nonsense');
  ({ log, h, r } = await ask('npm test'));
  answer = await app.answer(r.id, 'always');
  assert.deepEqual([answer.ok, answer.open, /not valid JSON/.test(answer.message)], [false, true, true]);
  assert.equal(app.list().length, 1);
  answer = app.answer(r.id, 'deny');
  log.decided('t1', 'deny');
  assert.equal((await answer).ok, true);
  assert.match((await h.done).stdout, /"deny"/);
  fs.rmSync(path.dirname(file), { recursive: true });

  // Answered in the terminal a moment ago: no rule either.
  ({ log, h, r } = await ask('npm test'));
  log.declined('t1');
  assert.deepEqual(await app.answer(r.id, 'always'), { ok: false, message: 'This was already answered in the terminal.' });
  assert.equal(fs.existsSync(file), false);
  await h.done;

  // The rule is saved, the hook is gone.
  ({ log, h, r } = await ask('npm test'));
  process.kill(h.child.pid, 'SIGSTOP');
  answer = app.answer(r.id, 'always');
  process.kill(-h.child.pid, 'SIGKILL');
  answer = await answer;
  assert.equal(answer.ok, false);
  assert.match(answer.message, /^From now on npm test is always allowed in shop, but this one request was not answered from here\./);
  assert.equal(app.getRules().length, 1);

  // Not offered: not accepted.
  for (const [command, more] of [['npm publish', {}], ['npm test', { cwd: home }], ['npm test', { transcript_path: '/elsewhere/x.jsonl' }]]) {
    ({ h, r } = await ask(command, more));
    assert.equal(r.rule, null, command);
    answer = await app.answer(r.id, 'always');
    assert.deepEqual([answer.ok, answer.open], [false, true]);
    await app.answer(r.id, 'terminal');
    assert.deepEqual(quiet(await h.done), nothing);
  }
  assert.equal(app.getRules().length, 1);
  assert.doesNotMatch(logs.join('\n'), /npm/);
});
