// Shared helpers for package.mjs and package-verify.mjs. Node built-ins only.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const APP_NAME = 'EdgeMeter';
export const BUNDLE_ID = 'com.edgemeter.app';
export const HELPER_KINDS = ['', 'GPU', 'Plugin', 'Renderer'];
export const FRAMEWORK_BINARY = 'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework';

export const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024, ...opts });

export const digest = (algorithm, data) => createHash(algorithm).update(data).digest();
export const sha256 = (data) => digest('sha256', data).toString('hex');
export const isMacho = (file) => {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(4);
    if (fs.readSync(fd, b, 0, 4, 0) < 4) return false;
    return b.readUInt32LE(0) === 0xfeedfacf || b.readUInt32BE(0) === 0xcafebabe;
  } finally { fs.closeSync(fd); }
};

/** Every entry below root as { rel, kind: 'file'|'dir'|'link', mode, target? }, sorted, symlinks not followed. */
export function tree(root) {
  const out = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name);
      const st = fs.lstatSync(full);
      const entry = { rel: path.relative(root, full).split(path.sep).join('/'), full, mode: st.mode & 0o777 };
      if (st.isSymbolicLink()) out.push({ ...entry, kind: 'link', target: fs.readlinkSync(full) });
      else if (st.isDirectory()) { out.push({ ...entry, kind: 'dir' }); walk(full); }
      else out.push({ ...entry, kind: 'file' });
    }
  };
  walk(root);
  return out;
}

/** Text lines that describe a tree completely; two trees are equal when these are. */
/** The app's own files: all of src/ except what editors, tools and the system leave there. */
export function copyApp(project, app) {
  fs.cpSync(path.join(project, 'src'), path.join(app, 'src'), {
    recursive: true,
    dereference: true,
    filter: (from) => !/(^|[\\/])(\.[^\\/]+|node_modules|[^\\/]+\.(log|map|orig|swp))$/.test(path.relative(project, from)),
  });
}

export const manifest = (root) => tree(root).map((e) => {
  if (e.kind === 'link') return `link ${e.rel} -> ${e.target}`;
  if (e.kind === 'dir') return `dir  ${e.mode.toString(8)} ${e.rel}`;
  return `file ${e.mode.toString(8)} ${sha256(fs.readFileSync(e.full))} ${e.rel}`;
});

// ---- XML property lists -------------------------------------------------------------------------------------------

const unescapeXml = (s) => s.replace(/&(lt|gt|quot|apos|amp|#\d+|#x[\da-f]+);/gi, (_, e) => {
  if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
  return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[e.toLowerCase()];
});
const escapeXml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class Real { constructor(value) { this.value = value; } }

export function parsePlist(xml) {
  const body = xml.replace(/<\?[^]*?\?>|<!--[^]*?-->|<!DOCTYPE[^>]*>/g, '');
  const tokens = body.match(/<[^>]+>|[^<]+/g) ?? [];
  let i = 0;
  const skip = () => { while (i < tokens.length && !tokens[i].trim()) i++; };
  const next = () => { skip(); return tokens[i++]; };
  const text = (tag) => {
    let value = '';
    while (tokens[i] !== undefined && tokens[i] !== `</${tag}>`) value += tokens[i++];
    if (tokens[i++] === undefined) throw new Error(`plist: <${tag}> is not closed`);
    return unescapeXml(value);
  };
  const value = (token) => {
    switch (token) {
      case '<true/>': return true;
      case '<false/>': return false;
      case '<string/>': return '';
      case '<dict/>': return {};
      case '<array/>': return [];
      case '<data/>': return Buffer.alloc(0);
      case '<string>': return text('string');
      case '<integer>': return Number(text('integer'));
      case '<real>': return new Real(Number(text('real')));
      case '<data>': return Buffer.from(text('data').replace(/\s+/g, ''), 'base64');
      case '<array>': {
        const list = [];
        for (let t = next(); t !== '</array>'; t = next()) list.push(value(t));
        return list;
      }
      case '<dict>': {
        const dict = {};
        for (let t = next(); t !== '</dict>'; t = next()) {
          if (t !== '<key>') throw new Error(`plist: expected <key>, found ${t}`);
          const key = text('key');
          dict[key] = value(next());
        }
        return dict;
      }
      default: throw new Error(`plist: unexpected ${token}`);
    }
  };
  if (!/^<plist\b/.test(next() ?? '')) throw new Error('plist: no <plist> element');
  const result = value(next());
  if (next() !== '</plist>') throw new Error('plist: trailing content');
  return result;
}

export function buildPlist(root) {
  const write = (v, pad) => {
    if (v === true || v === false) return `${pad}<${v}/>`;
    if (typeof v === 'string') return `${pad}<string>${escapeXml(v)}</string>`;
    if (typeof v === 'number') return `${pad}<integer>${v}</integer>`;
    if (v instanceof Real) return `${pad}<real>${v.value}</real>`;
    if (Buffer.isBuffer(v)) return `${pad}<data>${v.toString('base64')}</data>`;
    const inner = `${pad}\t`;
    if (Array.isArray(v)) return [`${pad}<array>`, ...v.map((x) => write(x, inner)), `${pad}</array>`].join('\n');
    const rows = Object.keys(v).sort().map((k) => `${inner}<key>${escapeXml(k)}</key>\n${write(v[k], inner)}`);
    return [`${pad}<dict>`, ...rows, `${pad}</dict>`].join('\n');
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${write(root, '')}
</plist>
`;
}

export const readPlist = (file) => parsePlist(fs.readFileSync(file, 'utf8'));

// ---- Electron fuses -----------------------------------------------------------------------------------------------
// The framework binary holds a marker string, a version byte, a length byte and one character per fuse: '0' off,
// '1' on, 'r' removed. Same format @electron/fuses writes. It must be changed before signing.

const FUSE_MARKER = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
export const FUSES = { RunAsNode: 0, NodeOptionsEnvironmentVariable: 2, NodeCliInspectArguments: 3 };

function fuseWire(binary) {
  const at = binary.indexOf(FUSE_MARKER);
  if (at < 0 || binary.indexOf(FUSE_MARKER, at + 1) >= 0) throw new Error('fuses: expected exactly one fuse block');
  const start = at + FUSE_MARKER.length;
  if (binary[start] !== 1) throw new Error(`fuses: unknown block version ${binary[start]}`);
  return { start: start + 2, length: binary[start + 1] };
}
export function readFuses(binary) {
  const { start, length } = fuseWire(binary);
  return binary.toString('latin1', start, start + length);
}
export function turnOffFuses(file) {
  const binary = fs.readFileSync(file);
  const { start, length } = fuseWire(binary);
  const fd = fs.openSync(file, 'r+');
  try {
    for (const [name, index] of Object.entries(FUSES)) {
      if (index >= length || !'01'.includes(String.fromCharCode(binary[start + index]))) {
        throw new Error(`fuses: ${name} is not available in this Electron`);
      }
      fs.writeSync(fd, '0', start + index, 'latin1');
    }
  } finally { fs.closeSync(fd); }
}

/** macOS takes only numbers here: 1.9.0-beta.1 -> 1.9.0. The zip and the app itself keep the full version. */
export const bundleVersion = (version) => version.replace(/[-+].*$/, '');
