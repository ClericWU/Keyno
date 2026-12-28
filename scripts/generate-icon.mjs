import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const buildDir = path.join(rootDir, 'build');

fs.mkdirSync(buildDir, { recursive: true });

// CRC32 table for PNG chunk checksums
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Render Keyno emerald rounded-square voice-key emblem at any resolution
function renderKeynoIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const half = (size - 1) / 2;
  const cornerR = size * 0.22;
  const boxHalf = size * 0.44;

  // Voice wave bar geometry (3 sleek pill bars inside a subtle ring)
  const bars = [
    { x: -0.17, halfH: 0.14, halfW: 0.048 },
    { x: 0.0, halfH: 0.24, halfW: 0.052 },
    { x: 0.17, halfH: 0.14, halfW: 0.048 },
  ];

  function roundedBoxSdf(px, py, bx, by, r) {
    const qx = Math.abs(px) - bx + r;
    const qy = Math.abs(py) - by + r;
    const out = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
    const inn = Math.min(Math.max(qx, qy), 0);
    return out + inn - r;
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x - half;
      const py = y - half;
      const nx = px / size;
      const ny = py / size;
      const idx = (y * size + x) * 4;

      const dBox = roundedBoxSdf(px, py, boxHalf, boxHalf, cornerR);
      if (dBox > 1.0) {
        buf[idx] = 0;
        buf[idx + 1] = 0;
        buf[idx + 2] = 0;
        buf[idx + 3] = 0;
        continue;
      }

      const edgeAlpha = Math.max(0, Math.min(1, 0.5 - dBox));

      // Gradient emerald background (#0f766e -> #10b981)
      const t = Math.max(0, Math.min(1, (nx + ny + 0.9) / 1.8));
      let r = Math.round(15 * (1 - t) + 16 * t);
      let g = Math.round(118 * (1 - t) + 185 * t);
      let b = Math.round(110 * (1 - t) + 129 * t);

      // Subtle inner highlight border
      if (dBox > -size * 0.032) {
        r = Math.min(255, Math.round(r + 28));
        g = Math.min(255, Math.round(g + 28));
        b = Math.min(255, Math.round(b + 24));
      }

      // Check voice wave pill bars (crisp white)
      let barCoverage = 0;
      for (const bar of bars) {
        const dBar = roundedBoxSdf(
          (nx - bar.x) * size,
          ny * size,
          bar.halfW * size,
          bar.halfH * size,
          bar.halfW * size,
        );
        const cov = Math.max(0, Math.min(1, 0.5 - dBar));
        if (cov > barCoverage) barCoverage = cov;
      }

      if (barCoverage > 0) {
        r = Math.round(r * (1 - barCoverage) + 255 * barCoverage);
        g = Math.round(g * (1 - barCoverage) + 255 * barCoverage);
        b = Math.round(b * (1 - barCoverage) + 255 * barCoverage);
      }

      buf[idx] = r;
      buf[idx + 1] = g;
      buf[idx + 2] = b;
      buf[idx + 3] = Math.round(edgeAlpha * 255);
    }
  }
  return buf;
}

function buildIco(pngEntries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // ICO type
  header.writeUInt16LE(pngEntries.length, 4);

  const dirEntries = [];
  let offset = 6 + pngEntries.length * 16;

  for (const { size, png } of pngEntries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bpp
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    dirEntries.push(entry);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.png)]);
}

const sizes = [16, 32, 48, 64, 256];
const entries = sizes.map((size) => ({
  size,
  png: encodePng(size, size, renderKeynoIconRgba(size)),
}));

const png512 = encodePng(512, 512, renderKeynoIconRgba(512));
const ico = buildIco(entries);

fs.writeFileSync(path.join(buildDir, 'icon.ico'), ico);
fs.writeFileSync(path.join(buildDir, 'icon.png'), png512);

// Microsoft Store (APPX / MSIX) required tile assets
const appxDir = path.join(buildDir, 'appx');
fs.mkdirSync(appxDir, { recursive: true });

function renderWideBannerRgba(width, height) {
  const buf = Buffer.alloc(width * height * 4);
  const emblemSize = Math.round(height * 0.72);
  const emblem = renderKeynoIconRgba(emblemSize);
  const offsetX = Math.floor((width - emblemSize) / 2);
  const offsetY = Math.floor((height - emblemSize) / 2);

  // Fill solid deep emerald background (#0f766e)
  for (let i = 0; i < width * height; i++) {
    buf[i * 4] = 15;
    buf[i * 4 + 1] = 118;
    buf[i * 4 + 2] = 110;
    buf[i * 4 + 3] = 255;
  }

  // Alpha-blend centered emblem
  for (let y = 0; y < emblemSize; y++) {
    for (let x = 0; x < emblemSize; x++) {
      const srcIdx = (y * emblemSize + x) * 4;
      const dstIdx = ((y + offsetY) * width + (x + offsetX)) * 4;
      const a = emblem[srcIdx + 3] / 255;
      buf[dstIdx] = Math.round(buf[dstIdx] * (1 - a) + emblem[srcIdx] * a);
      buf[dstIdx + 1] = Math.round(buf[dstIdx + 1] * (1 - a) + emblem[srcIdx + 1] * a);
      buf[dstIdx + 2] = Math.round(buf[dstIdx + 2] * (1 - a) + emblem[srcIdx + 2] * a);
      buf[dstIdx + 3] = 255;
    }
  }
  return buf;
}

fs.writeFileSync(
  path.join(appxDir, 'StoreLogo.png'),
  encodePng(50, 50, renderKeynoIconRgba(50)),
);
fs.writeFileSync(
  path.join(appxDir, 'Square44x44Logo.png'),
  encodePng(44, 44, renderKeynoIconRgba(44)),
);
fs.writeFileSync(
  path.join(appxDir, 'Square150x150Logo.png'),
  encodePng(150, 150, renderKeynoIconRgba(150)),
);
fs.writeFileSync(
  path.join(appxDir, 'Wide310x150Logo.png'),
  encodePng(310, 150, renderWideBannerRgba(310, 150)),
);

console.log('[generate-icon] Generated build/icon.ico, build/icon.png, and build/appx/*');
