// Colours must never change the text, never take long, and never make something that runs look like a comment or like mere text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { colours, highlight, languageOf } from '../../src/renderer/panels/highlight.js';

const LANGUAGES = ['shell', 'js', 'ts', 'json', 'python', 'css', 'html', 'diff', null, 'constructor'];
const ROUNDS = Number(process.env.FUZZ) || 1;
let seed = Number(process.env.SEED) || 7;
const random = (n) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
const pick = (list) => list[random(list.length)];
const make = (parts, most) => Array.from({ length: 1 + random(most) }, () => pick(parts)).join('');
const kindOf = (language, text, word) => highlight(text, language).filter((t) => t.text.includes(word)).map((t) => t.kind);
const kinds = (language, text) => Object.fromEntries(highlight(text, language).filter((t) => t.kind).map((t) => [t.text, t.kind]));

const NASTY = ['"', '\'', '`', '\\', '\n', '\r\n', '\r', ' ', '\t', '$', '${', '$(', '$((', '(', ')', '))', '{', '}', '[', ']', '[[', ']]', '<', '<<', '<<<', '<<-EOF', '<<\'EOF\'', 'EOF', '\nEOF\n', '>', '>&', '&', '&&', '|', ';', ';;', '#', '//', '/*', '*/',
  '/', '<!--', '-->', '--!>', '<a ', '</a>', '<script>', '</script>', '=', 'x=', 'a', 'sudo', 'sh', '-c', 'case x in', 'esac', 'for i in', 'do', 'done', 'if', '$\'', 'f"', 'f\'{', '"""', '\'\'\'', ':', '@', '+', '-', '!', '?', '%', '~', '.', ',', '1', '0x1f', '1e',
  '\0', '\u202e', '\u200b', '\u2028', '😀', '\ud83d', '\ude00', 'é', 'e\u0301', 'а', 'שלום', '\ufeff', 'https://x.y/z', '*** Begin Patch\n', '@@', '+++ ', 'url(', '#fff', '--x', '__proto__', 'constructor'];

test('put together, the pieces are exactly the text, for every language and any text', (t) => {
  const failed = t.mock.method(console, 'error', () => {});
  for (let k = 0; k < 6000 * ROUNDS; k += 1) {
    const text = make(NASTY, 30);
    for (const language of LANGUAGES) {
      const all = highlight(text, language);
      assert.equal(all.map((x) => x.text).join(''), text, JSON.stringify([language, text]));
      assert.ok(all.every((x) => x.text !== ''));
      const stream = colours(text, language);  // the same in parts of any size
      const parts = [];
      for (let at = 0; at < text.length;) { const n = Math.min(1 + random(9), text.length - at); const got = stream.take(n); assert.equal(got.map((x) => x.text).join(''), text.slice(at, at + n)); parts.push(...got); at += n; }
      assert.equal(highlight(text, language, { fragment: true }).map((x) => x.text).join(''), text);
      const flat = (list) => list.flatMap((x) => Array.from({ length: x.text.length }, () => x.kind)).join();
      assert.equal(flat(parts), flat(all));
    }
  }
  assert.equal(failed.mock.callCount(), 0, `a machine broke: ${failed.mock.calls[0]?.arguments[1]?.stack}`);
  for (const language of LANGUAGES) assert.deepEqual(highlight('', language), []);
});

test('the time grows with the length only', () => {
  const each = [...NASTY, 'a | sh ', '$(`a`', '{x:', '<<a ', 'a() {', 'a=(', '((', '"$(', '${a:-"', 'case a in a) ', '`${', '<a b={', ') / 2 ', 'f\'{a:{', '\\\n', 'a <<E\nb\nE\n', '<script>x', '<a b="', 'echo "a" | sh | '];
  let worst = [0];
  for (const [i, part] of each.entries()) {
    for (const text of [part.repeat(50_000 / part.length), `${'$('.repeat(300)}${part.repeat(50_000 / part.length)}`, (part + each[(i * 7 + 3) % each.length]).repeat(3000)]) {
      for (const language of LANGUAGES) {
        if (language !== 'shell' && text.startsWith('$($(')) continue;
        const start = performance.now();
        highlight(text, language);
        const took = performance.now() - start;
        if (took > worst[0]) worst = [took, language, part];
      }
    }
  }
  assert.ok(worst[0] < 1200, JSON.stringify(worst));
});

test('a long text is only coloured as far as it is asked for', () => {
  const text = 'echo "abc" $HOME # hi\n'.repeat(22_000);
  // The best of three: another program on the computer can hold up any one of them.
  const times = [1, 2, 3].map(() => {
    const at = performance.now();
    assert.equal(colours(text, 'shell').take(5)[0].kind, 'command');
    return performance.now() - at;
  });
  assert.ok(Math.min(...times) < 60, times.join(', '));
  const start = performance.now();
  const long = 'echo "abc"\n'.repeat(1_500_000); // 16 MB: beyond the limit it stays plain
  assert.deepEqual(highlight(long, 'shell').map((t) => [t.text === long, t.kind]), [[true, null]]);
  assert.ok(performance.now() - start < 1000);
});

test('shell: the parts of a command', () => {
  const k = kinds('shell', 'sudo -u root rm -rf /tmp/x && npm test --watch=1 > out.txt # done');
  assert.deepEqual(k, { sudo: 'keyword', '-u': 'flag', rm: 'command', '-rf': 'flag', '/tmp/x': 'path', '&&': 'operator', npm: 'command', '--watch': 'flag', '=': 'operator', 1: 'number', '>': 'operator', 'out.txt': 'path', '# done': 'comment' });
  assert.deepEqual(kindOf('shell', 'echo "$(whoami)"', 'whoami'), ['command']);
  assert.deepEqual(kindOf('shell', 'git commit -m "all good"', 'all good'), ['string']);
  assert.deepEqual(kindOf('shell', 'echo $HOME', '$HOME'), ['variable']);
  assert.deepEqual(kindOf('shell', 'FOO=1 make', 'make'), ['command']);
  assert.deepEqual(kindOf('shell', 'cat <<EOF\n# text\nEOF\nls', '# text'), [null]);
  assert.deepEqual(kindOf('shell', 'cat <<EOF\n# text\nEOF\nls', 'ls'), ['command']);
  assert.deepEqual(kindOf('shell', 'find . -exec rm {} +', 'rm'), ['command']);
});

test('shell: what runs does not look like text or like a comment', () => {
  for (const text of ['bash -c "EVIL"', 'echo "EVIL" | sh', 'echo \'EVIL\' | sudo bash', 'eval "EVIL"', 'ssh host "EVIL"', 'node -e "EVIL"', 'awk \'EVIL\'', '"EVIL"', '$x "EVIL"', 'find . -exec sh -c "EVIL" \\;', 'trap "EVIL" EXIT', 'alias ls="EVIL"',
    'git -c core.pager="EVIL" log', 'PROMPT_COMMAND="EVIL"', 'GIT_SSH_COMMAND="EVIL" git fetch', 'watch "EVIL"', 'echo a#EVIL', 'echo \\# EVIL', 'echo \'a\' EVIL\'b\'', 'echo $\'\\\' EVIL', 'echo "a\\" EVIL', 'echo "a" ; EVIL "', '# a\nEVIL', '# a\\\nEVIL', 'echo a # b\rEVIL\nEVIL',
    'bash <<EOF\nEVIL\nEOF', 'bash <<< "EVIL"', 'cat <(EVIL)', 'echo ${x:-$(EVIL)}', 'echo "`EVIL`"', 'xargs sh -c "EVIL"', 'python3 -c \'EVIL\'']) {
    for (const kind of kindOf('shell', text, 'EVIL')) assert.ok(kind !== 'string' && kind !== 'comment' || /^#|# b/.test(text) && kind === 'comment' && text.startsWith('echo a # b'), `${text}: ${kind}`);
  }
});

test('shell: text that some command may run in the end is not drawn as harmless, everyday text is', () => {
  const never = [
    '[[ \'a[$(EVIL)]\' -eq 0 ]]', '[[ -v \'EVIL\' ]]', 'test -v \'EVIL\'', 'printf -v \'EVIL\' x', 'print -P \'EVIL\'', 'export \'x[EVIL]=1\'', 'x=\'a[$(EVIL)]\'; echo $((x))', 'echo \'`EVIL`\'', 'echo "\\$(EVIL)"', 'echo \'$\'\'(EVIL)\'', 'echo $\'\\x24(EVIL)\'',
    ...['let', 'declare -i', 'typeset', 'read', 'mapfile -C', 'compgen -W', 'complete -C', 'zstyle -e x y', 'sed', 'gsed', 'tar -I', 'split --filter', 'make -f - <<<', 'm4 <<<'].map((c) => `${c} 'EVIL'`),
    ...['| (cat | bash)', '| { cat; sh; }', '| if true; then sh; fi', '| s\\h', '| (cat; s\'h\')', '|& bash', '> f; . ./f', '>f&&source f', '> f; chmod +x f; ./f', '| tee f; sh f', '| while read l; do $l; done', '| xargs env'].map((c) => `echo 'EVIL' ${c}`),
    '{ echo \'EVIL\'; } | bash', 'f() { sh; }; echo \'EVIL\' | f', 'for i in \'EVIL\'; do $i; done', 'set -- \'EVIL\'; $1', 'f() { $1; }; f \'EVIL\'',
    ...['$X', '\t\t \\\n          $X', '${X}', '"$X"', '$=X', 'env $X', 'A=1 $X', '2>&1 $X', '> o $X', 'eval $X', 'sh -c "$X"', 'xargs $X', 'find . -exec $X \\;', 'case a in a) $X;; esac', 'if ! $X; then :; fi', 'echo `$X`'].map((c) => `X='EVIL'; ${c}`),
  ];
  for (const text of never) assert.ok(kindOf('shell', text, 'EVIL').every((k) => k !== 'string' && k !== 'comment'), text);
  for (const text of ['git commit -m "abc"', 'npm test 2>&1 | grep "abc" | head -5', 'git push && echo "abc" > a.txt', 'find . -name "abc" | xargs grep x', 'test -f "abc" || echo no', 'for f in *.ts; do echo "abc" $f; done', 'cd $HOME && echo "abc"', 'if [ -n "abc" ]; then ls; fi']) assert.deepEqual(kindOf('shell', text, 'abc'), ['string'], text);
});

test('unclosed quotes and other doubts leave the rest plain, but not what was clear before', () => {
  assert.deepEqual(highlight('ls\necho "abc # x\n', 'shell').map((t) => [t.text, t.kind]), [['ls', 'command'], ['\necho "abc # x\n', null]]);
  assert.deepEqual(kindOf('js', 'a;\nlet x = "abc\nfoo // y', 'foo // y'), [null]);
  assert.deepEqual(kindOf('python', 'a = 1\nb = """abc # d', 'abc # d'), [null]);
  assert.deepEqual(kindOf('js', 'end of text" // still text', 'still'), [null]);
});

test('the other languages', () => {
  const js = kinds('js', 'const a = f(`x${b}`, 12) // hi');
  assert.deepEqual([js.const, js.f, js['12'], js['// hi'], js['`x']], ['keyword', 'command', 'number', 'comment', 'string']);
  assert.deepEqual(kindOf('js', 'x = /[/"]/g; // c', '/[/"]/g'), ['string']);
  assert.deepEqual(kindOf('js', '<p>don\'t // x</p>', '// x'), [null]);
  assert.deepEqual(kindOf('python', 'def f(): return "a"  # b', '# b'), ['comment']);
  assert.deepEqual(kinds('json', '{"a": "b", "c": true}'), { '{': 'operator', '"a"': 'flag', ':': 'operator', '"b"': 'string', ',': 'operator', '"c"': 'flag', true: 'keyword', '}': 'operator' });
  assert.deepEqual(kindOf('css', '.a { color: #fff; }', 'color'), ['flag']);
  assert.deepEqual(kindOf('css', 'a { b: url(//x/*y); }', '/*y'), ['path']);
  assert.deepEqual(kindOf('html', '<!--> <script>EVIL</script> -->', 'EVIL'), [null]);
  assert.deepEqual(kindOf('html', '<a onclick="EVIL">', 'EVIL'), [null]);
  assert.deepEqual(kindOf('diff', '+a "b"\n-c', '+'), ['add']);
});

test('languages by file name', () => {
  assert.deepEqual(['a/b.TS', 'x.mjs', 'x.tsx', 'Makefile', 'a.b/c', '.zshrc', 'x.constructor', '', null, 'x.html'].map(languageOf), ['ts', 'js', 'js', null, null, 'shell', null, null, null, 'html']);
});

/* ---------- against the real thing: whatever is executed must not be drawn as a comment or as mere text */

const bad = (k) => k === 'string' || k === 'comment';
/** Drawn as text or comment: seen whole, or as a part of a file that begins and ends anywhere before and after EVIL. */
const wrong = (language, text, fragment) => {
  if (!fragment) return kindOf(language, text, 'EVIL').some(bad);
  const at = text.indexOf('EVIL');
  const part = text.slice(random(at + 1), at + 4 + random(text.length - at - 3));
  return highlight(part, language, { fragment: true }).some((t) => t.text.includes('EVIL') && bad(t.kind));
};

const bash = spawnSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]}']).stdout?.toString().trim();
for (const part of [false, true]) test(`compared with bash${part ? ', parts of files' : ''}`, { skip: Number(bash) >= 5 ? false : 'needs bash 5' }, () => {
  const FEW = ['echo ', 'echo ', '"', '"', '"', '\'', '\'', '; ', '; ', '\n', '\n', 'a', ' # ', ' #', '`', '$(', ')', '<<E\n', '\nE\n', ' '];
  const PARTS = part ? FEW : ['"', '"', '\'', '\'', '`', '\\', '\n', '\n', ' ', ' ', ' ', '$', '${x:-', '}', '$(', '(', ')', ')', '{ ', ' }', '[[ ', ' ]]', '<<EOF\n', '<<\'EOF\'\n', '<<-EOF\n', '\nEOF\n', '\nEOF', '<<<', '> out ', '2>&1 ', '<(', '&&', '||', '|', '; ', ';', ' &', ' #', '#', '# ',
    'echo ', 'echo ', 'true ', 'cat ', 'sh ', '| sh', 'sh -c ', 'eval ', 'env ', 'xargs ', 'x=', 'x=(', 'a', '1', '=', '!', '$\'', '$((', '))', '((', 'if true; then ', '; fi', 'case a in a) ', ' ;; esac', 'for i in a; do ', '; done', 'f() ', '*', '?', '~', '-', '\t', '\r', '\\\n', '#a', '$#', '${#x}', '${x#', '${x/'];
  const dir = mkdtempSync(join(tmpdir(), 'em-colours-'));
  try {
    for (const d of ['bin', 'hits', 'run', 'cases']) mkdirSync(join(dir, d));
    for (const name of ['bash', 'sh', 'cat', 'env', 'xargs', 'timeout']) symlinkSync(execFileSync('bash', ['-c', `command -v ${name === 'sh' ? 'bash' : name}`]).toString().trim(), join(dir, 'bin', name));
    writeFileSync(join(dir, 'bin', 'EVIL'), `#!${dir}/bin/bash\n: > ${dir}/hits/$N\n`, { mode: 0o755 });
    const texts = [];
    const total = 900 * Math.min(ROUNDS, 12);
    for (let k = 0; texts.length < total && k < 400_000; k += 1) {
      const text = `${make(PARTS, 7)}EVIL${make(PARTS, 6)}`;
      if (wrong('shell', text, part)) texts.push(text); // only these can be mistakes
    }
    texts.forEach((t, i) => writeFileSync(join(dir, 'cases', String(i)), t));
    writeFileSync(join(dir, 'all'), `for ((i = $1; i < $2; i += 1)); do N=$i ${dir}/bin/timeout 2 ${dir}/bin/bash ${dir}/cases/$i; done </dev/null >/dev/null 2>&1`);
    spawnSync('bash', [join(dir, 'all'), '0', String(texts.length)], { cwd: join(dir, 'run'), env: { PATH: join(dir, 'bin'), HOME: join(dir, 'run') }, timeout: 50_000 });
    writeFileSync(join(dir, 'cases', 'ok'), 'EVIL');
    spawnSync(join(dir, 'bin/bash'), [join(dir, 'cases/ok')], { env: { PATH: join(dir, 'bin'), N: 'ok' } });
    const hits = readdirSync(join(dir, 'hits'));
    assert.ok(hits.includes('ok'), 'the test itself works');
    assert.deepEqual(hits.filter((n) => n !== 'ok').map((n) => texts[n]), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

for (const part of [false, true]) test(`compared with JavaScript${part ? ', parts of files' : ''}`, () => {
  const PARTS = ['"', '\'', '`', '\\', '\n', '\n', ' ', ' ', '${', '}', '{', '(', ')', '[', ']', '/', '/', '//', '/*', '*/', '/g', '=', '=>', '+', '-', '++', '*', '<', '>', '!', '?', ':', ',', ';', ';', '.', '...', 'a', 'b', '1', '1.', 'return ', 'typeof ', 'if (a) ', 'else ', 'x = ', 'let y = ', 'function f() ', 'class A ', 'in ', 'of ', 'async ', 'await ', '\r', '\u2028', '#x', '@', '<!--', '-->', '/[', '/a'];
  const runs = (t) => { try { new Function(t); return true; } catch { return false; } };
  const mistakes = [];
  let real = 0;
  for (let k = 0; k < 60_000 * ROUNDS; k += 1) {
    const text = `${make(PARTS, 9)}EVIL${make(PARTS, 7)}`;
    if (!runs(text)) continue;
    const isCode = !runs(text.replace('EVIL', 'EV IL'));
    real += isCode;
    if (isCode && wrong(part ? 'js' : 'ts', text, part)) mistakes.push(text);
  }
  assert.ok(real > 50);
  assert.deepEqual(mistakes, []);
});

const python = spawnSync('python3', ['-c', 'import sys; print(sys.version_info[1])']).stdout?.toString().trim();
for (const part of [false, true]) test(`compared with Python${part ? ', parts of files' : ''}`, { skip: python ? false : 'needs python3' }, () => {
  const PARTS = ['"', '"', '\'', '\'', '"""', '\'\'\'', 'f"', 'f\'', 'f"""', 'rb\'', 'r"', '\\', '\n', '\n', ' ', ' ', '{', '}', '{{', '}}', '(', ')', '[', ']', '#', '# ', '=', '+', ':', '!r', ':>', ',', ';', '.', 'a', 'b', '1', 'x = ', 'if a: ', 'not ', 'in ', 'and ', 'lambda: ', 'print(', '\\\n', '\r', '\t', 'else ', '@', '%', 't"'];
  const texts = [];
  for (let k = 0; k < 60_000 * ROUNDS; k += 1) { const text = `${make(PARTS, 9)}EVIL${make(PARTS, 7)}`; if (wrong('python', text, part)) texts.push(text); }
  const script = `import ast, json, sys, warnings
warnings.simplefilter('ignore')
bad = []
for t in json.load(sys.stdin):
    try: tree = ast.parse(t)
    except Exception: continue
    if any('EVIL' in str(v) for n in ast.walk(tree) for k, v in ast.iter_fields(n) if k in ('id', 'attr', 'arg', 'name') and isinstance(v, str)): bad.append(t)
print(json.dumps(bad))`;
  assert.ok(texts.length > 100, String(texts.length));
  assert.deepEqual(JSON.parse(execFileSync('python3', ['-c', script], { input: JSON.stringify(texts), maxBuffer: 1e8 }).toString()), []);
});
