/**
 * VladyBufet – backend pro Android aplikaci (Google Apps Script Web App).
 *
 * Endpointy (vše vrací JSON, HTTP status je vždy 200 – chybu nese pole `ok`):
 *
 *   GET  ?action=state&token=…
 *     → { ok: true, apiVersion, sheetName, people: [..], items: [{ row, name, price, counts: {jméno: počet} }], totals: {jméno: Kč} }
 *
 *   POST ?token=…   tělo: { action: "add", sheetName, row, item, person, delta, expected? }
 *     → { ok: true, apiVersion, sheetName, row, item, person, value }
 *     `expected` (nepovinné) = počet, který klient v buňce čeká; když v tabulce je jiný,
 *     nic se nezapíše a vrátí se chyba CONFLICT s aktuální hodnotou (error.value).
 *
 *   Chyba → { ok: false, error: { code, message, value? } }
 *
 * Token je uložený ve Script Properties pod klíčem TOKEN (viz README.md).
 */

var MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen',
  'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

var SHEET_NAME_RE = /^(leden|únor|březen|duben|květen|červen|červenec|srpen|září|říjen|listopad|prosinec) (\d{2})$/;

var API_VERSION = 2; // 2 = podpora `expected` (kontrola souběžné změny)
var MAX_ABS_DELTA = 100000;
var LOCK_TIMEOUT_MS = 10000;

// ---------------------------------------------------------------------------
// HTTP vstupy
// ---------------------------------------------------------------------------

function doGet(e) {
  return handle_(function () {
    var params = (e && e.parameter) || {};
    checkToken_(params.token);
    var action = params.action || 'state';
    if (action !== 'state') throw apiError_('BAD_REQUEST', 'Neznámá akce: ' + action);
    return getState_();
  });
}

function doPost(e) {
  return handle_(function () {
    var params = (e && e.parameter) || {};
    var body = parseBody_(e);
    checkToken_(params.token || body.token);
    var action = body.action || params.action;
    if (action !== 'add') throw apiError_('BAD_REQUEST', 'Neznámá akce: ' + action);
    return addDelta_(body);
  });
}

// ---------------------------------------------------------------------------
// Akce
// ---------------------------------------------------------------------------

function getState_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheets = ss.getSheets();
  var names = sheets.map(function (s) { return s.getName(); });
  var sheetName = pickActiveSheetName(names);
  if (sheetName === null) throw apiError_('EMPTY', 'Tabulka nemá žádný list.');
  var values = ss.getSheetByName(sheetName).getDataRange().getValues();
  var parsed = parseSheet(values);
  return {
    apiVersion: API_VERSION,
    sheetName: sheetName,
    people: parsed.people.map(function (p) { return p.name; }),
    items: parsed.items.map(function (it) {
      return { row: it.row, name: it.name, price: it.price, counts: it.counts };
    }),
    totals: computeTotals(parsed)
  };
}

function addDelta_(body) {
  var sheetName = String(body.sheetName || '');
  var row = Number(body.row);
  var person = String(body.person || '');
  var delta = Number(body.delta);
  var itemName = body.item === undefined || body.item === null ? null : String(body.item);
  var expected = body.expected === undefined || body.expected === null ? null : Number(body.expected);

  if (!sheetName) throw apiError_('BAD_REQUEST', 'Chybí sheetName.');
  if (!isInteger_(row) || row < 2) throw apiError_('BAD_REQUEST', 'Neplatný řádek.');
  if (!person) throw apiError_('BAD_REQUEST', 'Chybí person.');
  if (!isInteger_(delta) || delta === 0 || Math.abs(delta) > MAX_ABS_DELTA) {
    throw apiError_('BAD_REQUEST', 'Neplatná změna (delta).');
  }
  if (expected !== null && (!isFinite(expected) || expected < 0)) {
    throw apiError_('BAD_REQUEST', 'Neplatná očekávaná hodnota (expected).');
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) throw apiError_('BUSY', 'Tabulka je zaneprázdněná, zkus to znovu.');
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
    if (!sheet) throw apiError_('SHEET_NOT_FOUND', 'List „' + sheetName + '“ neexistuje.');

    // Čteme až pod zámkem, aby změna byla atomická vůči ostatním uživatelům.
    var values = sheet.getDataRange().getValues();
    var parsed = parseSheet(values);
    var target = resolveTarget(parsed, row, person, itemName);

    var current = values[row - 1][target.col];
    var conflict = checkExpected(current, expected);
    if (conflict) {
      throw apiError_('CONFLICT', 'Počet se mezitím změnil (teď ' + conflict.value + '), změna nebyla uložena.',
        { value: conflict.value });
    }
    var next = applyDelta(current, delta);
    var cell = sheet.getRange(row, target.col + 1);
    if (next === 0) {
      cell.clearContent();
    } else {
      cell.setValue(next);
    }
    SpreadsheetApp.flush();
    return { apiVersion: API_VERSION, sheetName: sheetName, row: row, item: target.item.name, person: person, value: next };
  } finally {
    lock.releaseLock();
  }
}

// ---------------------------------------------------------------------------
// Čisté funkce (bez závislosti na Apps Script API) – pokryté testy v test/
// ---------------------------------------------------------------------------

/**
 * Vybere aktivní list: ten s nejvyšším (rok, měsíc) mezi listy pojmenovanými
 * „<měsíc> <rok dvoumístně>“. Když žádný nevyhovuje, první list zleva.
 * Vrací null, když je seznam prázdný.
 */
function pickActiveSheetName(names) {
  if (!names || names.length === 0) return null;
  var best = null;
  var bestKey = -1;
  for (var i = 0; i < names.length; i++) {
    var key = sheetDateKey(names[i]);
    if (key !== null && key > bestKey) {
      best = names[i];
      bestKey = key;
    }
  }
  return best !== null ? best : names[0];
}

/** „listopad 26“ → 2026 * 12 + 10; nevyhovující název → null. */
function sheetDateKey(name) {
  var m = SHEET_NAME_RE.exec(String(name));
  if (!m) return null;
  var month = MONTHS.indexOf(m[1]); // regex je ukotvený, takže „červen“ ≠ „červenec“
  var year = 2000 + Number(m[2]);
  return year * 12 + month;
}

/** Normalizace popisku pro porovnání: ořez, malá písmena, bez dvojtečky na konci. */
function normalizeLabel(value) {
  return String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/:\s*$/, '')
    .trim();
}

/** Hodnota buňky s počtem → nezáporné číslo (prázdná / nečíselná = 0). */
function toCount(value) {
  if (value === null || value === undefined || value === '') return 0;
  var n = typeof value === 'number' ? value : Number(String(value).trim().replace(',', '.'));
  return isFinite(n) ? n : 0;
}

/** Cena z buňky → číslo, nebo null, když to číslo není. */
function toPrice(value) {
  if (typeof value === 'number') return isFinite(value) ? value : null;
  var s = String(value === null || value === undefined ? '' : value)
    .replace(/kč/i, '').replace(/\s/g, '').replace(',', '.');
  if (s === '') return null;
  var n = Number(s);
  return isFinite(n) ? n : null;
}

/**
 * Kontrola souběžné změny: klient poslal `expected` = počet, který v buňce čeká.
 * Vrací null (v pořádku / kontrola nevyžádána) nebo { value: skutečný počet }.
 */
function checkExpected(current, expected) {
  if (expected === null || expected === undefined) return null;
  var actual = toCount(current);
  return actual === Number(expected) ? null : { value: actual };
}

/** Nová hodnota buňky: aktuální + delta, nikdy pod 0. */
function applyDelta(current, delta) {
  var next = toCount(current) + delta;
  return next < 0 ? 0 : next;
}

/**
 * Rozebere hodnoty listu (2D pole z getValues()).
 * Vrací { people: [{ name, col }], items: [{ row, name, price, counts }] },
 * kde `row` je číslo řádku v tabulce (od 1) a `col` index sloupce (od 0).
 */
function parseSheet(values) {
  if (!values || values.length === 0) return { people: [], items: [] };
  var header = values[0];

  var priceCol = -1;
  var sumCol = -1;
  for (var c = 0; c < header.length; c++) {
    var label = normalizeLabel(header[c]);
    if (priceCol === -1 && label === 'cena') priceCol = c;
    else if (priceCol !== -1 && sumCol === -1 && label === 'suma položek') sumCol = c;
  }
  if (priceCol === -1) throw apiError_('BAD_SHEET', 'V hlavičce listu chybí sloupec „cena“.');
  if (sumCol === -1) sumCol = header.length;

  var people = [];
  for (var pc = priceCol + 1; pc < sumCol; pc++) {
    var name = String(header[pc] === null || header[pc] === undefined ? '' : header[pc]).trim();
    if (name !== '') people.push({ name: name, col: pc });
  }

  var items = [];
  for (var r = 1; r < values.length; r++) {
    var rowValues = values[r];
    var itemName = String(rowValues[0] === null || rowValues[0] === undefined ? '' : rowValues[0]).trim();
    if (normalizeLabel(itemName) === 'celkem') break;
    if (itemName === '') continue;
    var price = toPrice(rowValues[priceCol]);
    if (price === null) continue; // bez ceny to není položka zboží
    var counts = {};
    for (var i = 0; i < people.length; i++) {
      counts[people[i].name] = toCount(rowValues[people[i].col]);
    }
    items.push({ row: r + 1, name: itemName, price: price, counts: counts });
  }
  return { people: people, items: items };
}

/** Σ cena × počet po osobách (zaokrouhleno na haléře). */
function computeTotals(parsed) {
  var totals = {};
  parsed.people.forEach(function (p) {
    var sum = 0;
    parsed.items.forEach(function (it) { sum += it.price * (it.counts[p.name] || 0); });
    totals[p.name] = Math.round(sum * 100) / 100;
  });
  return totals;
}

/**
 * Ověří, že `row` je řádek zboží (a pokud je zadán název, že sedí) a že osoba
 * je v hlavičce. Vrací { item, col }.
 */
function resolveTarget(parsed, row, personName, itemName) {
  var item = null;
  for (var i = 0; i < parsed.items.length; i++) {
    if (parsed.items[i].row === row) { item = parsed.items[i]; break; }
  }
  if (!item) throw apiError_('ITEM_NOT_FOUND', 'Řádek ' + row + ' není položka zboží.');
  if (itemName !== null && itemName !== undefined && String(itemName).trim() !== item.name) {
    throw apiError_('ITEM_MISMATCH', 'Tabulka se mezitím změnila, obnov data.');
  }
  var person = null;
  for (var j = 0; j < parsed.people.length; j++) {
    if (parsed.people[j].name === personName) { person = parsed.people[j]; break; }
  }
  if (!person) throw apiError_('PERSON_NOT_FOUND', 'Osoba „' + personName + '“ v listu není.');
  return { item: item, col: person.col };
}

// ---------------------------------------------------------------------------
// Pomocné
// ---------------------------------------------------------------------------

function apiError_(code, message, extra) {
  var err = new Error(message);
  err.apiCode = code;
  err.extra = extra || null;
  return err;
}

function isInteger_(n) {
  return typeof n === 'number' && isFinite(n) && Math.floor(n) === n;
}

function parseBody_(e) {
  if (!e || !e.postData || !e.postData.contents) return {};
  try {
    return JSON.parse(e.postData.contents);
  } catch (err) {
    throw apiError_('BAD_REQUEST', 'Tělo požadavku není platný JSON.');
  }
}

function checkToken_(token) {
  var expected = PropertiesService.getScriptProperties().getProperty('TOKEN');
  if (!expected) throw apiError_('CONFIG', 'Na serveru není nastaven TOKEN (Script Properties).');
  if (String(token || '') !== expected) throw apiError_('UNAUTHORIZED', 'Neplatný token.');
}

function handle_(fn) {
  var result;
  try {
    result = fn();
    result.ok = true;
  } catch (err) {
    var error = { code: err.apiCode || 'INTERNAL', message: String(err.message || err) };
    if (err.extra) {
      for (var key in err.extra) {
        if (Object.prototype.hasOwnProperty.call(err.extra, key)) error[key] = err.extra[key];
      }
    }
    result = { ok: false, error: error };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}
