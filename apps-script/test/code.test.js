// Unit testy čistých funkcí z Code.gs. Spuštění: node --test apps-script/test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const gs = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'Code.gs'), 'utf8'), gs);

// Hodnoty listu tak, jak je vrací getValues() (stav k 11/2026, zkrácený).
const HEADER = ['zboží', 'cena', 'PeťaPie', 'Kuba', 'Staňa', '', 'suma položek'];
function sampleSheet() {
  return [
    HEADER,
    ['Pivo, Birell, Cola, Cool', 20, '', 16, 2, '', 18],
    ['Magnum', 35, 1, '', '', '', 1],
    ['', '', '', '', '', '', ''],
    ['Výběr z kasičky / platba za cokoliv', 1, '', 150, '', '', 150],
    ['Celkem:', '', 35, 470, 40, '', ''],
    ['zaplaceno', '', 'NE', 'ANO', 'NE', '', ''],
    ['potvrzeno', '', 'NE', 'NE', 'NE', '', ''],
  ];
}

const plain = (v) => JSON.parse(JSON.stringify(v));

test('parseSheet: osoby se čtou dynamicky z hlavičky mezi „cena“ a „suma položek“', () => {
  const parsed = gs.parseSheet(sampleSheet());
  assert.deepEqual(plain(parsed.people), [
    { name: 'PeťaPie', col: 2 },
    { name: 'Kuba', col: 3 },
    { name: 'Staňa', col: 4 },
  ]);
});

test('parseSheet: jiný počet a pořadí osob v jiném měsíci', () => {
  const values = [
    ['zboží', 'cena', 'Milan', 'Děda', 'Ifka', 'Dominika', 'Adam', 'suma položek'],
    ['Magnum', 35, 1, 2, 3, 4, 5, 15],
    ['celkem:', '', '', '', '', '', '', ''],
  ];
  const parsed = gs.parseSheet(values);
  assert.deepEqual(plain(parsed.people.map((p) => p.name)), ['Milan', 'Děda', 'Ifka', 'Dominika', 'Adam']);
  assert.deepEqual(plain(parsed.items[0].counts), { Milan: 1, 'Děda': 2, Ifka: 3, Dominika: 4, Adam: 5 });
});

test('parseSheet: položky končí na řádku „celkem:“ a přeskočí prázdný řádek', () => {
  const parsed = gs.parseSheet(sampleSheet());
  assert.deepEqual(plain(parsed.items.map((i) => [i.row, i.name, i.price])), [
    [2, 'Pivo, Birell, Cola, Cool', 20],
    [3, 'Magnum', 35],
    [5, 'Výběr z kasičky / platba za cokoliv', 1],
  ]);
});

test('parseSheet: „celkem“ se porovná bez ohledu na velikost písmen, mezery a dvojtečku', () => {
  for (const label of ['celkem:', 'CELKEM', ' Celkem : ', 'celkem']) {
    const values = [HEADER, ['Magnum', 35, 1, '', '', '', 1], [label, '', 1, 1, 1, '', ''], ['Za celkem', 5, 1, 1, 1, '', '']];
    assert.equal(gs.parseSheet(values).items.length, 1, label);
  }
});

test('parseSheet: prázdné buňky jsou 0, ceny i počty jako text se převedou', () => {
  const values = [HEADER, ['Káva', '12,5 Kč', '3', '', ' 2 ', '', '']];
  const item = gs.parseSheet(values).items[0];
  assert.equal(item.price, 12.5);
  assert.deepEqual(plain(item.counts), { 'PeťaPie': 3, Kuba: 0, 'Staňa': 2 });
});

test('parseSheet: bez sloupce „suma položek“ jsou osobami všechny sloupce za cenou', () => {
  const values = [['zboží', 'cena', 'Tom', 'Pavel'], ['Magnum', 35, 1, 2]];
  assert.deepEqual(plain(gs.parseSheet(values).people.map((p) => p.name)), ['Tom', 'Pavel']);
});

test('parseSheet: chybějící sloupec „cena“ je chyba', () => {
  assert.throws(() => gs.parseSheet([['zboží', 'Tom'], ['Magnum', 1]]), /cena/);
});

test('computeTotals: Σ cena × počet po osobách', () => {
  const totals = gs.computeTotals(gs.parseSheet(sampleSheet()));
  assert.deepEqual(plain(totals), { 'PeťaPie': 35, Kuba: 470, 'Staňa': 40 });
});

test('pickActiveSheetName: vybere nejnovější měsíc bez ohledu na pořadí', () => {
  assert.equal(gs.pickActiveSheetName(['říjen 26', 'listopad 26', 'prosinec 23', 'leden 26']), 'listopad 26');
  assert.equal(gs.pickActiveSheetName(['prosinec 25', 'leden 26']), 'leden 26');
});

test('pickActiveSheetName: rozliší červen a červenec', () => {
  assert.equal(gs.pickActiveSheetName(['červen 26', 'červenec 26']), 'červenec 26');
  assert.equal(gs.pickActiveSheetName(['červenec 26', 'červen 26']), 'červenec 26');
  assert.equal(gs.pickActiveSheetName(['červenec 25', 'červen 26']), 'červen 26');
  assert.equal(gs.sheetDateKey('červen 26') + 1, gs.sheetDateKey('červenec 26'));
});

test('pickActiveSheetName: ignoruje nevyhovující názvy, jinak vezme první list zleva', () => {
  assert.equal(gs.pickActiveSheetName(['Přehled', 'září 26', 'List 1']), 'září 26');
  assert.equal(gs.pickActiveSheetName(['Přehled', 'List 1']), 'Přehled');
  assert.equal(gs.pickActiveSheetName(['Listopad 26', 'listopad 2026', 'listopad 26 ', 'červenecc 26']), 'Listopad 26');
  assert.equal(gs.pickActiveSheetName([]), null);
});

test('applyDelta: přičte, odečte a nikdy nejde pod 0', () => {
  assert.equal(gs.applyDelta('', 1), 1);
  assert.equal(gs.applyDelta(16, 1), 17);
  assert.equal(gs.applyDelta(16, -1), 15);
  assert.equal(gs.applyDelta(1, -1), 0);
  assert.equal(gs.applyDelta('', -1), 0);
  assert.equal(gs.applyDelta(150, -500), 0);
});

test('checkExpected: zápis jen když počet v buňce odpovídá očekávání klienta', () => {
  assert.equal(gs.checkExpected(16, 16), null);
  assert.equal(gs.checkExpected('', 0), null); // prázdná buňka = 0
  assert.equal(gs.checkExpected('3', 3), null);
  assert.deepEqual(plain(gs.checkExpected(17, 16)), { value: 17 });
  assert.deepEqual(plain(gs.checkExpected('', 2)), { value: 0 });
  assert.equal(gs.checkExpected(17, null), null); // bez expected (Android) se nekontroluje
  assert.equal(gs.checkExpected(17, undefined), null);
});

test('resolveTarget: ověří řádek zboží, název a osobu', () => {
  const parsed = gs.parseSheet(sampleSheet());
  assert.equal(gs.resolveTarget(parsed, 3, 'Kuba', 'Magnum').col, 3);
  assert.equal(gs.resolveTarget(parsed, 3, 'Kuba', null).item.name, 'Magnum');
  assert.throws(() => gs.resolveTarget(parsed, 4, 'Kuba', null), /není položka/); // prázdný řádek
  assert.throws(() => gs.resolveTarget(parsed, 6, 'Kuba', null), /není položka/); // celkem:
  assert.throws(() => gs.resolveTarget(parsed, 3, 'Kuba', 'Pivo'), /změnila/);
  assert.throws(() => gs.resolveTarget(parsed, 3, 'Nikdo', 'Magnum'), /Nikdo/);
  assert.throws(() => gs.resolveTarget(parsed, 3, 'suma položek', 'Magnum'));
});

test('paymentSummary: částky a stav Ano/Ne z řádků „zaplaceno“ a „potvrzeno“', () => {
  const s = gs.paymentSummary(sampleSheet());
  assert.equal(s.paidRow, 7);
  assert.equal(s.confirmedRow, 8);
  assert.deepEqual(plain(s.people), [
    { name: 'PeťaPie', col: 2, total: 35, paid: false, confirmed: false },
    { name: 'Kuba', col: 3, total: 470, paid: true, confirmed: false },
    { name: 'Staňa', col: 4, total: 40, paid: false, confirmed: false },
  ]);
});

test('paymentSummary: list bez řádků plateb a prázdné buňky = null', () => {
  const values = sampleSheet().slice(0, 6);
  const s = gs.paymentSummary(values);
  assert.equal(s.paidRow, null);
  assert.equal(s.people[0].paid, null);
  const withEmpty = sampleSheet();
  withEmpty[6] = ['Zaplaceno:', '', '', 'Ano', true, '', ''];
  assert.deepEqual(plain(gs.paymentSummary(withEmpty).people.map((p) => p.paid)), [null, true, true]);
});

test('toYesNo a pickYesNo: zachová zápis voleb z rozbalovacího seznamu', () => {
  assert.deepEqual([' ANO ', 'ne', '', 'možná', false].map((v) => gs.toYesNo(v)), [true, false, null, null, false]);
  assert.equal(gs.pickYesNo(['ANO', 'NE'], true), 'ANO');
  assert.equal(gs.pickYesNo(['ANO', 'NE'], false), 'NE');
  assert.equal(gs.pickYesNo([], true), 'Ano');
});

test('isCellLocked: ochrana listu (s výjimkami) i ochrana rozsahu', () => {
  const box = (row, lastRow, col, lastCol) => ({ row, lastRow, col, lastCol });
  assert.equal(gs.isCellLocked({ sheet: [], ranges: [] }, 17, 3), false);
  assert.equal(gs.isCellLocked({ sheet: [{ except: [] }], ranges: [] }, 17, 3), true);
  // celý list zamčený kromě řádku „zaplaceno“ → zaplaceno jde měnit
  assert.equal(gs.isCellLocked({ sheet: [{ except: [box(17, 17, 1, 20)] }], ranges: [] }, 17, 3), false);
  assert.equal(gs.isCellLocked({ sheet: [], ranges: [box(17, 18, 3, 3)] }, 17, 3), true);
  assert.equal(gs.isCellLocked({ sheet: [], ranges: [box(17, 18, 4, 9)] }, 17, 3), false);
});

test('sortMonthsNewestFirst: podle roku a měsíce, ne podle abecedy', () => {
  const sorted = gs.sortMonthsNewestFirst(['červen 26', 'prosinec 25', 'červenec 26', 'leden 26'].map((sheetName) => ({ sheetName })));
  assert.deepEqual(plain(sorted.map((m) => m.sheetName)), ['červenec 26', 'červen 26', 'leden 26', 'prosinec 25']);
});

test('newestMonthNames: jen poslední tři měsíční listy, nejnovější první', () => {
  const names = ['Ceník', 'září 26', 'listopad 26', 'srpen 26', 'říjen 26', 'prosinec 25'];
  assert.deepEqual(plain(gs.newestMonthNames(names, 3)), ['listopad 26', 'říjen 26', 'září 26']);
  assert.deepEqual(plain(gs.newestMonthNames(['Ceník', 'leden 27'], 3)), ['leden 27']);
});
