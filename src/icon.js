'use strict';
/**
 * 运行时生成应用 / 托盘图标（PNG），避免在仓库里放二进制资源。
 */
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const BOLT = [
  [36, 7], [19, 37], [30, 37], [26, 57], [47, 26], [34, 26],
];

function inPolygon(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function render(size, { rounded = true } = {}) {
  const scale = 3;
  const big = size * scale;
  const rgba = Buffer.alloc(big * big * 4);
  for (let y = 0; y < big; y++) {
    for (let x = 0; x < big; x++) {
      const u = (x + 0.5) / big * 64;
      const v = (y + 0.5) / big * 64;
      const i = (y * big + x) * 4;
      let color = null;

      // 圆形（或圆角方形）底盘
      const cx = 32;
      const cy = 32;
      const dist = Math.hypot(u - cx, v - cy);
      if (rounded) {
        if (dist <= 30) color = [22, 163, 74, 255];
      } else {
        if (dist <= 30) color = [22, 163, 74, 255];
      }
      if (color && dist <= 28.5) {
        const g = Math.round(163 + (u / 64) * 30);
        color = [18, g, 96, 255];
      }
      if (inPolygon(u, v, BOLT)) color = [245, 255, 236, 255];
      if (color) {
        rgba[i] = color[0];
        rgba[i + 1] = color[1];
        rgba[i + 2] = color[2];
        rgba[i + 3] = color[3];
      }
    }
  }
  // 3x3 下采样
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((y * scale + dy) * big + (x * scale + dx)) * 4;
          const alpha = rgba[i + 3] / 255;
          r += rgba[i] * alpha;
          g += rgba[i + 1] * alpha;
          b += rgba[i + 2] * alpha;
          a += rgba[i + 3];
        }
      }
      const n = scale * scale;
      const oi = (y * size + x) * 4;
      const alphaAvg = a / n;
      const wsum = a > 0 ? a / 255 : 1;
      out[oi] = Math.min(255, Math.round(r / wsum));
      out[oi + 1] = Math.min(255, Math.round(g / wsum));
      out[oi + 2] = Math.min(255, Math.round(b / wsum));
      out[oi + 3] = Math.round(alphaAvg);
    }
  }
  return encodePng(size, size, out);
}

module.exports = { png: render };
