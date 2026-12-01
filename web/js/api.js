// Klient backendu (Apps Script Web App). JSON kontrakt viz apps-script/README.md.

export class BufetError extends Error {
  /** kind: 'offline' | 'config' | 'server' */
  constructor(kind, message, code = '') {
    super(message);
    this.kind = kind;
    this.code = code;
  }
}

/** Ověří konfiguraci a vrátí URL. http je povolené jen pro localhost (vývoj). */
export function validateConfig(config) {
  const url = (config.url || '').trim();
  const token = (config.token || '').trim();
  if (!url) throw new BufetError('config', 'Neplatná konfigurace: chybí URL backendu.');
  if (!token) throw new BufetError('config', 'Zadej token v Nastavení – dostaneš ho od správce aplikace.', 'NO_TOKEN');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new BufetError('config', 'Neplatná konfigurace: neplatná URL backendu.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:')) {
    throw new BufetError('config', 'Neplatná konfigurace: URL musí začínat https://.');
  }
  return { url: parsed, token };
}

function withParams(url, params) {
  const result = new URL(url);
  for (const [k, v] of Object.entries(params)) result.searchParams.set(k, v);
  return result.toString();
}

async function request(fetchImpl, url, init) {
  let response;
  try {
    // Apps Script odpoví 302 na script.googleusercontent.com – fetch ho sleduje sám.
    response = await fetchImpl(url, { redirect: 'follow', cache: 'no-store', ...init });
  } catch {
    throw new BufetError('offline', 'Nepodařilo se spojit se serverem – zkontroluj internet.');
  }
  if (!response.ok) {
    if ([401, 403, 404].includes(response.status)) {
      throw new BufetError('config',
        `Neplatná konfigurace: backend nenalezen nebo nepřístupný (HTTP ${response.status}). ` +
        'Zkontroluj URL a nasazení s přístupem „Kdokoli“.');
    }
    throw new BufetError('server', `Server vrátil chybu HTTP ${response.status}.`, `HTTP_${response.status}`);
  }
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BufetError('config',
      'Neplatná konfigurace: odpověď není JSON – zkontroluj URL webové aplikace (končí na /exec).');
  }
  if (!json || json.ok !== true) throw apiError(json && json.error);
  return json;
}

export function apiError(error) {
  const code = (error && error.code) || '';
  const message = (error && error.message) || '';
  if (code === 'UNAUTHORIZED') return new BufetError('config', 'Neplatná konfigurace: neplatný token.', code);
  if (code === 'CONFIG') return new BufetError('config', `Neplatná konfigurace: ${message || 'backend není nastavený.'}`, code);
  const err = new BufetError('server', message || 'Neznámá chyba serveru.', code || 'UNKNOWN');
  if (code === 'CONFLICT') err.value = Math.max(0, Math.round(Number(error.value) || 0)); // aktuální počet v tabulce
  return err;
}

/** Převod odpovědi `state` na model aplikace (počty jen pro osoby z hlavičky, celá čísla ≥ 0). */
export function toSheet(json) {
  const people = Array.isArray(json.people) ? json.people.map(String) : [];
  const items = (Array.isArray(json.items) ? json.items : []).map((it) => {
    const counts = {};
    for (const person of people) {
      const value = Number((it.counts || {})[person]) || 0;
      counts[person] = Math.max(0, Math.round(value));
    }
    return { row: Number(it.row), name: String(it.name), price: Number(it.price) || 0, counts };
  });
  // apiVersion ≥ 2 = backend umí kontrolu souběžné změny (expected); starší ji nevrací
  return { sheetName: String(json.sheetName || ''), people, items, apiVersion: Number(json.apiVersion) || 1 };
}

export async function loadState(config, fetchImpl = fetch) {
  const { url, token } = validateConfig(config);
  const json = await request(fetchImpl, withParams(url, { action: 'state', token }), { method: 'GET' });
  return toSheet(json);
}

const OUTDATED_MESSAGE = 'Backend je starší verze a platby ještě neumí – '
  + 'požádej vlastníka tabulky o nasazení nového Code.gs.';

const yesNo = (v) => (v === true || v === false ? v : null);

/** Převod odpovědi `months` na model: [{ sheetName, current, hasPaidRow, hasConfirmedRow, people }]. */
export function toMonths(json) {
  return (Array.isArray(json.months) ? json.months : []).map((m) => {
    const people = {};
    for (const [name, p] of Object.entries(m.people || {})) {
      people[name] = {
        total: Number(p.total) || 0, paid: yesNo(p.paid), confirmed: yesNo(p.confirmed), locked: p.locked === true,
      };
    }
    return {
      sheetName: String(m.sheetName || ''),
      current: m.current === true,
      hasPaidRow: m.hasPaidRow !== false,
      hasConfirmedRow: m.hasConfirmedRow !== false,
      people,
    };
  });
}

/** Měsíce (listy) s částkami a stavem plateb, nejnovější první. */
export async function loadMonths(config, fetchImpl = fetch) {
  const { url, token } = validateConfig(config);
  try {
    const json = await request(fetchImpl, withParams(url, { action: 'months', token }), { method: 'GET' });
    return toMonths(json);
  } catch (error) {
    if (error.code === 'BAD_REQUEST') throw new BufetError('server', OUTDATED_MESSAGE, 'OUTDATED');
    throw error;
  }
}

/** Zapíše Ano / Ne do řádku „zaplaceno“ u osoby v daném listu. */
export async function setPaid(config, sheetName, person, paid, fetchImpl = fetch) {
  const { url, token } = validateConfig(config);
  try {
    const json = await request(fetchImpl, withParams(url, { token }), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'setPaid', sheetName, person, paid }),
    });
    return json.paid === true;
  } catch (error) {
    if (error.code === 'BAD_REQUEST' && /Neznámá akce/.test(error.message)) {
      throw new BufetError('server', OUTDATED_MESSAGE, 'OUTDATED');
    }
    throw error;
  }
}

/**
 * Přičte delta k buňce, vrátí novou hodnotu ze serveru.
 * `expected` = počet, který klient v buňce čeká; když se v tabulce mezitím změnil,
 * server nic nezapíše a vyhodí chybu s kódem CONFLICT (err.value = aktuální počet).
 */
export async function addDelta(config, cell, delta, expected = null, fetchImpl = fetch) {
  const { url, token } = validateConfig(config);
  const body = {
    action: 'add',
    sheetName: cell.sheetName,
    row: cell.row,
    item: cell.itemName,
    person: cell.person,
    delta,
  };
  if (Number.isFinite(expected)) body.expected = expected;
  // text/plain = „jednoduchý“ CORS požadavek bez preflightu (Apps Script OPTIONS neumí).
  const json = await request(fetchImpl, withParams(url, { token }), {
    method: 'POST',
    keepalive: true, // dokončí se, i když uživatel aplikaci právě zavírá
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(body),
  });
  return Math.max(0, Math.round(Number(json.value) || 0));
}
