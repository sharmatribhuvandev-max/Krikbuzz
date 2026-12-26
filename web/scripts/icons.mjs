// Draws the app icons (a red cricket ball with its seam on brand green) as PNGs, with no
// image libraries: pixels are computed directly and encoded with zlib. Run once:
//   node scripts/icons.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';

const GREEN = [11, 61, 46];
const RED = [192, 38, 45];
const SEAM = [250, 245, 235];
const SHINE = [214, 74, 80];

/** Colour at (x, y) for an icon of the given size; `pad` shrinks the ball for maskable icons. */
function colour(x, y, size, pad) {
  const c = size / 2;
  const r = size * (0.5 - pad);
  const dx = x - c;
  const dy = y - c;
  if (dx * dx + dy * dy > r * r) return GREEN;
  // Seam: two parallel curves crossing the ball, slightly bowed.
  const bow = (0.22 * dy * dy) / r;
  for (const off of [-0.09 * r, 0.09 * r]) {
    if (Math.abs(dx - bow - off) < 0.028 * r) return SEAM;
  }
  // Soft highlight towards the top left.
  const hx = dx + 0.35 * r;
  const hy = dy + 0.35 * r;
  if (hx * hx + hy * hy < (0.28 * r) ** 2) return SHINE;
  return RED;
}

function png(size, pad) {
  const S = 4; // 4×4 supersampling for smooth edges
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0];
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const col = colour(x + (sx + 0.5) / S, y + (sy + 0.5) / S, size, pad);
          for (let i = 0; i < 3; i++) sum[i] += col[i];
        }
      }
      const o = y * (size * 3 + 1) + 1 + x * 3;
      for (let i = 0; i < 3; i++) raw[o + i] = Math.round(sum[i] / (S * S));
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = new URL('../public/icons/', import.meta.url);
await mkdir(dir, { recursive: true });
const icons = [
  ['icon-192.png', 192, 0.12],
  ['icon-512.png', 512, 0.12],
  ['maskable-512.png', 512, 0.22], // the ball stays inside the 80% safe zone when masked
  ['apple-touch-icon.png', 180, 0.12],
];
for (const [name, size, pad] of icons) {
  await writeFile(new URL(name, dir), png(size, pad));
  console.log(`wrote public/icons/${name}`);
}
