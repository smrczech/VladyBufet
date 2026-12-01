// Lokální server pro vývoj: servíruje web/ a volitelně mock backend (data v paměti).
//
//   node tools/dev-server.mjs [--port 8080] [--mock data.json] [--delay 600]
//
// Mock backend běží na http://localhost:<port>/mock/exec (token „dev“), napodobuje
// Apps Script včetně přesměrování 302 po POST. data.json = odpověď GET ?action=state.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
const port = Number(opt('port', process.env.PORT || 8080));
const mockFile = opt('mock', null);
const delay = Number(opt('delay', 0));
const root = fileURLToPath(new URL('..', import.meta.url));

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.png': 'image/png',
};

const mock = mockFile ? JSON.parse(readFileSync(mockFile, 'utf8')) : null;
const results = new Map();
let nextId = 1;

// Platby: aktuální list z mock dat + tři vymyšlené předchozí měsíce (odpověď GET ?action=months).
const MONTH_NAMES = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen',
  'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
function previousMonths(sheetName, count) {
  const m = /^(\S+) (\d{2})$/.exec(sheetName || '');
  let month = m ? MONTH_NAMES.indexOf(m[1]) : 10;
  let year = m ? Number(m[2]) : 26;
  const names = [];
  for (let i = 0; i < count; i++) {
    month -= 1;
    if (month < 0) { month = 11; year -= 1; }
    names.push(`${MONTH_NAMES[month]} ${String(year).padStart(2, '0')}`);
  }
  return names;
}
const pastMonths = mock ? previousMonths(mock.sheetName, 3).map((sheetName, k) => ({
  sheetName,
  locked: k > 0, // starší měsíce „zamčené“ ochranou listu
  people: Object.fromEntries(mock.people.map((p, i) => [p, [
    { total: 100 + 37 * i, paid: i % 2 === 0, confirmed: false },
    { total: 200 + 13 * i, paid: true, confirmed: true },
    { total: i % 3 ? 150 : 0, paid: i % 3 ? true : null, confirmed: i % 2 === 0 ? true : null },
  ][k]])),
})) : [];
const currentPaid = {};

function monthsResponse() {
  const totals = Object.fromEntries(mock.people.map((p) => [p,
    mock.items.reduce((sum, it) => sum + it.price * (it.counts[p] || 0), 0)]));
  const current = {
    sheetName: mock.sheetName, current: true, hasPaidRow: true, hasConfirmedRow: true,
    people: Object.fromEntries(mock.people.map((p) => [p,
      { total: totals[p], paid: currentPaid[p] ?? false, confirmed: null, locked: false }])),
  };
  const past = pastMonths.map((m) => ({
    sheetName: m.sheetName, current: false, hasPaidRow: true, hasConfirmedRow: true,
    people: Object.fromEntries(Object.entries(m.people).map(([p, v]) => [p, { ...v, locked: m.locked }])),
  }));
  return { ok: true, apiVersion: 3, current: mock.sheetName, months: [current, ...past] };
}

function setPaidMock({ sheetName, person, paid }) {
  if (!mock.people.includes(person)) return { ok: false, error: { code: 'PERSON_NOT_FOUND', message: `Osoba „${person}“ v listu není.` } };
  if (sheetName === mock.sheetName) currentPaid[person] = paid;
  else {
    const month = pastMonths.find((m) => m.sheetName === sheetName);
    if (!month) return { ok: false, error: { code: 'SHEET_NOT_FOUND', message: `List „${sheetName}“ neexistuje.` } };
    if (month.locked) return { ok: false, error: { code: 'LOCKED', message: `List „${sheetName}“ je zamčený, platbu už nejde změnit.` } };
    month.people[person].paid = paid;
  }
  console.log(`mock: ${person} / ${sheetName}: zaplaceno ${paid ? 'Ano' : 'Ne'}`);
  return { ok: true, apiVersion: 3, sheetName, person, paid };
}

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

async function handleMock(req, res, url) {
  if (delay) await new Promise((r) => setTimeout(r, delay));
  if (url.pathname === '/mock/result') return json(res, results.get(url.searchParams.get('id')) || {});
  if (url.searchParams.get('token') !== 'dev') return json(res, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Neplatný token.' } });
  if (req.method === 'GET') {
    if (url.searchParams.get('action') === 'months') return json(res, monthsResponse());
    return json(res, { ok: true, ...mock, apiVersion: 3 });
  }
  let body = '';
  for await (const chunk of req) body += chunk;
  const parsed = JSON.parse(body);
  const { row, item, person, delta, expected } = parsed;
  let result;
  const target = mock.items.find((it) => it.row === row);
  if (parsed.action === 'setPaid') result = setPaidMock(parsed);
  else if (!target) result = { ok: false, error: { code: 'ITEM_NOT_FOUND', message: `Řádek ${row} není položka zboží.` } };
  else if (target.name !== item) result = { ok: false, error: { code: 'ITEM_MISMATCH', message: 'Tabulka se mezitím změnila, obnov data.' } };
  else if (!mock.people.includes(person)) result = { ok: false, error: { code: 'PERSON_NOT_FOUND', message: `Osoba „${person}“ v listu není.` } };
  else if (expected !== undefined && expected !== null && (target.counts[person] || 0) !== expected) {
    const value = target.counts[person] || 0;
    result = { ok: false, error: { code: 'CONFLICT', message: `Počet se mezitím změnil (teď ${value}), změna nebyla uložena.`, value } };
    console.log(`mock: ${person} / ${item}: KONFLIKT (čeká ${expected}, je ${value})`);
  } else {
    const value = Math.max(0, (target.counts[person] || 0) + delta);
    target.counts[person] = value;
    result = { ok: true, apiVersion: 3, sheetName: mock.sheetName, row, item, person, value };
    console.log(`mock: ${person} / ${item}: ${delta > 0 ? '+' : ''}${delta} → ${value}`);
  }
  // Jako Apps Script: výsledek se vyzvedává GETem z jiné URL.
  const id = String(nextId++);
  results.set(id, result);
  res.writeHead(302, { Location: `/mock/result?id=${id}`, 'Access-Control-Allow-Origin': '*' });
  res.end();
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (mock && url.pathname.startsWith('/mock/')) return handleMock(req, res, url);
  const path = normalize(join(root, decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname)));
  if (!path.startsWith(normalize(root))) { res.writeHead(403); return res.end(); }
  try {
    const data = await readFile(path);
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    res.writeHead(404); res.end('Nenalezeno');
  }
}).listen(port, () => {
  console.log(`VladyBufet web: http://localhost:${port}/`);
  if (mock) console.log(`Mock backend: http://localhost:${port}/mock/exec  (token: dev, list ${mock.sheetName})`);
});
