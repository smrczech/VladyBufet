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

function json(res, body) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(body));
}

async function handleMock(req, res, url) {
  if (delay) await new Promise((r) => setTimeout(r, delay));
  if (url.pathname === '/mock/result') return json(res, results.get(url.searchParams.get('id')) || {});
  if (url.searchParams.get('token') !== 'dev') return json(res, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Neplatný token.' } });
  if (req.method === 'GET') return json(res, { ok: true, ...mock, apiVersion: 2 });
  let body = '';
  for await (const chunk of req) body += chunk;
  const { row, item, person, delta, expected } = JSON.parse(body);
  let result;
  const target = mock.items.find((it) => it.row === row);
  if (!target) result = { ok: false, error: { code: 'ITEM_NOT_FOUND', message: `Řádek ${row} není položka zboží.` } };
  else if (target.name !== item) result = { ok: false, error: { code: 'ITEM_MISMATCH', message: 'Tabulka se mezitím změnila, obnov data.' } };
  else if (!mock.people.includes(person)) result = { ok: false, error: { code: 'PERSON_NOT_FOUND', message: `Osoba „${person}“ v listu není.` } };
  else if (expected !== undefined && expected !== null && (target.counts[person] || 0) !== expected) {
    const value = target.counts[person] || 0;
    result = { ok: false, error: { code: 'CONFLICT', message: `Počet se mezitím změnil (teď ${value}), změna nebyla uložena.`, value } };
    console.log(`mock: ${person} / ${item}: KONFLIKT (čeká ${expected}, je ${value})`);
  } else {
    const value = Math.max(0, (target.counts[person] || 0) + delta);
    target.counts[person] = value;
    result = { ok: true, apiVersion: 2, sheetName: mock.sheetName, row, item, person, value };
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
