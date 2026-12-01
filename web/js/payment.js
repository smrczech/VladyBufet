// Platba QR kódem: české číslo účtu → IBAN, řetězec „QR Platba“ (formát SPD 1.0, ČBA).

export const PAYMENT_MESSAGE = 'Vlady - bufet - hromadně';

const PREFIX_WEIGHTS = [10, 5, 8, 4, 2, 1];
const NUMBER_WEIGHTS = [6, 3, 7, 9, 10, 5, 8, 4, 2, 1];

function mod11ok(digits, weights) {
  const padded = digits.padStart(weights.length, '0');
  return weights.reduce((sum, w, i) => sum + w * Number(padded[i]), 0) % 11 === 0;
}

/**
 * „19-2000145399“ nebo „2000145399“ → { prefix, number }; neplatné (špatný tvar
 * nebo kontrolní součet) → null.
 */
export function parseAccount(text) {
  const m = /^\s*(?:(\d{1,6})\s*-\s*)?(\d{2,10})\s*$/.exec(String(text || ''));
  if (!m) return null;
  const prefix = m[1] || '';
  const number = m[2];
  if (!/[1-9]/.test(number)) return null;
  if (prefix && !mod11ok(prefix, PREFIX_WEIGHTS)) return null;
  if (!mod11ok(number, NUMBER_WEIGHTS)) return null;
  return { prefix, number };
}

/** Kód banky: přesně 4 číslice. */
export function parseBankCode(text) {
  const s = String(text || '').trim();
  return /^\d{4}$/.test(s) ? s : null;
}

/** IBAN pro český účet (CZkk BBBB PPPPPP NNNNNNNNNN, bez mezer). */
export function toIban({ prefix, number }, bankCode) {
  const bban = bankCode + prefix.padStart(6, '0') + number.padStart(10, '0');
  const digits = `${bban}123500`; // „CZ“ = 12 35, kontrolní číslice zatím 00
  let rem = 0;
  for (const ch of digits) rem = (rem * 10 + Number(ch)) % 97;
  return `CZ${String(98 - rem).padStart(2, '0')}${bban}`;
}

/** Účet pro zobrazení: „19-2000145399/0800“. */
export function formatAccount({ prefix, number }, bankCode) {
  return `${prefix ? `${prefix}-` : ''}${number}/${bankCode}`;
}

// Hvězdička odděluje pole, v hodnotách se kóduje.
const spdValue = (s) => String(s).replace(/\*/g, '%2A');

/** Řetězec QR Platby: účet, částka v Kč, zpráva pro příjemce (max. 60 znaků). */
export function buildSpd({ iban, amount, message = PAYMENT_MESSAGE }) {
  const parts = ['SPD', '1.0', `ACC:${iban}`];
  if (amount > 0) parts.push(`AM:${(Math.round(amount * 100) / 100).toFixed(2)}`);
  parts.push('CC:CZK');
  if (message) parts.push(`MSG:${spdValue(message).slice(0, 60)}`);
  return parts.join('*');
}
