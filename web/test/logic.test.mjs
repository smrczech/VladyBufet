// Spuštění: cd web; npm test   (Node 20+, bez závislostí)
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import {
  orderItems, applyOrder, totalPrice, initialPerson, formatKc, isPiggyBank, CountSync,
  orderItemsBy, parseSortMode, SORT_TAKEN, SORT_SHEET,
  parseHistory, addHistoryEntry, historyFor, formatHistoryTime, monthsForPerson, hasUnconfirmedDebt,
} from '../js/logic.js';
import { loadState, addDelta, validateConfig, BufetError, loadMonths, setPaid } from '../js/api.js';

const item = (row, price, counts = {}) => ({ row, name: `Položka ${row}`, price, counts });
const items = [
  item(2, 20, { Kuba: 16, Tom: 1 }),
  item(3, 35),
  item(4, 15, { Kuba: 2 }),
  item(5, 25, { Kuba: 16 }),
  item(6, 10),
  item(7, 1, { Kuba: 150 }),
];
const countOf = (person) => (it) => it.counts[person] || 0;

test('řazení: vyplněné sestupně podle počtu, pak ostatní v pořadí tabulky', () => {
  assert.deepEqual(orderItems(items, countOf('Kuba')), [7, 2, 5, 4, 3, 6]);
  assert.deepEqual(orderItems(items, countOf('Nikdo')), [2, 3, 4, 5, 6, 7]);
});

test('řazení: při shodě počtu zůstává pořadí tabulky', () => {
  const order = orderItems(items, countOf('Kuba'));
  assert.ok(order.indexOf(2) < order.indexOf(5));
});

test('režim řazení: podle odebraných položek, nebo pořadí tabulky', () => {
  assert.deepEqual(orderItemsBy(SORT_TAKEN, items, countOf('Kuba')), [7, 2, 5, 4, 3, 6]);
  assert.deepEqual(orderItemsBy(SORT_SHEET, items, countOf('Kuba')), [2, 3, 4, 5, 6, 7]);
  assert.equal(parseSortMode('sheet'), SORT_SHEET);
  assert.equal(parseSortMode(null), SORT_TAKEN); // výchozí, i pro neznámou hodnotu
  assert.equal(parseSortMode('nesmysl'), SORT_TAKEN);
});

test('applyOrder: nové řádky na konec, neznámé řádky se ignorují', () => {
  assert.deepEqual(applyOrder(items, [5, 2]).map((i) => i.row), [5, 2, 3, 4, 6, 7]);
  assert.deepEqual(applyOrder(items, [99, 3]).map((i) => i.row), [3, 2, 4, 5, 6, 7]);
  assert.equal(applyOrder(items, null), items);
});

test('součet a výchozí osoba', () => {
  assert.equal(totalPrice(items, countOf('Kuba')), 20 * 16 + 15 * 2 + 25 * 16 + 150);
  assert.equal(initialPerson(['A', 'B'], 'B'), 'B');
  assert.equal(initialPerson(['A', 'B'], 'Odešel'), 'A');
  assert.equal(initialPerson([], 'A'), null);
});

test('formátování Kč a kasička', () => {
  assert.equal(formatKc(320), '320 Kč');
  assert.equal(formatKc(12.5), '12,50 Kč');
  assert.equal(formatKc(1250), '1 250 Kč');
  assert.ok(isPiggyBank(item(15, 1)));
  assert.ok(!isPiggyBank(item(3, 35)));
});

// --- CountSync -------------------------------------------------------------

const cellA = { sheetName: 'listopad 26', row: 3, itemName: 'Magnum', person: 'Kuba' };
const cellB = { sheetName: 'listopad 26', row: 2, itemName: 'Pivo', person: 'Kuba' };

function makeSync(send) {
  const log = { sent: [], confirmed: [], confirmedDeltas: [], failed: [] };
  const sync = new CountSync({
    send: async (cell, delta) => { log.sent.push([cell.row, delta]); return send(cell, delta); },
    onConfirmed: (cell, value, delta) => { log.confirmed.push([cell.row, value]); log.confirmedDeltas.push(delta); },
    onFailed: (cell, delta) => log.failed.push([cell.row, delta]),
  });
  return { sync, log };
}

test('CountSync: rychlé kliky se sečtou do jedné delty a pending po odpovědi zmizí', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, log } = makeSync(async (_, d) => 10 + d);
  for (let i = 0; i < 5; i++) { sync.add(cellA, 1); t.mock.timers.tick(100); }
  sync.add(cellA, -1);
  assert.equal(sync.pendingFor(cellA), 4);
  t.mock.timers.tick(500);
  await sync.queue;
  assert.deepEqual(log.sent, [[3, 4]]);
  assert.deepEqual(log.confirmed, [[3, 14]]);
  assert.deepEqual(log.confirmedDeltas, [4]); // pro historii: uložená změna
  assert.equal(sync.hasPending, false);
});

test('CountSync: plus a minus se vyruší a nic se nepošle', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, log } = makeSync(async () => 0);
  sync.add(cellA, 1);
  sync.add(cellA, -1);
  t.mock.timers.tick(500);
  await sync.queue;
  assert.deepEqual(log.sent, []);
  assert.equal(sync.hasPending, false);
});

test('CountSync: požadavky jdou sekvenčně, klik během odesílání se neztratí', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const gate = new Promise((r) => { release = r; });
  let running = 0; let maxRunning = 0;
  const { sync, log } = makeSync(async (_, d) => {
    running++; maxRunning = Math.max(maxRunning, running);
    await gate;
    running--;
    return 100 + d;
  });
  sync.add(cellA, 1);
  sync.add(cellB, 1);
  t.mock.timers.tick(500);
  await Promise.resolve();
  sync.add(cellA, 1); // během čekání na odpověď
  assert.equal(sync.pendingFor(cellA), 2);
  release();
  t.mock.timers.tick(500);
  await sync.queue;
  await sync.queue;
  assert.equal(maxRunning, 1);
  assert.deepEqual(log.sent, [[3, 1], [2, 1], [3, 1]]);
  assert.equal(sync.hasPending, false);
});

test('CountSync: při chybě se změna vrátí a ohlásí', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { sync, log } = makeSync(async () => { throw new Error('offline'); });
  sync.add(cellA, 1);
  sync.add(cellA, 1);
  t.mock.timers.tick(500);
  await sync.queue;
  assert.deepEqual(log.failed, [[3, 2]]);
  assert.deepEqual(log.confirmed, []);
  assert.equal(sync.pendingFor(cellA), 0);
});

test('CountSync: expected se zachytí při prvním kliknutí, obnova dat ho nezmění', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const expectedLog = [];
  const sync = new CountSync({
    send: async (cell, delta, expected) => { expectedLog.push([delta, expected]); return expected + delta; },
    onConfirmed: () => {}, onFailed: () => {},
  });
  sync.add(cellA, 1, 5);  // uživatel viděl 5
  sync.add(cellA, 1, 9);  // mezitím obnova dat přinesla 9 – dávka pořád čeká 5
  t.mock.timers.tick(500);
  await sync.queue;
  sync.add(cellB, 1);     // bez base se nekontroluje
  t.mock.timers.tick(500);
  await sync.queue;
  assert.deepEqual(expectedLog, [[2, 5], [1, null]]);
});

test('CountSync: klik během odesílání čeká hodnotu po vlastní odesílané změně', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  const gate = new Promise((r) => { release = r; });
  const expectedLog = [];
  const sync = new CountSync({
    send: async (cell, delta, expected) => { expectedLog.push(expected); await gate; return expected + delta; },
    onConfirmed: () => {}, onFailed: () => {},
  });
  sync.add(cellA, 1, 0);
  t.mock.timers.tick(500);
  await Promise.resolve();
  sync.add(cellA, 1, 0);  // server ještě nepotvrdil první +1, aplikace zná pořád 0
  release();
  t.mock.timers.tick(500);
  await sync.queue;
  await sync.queue;
  assert.deepEqual(expectedLog, [0, 1]); // druhá dávka čeká 1, ne 0 → žádný falešný konflikt
});

test('CountSync: flushAll odešle hned', async () => {
  const { sync, log } = makeSync(async (_, d) => d);
  sync.add(cellA, 3);
  await sync.flushAll();
  assert.deepEqual(log.sent, [[3, 3]]);
});

// --- API klient --------------------------------------------------------------

const config = { url: 'https://script.google.com/macros/s/x/exec', token: 'tajne' };

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url: new URL(url), init });
    return handler(url, init);
  };
  fn.calls = calls;
  return fn;
}
const jsonResponse = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('loadState: převede odpověď a pošle action + token', async () => {
  const fetch = fakeFetch(() => jsonResponse({
    ok: true, sheetName: 'listopad 26', people: ['PeťaPie', 'Kuba'],
    items: [
      { row: 2, name: 'Pivo', price: 20, counts: { Kuba: 16, PeťaPie: 0 } },
      { row: 15, name: 'Kasička', price: 1, counts: { Kuba: 150.4, Neznámý: 3 } },
    ],
  }));
  const sheet = await loadState(config, fetch);
  assert.equal(sheet.sheetName, 'listopad 26');
  assert.deepEqual(sheet.people, ['PeťaPie', 'Kuba']);
  assert.deepEqual(sheet.items[1].counts, { PeťaPie: 0, Kuba: 150 });
  assert.equal(fetch.calls[0].url.searchParams.get('action'), 'state');
  assert.equal(fetch.calls[0].url.searchParams.get('token'), 'tajne');
});

test('addDelta: POST jako text/plain (bez CORS preflightu) s ověřovacími údaji', async () => {
  const fetch = fakeFetch(() => jsonResponse({ ok: true, value: 17 }));
  const value = await addDelta(config, { sheetName: 'listopad 26', row: 2, itemName: 'Pivo', person: 'Kuba' }, 1, null, fetch);
  assert.equal(value, 17);
  const { url, init } = fetch.calls[0];
  assert.equal(init.method, 'POST');
  assert.match(init.headers['Content-Type'], /^text\/plain/);
  assert.equal(url.searchParams.get('token'), 'tajne');
  assert.deepEqual(JSON.parse(init.body), {
    action: 'add', sheetName: 'listopad 26', row: 2, item: 'Pivo', person: 'Kuba', delta: 1,
  });
});

test('addDelta: posílá expected a konflikt vrátí s aktuální hodnotou', async () => {
  const cell = { sheetName: 'listopad 26', row: 3, itemName: 'Magnum', person: 'Kuba' };
  let fetch = fakeFetch(() => jsonResponse({ ok: true, value: 5 }));
  await addDelta(config, cell, 1, 4, fetch);
  assert.equal(JSON.parse(fetch.calls[0].init.body).expected, 4);

  fetch = fakeFetch(() => jsonResponse({ ok: true, value: 5 }));
  await addDelta(config, cell, 1, null, fetch); // bez expected se nekontroluje
  assert.equal('expected' in JSON.parse(fetch.calls[0].init.body), false);

  fetch = fakeFetch(() => jsonResponse({ ok: false, error: { code: 'CONFLICT', message: 'x', value: 7 } }));
  await assert.rejects(addDelta(config, cell, 1, 4, fetch), (e) => e.code === 'CONFLICT' && e.value === 7);
});

test('loadState: verze API backendu (starší backend = 1)', async () => {
  const state = (extra) => fakeFetch(() => jsonResponse({ ok: true, sheetName: 's', people: [], items: [], ...extra }));
  assert.equal((await loadState(config, state({ apiVersion: 2 }))).apiVersion, 2);
  assert.equal((await loadState(config, state({}))).apiVersion, 1);
});

test('chyby: token, změněná tabulka, HTML, 404, offline', async () => {
  const kind = async (handler) => {
    try { await loadState(config, fakeFetch(handler)); } catch (e) { assert.ok(e instanceof BufetError); return [e.kind, e.code]; }
    assert.fail('čekal jsem chybu');
  };
  assert.deepEqual(await kind(() => jsonResponse({ ok: false, error: { code: 'UNAUTHORIZED', message: 'x' } })), ['config', 'UNAUTHORIZED']);
  assert.deepEqual(await kind(() => jsonResponse({ ok: false, error: { code: 'ITEM_MISMATCH', message: 'x' } })), ['server', 'ITEM_MISMATCH']);
  assert.deepEqual((await kind(() => new Response('<!DOCTYPE html><html>Sign in</html>')))[0], 'config');
  assert.deepEqual((await kind(() => new Response('', { status: 404 })))[0], 'config');
  assert.deepEqual((await kind(() => { throw new TypeError('Failed to fetch'); }))[0], 'offline');
});

test('validateConfig: https povinné, http jen pro localhost', () => {
  assert.throws(() => validateConfig({ url: '', token: '' }), /chybí URL/);
  assert.throws(() => validateConfig({ url: 'https://script.google.com/macros/s/x/exec', token: ' ' }), (e) => e.code === 'NO_TOKEN');
  assert.throws(() => validateConfig({ url: 'http://example.com/exec', token: 't' }), /https/);
  assert.throws(() => validateConfig({ url: 'neni url', token: 't' }), /neplatná URL/);
  assert.equal(validateConfig({ url: 'http://localhost:8080/mock/exec', token: 't' }).token, 't');
});

const entry = (t, delta = 1) => ({ t, person: 'Kuba', item: 'Pivo', delta, value: 5 });

test('historie: nejnovější první, limit, nový list začíná znovu', () => {
  let h = parseHistory(null);
  assert.deepEqual(h, { sheet: null, entries: [] });
  h = addHistoryEntry(h, 'listopad 26', entry(1));
  h = addHistoryEntry(h, 'listopad 26', entry(2));
  assert.deepEqual(h.entries.map((e) => e.t), [2, 1]);
  assert.deepEqual(addHistoryEntry(h, 'listopad 26', entry(3), 2).entries.map((e) => e.t), [3, 2]);
  const december = addHistoryEntry(h, 'prosinec 26', entry(4));
  assert.deepEqual(december, { sheet: 'prosinec 26', entries: [entry(4)] });
  assert.deepEqual(historyFor(h, 'listopad 26').length, 2);
  assert.deepEqual(historyFor(h, 'prosinec 26'), []);
});

test('historie: uložení a načtení, poškozená data = prázdná historie', () => {
  const h = addHistoryEntry(null, 'listopad 26', entry(1, -2));
  assert.deepEqual(parseHistory(JSON.stringify(h)), h);
  assert.deepEqual(parseHistory('{nesmysl'), { sheet: null, entries: [] });
  assert.deepEqual(parseHistory('{"sheet":"x","entries":[{"t":"a"}, null]}'), { sheet: 'x', entries: [] });
});

test('historie: formát času', () => {
  assert.equal(formatHistoryTime(new Date(2026, 10, 30, 9, 5).getTime()), '30. 11. 9:05');
});

const monthsJson = {
  ok: true, apiVersion: 3, current: 'listopad 26',
  months: [
    { sheetName: 'listopad 26', current: true, hasPaidRow: true, hasConfirmedRow: true,
      people: { Kuba: { total: 470, paid: false, confirmed: null, locked: false } } },
    { sheetName: 'říjen 26', current: false, hasPaidRow: true, hasConfirmedRow: true,
      people: { Kuba: { total: 300, paid: true, confirmed: true, locked: true }, Tom: { total: 50, paid: true, confirmed: null, locked: false } } },
    { sheetName: 'září 26', current: false, hasPaidRow: true, hasConfirmedRow: true,
      people: { Kuba: { total: 0, paid: null, confirmed: null, locked: false } } },
    // čtvrtý list zpět: nezobrazuje se a nekontroluje (jen poslední 3)
    { sheetName: 'srpen 26', current: false, hasPaidRow: true, hasConfirmedRow: true,
      people: { Kuba: { total: 999, paid: false, confirmed: false, locked: false } } },
  ],
};

test('platby: měsíce osoby a nepotvrzená platba jen za uplynulé měsíce s dluhem', async () => {
  const months = await loadMonths(config, fakeFetch(() => jsonResponse(monthsJson)));
  assert.deepEqual(monthsForPerson(months, 'Kuba').map((m) => [m.sheetName, m.total, m.locked]),
    [['listopad 26', 470, false], ['říjen 26', 300, true], ['září 26', 0, false]]);
  assert.deepEqual(monthsForPerson(months, 'Tom').map((m) => m.sheetName), ['říjen 26']);
  assert.equal(hasUnconfirmedDebt(months, 'Kuba'), false); // aktuální měsíc se nepočítá, září bez dluhu
  assert.equal(hasUnconfirmedDebt(months, 'Tom'), true); // zaplatil, ale správce nepotvrdil
  assert.equal(hasUnconfirmedDebt(months, null), false);
});

test('platby: starý backend → srozumitelná chyba, setPaid posílá správné tělo', async () => {
  const old = fakeFetch(() => jsonResponse({ ok: false, error: { code: 'BAD_REQUEST', message: 'Neznámá akce: months' } }));
  await assert.rejects(loadMonths(config, old), (e) => e.code === 'OUTDATED');
  let sent = null;
  const paid = await setPaid(config, 'říjen 26', 'Kuba', true, async (url, init) => {
    sent = JSON.parse(init.body);
    return jsonResponse({ ok: true, apiVersion: 3, sheetName: 'říjen 26', person: 'Kuba', paid: true });
  });
  assert.equal(paid, true);
  assert.deepEqual(sent, { action: 'setPaid', sheetName: 'říjen 26', person: 'Kuba', paid: true });
  const locked = fakeFetch(() => jsonResponse({ ok: false, error: { code: 'LOCKED', message: 'List je zamčený.' } }));
  await assert.rejects(setPaid(config, 'říjen 26', 'Kuba', false, locked), (e) => e.code === 'LOCKED');
});
