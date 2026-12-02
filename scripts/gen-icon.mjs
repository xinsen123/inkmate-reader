// Pure Node script to generate clean 256x256 PNG and ICO app icon (warm parchment + ink book motif)
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const buildDir = path.resolve(__dirname, '..', 'build');
fs.mkdirSync(buildDir, { recursive: true });

const W = 256;
const H = 256;
const rgba = Buffer.alloc(W * H * 4);

function setPixel(x, y, r, g, b, a = 255) {
  if (x < 0 || x >= W || y < 0 || y >= H) return;
  const idx = (y * W + x) * 4;
  rgba[idx] = r;
  rgba[idx + 1] = g;
  rgba[idx + 2] = b;
  rgba[idx + 3] = a;
}

function inRoundedRect(x, y, rx, ry, rw, rh, rad) {
  const cx = Math.max(rx + rad, Math.min(x, rx + rw - rad));
  const cy = Math.max(ry + rad, Math.min(y, ry + rh - rad));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= rad * rad;
}

// Draw warm parchment rounded square + amber ink book + bookmark ribbon
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    if (!inRoundedRect(x, y, 12, 12, 232, 232, 48)) {
      setPixel(x, y, 0, 0, 0, 0);
      continue;
    }
    // Outer warm amber border
    if (!inRoundedRect(x, y, 20, 20, 216, 216, 42)) {
      setPixel(x, y, 139, 92, 46, 255);
      continue;
    }
    // Parchment background
    setPixel(x, y, 247, 243, 235, 255);

    // Book cover (center)
    if (inRoundedRect(x, y, 60, 52, 136, 152, 16)) {
      setPixel(x, y, 139, 92, 46, 255);
      // Spine shadow
      if (x >= 60 && x <= 84) {
        setPixel(x, y, 107, 68, 32, 255);
      }
      // Inner page lines
      if (x >= 98 && x <= 176 && ((y >= 92 && y <= 102) || (y >= 118 && y <= 128) || (y >= 144 && y <= 154))) {
        setPixel(x, y, 247, 243, 235, 255);
      }
      // Bookmark ribbon
      if (x >= 146 && x <= 170 && y >= 52 && y <= 84) {
        setPixel(x, y, 212, 163, 115, 255);
      }
    }
  }
}

// Encode PNG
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
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const rawRows = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  rawRows[y * (1 + W * 4)] = 0;
  rgba.copy(rawRows, y * (1 + W * 4) + 1, y * W * 4, (y + 1) * W * 4);
}
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', zlib.deflateSync(rawRows)),
  pngChunk('IEND', Buffer.alloc(0)),
]);

fs.writeFileSync(path.join(buildDir, 'icon.png'), png);

// Wrap 256x256 PNG directly inside ICO container (supported by Windows Vista+ & electron-builder)
const icoHeader = Buffer.alloc(6);
icoHeader.writeUInt16LE(0, 0);
icoHeader.writeUInt16LE(1, 2); // ICO
icoHeader.writeUInt16LE(1, 4); // 1 image

const icoEntry = Buffer.alloc(16);
icoEntry[0] = 0; // 256px
icoEntry[1] = 0; // 256px
icoEntry[2] = 0;
icoEntry[3] = 0;
icoEntry.writeUInt16LE(1, 4);
icoEntry.writeUInt16LE(32, 6);
icoEntry.writeUInt32LE(png.length, 8);
icoEntry.writeUInt32LE(22, 12);

fs.writeFileSync(path.join(buildDir, 'icon.ico'), Buffer.concat([icoHeader, icoEntry, png]));
console.log('[gen-icon] Generated build/icon.png and build/icon.ico');
