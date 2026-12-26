// What a downloaded file is, by its content, and how it is called on this Mac. Neither is taken from the server's word.

const ascii = (buf, from, to) => buf.toString('latin1', from, to);
const MB = 1024 * 1024;

/** The brands of an ISO media file (ftyp box) that are not a plain MP4. */
const BRANDS = [
  [/^(avif|avis)$/, 'image', 'avif'], [/^(heic|heix|heim|heis|hevc|mif1|msf1)$/, 'image', 'heic'],
  [/^(M4A |M4B )$/, 'audio', 'm4a'], [/^qt {2}$/, 'video', 'mov'],
];

/**
 * { kind, ext } or null. Only pictures, films, sound and 3D objects are known. Whatever could run or carry a script
 * (web pages, SVG, archives, programs) is not, whatever its name says.
 */
export function sniff(buf) {
  if (buf.length < 12) return null;
  const hex = buf.toString('hex', 0, 8);
  if (hex === '89504e470d0a1a0a') return { kind: 'image', ext: 'png' };
  if (hex.startsWith('ffd8ff')) return { kind: 'image', ext: 'jpg' };
  const four = ascii(buf, 0, 4);
  if (/^GIF8[79]a/.test(ascii(buf, 0, 6))) return { kind: 'image', ext: 'gif' };
  if (four === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return { kind: 'image', ext: 'webp' };
  if (four === 'RIFF' && ascii(buf, 8, 12) === 'WAVE') return { kind: 'audio', ext: 'wav' };
  if (ascii(buf, 4, 8) === 'ftyp') {
    const brand = ascii(buf, 8, 12);
    const [, kind, ext] = BRANDS.find(([like]) => like.test(brand)) ?? [null, 'video', 'mp4'];
    return { kind, ext };
  }
  if (hex.startsWith('1a45dfa3')) return { kind: 'video', ext: 'webm' };
  if (four === 'OggS') return { kind: 'audio', ext: 'ogg' };
  if (four === 'fLaC') return { kind: 'audio', ext: 'flac' };
  if (four === 'glTF') return { kind: '3d', ext: 'glb' };
  if (ascii(buf, 0, 18) === 'Kaydara FBX Binary') return { kind: '3d', ext: 'fbx' };
  // A USDZ is an uncompressed zip whose first file is the scene.
  if (hex.startsWith('504b0304') && buf.length >= 30 && buf.readUInt16LE(8) === 0
    && /\.usd[ac]?$/i.test(ascii(buf, 30, 30 + buf.readUInt16LE(26)))) return { kind: '3d', ext: 'usdz' };
  if (four.startsWith('ID3') || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0 && (buf[1] & 0x06) !== 0)) return { kind: 'audio', ext: 'mp3' };
  return null;
}

export const LIMITS = { image: 50 * MB, video: 500 * MB, audio: 100 * MB, '3d': 500 * MB };

/** [width, height] of a PNG or JPEG, or null. */
export function pixels(buf, ext) {
  if (ext === 'png' && buf.length >= 24) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  if (ext !== 'jpg') return null;
  for (let i = 2; i + 9 < buf.length && buf[i] === 0xff;) {
    const marker = buf[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
    i += marker === 0xff ? 1 : 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}

/** A plain file name with the extension that matches the content. */
export function cleanName(name, ext, fallback) {
  const base = String(name ?? '').normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[/\\:*?"<>|%]+|\s+/g, ' ')
    .replace(/^[\s.~-]+|[\s.]+$/g, '');
  let short = '';
  for (const char of base) {
    if (Buffer.byteLength(short + char) > 100) break;
    short += char;
  }
  return `${short.trim() || fallback}.${ext}`;
}

/** What cleanName can produce: for names that come back from the disk. */
export const isCleanName = (name) => typeof name === 'string' && name.length <= 160 && !/^[.~-]|[/\\\0]/.test(name) && /\.[a-z0-9]{2,5}$/.test(name);
