// Vygeneruje PNG ikony aplikace (hrnek kávy) bez externích závislostí.
// Spuštění: cd web; npm run icons
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const outDir = fileURLToPath(new URL('../icons/', import.meta.url));
mkdirSync(outDir, { recursive: true });

const BG = [0x6d, 0x4c, 0x41];
const FG = [0xff, 0xff, 0xff];

// Tvary v souřadnicích 0–108 (jako adaptivní ikona Androidu; bezpečná zóna 21–87).
function mugCoverage(x, y) {
  // tělo hrnku: obdélník 36–66 × 44–62 + polokruh dole (střed 51,62, r 15)
  const body = (x >= 36 && x <= 66 && y >= 44 && y <= 62) || Math.hypot(x - 51, y - 62) <= 15 && y >= 62;
  // ucho: mezikruží se středem 69,55, poloměr 6 ± 2, jen pravá polovina
  const d = Math.hypot(x - 69, y - 55);
  const handle = x >= 66 && d >= 4 && d <= 8;
  // pára: dvě vlnky (sinus) tloušťky 1.5
  const steam = [45, 53].some((cx) => y >= 29 && y <= 39 && Math.abs(x - (cx + 2 * Math.sin((y - 29) / 10 * 2 * Math.PI))) <= 1.5);
  return body || handle || steam;
}

function render(size, { scale = 1, rounded = false }) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 4; // supersampling pro vyhlazení hran
  const radius = size * 0.22;
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let fg = 0; let inside = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const fx = pxi + (sx + 0.5) / ss;
          const fy = py + (sy + 0.5) / ss;
          let inBg = true;
          if (rounded) {
            const cx = Math.min(Math.max(fx, radius), size - radius);
            const cy = Math.min(Math.max(fy, radius), size - radius);
            inBg = Math.hypot(fx - cx, fy - cy) <= radius;
          }
          if (!inBg) continue;
          inside++;
          // přepočet do 0–108 se zvětšením kolem středu
          const ux = 54 + ((fx / size) * 108 - 54) / scale;
          const uy = 54 + ((fy / size) * 108 - 54) / scale;
          if (mugCoverage(ux, uy)) fg++;
        }
      }
      const total = ss * ss;
      const a = inside / total;
      const t = inside ? fg / inside : 0;
      const i = (py * size + pxi) * 4;
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] + (FG[c] - BG[c]) * t);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, px);
}

function crc32(buf) {
  let c; let crc = 0xffffffff;
  for (const byte of buf) {
    c = (crc ^ byte) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(size, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4);
  header[8] = 8; header[9] = 6; // 8 bit, RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const icons = {
  'icon-192.png': render(192, { scale: 1.35, rounded: true }),
  'icon-512.png': render(512, { scale: 1.35, rounded: true }),
  'icon-maskable-512.png': render(512, { scale: 1 }), // plné pozadí, motiv v bezpečné zóně
  'apple-touch-icon.png': render(180, { scale: 1.35 }), // iOS si rohy zaobluje sám
};
for (const [name, png] of Object.entries(icons)) writeFileSync(outDir + name, png);
console.log('Ikony zapsány do', outDir);
