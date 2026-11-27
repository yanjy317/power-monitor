'use strict';
const fs = require('fs');
const path = require('path');
const icon = require('../src/icon');
const outDir = path.join(__dirname, '..', 'build');
fs.mkdirSync(outDir, { recursive: true });
// 生成 256x256 PNG（electron-builder 也在找 build/icon.png 之类）
const sizes = [16, 24, 32, 48, 64, 128, 256];
const pngs = sizes.map((s) => ({ size: s, buf: icon.png(s) }));
fs.writeFileSync(path.join(outDir, 'icon.png'), pngs[pngs.length - 1].buf);

// 打包 ICO：ICONDIR + 每帧 ICONDIRENTRY，像素数据直接用 PNG（Vista+ 支持）
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0); // reserved
header.writeUInt16LE(1, 2); // type icon
header.writeUInt16LE(pngs.length, 4);
const entries = [];
let offset = 6 + 16 * pngs.length;
for (const p of pngs) {
  const e = Buffer.alloc(16);
  e.writeUInt8(p.size >= 256 ? 0 : p.size, 0); // width
  e.writeUInt8(p.size >= 256 ? 0 : p.size, 1); // height
  e.writeUInt8(0, 2); // palette
  e.writeUInt8(0, 3); // reserved
  e.writeUInt16LE(1, 4); // planes
  e.writeUInt16LE(32, 6); // bpp
  e.writeUInt32LE(p.buf.length, 8);
  e.writeUInt32LE(offset, 12);
  offset += p.buf.length;
  entries.push(e);
}
const ico = Buffer.concat([header, ...entries, ...pngs.map((p) => p.buf)]);
fs.writeFileSync(path.join(outDir, 'icon.ico'), ico);
console.log('icon.png', pngs[pngs.length - 1].buf.length, 'bytes; icon.ico', ico.length, 'bytes');
