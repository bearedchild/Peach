// CSV import logic. Pure functions, no network, no page. Money is integer cents, dates are "YYYY-MM-DD" strings.
import { toCents } from './money.js';
import { daysBetween } from './dates.js';

/** Parse CSV text into rows of strings. Handles quotes, escaped quotes, CRLF, BOM and , ; or tab delimiters. */
export function parseCsv(text) {
  let s = String(text ?? '').replace(/^﻿/, '');
  const first = s.split(/\r?\n/).find((l) => l.trim()) ?? '';
  const count = (ch) => (first.match(new RegExp(ch === '\t' ? '\t' : `\\${ch}`, 'g')) || []).length;
  const delim = [',', ';', '\t'].map((d) => [d, count(d)]).sort((a, b) => b[1] - a[1])[0];
  const D = delim[1] > 0 ? delim[0] : ',';
  const rows = []; let row = [], cur = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
    } else if (c === '"') q = true;
    else if (c === D) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && s[i + 1] === '\n') i++; row.push(cur); cur = ''; rows.push(row); row = []; }
    else cur += c;
  }
  if (cur !== '' || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== '')).map((r) => r.map((x) => x.trim()));
}

/** Is the first row a header (no cell that looks like a date or a money amount)? */
export function hasHeader(rows) {
  if (!rows.length) return false;
  return !rows[0].some((c) => parseDateText(c, 'auto') || (/\d/.test(c) && parseAmountText(c) != null && /^[\s$()+\-\d.,]+$/.test(c)));
}

/** Best guess at which column is which, from header names. Returns column indexes or -1. */
export function guessColumns(headers) {
  const find = (re) => headers.findIndex((h) => re.test(h.toLowerCase()));
  const date = find(/(trans(action)?\s*)?date|posted|posting/);
  const desc = find(/desc|memo|payee|merchant|details|name|narrative|transaction(?!\s*date)/);
  const debit = find(/debit|withdraw|money out|paid out/);
  const credit = find(/credit|deposit|money in|paid in/);
  const amount = find(/amount|amt|value/);
  return { date, desc: desc === date ? -1 : desc, amount: debit >= 0 || credit >= 0 ? -1 : amount, debit, credit };
}

/** "2026-12-03", "2026/12/03", "12/03/2026", "03/12/2026", "Dec 3, 2026" -> "YYYY-MM-DD" or null. order: auto | mdy | dmy */
export function parseDateText(t, order = 'auto') {
  const s = String(t ?? '').trim();
  const ok = (y, m, d) => {
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
      ? `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null;
  };
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (m) return ok(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) {
    let [a, b, y] = [+m[1], +m[2], +m[3]]; if (y < 100) y += 2000;
    if (order === 'mdy') return ok(y, a, b);
    if (order === 'dmy') return ok(y, b, a);
    if (a > 12) return ok(y, b, a);
    return ok(y, a, b);
  }
  const mon = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
  m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && mon.indexOf(m[1].toLowerCase()) >= 0) return ok(+m[3], mon.indexOf(m[1].toLowerCase()) + 1, +m[2]);
  m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})$/);
  if (m && mon.indexOf(m[2].toLowerCase()) >= 0) return ok(+m[3], mon.indexOf(m[2].toLowerCase()) + 1, +m[1]);
  return null;
}

/** "$1,234.56", "(12.00)", "-12.00", "12.00-", "1 234,56" -> signed cents, or null if not a number. Empty -> 0. */
export function parseAmountText(t) {
  let s = String(t ?? '').trim();
  if (s === '') return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/-$/.test(s)) { neg = true; s = s.slice(0, -1); }
  if (/^-/.test(s)) { neg = !neg; s = s.slice(1); }
  s = s.replace(/^\+/, '').replace(/[$\s]|CAD|USD/gi, '');
  if (/^\d{1,3}(\.\d{3})*,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');   // European style 1.234,56
  else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$|^\d+\.$/.test(s)) return null;
  const c = toCents(s);
  return neg ? 0 - c : c;
}

/**
 * Turn raw rows into import candidates. map = { date, desc, amount, debit, credit } column indexes.
 * outSign: 'negative' (spending shown as negative, chequing style) or 'positive' (spending shown as positive, many card statements).
 * Returns [{ line, date, desc, cents, error }] where cents < 0 means money OUT of the account.
 */
export function normalizeRows(rows, map, { dateOrder = 'auto', outSign = 'negative', skipHeader = true } = {}) {
  const out = [];
  rows.forEach((r, idx) => {
    if (idx === 0 && skipHeader) return;
    const line = idx + 1;
    const date = parseDateText(r[map.date], dateOrder);
    const desc = (map.desc >= 0 ? r[map.desc] : '') ?? '';
    let cents = null;
    if (map.debit >= 0 || map.credit >= 0) {
      const d = map.debit >= 0 ? parseAmountText(r[map.debit]) : 0, c = map.credit >= 0 ? parseAmountText(r[map.credit]) : 0;
      if (d != null && c != null) cents = Math.abs(c) - Math.abs(d);
    } else if (map.amount >= 0) {
      const a = parseAmountText(r[map.amount]);
      if (a != null) cents = outSign === 'positive' ? 0 - a : a;
    }
    let error = null;
    if (!date) error = `Row ${line}: date "${r[map.date] ?? ''}" not understood`;
    else if (cents == null) error = `Row ${line}: amount not understood`;
    else if (cents === 0) error = `Row ${line}: amount is 0`;
    out.push({ line, date, desc: String(desc).replace(/\s+/g, ' ').trim(), cents: cents == null ? 0 : (cents === 0 ? 0 : cents), error });
  });
  return out;
}

const LOOKS_LIKE_TRANSFER = /(payment|paiement|pmt|transfer|transf|virement|e-?transfer|interac e|pay\s*bill|thank you|autopay)/i;
export const looksLikeTransfer = (desc) => LOOKS_LIKE_TRANSFER.test(desc ?? '');

/** A short, stable keyword for a description ("LOBLAWS #1234 TORONTO ON" -> "LOBLAWS TORONTO"). */
export function ruleKeyword(desc) {
  const words = String(desc ?? '').toUpperCase().replace(/[^A-Z\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1);
  return words.slice(0, 2).join(' ');
}

/** First rule whose keyword appears in the description (longest keyword wins). */
export function matchRule(rules, desc) {
  const d = String(desc ?? '').toUpperCase().replace(/[^A-Z\s]/g, ' ').replace(/\s+/g, ' ');
  return rules.filter((r) => r.keyword && d.includes(r.keyword.toUpperCase())).sort((a, b) => b.keyword.length - a.keyword.length)[0] ?? null;
}

/**
 * Decide what to do with each candidate by default.
 * existing: transaction rows already saved ({ account_id, date, amount_cents }).
 * Returns candidates with { action: 'expense' | 'skip', reason, categoryId }.
 * Money in is skipped (pay and transfers have their own buttons); transfer-looking and already-saved rows are skipped.
 */
export function planImport(cands, { accountId, existing, rules }) {
  const mine = existing.filter((t) => t.account_id === accountId && t.amount_cents < 0).map((t) => ({ ...t, used: false }));
  const out = cands.map((c) => ({ ...c }));
  const readable = (c) => !c.error && c.cents < 0;
  // pass 1: same date and amount. Each saved entry can explain only one file row.
  for (const c of out) {
    if (!readable(c)) continue;
    const hit = mine.find((t) => !t.used && t.date === c.date && t.amount_cents === c.cents);
    if (hit) { hit.used = true; c.dupe = { exact: true, entry: hit }; }
  }
  // pass 2: same amount within 3 days (purchase date versus posted date, or a typed date that was a day off)
  for (const c of out) {
    if (!readable(c) || c.dupe) continue;
    const hit = mine.filter((t) => !t.used && t.amount_cents === c.cents && Math.abs(daysBetween(t.date, c.date)) <= 3)
      .sort((x, y) => Math.abs(daysBetween(x.date, c.date)) - Math.abs(daysBetween(y.date, c.date)))[0];
    if (hit) { hit.used = true; c.dupe = { exact: false, entry: hit }; }
  }
  return out.map((c) => {
    if (c.error) return { ...c, action: 'skip', reason: 'Could not read this row' };
    if (c.dupe) {
      const e = c.dupe.entry, what = e.payee ? `"${e.payee}" ` : '';
      return { ...c, action: 'skip', reason: c.dupe.exact ? 'Already in Peach (same date and amount)'
        : `Probably already in Peach: ${what}on ${e.date} for the same amount. Change to Import if it is a different purchase` };
    }
    if (c.cents > 0) return { ...c, action: 'skip', reason: 'Money in: record pay or transfers with the Home buttons so it is not counted as spending' };
    if (looksLikeTransfer(c.desc)) return { ...c, action: 'skip', reason: 'Looks like a payment or transfer between your own accounts' };
    const rule = matchRule(rules ?? [], c.desc);
    return { ...c, action: 'expense', reason: '', categoryId: rule?.category_id ?? '', matched: !!rule };
  });
}
