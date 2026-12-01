// Spuštění: cd web; npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encodeQr, formatBits, dataCodewords, rsDivisor, rsRemainder } from '../js/qr.js';
import { parseAccount, parseBankCode, toIban, formatAccount, buildSpd, PAYMENT_MESSAGE } from '../js/payment.js';

test('účet: tvar a kontrolní součet (mod 11)', () => {
  assert.deepEqual(parseAccount('19-2000145399'), { prefix: '19', number: '2000145399' });
  assert.deepEqual(parseAccount(' 2000145399 '), { prefix: '', number: '2000145399' });
  assert.equal(parseAccount('19-2000145398'), null); // překlep
  assert.equal(parseAccount('abc'), null);
  assert.equal(parseAccount('0000000000'), null);
  assert.equal(parseBankCode('0800'), '0800');
  assert.equal(parseBankCode('800'), null);
});

test('IBAN a QR Platba (SPD)', () => {
  const account = parseAccount('19-2000145399');
  const iban = toIban(account, '0800');
  assert.equal(iban, 'CZ6508000000192000145399'); // vzor ČNB
  assert.equal(formatAccount(account, '0800'), '19-2000145399/0800');
  assert.equal(buildSpd({ iban, amount: 480.5 }),
    `SPD*1.0*ACC:CZ6508000000192000145399*AM:480.50*CC:CZK*MSG:${PAYMENT_MESSAGE}`);
  assert.equal(buildSpd({ iban, amount: 0, message: 'a*b' }), 'SPD*1.0*ACC:CZ6508000000192000145399*CC:CZK*MSG:a%2Ab');
});

test('QR: informace o formátu a kapacita verzí (známé hodnoty z normy)', () => {
  assert.equal(formatBits(1, 0).toString(2).padStart(15, '0'), '101010000010010'); // M, maska 0
  assert.equal(formatBits(0, 0).toString(2).padStart(15, '0'), '111011111000100'); // L, maska 0
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((v) => dataCodewords(v, 1)),
    [16, 28, 44, 64, 86, 108, 124, 154, 182, 216]);
  assert.equal(dataCodewords(40, 0), 2956);
});

test('QR: Reed–Solomon (vzor „HELLO WORLD“ 1-M)', () => {
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual(rsRemainder(data, rsDivisor(10)), [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

// Nezávislé čtení vygenerovaného symbolu podle normy: formát, odmaskování, cik-cak,
// rozložení bloků, kontrola Reed–Solomon a obsah v bajtovém režimu.
const MASK = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];
// M: bloky (počet, datových bajtů, bajtů opravy) pro verze 1–10 (tabulka z normy)
const M_BLOCKS = {
  1: [[1, 16]], 2: [[1, 28]], 3: [[1, 44]], 4: [[2, 32]], 5: [[2, 43]], 6: [[4, 27]],
  7: [[4, 31]], 8: [[2, 38], [2, 39]], 9: [[3, 36], [2, 37]], 10: [[4, 43], [1, 44]],
};
const M_ECC = { 1: 10, 2: 16, 3: 26, 4: 18, 5: 24, 6: 16, 7: 18, 8: 22, 9: 22, 10: 26 };

function decode({ size, modules }) {
  const ver = (size - 17) / 4;
  // formát vedle levého horního vyhledávacího vzoru: bity 14…0
  const fmtCells = [[0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [7, 8], [8, 8], [8, 7], [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0]];
  let fmt = 0;
  for (const [r, c] of fmtCells) fmt = (fmt << 1) | (modules[r][c] ? 1 : 0);
  // fmtCells jdou od bitu 0 (řádek 0) – otočit pořadí
  fmt = Number.parseInt(fmt.toString(2).padStart(15, '0').split('').reverse().join(''), 2);
  const info = (fmt ^ 0x5412) >>> 10;
  assert.equal(info >>> 3, 0, 'úroveň M');
  const mask = info & 7;

  // funkční oblasti
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));
  const mark = (r0, c0, h, w) => {
    for (let r = r0; r < r0 + h; r++) for (let c = c0; c < c0 + w; c++) if (r >= 0 && c >= 0 && r < size && c < size) reserved[r][c] = true;
  };
  mark(0, 0, 9, 9); mark(0, size - 8, 9, 8); mark(size - 8, 0, 8, 9);
  mark(6, 0, 1, size); mark(0, 6, size, 1);
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    const last = size - 7;
    const step = ver === 32 ? 26 : Math.ceil((last - 6) / (n - 1) / 2) * 2;
    const pos = [6];
    for (let i = n - 2; i >= 0; i--) pos.splice(1, 0, last - i * step);
    pos.splice(1, pos.length - 1, ...pos.slice(1).sort((a, b) => a - b));
    for (const r of pos) for (const c of pos) {
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) continue;
      mark(r - 2, c - 2, 5, 5);
    }
  }
  if (ver >= 7) { mark(0, size - 11, 6, 3); mark(size - 11, 0, 3, 6); }

  const bits = [];
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (reserved[r][c]) continue;
        bits.push(modules[r][c] !== MASK[mask](r, c) ? 1 : 0);
      }
    }
    upward = !upward;
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

  // rozložení do bloků
  const groups = M_BLOCKS[ver].flatMap(([count, len]) => new Array(count).fill(len));
  const ecc = M_ECC[ver];
  const blocks = groups.map((len) => ({ len, data: [], ecc: [] }));
  let k = 0;
  for (let i = 0; i < Math.max(...groups); i++) for (const b of blocks) if (i < b.len) b.data.push(bytes[k++]);
  for (let i = 0; i < ecc; i++) for (const b of blocks) b.ecc.push(bytes[k++]);
  for (const b of blocks) assert.deepEqual(rsRemainder(b.data, rsDivisor(ecc)), b.ecc, 'oprava chyb sedí');

  const data = blocks.flatMap((b) => b.data);
  const stream = data.flatMap((b) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (b >>> i) & 1));
  const read = (pos, len) => stream.slice(pos, pos + len).reduce((a, b) => (a << 1) | b, 0);
  assert.equal(read(0, 4), 0b0100, 'bajtový režim');
  const countBits = ver <= 9 ? 8 : 16;
  const n = read(4, countBits);
  const out = [];
  for (let i = 0; i < n; i++) out.push(read(4 + countBits + i * 8, 8));
  return new TextDecoder().decode(new Uint8Array(out));
}

test('QR: vygenerovaný kód jde přečíst zpět (různé verze a délky)', () => {
  const texts = [
    'Ahoj',
    buildSpd({ iban: 'CZ6508000000192000145399', amount: 480.5 }),
    `${buildSpd({ iban: 'CZ6508000000192000145399', amount: 12345.67 })}*X-VS:1234567890*RN:Vladimír Bufetový`,
    'x'.repeat(200),
  ];
  for (const text of texts) {
    const qr = encodeQr(text);
    assert.equal(decode(qr), text);
  }
  assert.ok(encodeQr('x'.repeat(200)).version >= 9);
});
