'use strict';

// Gera os ícones PNG do app no celular (public/icon-*.png): quadrado azul com "RG" em branco.
// Rode com: node scripts/make-icons.js (só precisa rodar de novo se mudar o desenho).

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const BLUE = [0x1f, 0x6f, 0xeb];
const WHITE = [0xff, 0xff, 0xff];

// Letras em grade de 5 x 7.
const GLYPHS = {
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
};

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, pixel) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const [r, g, b, a] = pixel(x, y);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// maskable: fundo cheio (o celular recorta) e letras menores, dentro da área segura.
function icon(size, { maskable = false } = {}) {
  const radius = maskable ? 0 : size * 0.22;
  const textW = maskable ? 0.5 : 0.66; // largura de "RG" em relação ao ícone
  const cell = Math.floor((size * textW) / 11); // 5 + 1 + 5 colunas
  const w = cell * 11; const h = cell * 7;
  const x0 = Math.floor((size - w) / 2); const y0 = Math.floor((size - h) / 2);
  const inside = (x, y) => {
    if (!radius) return true;
    const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
    const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
    return (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2 <= radius ** 2;
  };
  const letter = (x, y) => {
    const gx = Math.floor((x - x0) / cell); const gy = Math.floor((y - y0) / cell);
    if (x < x0 || y < y0 || gy >= 7 || gx >= 11 || gx === 5) return false;
    const g = gx < 5 ? GLYPHS.R : GLYPHS.G;
    return g[gy][gx < 5 ? gx : gx - 6] === '1';
  };
  return png(size, (x, y) => {
    if (!inside(x, y)) return [0, 0, 0, 0];
    return [...(letter(x, y) ? WHITE : BLUE), 255];
  });
}

const out = path.join(__dirname, '..', 'public');
fs.writeFileSync(path.join(out, 'icon-192.png'), icon(192));
fs.writeFileSync(path.join(out, 'icon-512.png'), icon(512));
fs.writeFileSync(path.join(out, 'icon-maskable-512.png'), icon(512, { maskable: true }));
console.log('Ícones gerados em public/.');
