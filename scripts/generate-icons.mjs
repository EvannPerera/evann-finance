import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, combined, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function drawIcon(size, maskable = false) {
  const buf = Buffer.alloc(size * size * 4);
  const scale = size / 512;
  const pad = maskable ? 0.8 : 1.0;

  const setPixel = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const idx = (y * size + x) * 4;
    buf[idx] = r;
    buf[idx + 1] = g;
    buf[idx + 2] = b;
    buf[idx + 3] = a;
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Normalized 0..512 coordinate
      const nx = ((x / size - 0.5) / pad + 0.5) * 512;
      const ny = ((y / size - 0.5) / pad + 0.5) * 512;

      // Background dark slate gradient
      const t = (x + y) / (2 * size);
      let r = Math.round(15 * (1 - t) + 9 * t);
      let g = Math.round(23 * (1 - t) + 13 * t);
      let b = Math.round(42 * (1 - t) + 22 * t);

      // Subtle rounded border
      const inBorder =
        nx >= 24 && nx <= 488 && ny >= 24 && ny <= 488 &&
        !(nx > 28 && nx < 484 && ny > 28 && ny < 484);
      if (inBorder) {
        r = 30;
        g = 41;
        b = 59;
      }

      // Stylized "É" monogram in emerald gradient
      const inVertical = nx >= 156 && nx <= 212 && ny >= 166 && ny <= 362;
      const inTopBar = nx >= 156 && nx <= 356 && ny >= 166 && ny <= 214;
      const inMidBar = nx >= 156 && nx <= 326 && ny >= 240 && ny <= 286;
      const inBotBar = nx >= 156 && nx <= 360 && ny >= 314 && ny <= 362;

      // Acute accent mark above E
      const dx = nx - 262;
      const dy = ny - 134;
      const inAccent =
        nx >= 224 && nx <= 300 && ny >= 112 && ny <= 148 &&
        Math.abs((dx * 0.45 + dy) ) < 14;

      // Emerald dot top right
      const dotDist = Math.hypot(nx - 356, ny - 144);
      const inDot = dotDist <= 18;

      if (inVertical || inTopBar || inMidBar || inBotBar || inAccent || inDot) {
        const gt = Math.min(1, Math.max(0, (nx - 150) / 220));
        r = Math.round(52 * (1 - gt) + 16 * gt);
        g = Math.round(211 * (1 - gt) + 185 * gt);
        b = Math.round(153 * (1 - gt) + 129 * gt);
      }

      setPixel(x, y, r, g, b, 255);
    }
  }

  return encodePNG(size, size, buf);
}

const outDir = path.resolve('public/icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), drawIcon(192, false));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512, false));
fs.writeFileSync(path.join(outDir, 'icon-maskable-512.png'), drawIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), drawIcon(180, false));
console.log('Generated PNG icons in public/icons');
