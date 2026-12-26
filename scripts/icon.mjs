#!/usr/bin/env node
// Renders assets/icon.svg into assets/icon.icns with Playwright's Chromium. Only needed when the drawing changes.
//   node scripts/icon.mjs [--preview DIR]
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../assets');
const preview = process.argv[2] === '--preview' ? process.argv[3] : null;
const svg = fs.readFileSync(path.join(assets, 'icon.svg'), 'utf8');

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const images = {};
for (const size of [16, 32, 64, 128, 256, 512, 1024]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>*{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
  const png = await page.screenshot({ omitBackground: true });
  // Straight (not premultiplied) RGBA for the two small sizes that are not stored as PNG.
  const rgba = size > 32 ? null : Buffer.from(await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    return Array.from(context.getImageData(0, 0, image.width, image.height).data);
  }, `data:image/png;base64,${png.toString('base64')}`));
  images[size] = { png, rgba };
  if (preview) fs.writeFileSync(path.join(preview, `icon-${size}.png`), png);
}
await browser.close();

/** Run-length coding of icns: 0-127 = n+1 plain bytes follow, 128-255 = next byte repeated n-125 times. */
function pack(bytes) {
  const out = [];
  let plain = [];
  const flush = () => { if (plain.length) out.push(plain.length - 1, ...plain); plain = []; };
  for (let i = 0; i < bytes.length;) {
    let n = 1;
    while (n < 130 && bytes[i + n] === bytes[i]) n++;
    if (n >= 3) { flush(); out.push(n + 125, bytes[i]); i += n; } else {
      plain.push(bytes[i++]);
      if (plain.length === 128) flush();
    }
  }
  flush();
  return Buffer.from(out);
}
const argb = (rgba) => Buffer.concat([Buffer.from('ARGB'), ...[3, 0, 1, 2].map((c) => pack(rgba.filter((_, i) => i % 4 === c)))]);

const block = (type, data) => {
  const head = Buffer.alloc(8);
  head.write(type, 'latin1');
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
};
// The same types Apple's iconutil writes for a full .iconset.
const body = Buffer.concat([
  block('ic12', images[64].png), // 32@2x
  block('ic07', images[128].png),
  block('ic13', images[256].png), // 128@2x
  block('ic08', images[256].png),
  block('ic04', argb(images[16].rgba)),
  block('ic14', images[512].png), // 256@2x
  block('ic09', images[512].png),
  block('ic05', argb(images[32].rgba)),
  block('ic11', images[32].png), // 16@2x
  block('ic10', images[1024].png), // 512@2x
]);
fs.writeFileSync(path.join(assets, 'icon.icns'), block('icns', body));
console.log(`assets/icon.icns ${body.length + 8} bytes`);
