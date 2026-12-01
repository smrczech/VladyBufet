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
 *   GET  ?action=months&token=…
 *     → { ok: true, apiVersion, current, months: [{ sheetName, current, hasPaidRow, hasConfirmedRow,
 *          people: { jméno: { total, paid, confirmed, locked } } }] }
 *     jen poslední 3 měsíční listy (aktuální a dva předchozí), nejnovější první;
 *     paid / confirmed = řádky „zaplaceno“ / „potvrzeno“ (true = Ano, false = Ne, null = prázdné),
 *     locked = buňka „zaplaceno“ dané osoby je chráněná (Data → Chránit listy a rozsahy).
 *
 *   POST ?token=…   tělo: { action: "setPaid", sheetName, person, paid: true|false }
 *     → { ok: true, apiVersion, sheetName, person, paid }   (zapíše Ano/Ne do řádku „zaplaceno“)
 *
 *   Chyba → { ok: false, error: { code, message, value? } }
 *
 * Token je uložený ve Script Properties pod klíčem TOKEN (viz README.md).
 */

var MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen',
  'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];

var SHEET_NAME_RE = /^(leden|únor|březen|duben|květen|červen|červenec|srpen|září|říjen|listopad|prosinec) (\d{2})$/;

var API_VERSION = 3; // 2 = podpora `expected` (kontrola souběžné změny), 3 = měsíce a platby
var MAX_ABS_DELTA = 100000;
var MONTHS_SHOWN = 3; // platby: aktuální měsíc a dva předchozí
var LOCK_TIMEOUT_MS = 10000;

// ---------------------------------------------------------------------------
// HTTP vstupy
// ---------------------------------------------------------------------------

function doGet(e) {
  return handle_(function () {
    var params = (e && e.parameter) || {};
    checkToken_(params.token);
    var action = params.action || 'state';
    if (action === 'state') return getState_();
    if (action === 'months') return getMonths_();
    throw apiError_('BAD_REQUEST', 'Neznámá akce: ' + action);
  });
}

function doPost(e) {
  return handle_(function () {
    var params = (e && e.parameter) || {};
    var body = parseBody_(e);
    checkToken_(params.token || body.token);
    var action = body.action || params.action;
    if (action === 'add') return addDelta_(body);
    if (action === 'setPaid') return setPaid_(body);
    throw apiError_('BAD_REQUEST', 'Neznámá akce: ' + action);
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

/** Posledních MONTHS_SHOWN měsíčních listů s částkami a stavem platby po osobách, nejnovější první. */
function getMonths_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var names = ss.getSheets().map(function (s) { return s.getName(); });
  var current = pickActiveSheetName(names);
  var months = [];
  newestMonthNames(names, MONTHS_SHOWN).forEach(function (name) {
    var sheet = ss.getSheetByName(name);
    var summary;
    try {
      summary = paymentSummary(sheet.getDataRange().getValues());
    } catch (err) {
      return; // list bez sloupce „cena“ není měsíc bufetu
    }
    var locks = sheetLocks_(sheet);
    var people = {};
    summary.people.forEach(function (p) {
      people[p.name] = {
        total: p.total,
        paid: p.paid,
        confirmed: p.confirmed,
        locked: summary.paidRow === null ? locks.sheet.length > 0 : isCellLocked(locks, summary.paidRow, p.col + 1)
      };
    });
    months.push({
      sheetName: name,
      current: name === current,
      hasPaidRow: summary.paidRow !== null,
      hasConfirmedRow: summary.confirmedRow !== null,
      people: people
    });
  });
  return { apiVersion: API_VERSION, current: current, months: sortMonthsNewestFirst(months) };
}

/** Zapíše Ano / Ne do řádku „zaplaceno“ u osoby (jen když buňka není chráněná). */
function setPaid_(body) {
  var sheetName = String(body.sheetName || '');
  var person = String(body.person || '');
  if (!sheetName) throw apiError_('BAD_REQUEST', 'Chybí sheetName.');
  if (!person) throw apiError_('BAD_REQUEST', 'Chybí person.');
  if (body.paid !== true && body.paid !== false) throw apiError_('BAD_REQUEST', 'Chybí paid (true / false).');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_TIMEOUT_MS)) throw apiError_('BUSY', 'Tabulka je zaneprázdněná, zkus to znovu.');
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(sheetName);
    if (!sheet) throw apiError_('SHEET_NOT_FOUND', 'List „' + sheetName + '“ neexistuje.');
    var summary = paymentSummary(sheet.getDataRange().getValues());
    var target = null;
    for (var i = 0; i < summary.people.length; i++) {
      if (summary.people[i].name === person) { target = summary.people[i]; break; }
    }
    if (!target) throw apiError_('PERSON_NOT_FOUND', 'Osoba „' + person + '“ v listu není.');
    if (summary.paidRow === null) throw apiError_('NO_PAID_ROW', 'V listu „' + sheetName + '“ chybí řádek „zaplaceno“.');
    // Skript běží pod vlastníkem, ochranu by obešel – proto ji kontroluje sám.
    if (isCellLocked(sheetLocks_(sheet), summary.paidRow, target.col + 1)) {
      throw apiError_('LOCKED', 'List „' + sheetName + '“ je zamčený, platbu už nejde změnit.');
    }
    var cell = sheet.getRange(summary.paidRow, target.col + 1);
    cell.setValue(yesNoValue_(cell, body.paid));
    SpreadsheetApp.flush();
    return { apiVersion: API_VERSION, sheetName: sheetName, person: person, paid: body.paid };
  } finally {
    lock.releaseLock();
  }
}

/** Ochrany listu: { sheet: [{ except: [obdélník] }], ranges: [obdélník] }, obdélník = { row, lastRow, col, lastCol }. */
function sheetLocks_(sheet) {
  var box = function (range) {
    return { row: range.getRow(), lastRow: range.getLastRow(), col: range.getColumn(), lastCol: range.getLastColumn() };
  };
  return {
    sheet: sheet.getProtections(SpreadsheetApp.ProtectionType.SHEET).map(function (p) {
      return { except: p.getUnprotectedRanges().map(box) };
    }),
    ranges: sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE).map(function (p) { return box(p.getRange()); })
  };
}

/** Hodnota pro buňku „zaplaceno“ podle jejího ověření dat (rozbalovací seznam / zaškrtávací políčko). */
function yesNoValue_(cell, paid) {
  var rule = cell.getDataValidation();
  if (!rule) return pickYesNo([], paid);
  var type = rule.getCriteriaType();
  var criteria = SpreadsheetApp.DataValidationCriteria;
  if (type === criteria.CHECKBOX) return paid;
  if (type === criteria.VALUE_IN_LIST) return pickYesNo(rule.getCriteriaValues()[0] || [], paid);
  if (type === criteria.VALUE_IN_RANGE) {
    var options = [];
    rule.getCriteriaValues()[0].getValues().forEach(function (row) { options = options.concat(row); });
    return pickYesNo(options, paid);
  }
  return pickYesNo([], paid);
}

// ---------------------------------------------------------------------------
// Čisté funkce (bez závislosti na Apps Script API) – pokryté testy v test/
// ---------------------------------------------------------------------------

/** Buňka „Ano“ / „Ne“ → true / false; prázdná nebo jiná → null. */
function toYesNo(value) {
  if (value === true || value === false) return value;
  var s = normalizeLabel(value);
  if (s === 'ano' || s === 'a' || s === 'yes' || s === 'true') return true;
  if (s === 'ne' || s === 'n' || s === 'no' || s === 'false') return false;
  return null;
}

/** Z voleb rozbalovacího seznamu vybere tu pro Ano / Ne (zachová jejich zápis, např. „ANO“). */
function pickYesNo(options, paid) {
  for (var i = 0; i < options.length; i++) {
    if (toYesNo(options[i]) === paid) return options[i];
  }
  return paid ? 'Ano' : 'Ne';
}

/** Číslo řádku (od 1), jehož popisek ve sloupci A začíná daným slovem; jinak null. */
function findLabelRow(values, word) {
  for (var r = 0; r < values.length; r++) {
    if (normalizeLabel(values[r][0]).indexOf(word) === 0) return r + 1;
  }
  return null;
}

/**
 * Souhrn plateb listu: řádky „zaplaceno“ / „potvrzeno“ a po osobách částka a stav.
 * → { paidRow, confirmedRow, people: [{ name, col, total, paid, confirmed }] }
 */
function paymentSummary(values) {
  var parsed = parseSheet(values);
  var totals = computeTotals(parsed);
  var paidRow = findLabelRow(values, 'zaplaceno');
  var confirmedRow = findLabelRow(values, 'potvrzeno');
  var cell = function (row, col) { return row === null ? null : toYesNo(values[row - 1][col]); };
  return {
    paidRow: paidRow,
    confirmedRow: confirmedRow,
    people: parsed.people.map(function (p) {
      return { name: p.name, col: p.col, total: totals[p.name], paid: cell(paidRow, p.col), confirmed: cell(confirmedRow, p.col) };
    })
  };
}

/** Je buňka (řádek, sloupec od 1) chráněná? Ochrana celého listu neplatí pro její výjimky. */
function isCellLocked(locks, row, col) {
  var covers = function (box) { return row >= box.row && row <= box.lastRow && col >= box.col && col <= box.lastCol; };
  var bySheet = locks.sheet.some(function (p) { return !p.except.some(covers); });
  return bySheet || locks.ranges.some(covers);
}

/** Názvy nejnovějších `count` měsíčních listů („<měsíc> <rr>“), nejnovější první. */
function newestMonthNames(names, count) {
  return names
    .filter(function (name) { return sheetDateKey(name) !== null; })
    .sort(function (a, b) { return sheetDateKey(b) - sheetDateKey(a); })
    .slice(0, count);
}

/** Měsíce seřazené od nejnovějšího (podle názvu „<měsíc> <rr>“). */
function sortMonthsNewestFirst(months) {
  return months.slice().sort(function (a, b) { return sheetDateKey(b.sheetName) - sheetDateKey(a.sheetName); });
}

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
