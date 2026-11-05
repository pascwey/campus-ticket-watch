// Generates the PWA icons (a white map pin on a near-black tile) as PNG files
// using only Node built-ins. Run: npm run icons
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const OUT = new URL('../public/icons/', import.meta.url);
mkdirSync(OUT, { recursive: true });

const BG = [23, 24, 26];       // #17181a (matches --ink)
const FG = [255, 255, 255];

// Signed-distance-ish tests in unit coordinates (0..1).
function inPin(x, y, scale = 1) {
  // Scale around the centre so maskable icons keep the pin inside the safe zone.
  x = 0.5 + (x - 0.5) / scale;
  y = 0.5 + (y - 0.5) / scale;
  const cx = 0.5, cy = 0.42, r = 0.22;
  const d = Math.hypot(x - cx, y - cy);
  if (d < 0.085) return false;                 // hole
  if (d <= r) return true;                      // head
  // tail: triangle from the head's tangent points down to the tip
  const tipY = 0.82;
  if (y > cy && y <= tipY) {
    const half = r * (1 - (y - cy) / (tipY - cy)) * 0.92;
    return Math.abs(x - cx) <= half;
  }
  return false;
}

function inRoundedSquare(x, y, radius) {
  const qx = Math.max(Math.abs(x - 0.5) - (0.5 - radius), 0);
  const qy = Math.max(Math.abs(y - 0.5) - (0.5 - radius), 0);
  return Math.hypot(qx, qy) <= radius;
}

function render(size, { maskable = false, badge = false } = {}) {
  const SS = 4; // supersampling for anti-aliasing
  const px = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      let bg = 0, fg = 0;
      for (let sj = 0; sj < SS; sj++) {
        for (let si = 0; si < SS; si++) {
          const x = (i + (si + 0.5) / SS) / size;
          const y = (j + (sj + 0.5) / SS) / size;
          const pin = inPin(x, y, maskable ? 0.72 : 0.95);
          if (badge) { if (pin) fg++; continue; }
          const tile = maskable ? true : inRoundedSquare(x, y, 0.2);
          if (pin && tile) fg++;
          else if (tile) bg++;
        }
      }
      const n = SS * SS;
      const o = (j * size + i) * 4;
      const a = (bg + fg) / n;
      if (a === 0) continue;
      for (let c = 0; c < 3; c++) {
        px[o + c] = Math.round((BG[c] * bg + FG[c] * fg) / (bg + fg));
      }
      px[o + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, size, px);
}

// --- Minimal PNG encoder (RGBA, 8-bit) ---
const CRC_TABLE = new Uint32Array(256).map((_, n) => {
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
function encodePng(w, h, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const files = {
  'icon-192.png': render(192),
  'icon-512.png': render(512),
  'maskable-512.png': render(512, { maskable: true }),
  'apple-touch-icon.png': render(180, { maskable: true }), // iOS adds its own rounding
  'favicon-32.png': render(32),
  'badge-96.png': render(96, { badge: true }),             // monochrome Android status-bar badge
};
for (const [name, buf] of Object.entries(files)) {
  writeFileSync(new URL(name, OUT), buf);
  console.log('wrote public/icons/' + name, buf.length, 'bytes');
}
