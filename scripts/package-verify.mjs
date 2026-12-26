#!/usr/bin/env node
// Checks built zips without a Mac:  node scripts/package-verify.mjs [file.zip ...]   (default: everything in dist/)
// It unpacks each zip and recomputes the code signature from scratch: every page hash of every Mach-O file, the hashes
// of Info.plist and CodeResources, and the seal over every file of every bundle. `rcodesign verify` is not used: it
// calls itself unreliable and rejects the empty CMS block that ad-hoc signatures have. On macOS codesign is asked too.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinModules } from 'node:module';
import { fileURLToPath } from 'node:url';
import {
  APP_NAME, BUNDLE_ID, FRAMEWORK_BINARY, FUSES, HELPER_KINDS, bundleVersion, digest, isMacho, manifest, parsePlist, readFuses, readPlist, run, tree,
} from './package-lib.mjs';

const CPU = { x64: 0x01000007, arm64: 0x0100000c };
const ADHOC = 0x2;
const HASHES = { 1: ['sha1', 20], 2: ['sha256', 32] };
const SLOT = { info: 1, requirements: 2, resources: 3, entitlements: 5, derEntitlements: 7 };

function check(ok, message) { if (!ok) throw new Error(message); }

/** Parses and fully checks one thin 64-bit Mach-O file. Returns { identifier, flags, cdhash, executable, specials }. */
export function verifyMacho(file, { arch, info, resources } = {}) {
  const b = fs.readFileSync(file);
  const at = path.basename(file);
  check(b.readUInt32LE(0) === 0xfeedfacf, `${at}: not a thin 64-bit Mach-O file`);
  check(!arch || b.readUInt32LE(4) === CPU[arch], `${at}: wrong architecture`);
  const executable = b.readUInt32LE(12) === 2;
  let linkedit; let text; let signature; let firstSection = Infinity;
  for (let i = 0, p = 32; i < b.readUInt32LE(16); i++) {
    const cmd = b.readUInt32LE(p);
    if (cmd === 0x19) { // LC_SEGMENT_64
      const name = b.toString('latin1', p + 8, p + 24).replace(/\0+$/, '');
      const seg = { vmsize: Number(b.readBigUInt64LE(p + 32)), offset: Number(b.readBigUInt64LE(p + 40)), size: Number(b.readBigUInt64LE(p + 48)) };
      if (name === '__LINKEDIT') linkedit = seg;
      if (name === '__TEXT') {
        text = seg;
        for (let s = 0; s < b.readUInt32LE(p + 64); s++) firstSection = Math.min(firstSection, b.readUInt32LE(p + 72 + s * 80 + 48) || Infinity);
      }
    }
    if (cmd === 0x1d) signature = { offset: b.readUInt32LE(p + 8), size: b.readUInt32LE(p + 12) }; // LC_CODE_SIGNATURE
    p += b.readUInt32LE(p + 4);
  }
  check(signature, `${at}: not signed`);
  check(32 + b.readUInt32LE(20) <= firstSection, `${at}: load commands run into the code`);
  check(signature.offset % 16 === 0, `${at}: signature is not aligned`);
  check(signature.offset + signature.size === b.length, `${at}: signature is not at the end of the file`);
  check(linkedit.offset + linkedit.size === b.length && linkedit.vmsize >= linkedit.size, `${at}: __LINKEDIT does not cover the signature`);

  const blob = b.subarray(signature.offset);
  check(blob.readUInt32BE(0) === 0xfade0cc0 && blob.readUInt32BE(4) <= signature.size, `${at}: damaged signature`);
  const slots = new Map();
  for (let i = 0; i < blob.readUInt32BE(8); i++) {
    const offset = blob.readUInt32BE(16 + i * 8);
    slots.set(blob.readUInt32BE(12 + i * 8), blob.subarray(offset, offset + blob.readUInt32BE(offset + 4)));
  }
  const directories = [...slots].filter(([slot]) => slot === 0 || (slot >= 0x1000 && slot < 0x1005)).map(([, d]) => d);
  check(slots.has(0), `${at}: no code directory`);
  let result;
  for (const cd of directories) {
    check(cd.readUInt32BE(0) === 0xfade0c02, `${at}: damaged code directory`);
    const version = cd.readUInt32BE(8);
    const flags = cd.readUInt32BE(12);
    const hashAt = cd.readUInt32BE(16);
    const identAt = cd.readUInt32BE(20);
    const specialCount = cd.readUInt32BE(24);
    const codeCount = cd.readUInt32BE(28);
    const limit = cd.readUInt32BE(32);
    const [algorithm, size] = HASHES[cd[37]] ?? [];
    const page = 2 ** cd[39];
    check(algorithm && cd[36] === size, `${at}: unknown hash type`);
    check(flags === ADHOC, `${at}: flags are 0x${flags.toString(16)}, expected plain ad-hoc`);
    check(limit === signature.offset, `${at}: signature covers ${limit} of ${signature.offset} bytes`);
    check(codeCount === Math.ceil(limit / page), `${at}: wrong number of page hashes`);
    for (let i = 0; i < codeCount; i++) {
      const expected = cd.subarray(hashAt + i * size, hashAt + (i + 1) * size);
      check(digest(algorithm, b.subarray(i * page, Math.min((i + 1) * page, limit))).equals(expected), `${at}: page ${i} does not match`);
    }
    const special = (n) => (n <= specialCount ? cd.subarray(hashAt - n * size, hashAt - (n - 1) * size) : Buffer.alloc(size));
    const content = new Map([[SLOT.info, info], [SLOT.resources, resources], [2, slots.get(2)], [5, slots.get(5)], [7, slots.get(7)]]);
    for (const [n, data] of content) {
      const expected = data ? digest(algorithm, data) : Buffer.alloc(size);
      check(special(n).equals(expected), `${at}: ${Object.keys(SLOT).find((k) => SLOT[k] === n)} hash does not match`);
    }
    if (version >= 0x20400) {
      check(Number(cd.readBigUInt64BE(64)) === text.offset && Number(cd.readBigUInt64BE(72)) === text.size, `${at}: wrong executable segment`);
      check(Boolean(cd.readBigUInt64BE(80) & 1n) === executable, `${at}: wrong main-binary flag`);
    }
    if (algorithm === 'sha256') {
      result = {
        executable, flags,
        identifier: cd.toString('utf8', identAt, cd.indexOf(0, identAt)),
        cdhash: digest('sha256', cd).subarray(0, 20),
        entitlements: slots.has(SLOT.entitlements) || slots.has(SLOT.derEntitlements),
      };
    }
  }
  check(result, `${at}: no SHA-256 code directory`);
  if (executable) check(fs.statSync(file).mode & 0o100, `${at}: not executable`);
  return result;
}

/** Checks a bundle and everything nested in it. Returns the cdhash of its main executable. */
function verifyBundle(dir, arch, seen) {
  const framework = dir.endsWith('.framework');
  const root = framework ? path.join(dir, 'Versions/A') : path.join(dir, 'Contents');
  const infoFile = path.join(root, framework ? 'Resources/Info.plist' : 'Info.plist');
  const info = fs.readFileSync(infoFile);
  const plist = parsePlist(info.toString('utf8'));
  const name = plist.CFBundleExecutable;
  check(name, `${path.basename(dir)}: no CFBundleExecutable`);
  const main = path.join(root, framework ? name : `MacOS/${name}`);
  check(fs.existsSync(main), `${path.basename(dir)}: main executable is missing`);
  if (framework) {
    check(fs.readlinkSync(path.join(dir, 'Versions/Current')) === 'A', `${path.basename(dir)}: Versions/Current is not a link to A`);
    for (const n of fs.readdirSync(dir).filter((x) => x !== 'Versions')) {
      check(fs.lstatSync(path.join(dir, n)).isSymbolicLink() && fs.existsSync(path.join(dir, n)), `${path.basename(dir)}: ${n} is not a working link`);
    }
  }
  const sealFile = path.join(root, '_CodeSignature/CodeResources');
  const seal = fs.readFileSync(sealFile);
  const resources = parsePlist(seal.toString('utf8'));
  const signed = verifyMacho(main, { arch, info, resources: seal });
  check(signed.identifier === plist.CFBundleIdentifier, `${path.basename(dir)}: signed as ${signed.identifier}, not ${plist.CFBundleIdentifier}`);
  seen.push({ file: main, ...signed });

  const rules = Object.entries(resources.rules2).map(([re, r]) => ({ re: new RegExp(re), weight: r.weight?.value ?? r.weight ?? 1, ...r === true ? {} : { omit: r.omit, nested: r.nested } }));
  const ruleFor = (rel) => rules.filter((r) => r.re.test(rel)).sort((a, b) => b.weight - a.weight)[0];
  const listed = new Map(Object.entries(resources.files2));
  const skip = [];
  for (const e of tree(root)) {
    if (skip.some((s) => e.rel.startsWith(s)) || e.full === main || e.rel.startsWith('_CodeSignature')) continue;
    const isBundle = e.kind === 'dir' && /\.(app|framework)$/.test(e.rel);
    if (e.kind === 'dir' && !isBundle) continue;
    if (isBundle) skip.push(`${e.rel}/`);
    const rule = ruleFor(e.rel);
    const where = `${path.basename(dir)}: ${e.rel}`;
    let cdhash;
    if (isBundle) cdhash = verifyBundle(e.full, arch, seen);
    else if (e.kind === 'file' && isMacho(e.full)) {
      const macho = verifyMacho(e.full, { arch });
      seen.push({ file: e.full, ...macho });
      cdhash = macho.cdhash;
    }
    if (!rule || rule.omit) { check(!cdhash, `${where} is code but not sealed`); continue; }
    const entry = listed.get(e.rel);
    check(entry, `${where} is not in the seal`);
    listed.delete(e.rel);
    if (rule.nested) {
      check(cdhash && entry.cdhash?.equals(cdhash), `${where}: sealed code hash does not match`);
      check(entry.requirement === `cdhash H"${cdhash.toString('hex')}"`, `${where}: unexpected requirement`);
    } else if (e.kind === 'link') check(entry.symlink === e.target, `${where}: link differs from the seal`);
    else check(entry.hash2?.equals(digest('sha256', fs.readFileSync(e.full))), `${where}: changed after signing`);
  }
  check(listed.size === 0, `${path.basename(dir)}: sealed but missing: ${[...listed.keys()].slice(0, 5).join(', ')}`);
  for (const [rel, entry] of Object.entries(resources.files ?? {})) {
    const hash = Buffer.isBuffer(entry) ? entry : entry.hash;
    if (hash) check(hash.equals(digest('sha1', fs.readFileSync(path.join(root, rel)))), `${path.basename(dir)}: ${rel}: old-style seal differs`);
  }
  return signed.cdhash;
}

/** Files that src/main opens by name while the app runs: preloads, pages, parts. No import mentions them. */
const OPENED = [
  [/\bpath\.join\(here,\s*'([^']+)'/g, (dir) => dir],
  [/'(\.\.?\/[\w./-]+\.[cm]?js)'/g, (dir) => dir],
  [/\bfile:\s*'([^']+\.[cm]?js)'/g, (dir) => dir],
  [/\$\{ORIGIN\}\/([\w./-]+\.\w+)/g, (_dir, app) => path.join(app, 'src')], // edge://app/renderer/… is src/renderer/…
];

/** The app's own code: entry point present, every relative import inside the app, no npm package expected. */
export function verifyAppFiles(app) {
  const pkg = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'));
  check(pkg.main && fs.existsSync(path.join(app, pkg.main)), `app: ${pkg.main} is missing`);
  const problems = [];
  let count = 0;
  for (const e of tree(app)) {
    check(e.kind !== 'link', `app: ${e.rel} is a symlink`);
    if (!/\.(m?js|cjs|html)$/.test(e.rel)) continue;
    count++;
    const source = fs.readFileSync(e.full, 'utf8').replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');
    const pattern = e.rel.endsWith('.html')
      ? /<(?:script|link|img)\b[^>]*?\b(?:src|href)=["']([^"'#?]+)/g
      : /(?:^\s*import\s*|^\s*(?:import|export)\b[^'"`;=()]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bnew URL\s*\(\s*(?=[^)]*import\.meta\.url))["']([^"']+)["']/gm;
    if (e.rel.startsWith('src/main/')) {
      for (const [opened, from] of OPENED) {
        for (const [, target] of source.matchAll(opened)) {
          if (!fs.existsSync(path.resolve(from(path.dirname(e.full), app), target))) problems.push(`${e.rel}: ${target} is not in the app`);
        }
      }
    }
    for (const [, target] of source.matchAll(pattern)) {
      if (/^(node:|https?:|data:|file:|about:|electron$|electron\/)/.test(target) || builtinModules.includes(target)) continue;
      const relative = target.startsWith('.') || e.rel.endsWith('.html');
      const full = path.resolve(path.dirname(e.full), target.split(/[?#]/)[0]);
      if (!relative) problems.push(`${e.rel}: npm package "${target}" is not shipped`);
      else if (!full.startsWith(app + path.sep) || !fs.existsSync(full)) problems.push(`${e.rel}: ${target} is not in the app`);
    }
  }
  check(problems.length === 0, `app:\n    ${problems.join('\n    ')}`);
  return count;
}

function verifyIcns(file) {
  const b = fs.readFileSync(file);
  check(b.toString('latin1', 0, 4) === 'icns' && b.readUInt32BE(4) === b.length, 'icon.icns: bad header');
  const types = [];
  for (let p = 8; p < b.length; p += b.readUInt32BE(p + 4)) types.push(b.toString('latin1', p, p + 4));
  for (const t of ['ic04', 'ic05', 'ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']) check(types.includes(t), `icon.icns: ${t} is missing`);
}

/** Checks one zip; throws on the first problem. sameAs: manifest of the folder that was zipped. */
export function verifyZip(zip, { arch, version, sameAs, log = console.log } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-verify-'));
  try {
    run('unzip', ['-q', zip, '-d', temp]);
    check(fs.readdirSync(temp).join() === APP_NAME, 'zip: expected a single folder EdgeMeter');
    const folder = path.join(temp, APP_NAME);
    const names = fs.readdirSync(folder).sort().join('|');
    check(names === 'EdgeMeter.app|READ ME FIRST.txt|install.command', `zip: unexpected content ${names}`);
    if (sameAs) {
      const got = manifest(folder);
      const lost = sameAs.filter((l) => !got.includes(l));
      check(lost.length === 0 && got.length === sameAs.length, `zip: round trip changed ${lost.slice(0, 3).join('; ')}`);
      log(`  ok  zip round trip: ${got.length} entries, ${got.filter((l) => l.startsWith('link')).length} symlinks`);
    }
    check(fs.statSync(path.join(folder, 'install.command')).mode & 0o100, 'install.command is not executable');
    run('bash', ['-n', path.join(folder, 'install.command')]);

    const app = path.join(folder, `${APP_NAME}.app`);
    const contents = path.join(app, 'Contents');
    const info = readPlist(path.join(contents, 'Info.plist'));
    const want = {
      CFBundleIdentifier: BUNDLE_ID, CFBundleName: APP_NAME, CFBundleExecutable: APP_NAME, CFBundlePackageType: 'APPL',
      CFBundleIconFile: 'icon.icns', LSUIElement: true, ...(version && { CFBundleShortVersionString: bundleVersion(version), CFBundleVersion: bundleVersion(version) }),
    };
    for (const [k, v] of Object.entries(want)) check(info[k] === v, `Info.plist: ${k} is ${info[k]}`);
    check(/^\d+\.\d+/.test(info.LSMinimumSystemVersion), 'Info.plist: no LSMinimumSystemVersion');
    check(!info.ElectronAsarIntegrity, 'Info.plist: stale asar integrity');
    for (const kind of HELPER_KINDS) { // the names Electron looks for at run time
      const name = `${APP_NAME} Helper${kind && ` (${kind})`}`;
      const helper = path.join(contents, 'Frameworks', `${name}.app/Contents`);
      const plist = readPlist(path.join(helper, 'Info.plist'));
      check(plist.CFBundleExecutable === name && fs.existsSync(path.join(helper, 'MacOS', name)), `${name}: not found where Electron looks`);
      check(plist.CFBundleIdentifier === `${BUNDLE_ID}.helper${kind && `.${kind}`}`, `${name}: wrong identifier`);
    }
    check(!fs.existsSync(path.join(contents, 'Resources/default_app.asar')), 'default_app.asar is still there');
    verifyIcns(path.join(contents, 'Resources', info.CFBundleIconFile));
    log(`  ok  Info.plist, 4 helpers, icon; macOS ${info.LSMinimumSystemVersion} or later`);

    const main = fs.readFileSync(path.join(contents, 'MacOS', APP_NAME));
    const actual = Object.keys(CPU).find((a) => CPU[a] === main.readUInt32LE(4));
    const wanted = arch ?? path.basename(zip).match(/-(arm64|x64)\.zip$/)?.[1];
    check(!wanted || actual === wanted, `architecture is ${actual}, expected ${wanted}`);
    const seen = [];
    verifyBundle(app, actual, seen);
    const all = tree(app).filter((e) => e.kind === 'file' && isMacho(e.full));
    check(all.length === seen.length, `${all.length} Mach-O files, only ${seen.length} sealed`);
    check(seen.every((s) => !s.entitlements), 'unexpected entitlements');
    log(`  ok  signature: ${seen.length} Mach-O files (${actual}), ad-hoc, no hardened runtime, all pages and seals match`);

    const wire = readFuses(fs.readFileSync(path.join(app, FRAMEWORK_BINARY)));
    for (const [name, index] of Object.entries(FUSES)) check(wire[index] === '0', `fuse ${name} is on`);
    log(`  ok  fuses off: ${Object.keys(FUSES).join(', ')}`);
    log(`  ok  app code: ${verifyAppFiles(path.join(contents, 'Resources/app'))} files, all imports resolve`);

    if (process.platform === 'darwin') {
      run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app]);
      log('  ok  codesign --verify --deep --strict');
    }
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist');
  const zips = process.argv.length > 2 ? process.argv.slice(2)
    : fs.existsSync(dist) ? fs.readdirSync(dist).filter((n) => n.endsWith('.zip')).map((n) => path.join(dist, n)) : [];
  if (!zips.length) { console.error('Nothing to check. Run npm run package first.'); process.exit(1); }
  for (const zip of zips) {
    console.log(path.basename(zip));
    try { verifyZip(zip); } catch (error) { console.error(`  FAILED  ${error.message}`); process.exitCode = 1; }
  }
}
