// "Always allow npm test in this project": which commands that is offered for, and the rule itself.
//
// EdgeMeter does not apply rules. It writes one exact rule, without a wildcard, into the list that Claude Code keeps for the
// project (<project>/.claude/settings.local.json), and Claude Code applies it. Measured with 2.1.358:
//   Bash(npm test) lets `npm test` run, also as a part of a command whose other parts are allowed anyway, in a subfolder of
//   the project, and behind `timeout 5`, `nohup`, `NODE_ENV=…`. Not `npm test -- --foo`, `npm test && rm x`, `npm test > x`,
//   `npm --prefix ../x test`, `cd ../other && npm test`. A running session knows the rule after about a second.
//   In a git repository Claude Code reads the file at the root of the main checkout, for all its folders and worktrees;
//   elsewhere the one in the folder where the session was started.
// Codex has rules for the beginning of a command only (prefix_rule), which allow whatever follows. Gemini CLI takes no
// answers. So neither is offered one.
//
// ruleFor() knows a short list of commands. Everything else is null: this is no place for guesses.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Refusal, createClaudeSettings } from '../main/claude-settings.js';
import { getPath, raw as asWritten, removePath, setPath } from '../main/json-edit.js';
import { writeFileAtomic } from '../main/store.js';
import { addElement, removeElement } from './json-array.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/* ---------- which commands */

// Plain words of ASCII, one space between them. No quotes, operators, variables, globs, comments, backslashes, ~ or %.
const PLAIN = /^[A-Za-z0-9.][A-Za-z0-9_.:/=,-]*(?: [A-Za-z0-9_.:/=,-]+)*$/;
const MAX = 120;

// Relative, no segment that begins with a dot: neither ../ nor .git, .env, .github.
const SEGMENTS = '(?:\\./)?[A-Za-z0-9_][A-Za-z0-9_.-]*(?:/[A-Za-z0-9_][A-Za-z0-9_.-]*)*/?';
const inside = new RegExp(`^(?:\\.|${SEGMENTS})$`);
const testWord = /(?:^|[/_.-])(?:tests?|specs?|__tests__|e2e)(?:[/_.-]|$)/i;
/** What a test runner is pointed at gets run, so it has to be called a test. */
const tests = { test: (w) => w !== '.' && inside.test(w) && testWord.test(w) };
const pyTests = { test: (w) => /^[^:]+(?:::\w+){0,3}$/.test(w) && tests.test(w.split('::')[0]) };
const goFolders = /^(?:\.|\.\/(?:[A-Za-z0-9_][A-Za-z0-9_-]*\/)*(?:\.\.\.|[A-Za-z0-9_][A-Za-z0-9_-]*)?)$/;
const NUMBER = /^\d{1,4}$/;
const WORD = /^[A-Za-z_]\w*$/;
const PACKAGE = /^[A-Za-z0-9_][\w-]*$/;

/** flags: words as they are; values: word -> what may follow it; args: what may stand alone; one: at least one of these
 *  has to be there; tail: words that may stand at the very end. */
function fits(words, { flags = [], values = {}, args = null, one = null, tail = [] }) {
  const cut = words.length - tail.length;
  const rest = tail.length && cut >= 0 && tail.every((w, i) => words[cut + i] === w) ? words.slice(0, cut) : words;
  for (let i = 0; i < rest.length; i += 1) {
    const w = rest[i];
    if (flags.some((f) => (typeof f === 'string' ? f === w : f.test(w)))) continue;
    if (Object.hasOwn(values, w)) {
      i += 1;
      if (i >= rest.length || !values[w].test(rest[i])) return false;
    } else if (w.startsWith('-') || !args?.test(w)) return false;
  }
  return !one || one.some((w) => rest.includes(w));
}
/** <program> <what> …: each `what` with a list of its own. */
const parts = (specs) => ([what, ...words]) => Object.hasOwn(specs, what ?? '') && fits(words, specs[what]);
const only = (...list) => (words) => words.length === 1 && list.includes(words[0]);

// Names of scripts in package.json. What stands behind the colon is a list as well: build:deploy, test:update, lint:fix.
const SCRIPT = /^(?:test|tests|lint|typecheck|type-check|check-types|check|build|format:check|fmt:check|prettier:check)(?::(?:unit|integration|e2e|ci|all|coverage|types|js|ts|css|web|api|app|lib|client|server|main|renderer|once|run))?$/;
const script = (w) => SCRIPT.test(w);
/** <manager> run <script>, or <manager> <script> where that means the same. */
const manager = (short) => (words) => {
  const rest = words.filter((w) => w !== '-s' && w !== '--silent');
  if (rest.length === 2 && rest[0] === 'run') return script(rest[1]);
  return rest.length === 1 && short(rest[0]);
};
const bunRun = manager(() => false);

const PYTEST = {
  flags: ['-q', '-qq', '-v', '-vv', '-x', '-s', '-l', '--lf', '--ff', '--cov', '--no-header', '--no-cov', /^--tb=(?:short|long|line|no|auto|native)$/, /^--maxfail=\d{1,4}$/, /^--durations=\d{1,4}$/, /^-r[A-Za-z]{1,6}$/],
  values: { '-k': WORD, '-m': WORD, '-n': /^(?:\d{1,3}|auto)$/ },
  args: pyTests,
};
const MYPY = { flags: ['--strict', '--pretty', '--ignore-missing-imports', '--no-error-summary'], args: inside };
const pythonModule = parts({ pytest: PYTEST, mypy: MYPY });
const python = (words) => words[0] === '-m' && pythonModule(words.slice(1));
const CARGO = {
  flags: ['--release', '--all', '--workspace', '--all-targets', '--all-features', '--no-default-features', '--lib', '--bins', '--tests', '--examples', '--quiet', '-q', '--verbose', '-v', '--locked', '--offline', '--frozen'],
  values: { '-p': PACKAGE, '--package': PACKAGE },
};
const GO = ['-v', '-race', '-short', '-cover', /^-count=\d{1,4}$/, /^-timeout=\d{1,4}[smh]$/];
const TSCONFIG = /^tsconfig(?:\.[A-Za-z0-9_-]+)?\.json$/;
const PRETTIER = ['--check', '-c', '--list-different', '-l'];

const PROGRAMS = {
  npm: manager((w) => w === 'test'),
  pnpm: manager(script),
  yarn: manager(script),
  // `bun build` is a bundler; `bun test` has a runner of its own.
  bun: (words) => bunRun(words) || (words[0] === 'test' && fits(words.slice(1), { flags: ['--coverage', '--bail'], args: tests })),

  vitest: parts({ run: { flags: ['--coverage', '--silent', '--bail=1'], args: tests } }),
  jest: { flags: ['--ci', '--coverage', '--runInBand', '-i', '--verbose', '--silent', '--bail', '--watchAll=false', '--no-cache', '--passWithNoTests'], args: tests },
  mocha: { flags: ['--bail', '--exit'], args: tests },
  // `node file` runs that file, whatever it is; without one it looks for tests by their names.
  node: only('--test'),
  tsc: { flags: ['--noEmit', '-b', '--build', '--pretty', '--skipLibCheck', '--strict'], values: { '-p': TSCONFIG, '--project': TSCONFIG } },
  eslint: { flags: ['--quiet', '--cache', /^--max-warnings=\d{1,4}$/, /^--ext=[A-Za-z.,]+$/], values: { '--max-warnings': NUMBER, '--ext': /^[A-Za-z.,]+$/ }, args: inside },
  prettier: { flags: PRETTIER, args: inside, one: PRETTIER },
  biome: parts({ check: { args: inside }, lint: { args: inside }, ci: { args: inside } }),

  pytest: PYTEST,
  mypy: MYPY,
  python, python3: python,
  pyright: { args: inside },
  flake8: { args: inside },
  ruff: parts({ check: { flags: ['--quiet', '-q', '--no-fix'], args: inside }, format: { flags: ['--check', '--diff', '--quiet', '-q'], args: inside, one: ['--check'] } }),
  black: { flags: ['--check', '--quiet', '-q', '--diff'], args: inside, one: ['--check'] },
  isort: { flags: ['--check', '--check-only', '-c', '--diff'], args: inside, one: ['--check', '--check-only', '-c'] },

  cargo: parts({
    test: { ...CARGO, flags: [...CARGO.flags, '--doc', '--no-run', '--no-fail-fast'] },
    check: CARGO,
    build: CARGO,
    clippy: { ...CARGO, tail: ['--', '-D', 'warnings'] },
    fmt: { flags: ['--all', '--check'], one: ['--check'] },
  }),
  go: parts({ test: { flags: GO, values: { '-run': WORD }, args: goFolders }, vet: { args: goFolders }, build: { flags: ['-v', '-race'], args: goFolders } }),
  gofmt: { flags: ['-l', '-d', '-s'], args: inside, one: ['-l', '-d'] },

  make: only('test', 'check', 'lint', 'build', 'typecheck'),
  './gradlew': only('test', 'check', 'lint', 'build'),
  swift: only('test', 'build'),
  dotnet: only('test', 'build'),
  rspec: { args: tests },

  // Only looking. No pager without a terminal; -c, --output, --ext-diff, --textconv and names of branches are not in here.
  git: parts({
    status: { flags: ['-s', '--short', '-b', '--branch', '--porcelain'] },
    diff: { flags: ['--stat', '--name-only', '--name-status', '--cached', '--staged', 'HEAD'] },
    log: { flags: ['--oneline', '--stat', '--graph', '--all', /^-\d{1,4}$/], values: { '-n': NUMBER } },
    branch: { flags: ['--show-current', '-a', '-v', '-vv', '-r'] },
  }),
};

function known([program, ...words]) {
  if (!Object.hasOwn(PROGRAMS, program)) return false;
  const spec = PROGRAMS[program];
  return typeof spec === 'function' ? spec(words) === true : fits(words, spec);
}

/** The fields of a call of Bash that change nothing about what is run. Anything else, also a field that is new: no rule. */
const HARMLESS = ['command', 'description', 'timeout'];

/** Pure. request as in docs/architecture.md -> { rule: 'Bash(npm test)', text: 'npm test', where: 'edgemeter' } | null */
export function ruleFor(request) {
  if (request?.tool !== 'claude-code' || request.answerable !== true || request.kind !== 'command' || request.title !== 'Run a command') return null;
  const input = request.detail?.json;
  const text = request.detail?.command;
  if (!isObj(input) || typeof text !== 'string' || input.command !== text || request.detail.meta?.reason) return null;
  if (!Object.keys(input).every((k) => HARMLESS.includes(k) || input[k] === false)) return null;
  if (text.length > MAX || !PLAIN.test(text) || !known(text.split(' '))) return null;
  return { rule: `Bash(${text})`, text, where: request.project };
}

/* ---------- which folder */

const real = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};
const kind = (p) => {
  try {
    const s = fs.lstatSync(p);
    return s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'folder' : s.isFile() ? 'file' : 'other';
  } catch (err) {
    return err.code === 'ENOENT' ? 'none' : 'other';
  }
};
const within = (p, folder) => p === folder || p.startsWith(folder.endsWith(path.sep) ? folder : `${folder}${path.sep}`);
function* parents(from) {
  for (let at = from; ; at = path.dirname(at)) {
    yield at;
    if (at === path.dirname(at)) return;
  }
}

/** Where the session was started. Claude Code names the folder of its logs after it: every other character is a "-". */
function startOf(cwd, transcript) {
  if (typeof transcript !== 'string') return null;
  const name = path.basename(path.dirname(transcript));
  const fit = [...parents(path.normalize(cwd))].filter((p) => p.replace(/[^A-Za-z0-9]/g, '-') === name);
  return fit.length === 1 ? fit[0] : null;
}

/** The root of the main checkout for a folder in a git repository, the folder itself elsewhere, null if it is not clear. */
export function rootOf(folder) {
  for (const at of parents(folder)) {
    const git = path.join(at, '.git');
    const what = kind(git);
    if (what === 'none') continue;
    if (what === 'folder') return at;
    if (what !== 'file') return null;
    // A worktree names its repository. Only if that one names the worktree as well: the file could point anywhere.
    try {
      const gitdir = /^gitdir: (.+?)\r?\n?$/.exec(fs.readFileSync(git, 'utf8'))?.[1] ?? '';
      const main = /^(\/.+)\/\.git\/worktrees\/[^/]+$/.exec(gitdir)?.[1];
      if (!main || kind(path.join(main, '.git')) !== 'folder') return null;
      const back = real(fs.readFileSync(path.join(gitdir, 'gitdir'), 'utf8').trim());
      return back && back === real(git) ? main : null;
    } catch {
      return null;
    }
  }
  return folder;
}

const LOCAL = path.join('.claude', 'settings.local.json');

/** Is the file checked in? Then a rule in it would go to everybody. The index of git holds the names as plain text; version 4
 *  leaves out what a name has in common with the one before, which can be .claude/settings.json. */
function isCheckedIn(folder) {
  const git = path.join(folder, '.git');
  if (kind(git) !== 'folder') return false;
  try {
    return fs.readdirSync(git).filter((f) => f === 'index' || f.startsWith('sharedindex.'))
      .some((f) => {
        const bytes = fs.readFileSync(path.join(git, f));
        return bytes.includes(bytes[7] === 4 ? 'local.json' : 'settings.local.json');
      });
  } catch {
    return true;
  }
}

/** Throws a Refusal unless the file is one in this folder, and only for this computer. */
function inspect(folder, file, nice) {
  const root = real(folder);
  if (!root) throw new Refusal(`The folder ${nice(folder)} does not exist any more.`);
  for (const p of [path.dirname(file), file]) {
    const what = kind(p);
    if (what === 'other' || (what === 'link' && !within(real(p) ?? '/', root))) throw new Refusal(`${nice(p)} leads out of the project, so EdgeMeter left it alone.`);
  }
  // Even inside the project: it could be the settings.json that everybody shares.
  if (kind(file) === 'link') throw new Refusal(`${nice(file)} is a link to another file, so EdgeMeter left it alone.`);
  if (isCheckedIn(folder)) throw new Refusal(`${nice(file)} is checked in to git, so a rule there would go to everybody who has the project.`);
}

/**
 * A file that EdgeMeter creates must not be swept up by the next `git add -A`. .git/info/exclude is the list of git for
 * that which stays on this computer. git itself is not run: on a Mac without developer tools that opens a dialog.
 */
function keepOutOfGit(folder, nice) {
  const git = path.join(folder, '.git');
  if (kind(git) !== 'folder') return;
  const list = path.join(git, 'info', 'exclude');
  try {
    const text = kind(list) === 'none' ? '' : fs.readFileSync(list, 'utf8');
    if (/^\/?(?:\*\*\/)?\.claude\/settings\.local\.json\s*$/m.test(text)) return;
    fs.mkdirSync(path.dirname(list), { recursive: true });
    fs.appendFileSync(list, `${text && !text.endsWith('\n') ? '\n' : ''}/.claude/settings.local.json\n`);
  } catch (err) {
    throw new Refusal(`${nice(list)} could not be written (${err.code}), so the rule might have ended up in git. EdgeMeter did not save it.`);
  }
}

/** The project of a request: { folder, file } | null. Looks at the disk, changes nothing. */
export function placeOf({ cwd, transcript, home }) {
  const start = cwd && path.isAbsolute(cwd) && startOf(cwd, transcript);
  const folder = start && rootOf(start);
  // A rule for the home folder, or for something above it, would not be one for a project.
  if (!folder || within(real(home) ?? home, real(folder) ?? folder)) return null;
  const file = path.join(folder, LOCAL);
  try {
    inspect(folder, file, (p) => p);
  } catch {
    return null;
  }
  return { folder, file };
}

/* ---------- writing them */

const AT = ['permissions', 'allow'];
const allowed = (value, file) => {
  const { permissions } = value;
  const list = isObj(permissions) ? permissions.allow : undefined;
  if ((permissions !== undefined && !isObj(permissions)) || (list !== undefined && !Array.isArray(list))) throw new Refusal(`EdgeMeter does not understand the "permissions" in ${file}, so it left them alone.`);
  return list ?? [];
};

/** The rules that EdgeMeter has written, kept in ~/.edgemeter/rules.json: nothing but what stands in the settings as well. */
export function createRules({ home, now = Date.now }) {
  const settings = createClaudeSettings({ home, now });
  const { dir, nice } = settings;
  const book = path.join(dir, 'rules.json');
  const fileOf = (r) => path.join(r.folder, LOCAL);
  const show = (r) => ({ id: r.id, tool: 'claude-code', text: r.rule.slice('Bash('.length, -1), where: path.basename(r.folder), file: nice(fileOf(r)), at: r.at });

  function records() {
    let text;
    try {
      text = fs.readFileSync(book, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw new Refusal(`${nice(book)} cannot be read.`);
    }
    try {
      return JSON.parse(text).rules.filter((r) => isObj(r) && ['id', 'rule', 'folder'].every((k) => typeof r[k] === 'string')
        && Number.isFinite(r.at) && /^Bash\([^()]+\)$/.test(r.rule) && path.isAbsolute(r.folder));
    } catch {
      throw new Refusal(`${nice(book)} is damaged. Your rules still stand in the settings of the projects.`);
    }
  }
  function save(list) {
    settings.prepareFolder();
    try {
      writeFileAtomic(book, `${JSON.stringify({ rules: list }, null, 2)}\n`, { mode: 0o600 });
    } catch (err) {
      throw new Refusal(`${nice(book)} could not be written (${err.code}).`);
    }
  }
  const stands = (r) => {
    if (kind(fileOf(r)) === 'none') return false;
    try {
      return allowed(settings.read(fileOf(r)).value, '').includes(r.rule);
    } catch {
      return true;              // cannot be read now: it may still be there
    }
  };
  function change(was, next, text) {
    settings.verify(was, text, next);
    settings.backUp(was);
    settings.write(was, text);
  }

  return {
    file: (place) => nice(place.file),

    /** Synchronous. Throws a Refusal, and has then changed nothing. */
    add(rule, { folder, file }) {
      inspect(folder, file, nice);
      const list = records();
      const box = path.dirname(file);
      const newBox = kind(box) === 'none';
      let saved = false;
      try {
        if (newBox) {
          try {
            fs.mkdirSync(box);
          } catch (err) {
            throw new Refusal(`The folder ${nice(box)} could not be created (${err.code}).`);
          }
        }
        const was = settings.read(file);
        const allow = allowed(was.value, nice(file));
        if (allow.includes(rule)) return; // stands there already; if somebody else wrote it, it is not ours to list
        const text = was.empty ? '{}\n' : was.text;
        const old = getPath(text, AT);
        if (was.text === null) keepOutOfGit(folder, nice);
        // First in the book: a rule that is written must never be missing from the list.
        save([...list.filter((r) => !(r.rule === rule && r.folder === folder)), { id: crypto.randomUUID(), rule, folder, at: now(), made: newBox ? 'folder' : was.text === null ? 'file' : null }]);
        saved = true;
        change(was, { ...was.value, permissions: { ...was.value.permissions, allow: [...allow, rule] } },
          old === null ? setPath(text, AT, [rule]) : setPath(text, AT, asWritten(addElement(old, rule))));
      } catch (err) {
        if (saved) save(list);
        if (newBox) {
          try {
            fs.rmdirSync(box);
          } catch { /* was not created, or somebody uses it */ }
        }
        throw err;
      }
    },

    /** [{ id, tool, text, where, file, at }], newest first. A rule that was taken out by hand is not in it any more. */
    list() {
      try {
        return records().filter(stands).map(show).reverse();
      } catch {
        return [];
      }
    },

    /** Returns a sentence; throws a Refusal, and has then changed nothing. */
    remove(id) {
      const list = records();
      const mine = list.find((r) => r.id === id);
      if (!mine) return 'This rule is not there any more.';
      const file = fileOf(mine);
      if (kind(file) !== 'none') {
        if (!within(real(file) ?? '/', real(mine.folder) ?? '\0')) throw new Refusal(`${nice(file)} leads out of the project, so EdgeMeter left it alone.`);
        const was = settings.read(file);
        const allow = allowed(was.value, nice(file));
        if (allow.includes(mine.rule)) {
          const next = structuredClone(was.value);
          let { text } = was;
          for (let at = allow.length - 1; at >= 0; at -= 1) {
            if (allow[at] !== mine.rule) continue;
            next.permissions.allow.splice(at, 1);
            text = setPath(text, AT, asWritten(removeElement(getPath(text, AT), at)));
          }
          if (!next.permissions.allow.length) {
            text = removePath(text, AT);
            delete next.permissions.allow;
            if (!Object.keys(next.permissions).length) delete next.permissions;
          }
          change(was, next, text);
          if (mine.made && !Object.keys(next).length) {
            try {
              fs.rmSync(file);
              if (mine.made === 'folder') fs.rmdirSync(path.dirname(file));
            } catch { /* somebody uses it */ }
          }
        }
      }
      save(list.filter((r) => r !== mine));
      const { text, where } = show(mine);
      return `Claude Code asks again about ${text} in ${where}.`;
    },
  };
}
