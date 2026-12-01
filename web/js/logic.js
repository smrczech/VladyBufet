// Čistá logika bez DOM – sdílená UI a testy (test/logic.test.mjs).

export const DEBOUNCE_MS = 500;

/**
 * Pořadí položek pro osobu: nejdřív položky s počtem > 0 sestupně podle počtu
 * (při shodě v pořadí tabulky), pak ostatní v pořadí tabulky. Vrací čísla řádků.
 */
export function orderItems(items, count) {
  const used = items.filter((it) => count(it) > 0);
  const unused = items.filter((it) => count(it) <= 0);
  used.sort((a, b) => count(b) - count(a)); // Array.sort je stabilní
  return [...used, ...unused].map((it) => it.row);
}

/** Režimy řazení položek (Nastavení). */
export const SORT_TAKEN = 'taken'; // podle odebraných položek (výchozí)
export const SORT_SHEET = 'sheet'; // v pořadí tabulky

export function parseSortMode(value) {
  return value === SORT_SHEET ? SORT_SHEET : SORT_TAKEN;
}

/** Pořadí řádků podle zvoleného režimu. */
export function orderItemsBy(mode, items, count) {
  return mode === SORT_SHEET ? items.map((it) => it.row) : orderItems(items, count);
}

/** Seřadí položky podle uloženého pořadí řádků; položky mimo pořadí dá na konec. */
export function applyOrder(items, order) {
  if (!order || order.length === 0) return items;
  const byRow = new Map(items.map((it) => [it.row, it]));
  const ordered = order.map((row) => byRow.get(row)).filter(Boolean);
  const rest = items.filter((it) => !order.includes(it.row));
  return [...ordered, ...rest];
}

/** Σ cena × počet. */
export function totalPrice(items, count) {
  return items.reduce((sum, it) => sum + it.price * count(it), 0);
}

/** Osoba po startu: oblíbená, pokud v listu je, jinak první. */
export function initialPerson(people, favorite) {
  if (favorite && people.includes(favorite)) return favorite;
  return people.length > 0 ? people[0] : null;
}

/** 320 → „320 Kč“, 1250 → „1 250 Kč“, 12.5 → „12,50 Kč“ (mezery nezlomitelné). */
export function formatKc(value) {
  const cents = Math.round(value * 100);
  const digits = cents % 100 === 0 ? 0 : 2;
  const number = new Intl.NumberFormat('cs-CZ', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(cents / 100);
  return `${number} Kč`;
}

/** „Výběr z kasičky“ – cena 1 Kč, počet = částka. */
export function isPiggyBank(item) {
  return item.price === 1;
}

/** Klíč buňky tabulky. */
export function cellKey(cell) {
  return JSON.stringify([cell.sheetName, cell.row, cell.itemName, cell.person]);
}

// ---------------------------------------------------------------------------
// Historie změn (ukládá se lokálně v telefonu, jen pro aktuální list = měsíc)
// ---------------------------------------------------------------------------

/** Nejvýš tolik záznamů se drží (nejstarší odpadají). */
export const HISTORY_LIMIT = 2000;

const emptyHistory = () => ({ sheet: null, entries: [] });

/** Historie z uloženého JSONu; poškozená nebo chybějící data = prázdná historie. */
export function parseHistory(json) {
  try {
    const data = JSON.parse(json);
    if (!data || typeof data.sheet !== 'string' || !Array.isArray(data.entries)) return emptyHistory();
    const entries = data.entries.filter((e) => e && Number.isFinite(e.t) && typeof e.person === 'string'
      && typeof e.item === 'string' && Number.isFinite(e.delta) && Number.isFinite(e.value));
    return { sheet: data.sheet, entries };
  } catch {
    return emptyHistory();
  }
}

/**
 * Přidá záznam na začátek (nejnovější první). Záznam z jiného listu (nový měsíc)
 * historii předchozího listu zahodí.
 */
export function addHistoryEntry(history, sheet, entry, limit = HISTORY_LIMIT) {
  const previous = history && history.sheet === sheet ? history.entries : [];
  return { sheet, entries: [entry, ...previous].slice(0, limit) };
}

/** Záznamy pro zobrazený list (jiný list = zatím žádné změny). */
export function historyFor(history, sheet) {
  return history && history.sheet === sheet ? history.entries : [];
}

/** Čas záznamu: „30. 11. 13:05“ (mezery nezlomitelné). */
export function formatHistoryTime(t) {
  const d = new Date(t);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getHours()}:${pad(d.getMinutes())}`;
}

// ---------------------------------------------------------------------------
// Platby po měsících (okno „Platby“ pro oblíbenou osobu)
// ---------------------------------------------------------------------------

/** Zobrazují a kontrolují se jen poslední listy: aktuální měsíc a dva předchozí. */
export const MONTHS_SHOWN = 3;

/**
 * Měsíce (z posledních MONTHS_SHOWN listů), ve kterých osoba je, s její částkou a stavem
 * (pořadí ze serveru = nejnovější první).
 */
export function monthsForPerson(months, person) {
  if (!months || !person) return [];
  return months.slice(0, MONTHS_SHOWN).filter((m) => m.people[person]).map((m) => ({
    sheetName: m.sheetName,
    current: m.current,
    hasPaidRow: m.hasPaidRow,
    hasConfirmedRow: m.hasConfirmedRow,
    ...m.people[person],
  }));
}

/**
 * Nepotvrzená platba za některý uplynulý měsíc: osoba v něm něco dluží a správce
 * v řádku „potvrzeno“ nemá Ano. Aktuální měsíc se nepočítá.
 */
export function hasUnconfirmedDebt(months, person) {
  return monthsForPerson(months, person)
    .some((m) => !m.current && m.hasConfirmedRow && m.total > 0 && m.confirmed !== true);
}

/**
 * Odesílání změn počtů s optimistickou aktualizací.
 * - add() hned změní pending (UI ukazuje počet ze serveru + pending),
 * - kliky na stejnou buňku se během debounceMs sečtou do jedné delty,
 * - požadavky jdou sekvenčně (fronta), nic se neztratí,
 * - po odpovědi onConfirmed(cell, hodnotaZeServeru, delta), při chybě onFailed(cell, delta, chyba)
 *   a změna se z pending odečte (vrátí se).
 * - add(cell, delta, base): `base` = počet ze serveru, který uživatel viděl v okamžiku
 *   kliknutí. Pro dávku se zachytí při prvním kliknutí (+ vlastní ještě odesílané změny)
 *   a pošle se jako `expected` – obnova dat na pozadí ho už nezmění.
 */
export class CountSync {
  constructor({ send, onConfirmed, onFailed, onChange = () => {}, debounceMs = DEBOUNCE_MS }) {
    this.send = send;
    this.onConfirmed = onConfirmed;
    this.onFailed = onFailed;
    this.onChange = onChange;
    this.debounceMs = debounceMs;
    this.pending = new Map(); // key → delta (neodeslané + odesílané)
    this.unsent = new Map(); // key → delta
    this.cells = new Map(); // key → cell
    this.timers = new Map(); // key → timeout id
    this.expected = new Map(); // key → očekávaný počet na serveru pro neodeslanou dávku
    this.queue = Promise.resolve();
  }

  pendingFor(cell) {
    return this.pending.get(cellKey(cell)) || 0;
  }

  get hasPending() {
    return this.pending.size > 0;
  }

  add(cell, delta, base = null) {
    if (!delta) return;
    const key = cellKey(cell);
    this.cells.set(key, cell);
    if (Number.isFinite(base) && !this.expected.has(key)) {
      // Na serveru bude po vlastních ještě odesílaných dávkách: base + (pending − neodeslané).
      const inFlight = (this.pending.get(key) || 0) - (this.unsent.get(key) || 0);
      this.expected.set(key, base + inFlight);
    }
    this._adjust(key, delta);
    this.unsent.set(key, (this.unsent.get(key) || 0) + delta);
    clearTimeout(this.timers.get(key));
    this.timers.set(key, setTimeout(() => {
      this.timers.delete(key);
      this._enqueue(key);
    }, this.debounceMs));
    this.onChange();
  }

  /** Okamžitě odešle čekající změny (např. při odchodu z aplikace). Vrací promise fronty. */
  flushAll() {
    for (const [key, timer] of this.timers) {
      clearTimeout(timer);
      this._enqueue(key);
    }
    this.timers.clear();
    return this.queue;
  }

  _enqueue(key) {
    this.queue = this.queue.then(() => this._flush(key));
    return this.queue;
  }

  async _flush(key) {
    const delta = this.unsent.get(key) || 0;
    const expected = this.expected.has(key) ? this.expected.get(key) : null;
    this.unsent.delete(key);
    this.expected.delete(key);
    if (delta === 0) return;
    const cell = this.cells.get(key);
    try {
      const value = await this.send(cell, delta, expected);
      this.onConfirmed(cell, value, delta);
    } catch (error) {
      this.onFailed(cell, delta, error);
    } finally {
      this._adjust(key, -delta);
      this.onChange();
    }
  }

  _adjust(key, delta) {
    const next = (this.pending.get(key) || 0) + delta;
    if (next === 0) this.pending.delete(key);
    else this.pending.set(key, next);
  }
}
