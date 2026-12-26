#!/usr/bin/env node
// Builds dist/EdgeMeter-<version>-<arch>.zip for macOS, on Linux or macOS.
//   node scripts/package.mjs [--arch arm64|x64] [--project DIR] [--out DIR] [--keep]
// Needs curl, zip and unzip. Downloads are checked against known SHA-256 sums and cached outside the repository
// (EDGEMETER_CACHE overrides the place). See "Signature" below for how and why the app is signed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  APP_NAME, BUNDLE_ID, FRAMEWORK_BINARY, HELPER_KINDS, buildPlist, bundleVersion, copyApp, isMacho, manifest, readPlist, run, sha256, tree, turnOffFuses,
} from './package-lib.mjs';
import { verifyZip } from './package-verify.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values: args } = parseArgs({
  options: {
    arch: { type: 'string', multiple: true, default: ['arm64', 'x64'] },
    project: { type: 'string', default: repo }, // where package.json and src/ come from
    out: { type: 'string', default: path.join(repo, 'dist') },
    keep: { type: 'boolean', default: false }, // keep the unpacked build
  },
});

const cache = process.env.EDGEMETER_CACHE || (process.platform === 'darwin'
  ? path.join(os.homedir(), 'Library/Caches/edgemeter-build')
  : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'edgemeter-build'));

const RCODESIGN = {
  version: '0.29.0',
  x64: ['x86_64-unknown-linux-musl', 'dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002'],
  arm64: ['aarch64-unknown-linux-musl', '4af92c87ddf52f5f2d1258a3b4e56c7dcb8f1b2468df744976c5f139e031961f'],
};

const say = (text) => console.log(text);
const mb = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

/** Downloads once; a file whose sum is wrong is never kept. */
function download(url, name, expected) {
  const file = path.join(cache, name);
  if (fs.existsSync(file) && sha256(fs.readFileSync(file)) === expected) return file;
  fs.mkdirSync(cache, { recursive: true });
  const part = `${file}.${process.pid}.part`;
  say(`  downloading ${name}`);
  try {
    run('curl', ['-fsSL', '--proto', '=https', '--retry', '3', '-o', part, url]);
    const actual = sha256(fs.readFileSync(part));
    if (actual !== expected) throw new Error(`${name}: SHA-256 is ${actual}, expected ${expected}`);
    fs.renameSync(part, file);
  } finally { fs.rmSync(part, { force: true }); }
  return file;
}

/** The official macOS build of the Electron version in node_modules. */
function electronZip(arch) {
  const dir = path.join(repo, 'node_modules/electron');
  const { version } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const name = `electron-v${version}-darwin-${arch}.zip`;
  const base = `https://github.com/electron/electron/releases/download/v${version}`;
  // Two sources have to agree: the sums in the npm package (pinned by package-lock.json) and those of the release.
  const pinned = JSON.parse(fs.readFileSync(path.join(dir, 'checksums.json'), 'utf8'))[name];
  const sums = path.join(cache, `electron-v${version}-SHASUMS256.txt`);
  if (!fs.existsSync(sums)) {
    fs.mkdirSync(cache, { recursive: true });
    fs.writeFileSync(sums, run('curl', ['-fsSL', '--proto', '=https', '--retry', '3', `${base}/SHASUMS256.txt`]));
  }
  const line = fs.readFileSync(sums, 'utf8').split(/\r?\n/).find((l) => l.endsWith(` *${name}`) || l.endsWith(`  ${name}`));
  const published = line?.split(/\s/)[0];
  if (!pinned || pinned !== published) throw new Error(`${name}: checksums differ (npm ${pinned}, release ${published})`);
  return { version, file: download(`${base}/${name}`, name, pinned) };
}

function rcodesign() {
  const [target, sum] = RCODESIGN[process.arch] ?? [];
  if (!target) throw new Error(`No rcodesign build known for ${process.platform} ${process.arch}`);
  const name = `apple-codesign-${RCODESIGN.version}-${target}`;
  const archive = download(
    `https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F${RCODESIGN.version}/${name}.tar.gz`,
    `${name}.tar.gz`, sum);
  run('tar', ['-xzf', archive, '-C', cache]);
  return path.join(cache, name, 'rcodesign');
}

function patchPlists(contents, pkg) {
  const main = path.join(contents, 'Info.plist');
  const info = readPlist(main);
  const never = `${APP_NAME} does not use this.`;
  Object.assign(info, {
    CFBundleDevelopmentRegion: 'en',
    CFBundleDisplayName: APP_NAME,
    CFBundleExecutable: APP_NAME,
    CFBundleIconFile: 'icon.icns',
    CFBundleIdentifier: BUNDLE_ID,
    CFBundleName: APP_NAME, // Electron finds its helpers as "<CFBundleName> Helper"
    CFBundleShortVersionString: bundleVersion(pkg.version),
    CFBundleVersion: bundleVersion(pkg.version),
    LSApplicationCategoryType: 'public.app-category.developer-tools',
    LSUIElement: true, // no Dock icon
    NSHumanReadableCopyright: `Copyright © ${new Date().getFullYear()} EdgeMeter contributors. MIT licence.`,
    NSLocalNetworkUsageDescription: `${APP_NAME} connects to your local network only if you add a usage feed that is on it.`,
  });
  // The system kills an app that touches one of these without a text, so the keys stay, with an honest text.
  for (const key of Object.keys(info)) {
    if (/^NS(AudioCapture|Bluetooth\w*|Camera|Microphone)UsageDescription$/.test(key)) info[key] = never;
  }
  delete info.ElectronAsarIntegrity; // it describes default_app.asar, which is removed
  if (!info.LSMinimumSystemVersion) throw new Error('Electron no longer states a minimum macOS version');
  fs.writeFileSync(main, buildPlist(info));

  for (const kind of HELPER_KINDS) {
    const suffix = kind && ` (${kind})`;
    const from = `Electron Helper${suffix}`;
    const to = `${APP_NAME} Helper${suffix}`;
    const app = path.join(contents, 'Frameworks', `${to}.app`);
    fs.renameSync(path.join(contents, 'Frameworks', `${from}.app`), app);
    fs.renameSync(path.join(app, 'Contents/MacOS', from), path.join(app, 'Contents/MacOS', to));
    const plist = path.join(app, 'Contents/Info.plist');
    fs.writeFileSync(plist, buildPlist({
      ...readPlist(plist),
      CFBundleDisplayName: to,
      // Electron leaves this out. Without it rcodesign does not see a bundle and the app's seal omits the helpers.
      CFBundleExecutable: to,
      CFBundleIdentifier: `${BUNDLE_ID}.helper${kind && `.${kind}`}`,
      CFBundleName: to,
      CFBundleShortVersionString: bundleVersion(pkg.version),
      CFBundleVersion: bundleVersion(pkg.version),
    }));
  }
  const stray = fs.readdirSync(path.join(contents, 'Frameworks')).filter((n) => /^Electron Helper/.test(n));
  if (stray.length) throw new Error(`Unknown helper apps: ${stray.join(', ')}`);
}

/** Keeps English and German. Every other language of macOS falls back to English. */
function pruneLocales(contents) {
  const keep = /^(en|de)([_-].*)?\.lproj$/;
  for (const dir of ['Resources', 'Frameworks/Electron Framework.framework/Versions/A/Resources']) {
    const full = path.join(contents, dir);
    for (const name of fs.readdirSync(full)) {
      if (name.endsWith('.lproj') && !keep.test(name)) fs.rmSync(path.join(full, name), { recursive: true });
    }
    for (const name of ['en.lproj', 'de.lproj']) {
      if (!fs.existsSync(path.join(full, name))) throw new Error(`${dir}/${name} is missing`);
    }
  }
}

function addAppFiles(resources, pkg) {
  const app = path.join(resources, 'app');
  const { name, productName, version, description, type, main, license } = pkg;
  fs.mkdirSync(app);
  fs.writeFileSync(path.join(app, 'package.json'),
    `${JSON.stringify({ name, productName, version, description, type, main, license }, null, 2)}\n`);
  copyApp(args.project, app);
  for (const e of tree(app)) fs.chmodSync(e.full, e.kind === 'dir' ? 0o755 : 0o644);
}

// Signature
// ---------
// Ad-hoc ("-"): hashes only, no certificate. Apple silicon runs nothing without a valid signature, and renaming files
// or editing Info.plist breaks the one Electron ships, so everything is signed again, inside out.
//
// The hardened runtime stays OFF on purpose, and there are no entitlements. The hardened runtime switches on library
// validation, which wants the app and Electron Framework to share a Team ID. An ad-hoc signature has none, so dyld
// would refuse the framework and the app would die at launch. It would also forbid V8's JIT. Both can be undone with
// entitlements (disable-library-validation, allow-jit) in the app and every helper, but the hardened runtime is only
// needed for notarisation, which requires a Developer ID anyway. Without it neither restriction exists: the same
// set-up as Electron's own builds that `npm start` runs. If you have a Developer ID, sign with --options runtime,
// give the app and all helpers allow-jit, and keep library validation on.
function sign(app) {
  if (process.platform !== 'darwin') {
    run(rcodesign(), ['sign', app]);
    return `rcodesign ${RCODESIGN.version}`;
  }
  run('xattr', ['-cr', app]);
  const codesign = (target) => run('codesign', ['--force', '--sign', '-', '--timestamp=none', target]);
  const entries = tree(app);
  const bundles = entries.filter((e) => e.kind === 'dir' && /\.(app|framework)$/.test(e.rel))
    .map((e) => (e.rel.endsWith('.framework') ? `${e.full}/Versions/A` : e.full));
  const mains = new Set([...bundles, app].map((b) => {
    const plist = b.endsWith('/Versions/A') ? `${b}/Resources/Info.plist` : `${b}/Contents/Info.plist`;
    const exe = readPlist(plist).CFBundleExecutable;
    return b.endsWith('/Versions/A') ? `${b}/${exe}` : `${b}/Contents/MacOS/${exe}`;
  }));
  entries.filter((e) => e.kind === 'file' && isMacho(e.full) && !mains.has(e.full)).forEach((e) => codesign(e.full));
  bundles.sort((a, b) => b.split('/').length - a.split('/').length).forEach(codesign);
  codesign(app);
  return 'codesign';
}

function build(arch, pkg) {
  say(`\n${APP_NAME} ${pkg.version} ${arch}`);
  const electron = electronZip(arch);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemeter-package-'));
  try {
    run('unzip', ['-q', electron.file, '-d', path.join(work, 'electron')]);
    const folder = path.join(work, APP_NAME);
    const app = path.join(folder, `${APP_NAME}.app`);
    const contents = path.join(app, 'Contents');
    const resources = path.join(contents, 'Resources');
    fs.mkdirSync(folder);
    fs.renameSync(path.join(work, 'electron/Electron.app'), app);
    fs.renameSync(path.join(contents, 'MacOS/Electron'), path.join(contents, 'MacOS', APP_NAME));

    patchPlists(contents, pkg);
    pruneLocales(contents);
    fs.rmSync(path.join(resources, 'default_app.asar'));
    fs.rmSync(path.join(resources, 'electron.icns'));
    fs.copyFileSync(path.join(repo, 'assets/icon.icns'), path.join(resources, 'icon.icns'));
    fs.mkdirSync(path.join(resources, 'licenses'));
    fs.copyFileSync(path.join(repo, 'LICENSE'), path.join(resources, 'licenses/EdgeMeter.txt'));
    fs.copyFileSync(path.join(work, 'electron/LICENSE'), path.join(resources, 'licenses/Electron.txt'));
    fs.copyFileSync(path.join(work, 'electron/LICENSES.chromium.html'), path.join(resources, 'licenses/Chromium.html'));
    addAppFiles(resources, pkg);
    turnOffFuses(path.join(app, FRAMEWORK_BINARY));
    const signer = sign(app); // nothing inside the app may change after this line

    fs.copyFileSync(path.join(repo, 'install.command'), path.join(folder, 'install.command'));
    fs.chmodSync(path.join(folder, 'install.command'), 0o755);
    fs.copyFileSync(path.join(repo, 'assets/READ ME FIRST.txt'), path.join(folder, 'READ ME FIRST.txt'));

    fs.mkdirSync(args.out, { recursive: true });
    const zip = path.join(args.out, `${APP_NAME}-${pkg.version}-${arch}.zip`);
    const part = path.join(work, 'part.zip');
    run('zip', ['-q', '-r', '-y', '-X', '-9', part, APP_NAME], { cwd: work }); // -y stores symlinks as symlinks
    say(`  Electron ${electron.version}, signed with ${signer}`);
    verifyZip(part, { arch, version: pkg.version, sameAs: manifest(folder), log: say });
    fs.copyFileSync(part, `${zip}.part`);
    fs.renameSync(`${zip}.part`, zip);
    return zip;
  } finally {
    if (args.keep) say(`  kept ${work}`);
    else fs.rmSync(work, { recursive: true, force: true });
  }
}

try {
  const pkg = JSON.parse(fs.readFileSync(path.join(args.project, 'package.json'), 'utf8'));
  const zips = [...new Set(args.arch)].map((arch) => {
    if (!['arm64', 'x64'].includes(arch)) throw new Error(`Unknown architecture ${arch}`);
    return build(arch, pkg);
  });
  say('');
  for (const zip of zips) say(`${zip}  ${mb(fs.statSync(zip).size)}  sha256 ${sha256(fs.readFileSync(zip))}`);
} catch (error) {
  console.error(`\nPackaging failed: ${error.message}${error.stderr ? `\n${error.stderr}` : ''}`);
  process.exitCode = 1;
}
