import { loadState, addDelta, loadMonths, setPaid, BufetError } from './api.js';
import {
  CountSync, orderItemsBy, parseSortMode, applyOrder, totalPrice, initialPerson, formatKc, isPiggyBank,
  parseHistory, addHistoryEntry, historyFor, formatHistoryTime, monthsForPerson, hasUnconfirmedDebt, MONTHS_SHOWN,
} from './logic.js';
import {
  parseAccount, parseBankCode, toIban, formatAccount, buildSpd, PAYMENT_MESSAGE,
} from './payment.js';
import { encodeQr } from './qr.js';

// Výchozí URL a token (obdoba BuildConfig v Android aplikaci). config.js nemusí existovat.
const defaults = await import('./config.js')
  .then((m) => m.default || {})
  .catch(() => ({}));

// ---------------------------------------------------------------------------
// Lokální úložiště (může být nedostupné – soukromý režim apod.)
// ---------------------------------------------------------------------------

const storage = {
  get(key) {
    try { return localStorage.getItem(`bufet.${key}`); } catch { return null; }
  },
  set(key, value) {
    try {
      if (value === null || value === undefined) localStorage.removeItem(`bufet.${key}`);
      else localStorage.setItem(`bufet.${key}`, value);
    } catch { /* nevadí */ }
  },
};

function savedConfig() {
  return {
    url: storage.get('url') ?? defaults.url ?? '',
    token: storage.get('token') ?? defaults.token ?? '',
  };
}

// ---------------------------------------------------------------------------
// Stav
// ---------------------------------------------------------------------------

const st = {
  config: savedConfig(),
  sheet: null,
  loading: false,
  error: null,
  current: null,
  favorite: storage.get('favorite'),
  sortMode: parseSortMode(storage.get('sort')),
  confirmChanges: storage.get('confirm') !== '0', // potvrzovat + / − (výchozí zapnuto)
  account: storage.get('account') ?? '', // účet pro QR platbu (kam se za bufet platí)
  bank: storage.get('bank') ?? '',
  months: null, // platby po měsících (okno „Platby“)
  monthsAt: 0,
  monthsLoading: false,
  monthsError: null,
  paidPending: new Set(), // listy, u kterých se právě ukládá Ano / Ne
  orders: new Map(),
  view: 'main',
};

/** Položka aktuálního listu, které se týká buňka (null, když se mezitím změnil list). */
function itemForCell(cell) {
  if (!st.sheet || st.sheet.sheetName !== cell.sheetName) return null;
  return st.sheet.items.find((it) => it.row === cell.row && it.name === cell.itemName) || null;
}

/** Počet v buňce, jak ho aplikace naposledy dostala ze serveru (bez neodeslaných změn). */
function serverCount(cell) {
  const item = itemForCell(cell);
  return item ? (item.counts[cell.person] || 0) : null;
}

const sync = new CountSync({
  // expected = počet ze serveru, který uživatel viděl při kliknutí – server zapíše jen při shodě.
  send: (cell, delta, expected) => addDelta(st.config, cell, delta, expected),
  onConfirmed: (cell, value, delta) => {
    const item = itemForCell(cell);
    if (item) item.counts[cell.person] = value;
    recordHistory(cell, delta, value, item ? isPiggyBank(item) : false);
  },
  onFailed: (cell, delta, error) => {
    const sign = delta > 0 ? `+${delta}` : `${delta}`;
    if (error.code === 'CONFLICT') {
      // Někdo jiný mezitím položku změnil: zobraz aktuální stav, změnu neopakuj.
      const item = itemForCell(cell);
      if (item) item.counts[cell.person] = error.value;
      showError({
        title: 'Změna se neuložila',
        message: `„${cell.itemName}“ u ${cell.person}: v tabulce je mezitím ${error.value} `
          + `(změnil to někdo jiný). Tvoje změna ${sign} se neuložila – zkontroluj počet a případně klikni znovu.`,
      });
      return;
    }
    showError({
      title: 'Nepodařilo se uložit',
      message: `${sign} × „${cell.itemName}“ u ${cell.person}: ${error.message}`,
      actionLabel: 'Zkusit znovu',
      onAction: () => sync.add(cell, delta, serverCount(cell)),
    });
  },
  onChange: () => updateCounts(),
});

// ---------------------------------------------------------------------------
// Historie změn: uložené změny z této aplikace (v tomto telefonu), jen aktuální list
// ---------------------------------------------------------------------------

function loadHistory() {
  return parseHistory(storage.get('history'));
}

function recordHistory(cell, delta, value, piggy) {
  const entry = { t: Date.now(), person: cell.person, item: cell.itemName, delta, value };
  if (piggy) entry.piggy = true;
  storage.set('history', JSON.stringify(addHistoryEntry(loadHistory(), cell.sheetName, entry)));
  if (hist.dialog.open) renderHistory();
}

const $ = (id) => document.getElementById(id);
const ui = {
  main: $('main'), status: $('status'), page: $('page'), items: $('items'),
  personName: $('person-name'), personTotal: $('person-total'), sheetName: $('sheet-name'),
  fav: $('fav-btn'), prev: $('prev-btn'), next: $('next-btn'),
  settings: $('settings'), settingsBtn: $('settings-btn'), historyBtn: $('history-btn'), payBtn: $('pay-btn'), payBadge: $('pay-badge'), back: $('back-btn'), logo: $('appbar-logo'), title: $('appbar-title'),
  ptr: $('ptr'),
};

function cellFor(item, person) {
  return { sheetName: st.sheet.sheetName, row: item.row, itemName: item.name, person };
}

function count(item, person) {
  return Math.max(0, (item.counts[person] || 0) + sync.pendingFor(cellFor(item, person)));
}

function orderFor(person) {
  return orderItemsBy(st.sortMode, st.sheet.items, (it) => count(it, person));
}

// ---------------------------------------------------------------------------
// Načítání
// ---------------------------------------------------------------------------

async function refresh() {
  if (st.loading) return;
  st.loading = true;
  if (!st.sheet) { st.error = null; render(); }
  try {
    const sheet = await loadState(st.config);
    st.sheet = sheet;
    st.error = null;
    if (!sheet.people.includes(st.current)) st.current = initialPerson(sheet.people, st.favorite);
    st.orders = new Map(sheet.people.map((p) => [p, orderFor(p)]));
    scheduleMonths(); // na pozadí, až po chvíli – kvůli upozornění na nepotvrzenou platbu
  } catch (error) {
    const err = error instanceof BufetError ? error : new BufetError('server', String(error?.message || error));
    if (st.sheet) {
      showError({ title: 'Nepodařilo se načíst data', message: err.message, actionLabel: 'Zkusit znovu', onAction: refresh });
    }
    else st.error = err;
  } finally {
    st.loading = false;
    endPull();
    render();
  }
}

// ---------------------------------------------------------------------------
// Vykreslení
// ---------------------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === null || v === undefined) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.filter(Boolean));
  return node;
}

function render() {
  const inSettings = st.view === 'settings';
  ui.main.hidden = inSettings;
  ui.settings.hidden = !inSettings;
  ui.back.hidden = !inSettings;
  ui.logo.toggleAttribute('hidden', inSettings); // SVG nemá vlastnost .hidden
  ui.settingsBtn.hidden = inSettings;
  ui.historyBtn.hidden = inSettings;
  updatePayButton();
  ui.title.textContent = inSettings ? 'Nastavení' : 'VladyBufet';
  if (inSettings) return;

  const { sheet } = st;
  if (!sheet) {
    ui.page.hidden = true;
    ui.status.hidden = false;
    ui.status.replaceChildren(...(st.error ? errorContent(st.error) : loadingContent()));
    return;
  }
  if (sheet.people.length === 0 || sheet.items.length === 0) {
    ui.page.hidden = true;
    ui.status.hidden = false;
    ui.status.replaceChildren(
      el('h2', { text: `List „${sheet.sheetName}“ je prázdný` }),
      el('p', { text: 'V listu nejsou žádné osoby nebo položky. Stáhni dolů pro obnovení.' }),
    );
    return;
  }
  ui.status.hidden = true;
  ui.page.hidden = false;
  renderPage();
}

function loadingContent() {
  return [el('div', { class: 'spinner' }), el('p', { text: 'Načítám tabulku…' })];
}

function errorContent(error) {
  const title = error.code === 'NO_TOKEN' ? 'Chybí token'
    : { offline: 'Žádné připojení', config: 'Neplatná konfigurace', server: 'Chyba serveru' }[error.kind] || 'Chyba';
  const buttons = error.kind === 'config'
    ? [el('button', { class: 'btn btn-filled', text: 'Otevřít nastavení', onclick: openSettings }),
      el('button', { class: 'btn btn-outline', text: 'Zkusit znovu', onclick: refresh })]
    : [el('button', { class: 'btn btn-filled', text: 'Zkusit znovu', onclick: refresh })];
  return [el('h2', { text: title }), el('p', { text: error.message }), el('div', { class: 'row' }, ...buttons)];
}

function renderPage() {
  const person = st.current;
  const isFav = st.favorite === person;
  ui.personName.textContent = person;
  ui.fav.setAttribute('aria-pressed', String(isFav));
  ui.fav.setAttribute('aria-label', isFav ? 'Zrušit oblíbenou osobu' : 'Nastavit jako oblíbenou osobu');
  const canSwitch = st.sheet.people.length > 1;
  ui.prev.disabled = !canSwitch;
  ui.next.disabled = !canSwitch;
  ui.sheetName.textContent = st.sheet.sheetName;

  const items = applyOrder(st.sheet.items, st.orders.get(person));
  ui.items.replaceChildren(...items.map((item) => {
    const piggy = isPiggyBank(item);
    // Dvě buňky: vlevo název (zalamuje se před tlačítkem −), vpravo cena a tlačítka.
    return el('li', { class: 'item', 'data-row': item.row },
      el('div', { class: 'item-info' },
        el('span', { class: 'item-name', text: item.name }),
        piggy && el('span', { class: 'hint', text: 'Podrž číslo pro zadání částky' })),
      el('div', { class: 'item-side' },
        el('span', { class: 'item-price', text: formatKc(item.price) }),
        el('div', { class: 'item-controls' },
          el('button', { class: 'step-btn minus', 'data-delta': -1, 'aria-label': `Odebrat 1 × ${item.name}`, text: '−' }),
          el('span', { class: piggy ? 'count piggy' : 'count', 'aria-live': 'polite' }),
          el('button', { class: 'step-btn plus', 'data-delta': 1, 'aria-label': `Přidat 1 × ${item.name}`, text: '+' }))));
  }));
  updateCounts();
}

/** Aktualizuje jen čísla (bez přeřazení položek, aby neskákaly pod prstem). */
function updateCounts() {
  if (!st.sheet || ui.page.hidden || !st.current) return;
  const person = st.current;
  for (const li of ui.items.children) {
    const item = itemByRow(Number(li.dataset.row));
    if (!item) continue;
    const n = count(item, person);
    const countEl = li.querySelector('.count');
    countEl.textContent = String(n);
    countEl.classList.toggle('has', n > 0);
    li.querySelector('.minus').disabled = n <= 0;
  }
  const total = totalPrice(st.sheet.items, (it) => count(it, person));
  ui.personTotal.textContent = `Celkem tento měsíc: ${formatKc(total)}`;
}

function itemByRow(row) {
  return st.sheet?.items.find((it) => it.row === row);
}

// ---------------------------------------------------------------------------
// Akce
// ---------------------------------------------------------------------------

/**
 * Změní počet u aktuální osoby. `base` = počet ze serveru, který uživatel viděl
 * (u potvrzovacího okna ten z okamžiku jeho otevření), jinak aktuální.
 */
function change(item, delta, base) {
  const person = st.current;
  const current = count(item, person);
  const effective = current + delta < 0 ? -current : delta;
  if (effective === 0) return;
  if (navigator.vibrate) navigator.vibrate(10);
  const cell = cellFor(item, person);
  sync.add(cell, effective, base === undefined ? serverCount(cell) : base);
}

/** Tlačítko + / −: podle Nastavení nejdřív potvrzení, jinak rovnou. */
function requestChange(item, delta) {
  if (st.confirmChanges) openConfirm(item, delta);
  else change(item, delta);
}

function switchPerson(direction) {
  const { people } = st.sheet;
  const index = people.indexOf(st.current);
  st.current = people[(index + direction + people.length) % people.length];
  st.orders.set(st.current, orderFor(st.current)); // pořadí se přepočítá jen při přepnutí
  renderPage();
  updatePayButton();
  window.scrollTo({ top: 0 });
}

let animating = false;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function waitTransition(node, ms) {
  return new Promise((resolve) => {
    const done = () => { node.removeEventListener('transitionend', done); resolve(); };
    node.addEventListener('transitionend', done);
    setTimeout(done, ms);
  });
}

/** Přepne osobu s animací (direction: +1 další, −1 předchozí). */
async function slide(direction) {
  if (animating || !st.sheet || st.sheet.people.length < 2) return;
  if (reducedMotion.matches) { switchPerson(direction); return; }
  animating = true;
  const page = ui.page;
  const width = page.offsetWidth || window.innerWidth;
  page.style.transition = 'transform 160ms ease-in';
  page.style.transform = `translateX(${direction > 0 ? -width : width}px)`;
  await waitTransition(page, 200);
  switchPerson(direction);
  page.style.transition = 'none';
  page.style.transform = `translateX(${direction > 0 ? width : -width}px)`;
  void page.offsetWidth; // reflow, aby se animace spustila
  page.style.transition = 'transform 180ms ease-out';
  page.style.transform = 'translateX(0)';
  await waitTransition(page, 220);
  page.style.transition = '';
  page.style.transform = '';
  animating = false;
}

function toggleFavorite() {
  st.favorite = st.favorite === st.current ? null : st.current;
  storage.set('favorite', st.favorite);
  render();
  refreshMonths();
}

// ---------------------------------------------------------------------------
// Gesta: swipe mezi osobami, pull-to-refresh
// ---------------------------------------------------------------------------

const PULL_TRIGGER = 64;
let gesture = null;

function setPull(distance, animate = false) {
  ui.ptr.classList.toggle('animate', animate);
  ui.ptr.style.transform = `translateY(${distance - 64}px) rotate(${distance * 4}deg)`;
  ui.ptr.style.opacity = String(Math.min(1, distance / PULL_TRIGGER));
}

function endPull() {
  ui.ptr.classList.remove('refreshing');
  setPull(0, true);
}

ui.main.addEventListener('touchstart', (e) => {
  if (e.touches.length !== 1 || animating || st.view !== 'main') { gesture = null; return; }
  const t = e.touches[0];
  gesture = { x: t.clientX, y: t.clientY, dx: 0, dy: 0, mode: null, start: performance.now() };
}, { passive: true });

ui.main.addEventListener('touchmove', (e) => {
  if (!gesture) return;
  const t = e.touches[0];
  gesture.dx = t.clientX - gesture.x;
  gesture.dy = t.clientY - gesture.y;
  if (!gesture.mode) {
    if (Math.abs(gesture.dx) < 10 && Math.abs(gesture.dy) < 10) return;
    const pageShown = st.sheet && !ui.page.hidden;
    if (Math.abs(gesture.dx) > Math.abs(gesture.dy) && pageShown && st.sheet.people.length > 1) {
      gesture.mode = 'swipe';
    } else if (gesture.dy > 0 && window.scrollY <= 0 && !st.loading) {
      gesture.mode = 'pull';
    } else {
      gesture.mode = 'scroll';
    }
  }
  if (gesture.mode === 'swipe') {
    e.preventDefault();
    ui.page.style.transition = 'none';
    ui.page.style.transform = `translateX(${gesture.dx}px)`;
  } else if (gesture.mode === 'pull') {
    e.preventDefault();
    setPull(Math.min(gesture.dy * 0.5, 100));
  }
}, { passive: false });

function endGesture(cancelled) {
  if (!gesture) return;
  const { mode, dx, dy, start } = gesture;
  gesture = null;
  if (mode === 'swipe') {
    const fast = Math.abs(dx) > 40 && performance.now() - start < 250;
    if (!cancelled && (Math.abs(dx) > ui.page.offsetWidth * 0.25 || fast)) {
      slide(dx < 0 ? 1 : -1);
    } else {
      ui.page.style.transition = 'transform 160ms ease-out';
      ui.page.style.transform = 'translateX(0)';
      waitTransition(ui.page, 200).then(() => { ui.page.style.transition = ''; ui.page.style.transform = ''; });
    }
  } else if (mode === 'pull') {
    if (!cancelled && dy * 0.5 >= PULL_TRIGGER) {
      setPull(PULL_TRIGGER, true);
      ui.ptr.classList.add('refreshing');
      refresh();
    } else {
      endPull();
    }
  }
}

ui.main.addEventListener('touchend', () => endGesture(false));
ui.main.addEventListener('touchcancel', () => endGesture(true));

// ---------------------------------------------------------------------------
// Položky: +/−, dlouhý stisk u kasičky
// ---------------------------------------------------------------------------

ui.items.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-delta]');
  if (!button) return;
  const item = itemByRow(Number(button.closest('li').dataset.row));
  if (item) requestChange(item, Number(button.dataset.delta));
});

let pressTimer = null;
let pressStart = null;

ui.items.addEventListener('pointerdown', (e) => {
  const countEl = e.target.closest('.count.piggy');
  if (!countEl) return;
  pressStart = { x: e.clientX, y: e.clientY };
  const row = Number(countEl.closest('li').dataset.row);
  clearTimeout(pressTimer);
  pressTimer = setTimeout(() => {
    pressTimer = null;
    if (navigator.vibrate) navigator.vibrate(20);
    const item = itemByRow(row);
    if (item) openAmountDialog(item);
  }, 500);
});

function cancelPress(e) {
  if (!pressTimer) return;
  if (e.type === 'pointermove' && pressStart
    && Math.hypot(e.clientX - pressStart.x, e.clientY - pressStart.y) < 10) return;
  clearTimeout(pressTimer);
  pressTimer = null;
}
for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'pointermove']) {
  ui.items.addEventListener(type, cancelPress);
}
ui.items.addEventListener('contextmenu', (e) => {
  if (e.target.closest('.count.piggy')) e.preventDefault();
});

// ---------------------------------------------------------------------------
// Dialog pro částku (kasička)
// ---------------------------------------------------------------------------

const amount = {
  dialog: $('amount-dialog'), form: $('amount-form'), input: $('amount-input'),
  item: $('amount-item'), current: $('amount-current'),
  plus: $('amount-plus'), minus: $('amount-minus'), cancel: $('amount-cancel'),
  target: null,
};

function amountValue() {
  const n = Number(amount.input.value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function updateAmountButtons() {
  const value = amountValue();
  const current = amount.target ? count(amount.target, st.current) : 0;
  amount.plus.disabled = value === null;
  amount.minus.disabled = value === null || current === 0;
}

function openAmountDialog(item) {
  amount.target = item;
  amount.item.textContent = item.name;
  amount.current.textContent = `Aktuálně: ${formatKc(count(item, st.current))}`;
  amount.input.value = '';
  updateAmountButtons();
  amount.dialog.showModal();
  amount.input.focus();
}

amount.input.addEventListener('input', () => {
  amount.input.value = amount.input.value.replace(/\D/g, '').slice(0, 6);
  updateAmountButtons();
});
amount.cancel.addEventListener('click', () => amount.dialog.close());
amount.minus.addEventListener('click', () => {
  const value = amountValue();
  const item = amount.target;
  if (value === null || !item) return;
  amount.dialog.close();
  change(item, -Math.min(value, count(item, st.current)));
});
amount.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const value = amountValue();
  if (value === null || !amount.target) return;
  amount.dialog.close();
  change(amount.target, value);
});

// ---------------------------------------------------------------------------
// Potvrzení změny počtu (+ / −)
// ---------------------------------------------------------------------------

const confirmBox = {
  dialog: $('confirm-dialog'), form: $('confirm-form'), title: $('confirm-title'),
  item: $('confirm-item'), person: $('confirm-person'), count: $('confirm-count'),
  ok: $('confirm-ok'), cancel: $('confirm-cancel'),
  target: null,
};

function openConfirm(item, delta) {
  const person = st.current;
  const current = count(item, person);
  const next = Math.max(0, current + delta);
  if (next === current) return;
  const piggy = isPiggyBank(item);
  const show = (n) => (piggy ? formatKc(n) : String(n));
  const adding = delta > 0;
  confirmBox.target = { item, delta, person, base: serverCount(cellFor(item, person)) };
  confirmBox.title.textContent = adding ? 'Přidat?' : 'Odebrat?';
  confirmBox.item.textContent = item.name;
  confirmBox.person.textContent = person;
  confirmBox.count.replaceChildren(
    el('span', { class: 'from', text: show(current) }),
    ' → ',
    el('span', { class: adding ? 'to plus' : 'to minus', text: show(next) }));
  confirmBox.ok.textContent = adding ? 'Přidat' : 'Odebrat';
  confirmBox.ok.className = adding ? 'btn btn-filled' : 'btn btn-danger';
  confirmBox.dialog.showModal();
  confirmBox.ok.focus();
}

confirmBox.cancel.addEventListener('click', () => confirmBox.dialog.close());
confirmBox.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const target = confirmBox.target;
  confirmBox.dialog.close();
  // osoba se mohla mezitím přepnout jen teoreticky (okno je modální), přesto ověřit
  if (!target || target.person !== st.current) return;
  const item = itemForCell(cellFor(target.item, target.person)) || target.item;
  change(item, target.delta, target.base);
});
confirmBox.dialog.addEventListener('close', () => { confirmBox.target = null; });
// Klik vedle okna (na zašedlé pozadí) = zrušit; pro prohlížeče bez atributu closedby.
confirmBox.dialog.addEventListener('click', (e) => {
  if (e.target !== confirmBox.dialog) return;
  const r = confirmBox.dialog.getBoundingClientRect();
  const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  if (!inside) confirmBox.dialog.close();
});

// ---------------------------------------------------------------------------
// Chybová hláška: modální okno uprostřed, zavírá se jen křížkem (nebo akcí)
// ---------------------------------------------------------------------------

const errBox = {
  dialog: $('error-dialog'), title: $('error-title'), text: $('error-text'),
  actions: $('error-actions'), action: $('error-action'), close: $('error-close'),
  queue: [], current: null, closing: false,
};

/** Zobrazí chybu; další chyby čekají ve frontě, stejná hláška se nezdvojí. */
function showError({ title, message, actionLabel = null, onAction = null }) {
  const same = (e) => e && e.title === title && e.message === message;
  if (same(errBox.current) || errBox.queue.some(same)) return;
  errBox.queue.push({ title, message, actionLabel, onAction });
  if (!errBox.current) nextError();
}

function nextError() {
  const next = errBox.queue.shift() || null;
  errBox.current = next;
  if (!next) {
    if (errBox.dialog.open) {
      errBox.closing = true;
      errBox.dialog.close();
      errBox.closing = false;
    }
    return;
  }
  errBox.title.textContent = next.title;
  errBox.text.textContent = next.message;
  errBox.actions.hidden = !next.actionLabel;
  errBox.action.textContent = next.actionLabel || '';
  if (!errBox.dialog.open) errBox.dialog.showModal();
  errBox.close.focus();
}

errBox.close.addEventListener('click', () => nextError());
errBox.action.addEventListener('click', () => {
  const { onAction } = errBox.current || {};
  nextError();
  onAction?.();
});
// Esc ani klik mimo okno hlášku nezavřou – jen křížek. Prohlížeč může zavření přes Esc
// vynutit (bez předchozího kliknutí do stránky), proto ji v tom případě hned otevře znovu.
errBox.dialog.addEventListener('cancel', (e) => e.preventDefault());
errBox.dialog.addEventListener('close', () => {
  if (!errBox.closing && errBox.current) errBox.dialog.showModal();
});

// ---------------------------------------------------------------------------
// Okno s historií změn (tlačítko „i“)
// ---------------------------------------------------------------------------

const hist = {
  dialog: $('history-dialog'), sheet: $('history-sheet'), list: $('history-list'),
  empty: $('history-empty'), close: $('history-close'),
};

function historyDelta(entry) {
  const sign = entry.delta > 0 ? '+' : '−';
  const amount = Math.abs(entry.delta);
  return entry.piggy ? `${sign}${formatKc(amount)}` : `${sign}${amount}`;
}

function renderHistory() {
  const sheet = st.sheet?.sheetName ?? loadHistory().sheet;
  const entries = historyFor(loadHistory(), sheet);
  hist.sheet.textContent = sheet ? `List ${sheet} · změny z tohoto zařízení` : 'Změny z tohoto zařízení';
  hist.empty.hidden = entries.length > 0;
  hist.list.replaceChildren(...entries.map((e) => el('li', { class: 'history-entry' },
    el('span', { class: 'history-time', text: formatHistoryTime(e.t) }),
    el('span', { class: 'history-what' },
      el('span', { class: 'history-item', text: e.item }),
      el('span', { class: 'history-person', text: e.person })),
    el('span', { class: 'history-change' },
      el('span', { class: e.delta > 0 ? 'history-delta plus' : 'history-delta minus', text: historyDelta(e) }),
      el('span', { class: 'history-value', text: `= ${e.piggy ? formatKc(e.value) : e.value}` })))));
}

function openHistory() {
  renderHistory();
  hist.dialog.showModal();
  hist.list.scrollTop = 0;
  hist.close.focus();
}

hist.close.addEventListener('click', () => hist.dialog.close());

// ---------------------------------------------------------------------------
// Platby po měsících (oblíbená osoba): částka, QR kód, zaplaceno Ano / Ne
// ---------------------------------------------------------------------------

const MONTHS_MAX_AGE_MS = 5 * 60 * 1000;
// Platby se na pozadí načítají až chvíli po stavu listu, aby nezdržovaly první + / −.
const MONTHS_DELAY_MS = 3000;
const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_QR = 'M3 11h8V3H3v8zm2-6h4v4H5V5zM3 21h8v-8H3v8zm2-6h4v4H5v-4zM13 3v8h8V3h-8zm6 6h-4V5h4v4zM19 19h2v2h-2zM13 13h2v2h-2zM15 15h2v2h-2zM13 17h2v2h-2zM15 19h2v2h-2zM17 17h2v2h-2zM17 13h2v2h-2zM19 15h2v2h-2z';
const ICON_LOCK = 'M18 8h-1V6A5 5 0 0 0 7 6v2H6a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2zm-6 9a2 2 0 1 1 0-4 2 2 0 0 1 0 4zm3.1-9H8.9V6a3.1 3.1 0 0 1 6.2 0v2z';

function icon(d, cls = '') {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

const pay = {
  dialog: $('pay-dialog'), person: $('pay-person'), status: $('pay-status'), list: $('pay-list'), close: $('pay-close'),
};

/** Tlačítko plateb jen na stránce oblíbené osoby (mimo Nastavení). */
function updatePayButton() {
  ui.payBtn.hidden = st.view === 'settings' || !st.favorite || st.current !== st.favorite;
  updatePayBadge();
}

function updatePayBadge() {
  const due = Boolean(st.favorite) && hasUnconfirmedDebt(st.months, st.favorite);
  ui.payBadge.hidden = !due;
  ui.payBtn.classList.toggle('due', due);
  ui.payBtn.setAttribute('aria-label', due ? 'Platby – nepotvrzená platba za některý měsíc' : 'Platby');
}

let monthsTimer = 0;

/** Načtení měsíců na pozadí za MONTHS_DELAY_MS (jen když je aplikace vidět). */
function scheduleMonths() {
  clearTimeout(monthsTimer);
  monthsTimer = setTimeout(() => {
    if (document.visibilityState === 'visible') refreshMonths();
  }, MONTHS_DELAY_MS);
}

/** Načte měsíce (na pozadí max. jednou za 5 minut, `force` = hned). */
async function refreshMonths(force = false) {
  if (!st.favorite || st.monthsLoading) return;
  if (!force && st.months && Date.now() - st.monthsAt < MONTHS_MAX_AGE_MS) return;
  st.monthsLoading = true;
  if (pay.dialog.open) renderPayments();
  try {
    st.months = await loadMonths(st.config);
    st.monthsAt = Date.now();
    st.monthsError = null;
  } catch (error) {
    st.monthsError = error;
  } finally {
    st.monthsLoading = false;
    updatePayBadge();
    if (pay.dialog.open) renderPayments();
  }
}

function paymentState(m) {
  if (m.confirmed === true) return { text: 'Platba potvrzena', cls: 'ok' };
  if (m.paid === true) return { text: 'Zaplaceno, čeká na potvrzení', cls: 'wait' };
  if (!(m.total > 0)) return { text: 'Nic k zaplacení', cls: '' };
  if (m.current) return { text: 'Měsíc ještě běží', cls: '' };
  return { text: 'Nezaplaceno', cls: 'bad' };
}

function paymentRow(m) {
  const pending = st.paidPending.has(m.sheetName);
  const canToggle = m.hasPaidRow && !m.locked && !pending;
  const state = paymentState(m);
  const due = !m.current && m.hasConfirmedRow && m.total > 0 && m.confirmed !== true;
  const yesNo = (value) => el('button', {
    class: 'yesno-btn',
    type: 'button',
    'aria-pressed': String(m.paid === value),
    disabled: !canToggle,
    text: value ? 'Ano' : 'Ne',
    onclick: () => togglePaid(m, value),
  });
  const cls = ['pay-month', m.locked && 'locked', due && 'due', pending && 'pending'].filter(Boolean).join(' ');
  return el('li', { class: cls },
    el('div', { class: 'pay-info' },
      el('span', { class: 'pay-name' },
        m.sheetName,
        m.current && el('span', { class: 'pay-tag', text: 'aktuální' }),
        m.locked && el('span', { class: 'pay-lock', title: 'Zamčeno – nejde měnit' }, icon(ICON_LOCK))),
      el('span', { class: `pay-state ${state.cls}`, text: m.locked ? `${state.text} · zamčeno` : state.text })),
    el('span', { class: 'pay-amount', text: formatKc(m.total) }),
    el('div', { class: 'pay-actions' },
      el('button', {
        class: 'icon-btn qr-btn', type: 'button', 'aria-label': `QR kód pro platbu za ${m.sheetName}`,
        disabled: !(m.total > 0), onclick: () => openQr(m),
      }, icon(ICON_QR)),
      el('div', { class: 'yesno', role: 'group', 'aria-label': `Zaplaceno za ${m.sheetName}` },
        el('span', { class: 'yesno-label', text: 'Zaplaceno' }), yesNo(true), yesNo(false))));
}

function renderPayments() {
  const person = st.favorite;
  pay.person.textContent = person ? `${person} · poslední ${MONTHS_SHOWN} měsíce` : '';
  const months = monthsForPerson(st.months, person);
  let status = null;
  if (!st.months && st.monthsLoading) {
    status = [el('div', { class: 'spinner' }), el('p', { text: 'Načítám měsíce…' })];
  } else if (st.monthsError && !st.monthsLoading) {
    status = [el('p', { text: st.monthsError.message }),
      el('button', { class: 'btn btn-outline', text: 'Zkusit znovu', onclick: () => refreshMonths(true) })];
  } else if (st.months && months.length === 0) {
    status = [el('p', { text: `${person} není v žádném měsíčním listu.` })];
  }
  pay.status.hidden = !status;
  if (status) pay.status.replaceChildren(...status);
  pay.list.classList.toggle('refreshing', st.monthsLoading && Boolean(st.months));
  pay.list.replaceChildren(...months.map(paymentRow));
}

async function togglePaid(m, value) {
  if (m.paid === value || st.paidPending.has(m.sheetName)) return;
  const person = st.favorite;
  st.paidPending.add(m.sheetName);
  renderPayments();
  try {
    await setPaid(st.config, m.sheetName, person, value);
    const month = st.months?.find((x) => x.sheetName === m.sheetName);
    if (month?.people[person]) month.people[person].paid = value;
  } catch (error) {
    showError({ title: 'Platbu se nepodařilo uložit', message: `${m.sheetName}: ${error.message}` });
    if (error.code === 'LOCKED') refreshMonths(true);
  } finally {
    st.paidPending.delete(m.sheetName);
    updatePayBadge();
    if (pay.dialog.open) renderPayments();
  }
}

function openPayments() {
  renderPayments();
  pay.dialog.showModal();
  pay.list.scrollTop = 0;
  pay.close.focus();
  clearTimeout(monthsTimer);
  refreshMonths(true);
}

pay.close.addEventListener('click', () => pay.dialog.close());

// --- QR kód pro platbu ---

const qr = {
  dialog: $('qr-dialog'), month: $('qr-month'), image: $('qr-image'), amount: $('qr-amount'),
  account: $('qr-account'), message: $('qr-message'), download: $('qr-download'), share: $('qr-share'),
  close: $('qr-close'), url: null, file: null,
};

/** PNG s QR kódem a popiskem (měsíc, částka) – aby byl obrázek v galerii poznat. */
function qrPng(text, caption) {
  const code = encodeQr(text, 'M');
  const scale = 8;
  const quiet = 4;
  const side = (code.size + quiet * 2) * scale;
  const captionHeight = 44;
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side + captionHeight;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#000';
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (code.modules[y][x]) ctx.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
    }
  }
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(caption, side / 2, side + 18);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

async function openQr(m) {
  const account = parseAccount(st.account);
  const bank = parseBankCode(st.bank);
  if (!account || !bank) {
    showError({
      title: 'Chybí číslo účtu',
      message: 'Pro QR platbu vyplň v Nastavení číslo účtu a kód banky (účet, kam se za bufet platí).',
      actionLabel: 'Otevřít nastavení',
      onAction: () => { pay.dialog.close(); openSettings(); },
    });
    return;
  }
  const spd = buildSpd({ iban: toIban(account, bank), amount: m.total });
  const blob = await qrPng(spd, `VladyBufet · ${m.sheetName} · ${formatKc(m.total).replace(/ /g, ' ')}`);
  if (qr.url) URL.revokeObjectURL(qr.url);
  qr.url = URL.createObjectURL(blob);
  const fileName = `vladybufet-platba-${m.sheetName.replace(/\s+/g, '-')}.png`;
  qr.file = new File([blob], fileName, { type: 'image/png' });
  qr.image.src = qr.url;
  qr.download.href = qr.url;
  qr.download.download = fileName;
  qr.share.hidden = !(navigator.canShare && navigator.canShare({ files: [qr.file] }));
  qr.month.textContent = `${st.favorite} · ${m.sheetName}`;
  qr.amount.textContent = formatKc(m.total);
  qr.account.textContent = formatAccount(account, bank);
  qr.message.textContent = PAYMENT_MESSAGE;
  qr.dialog.showModal();
  qr.close.focus();
}

qr.close.addEventListener('click', () => qr.dialog.close());
qr.share.addEventListener('click', () => {
  if (qr.file) navigator.share({ files: [qr.file], title: 'QR platba – VladyBufet' }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Nastavení
// ---------------------------------------------------------------------------

const cfg = {
  form: $('settings-form'), url: $('cfg-url'), token: $('cfg-token'),
  test: $('cfg-test'), spinner: $('cfg-spinner'), result: $('cfg-result'),
  sortInputs: document.querySelectorAll('input[name="sort"]'),
  confirm: $('cfg-confirm'),
  prefix: $('cfg-prefix'), account: $('cfg-account'), bank: $('cfg-bank'), accountError: $('cfg-account-error'),
};

/**
 * Účet pro QR platbu z formuláře (předčíslí, číslo, kód banky – na telefonu číselná klávesnice
 * bez pomlčky, proto zvlášť). Vložený celý tvar „19-2000145399/0800“ v poli čísla se rozdělí.
 * Vše prázdné = smazat; jinak musí být platné. Ukládá se jako „předčíslí-číslo“.
 */
function formAccount() {
  let prefixText = cfg.prefix.value.trim();
  let numberText = cfg.account.value.trim();
  let bankText = cfg.bank.value.trim();
  const pasted = /^(?:(\d+)\s*-\s*)?(\d+)\s*\/\s*(\d+)$|^(\d+)\s*-\s*(\d+)$/.exec(numberText);
  if (pasted) {
    prefixText = pasted[1] || pasted[4] || prefixText;
    numberText = pasted[2] || pasted[5];
    bankText = pasted[3] || bankText;
  }
  if (!prefixText && !numberText && !bankText) return { ok: true, account: '', bank: '' };
  if (!parseAccount(numberText)) {
    return { ok: false, field: cfg.account, message: 'Neplatné číslo účtu – zkontroluj ho (2 až 10 číslic, např. 2000145399).' };
  }
  const account = prefixText ? `${prefixText}-${numberText}` : numberText;
  if (!parseAccount(account)) {
    return { ok: false, field: cfg.prefix, message: 'Neplatné předčíslí – zkontroluj ho (až 6 číslic, např. 19), nebo ho nech prázdné.' };
  }
  if (!parseBankCode(bankText)) return { ok: false, field: cfg.bank, message: 'Kód banky má 4 číslice (např. 0800).' };
  return { ok: true, account, bank: bankText };
}

/** Uložený účet do polí formuláře. */
function fillAccount() {
  const parsed = parseAccount(st.account);
  cfg.prefix.value = parsed ? parsed.prefix : '';
  cfg.account.value = parsed ? parsed.number : st.account;
  cfg.bank.value = st.bank;
}

function formConfig() {
  return { url: cfg.url.value.trim(), token: cfg.token.value.trim() };
}

function openSettings() {
  st.view = 'settings';
  cfg.url.value = st.config.url;
  cfg.token.value = st.config.token;
  for (const input of cfg.sortInputs) input.checked = input.value === st.sortMode;
  cfg.confirm.checked = st.confirmChanges;
  fillAccount();
  cfg.accountError.hidden = true;
  cfg.result.hidden = true;
  render();
}

function closeSettings() {
  st.view = 'main';
  render();
}

for (const input of [cfg.url, cfg.token]) input.addEventListener('input', () => { cfg.result.hidden = true; });

cfg.test.addEventListener('click', async () => {
  cfg.test.disabled = true;
  cfg.spinner.hidden = false;
  cfg.result.hidden = true;
  try {
    const sheet = await loadState(formConfig());
    const outdated = sheet.apiVersion < 3;
    const missing = sheet.apiVersion < 2 ? 'kontrola souběžných změn ani platby' : 'platby';
    cfg.result.textContent = `Spojení funguje – list „${sheet.sheetName}“, osob: ${sheet.people.length}, `
      + `položek: ${sheet.items.length}.`
      + (outdated ? ` Backend je ale starší verze: nefungují ${missing} – `
        + 'požádej vlastníka tabulky o nasazení nového Code.gs.' : '');
    cfg.result.className = outdated ? 'cfg-result fail' : 'cfg-result ok';
  } catch (error) {
    cfg.result.textContent = error.message;
    cfg.result.className = 'cfg-result fail';
  } finally {
    cfg.result.hidden = false;
    cfg.test.disabled = false;
    cfg.spinner.hidden = true;
  }
});

for (const input of [cfg.prefix, cfg.account, cfg.bank]) input.addEventListener('input', () => { cfg.accountError.hidden = true; });

cfg.form.addEventListener('submit', (e) => {
  e.preventDefault();
  const payment = formAccount();
  if (!payment.ok) {
    cfg.accountError.textContent = payment.message;
    cfg.accountError.hidden = false;
    payment.field.focus();
    return;
  }
  st.account = payment.account;
  st.bank = payment.bank;
  storage.set('account', st.account || null);
  storage.set('bank', st.bank || null);
  const urlChanged = st.config.url !== formConfig().url || st.config.token !== formConfig().token;
  st.config = formConfig();
  if (urlChanged) { st.months = null; st.monthsError = null; }
  storage.set('url', st.config.url);
  storage.set('token', st.config.token);
  const checked = [...cfg.sortInputs].find((input) => input.checked);
  st.sortMode = parseSortMode(checked?.value);
  storage.set('sort', st.sortMode);
  st.confirmChanges = cfg.confirm.checked;
  storage.set('confirm', st.confirmChanges ? '1' : '0');
  // nové řazení hned, ještě před obnovou dat
  if (st.sheet) st.orders = new Map(st.sheet.people.map((p) => [p, orderFor(p)]));
  closeSettings();
  refresh();
});

// ---------------------------------------------------------------------------
// Ovládání a životní cyklus
// ---------------------------------------------------------------------------

ui.prev.addEventListener('click', () => slide(-1));
ui.next.addEventListener('click', () => slide(1));
ui.fav.addEventListener('click', toggleFavorite);
ui.settingsBtn.addEventListener('click', openSettings);
ui.historyBtn.addEventListener('click', openHistory);
ui.payBtn.addEventListener('click', openPayments);
ui.back.addEventListener('click', closeSettings);

document.addEventListener('keydown', (e) => {
  if (st.view !== 'main' || amount.dialog.open || errBox.dialog.open || hist.dialog.open
    || confirmBox.dialog.open || pay.dialog.open || qr.dialog.open || e.target.closest?.('input')) return;
  if (e.key === 'ArrowLeft') slide(-1);
  if (e.key === 'ArrowRight') slide(1);
});

// Obnova při návratu do aplikace, odeslání čekajících změn při odchodu.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh();
  else sync.flushAll();
});
window.addEventListener('pagehide', () => sync.flushAll());
window.addEventListener('online', () => { if (!st.sheet || st.error) refresh(); });

if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
  navigator.serviceWorker.register('sw.js').catch(() => { /* aplikace funguje i bez něj */ });
}

render();
refresh();
