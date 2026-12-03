import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });

// Generate a crisp 64x64 RGBA purple vinyl disc icon
const size = 64;
const raw = Buffer.alloc((size * 4 + 1) * size);
const cx = (size - 1) / 2;
const cy = (size - 1) / 2;

for (let y = 0; y < size; y++) {
  const rowStart = y * (size * 4 + 1);
  raw[rowStart] = 0; // PNG filter type 0
  for (let x = 0; x < size; x++) {
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.hypot(dx, dy);

    let r = 0, g = 0, b = 0, a = 0;

    // Rounded-square purple gradient badge background
    const pad = 3;
    const cornerR = 14;
    const qx = Math.max(Math.abs(dx) - (cx - pad - cornerR), 0);
    const qy = Math.max(Math.abs(dy) - (cy - pad - cornerR), 0);
    const sdf = Math.hypot(qx, qy) - cornerR;

    if (sdf <= 0.7) {
      const t = (x + y) / (2 * size);
      // Gradient from #a238ff to #4f46e5
      r = Math.round(162 * (1 - t) + 79 * t);
      g = Math.round(56 * (1 - t) + 70 * t);
      b = Math.round(255 * (1 - t) + 229 * t);
      a = sdf <= -0.3 ? 255 : Math.round(255 * Math.max(0, Math.min(1, 0.7 - sdf)));

      // Inner dark vinyl disc
      if (dist < 22) {
        r = 18; g = 20; b = 30;
        // Subtle vinyl grooves
        if (Math.abs(dist - 17) < 0.8 || Math.abs(dist - 13) < 0.7) {
          r = 46; g = 50; b = 72;
        }
        // Center vibrant label
        if (dist < 8.5) {
          r = 192; g = 110; b = 255;
        }
        // Spindle hole
        if (dist < 2.6) {
          r = 18; g = 20; b = 30;
        }
      }
    }

    const px = rowStart + 1 + x * 4;
    raw[px] = r;
    raw[px + 1] = g;
    raw[px + 2] = b;
    raw[px + 3] = a;
  }
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(size, 0);
ihdr.writeUInt32BE(size, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', zlib.deflateSync(raw)),
  pngChunk('IEND', Buffer.alloc(0)),
]);

// Wrap PNG inside a standard Windows ICO container
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type = 1 (icon)
icoHeader.writeUInt16LE(1, 4); // count = 1

const icoEntry = Buffer.alloc(16);
icoEntry[0] = size; // width
icoEntry[1] = size; // height
icoEntry[2] = 0;    // palette
icoEntry[3] = 0;    // reserved
icoEntry.writeUInt16LE(1, 4);          // color planes
icoEntry.writeUInt16LE(32, 6);         // bpp
icoEntry.writeUInt32LE(png.length, 8); // image bytes
icoEntry.writeUInt32LE(22, 12);        // offset (6 + 16)

const ico = Buffer.concat([icoHeader, icoEntry, png]);
const outPath = path.join(outDir, 'canonicalizer.ico');
fs.writeFileSync(outPath, ico);
console.log(`Generated ${outPath} (${ico.length} bytes)`);
