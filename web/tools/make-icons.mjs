// Vygeneruje PNG ikony aplikace (pivní půllitr s pěnou) bez externích závislostí.
// Stejný motiv je ve web/icons/icon.svg a v Android ikoně (ic_launcher_foreground.xml).
// Spuštění: cd web; npm run icons
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const outDir = fileURLToPath(new URL('../icons/', import.meta.url));
mkdirSync(outDir, { recursive: true });

const BG = [0x6d, 0x4c, 0x41];
const WHITE = [0xff, 0xff, 0xff];
const BEER = [0xff, 0xb3, 0x00];
const BEER_LIGHT = [0xff, 0xe0, 0x82];

/** Vzdálenost bodu od zaobleného obdélníku (záporná uvnitř). */
function sdRoundRect(x, y, x0, y0, x1, y1, r) {
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2;
  const qx = Math.abs(x - cx) - ((x1 - x0) / 2 - r);
  const qy = Math.abs(y - cy) - ((y1 - y0) / 2 - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

// Vrstvy odspodu nahoru v souřadnicích 0–108 (jako adaptivní ikona Androidu;
// bezpečná zóna 21–87). Musí odpovídat icon.svg.
const LAYERS = [
  // ucho: středová čára zaobleného obdélníku (pravý okraj 70,5, y 50,5–67,5), tloušťka 5;
  // levá část obdélníku je schovaná pod sklenicí
  [WHITE, (x, y) => x >= 55 && Math.abs(sdRoundRect(x, y, 52, 50.5, 70.5, 67.5, 6)) <= 2.5],
  // pivo ve sklenici
  [BEER, (x, y) => sdRoundRect(x, y, 33, 42, 61, 78, 4) <= 0],
  // odlesk na skle
  [BEER_LIGHT, (x, y) => sdRoundRect(x, y, 38, 51, 41, 72, 1.5) <= 0],
  // pěna: tři bubliny + pás přes okraj sklenice
  [WHITE, (x, y) => Math.hypot(x - 37, y - 42) <= 6 || Math.hypot(x - 46, y - 38) <= 7
    || Math.hypot(x - 55, y - 41) <= 6.5 || sdRoundRect(x, y, 31, 40, 63, 48, 3) <= 0],
];

function colorAt(x, y) {
  let color = BG;
  for (const [c, test] of LAYERS) if (test(x, y)) color = c;
  return color;
}

function render(size, { scale = 1, rounded = false }) {
  const px = Buffer.alloc(size * size * 4);
  const ss = 4; // supersampling pro vyhlazení hran
  const radius = size * 0.22;
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      const sum = [0, 0, 0]; let inside = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const fx = pxi + (sx + 0.5) / ss;
          const fy = py + (sy + 0.5) / ss;
          if (rounded) {
            const cx = Math.min(Math.max(fx, radius), size - radius);
            const cy = Math.min(Math.max(fy, radius), size - radius);
            if (Math.hypot(fx - cx, fy - cy) > radius) continue;
          }
          inside++;
          // přepočet do 0–108 se zvětšením kolem středu
          const ux = 54 + ((fx / size) * 108 - 54) / scale;
          const uy = 54 + ((fy / size) * 108 - 54) / scale;
          const c = colorAt(ux, uy);
          for (let k = 0; k < 3; k++) sum[k] += c[k];
        }
      }
      const i = (py * size + pxi) * 4;
      for (let k = 0; k < 3; k++) px[i + k] = inside ? Math.round(sum[k] / inside) : 0;
      px[i + 3] = Math.round((inside / (ss * ss)) * 255);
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
  // Bez zaoblení: Chrome je ukazuje na splash obrazovce na hnědém background_color
  // z manifestu – plné hnědé pozadí s ním splyne a viditelný zůstane jen půllitr.
  'icon-192.png': render(192, { scale: 1.35 }),
  'icon-512.png': render(512, { scale: 1.35 }),
  'icon-maskable-512.png': render(512, { scale: 1 }), // plné pozadí, motiv v bezpečné zóně
  'apple-touch-icon.png': render(180, { scale: 1.35 }), // iOS si rohy zaobluje sám
};
for (const [name, png] of Object.entries(icons)) writeFileSync(outDir + name, png);
console.log('Ikony zapsány do', outDir);
