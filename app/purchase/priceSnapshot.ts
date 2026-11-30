/**
 * Pure matching for the hourly price push from gmd-quotation (RawMaterial.cost,
 * keyed by erpItemCode). No database, no server-only imports, so
 * scripts/check-purchase-catalog.mjs can test it directly.
 */

export type CostEntry = { erpItemCode: string; cost: number | null };
export type PriceRow = { id: string; itemCode: string; price: number | null };

/** The quotation app stores codes as typed; compare trimmed and upper-cased. */
export const normalizeCode = (code: string) => code.trim().toUpperCase();

const round2 = (n: number) => Math.round(n * 100) / 100;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
/** "19-Jun-2025" -> time; anything else null. */
function offerDate(v: unknown): number | null {
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(v ?? '').trim());
  const month = m ? MONTHS.indexOf(m[2].toLowerCase()) : -1;
  return m && month >= 0 ? Date.UTC(Number(m[3]), month, Number(m[1])) : null;
}
const positive = (v: unknown) => {
  const n = Number(String(v ?? '').replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};

/**
 * Cost per item code from the CONSOLIDATED_VALVES tab of "GMD CLIENTS WISE"
 * (rows as the Sheets API returns them, header included or not), by the
 * director's cost rules of 28-Nov-2026:
 *  - only rows with an RM CODE (col U, comma-separated) and a stated currency count;
 *  - USD (a "$" rate or "USD" in Rate Basis) = rate x RBI reference rate x 1.0825;
 *  - New Global (Howrah) rates: less 15%;
 *  - a supplier increase is not accepted: a rate above the previous one in
 *    "old rates: ..." falls back to that previous rate;
 *  - latest offer date wins per code; an undated offer never beats a dated one.
 * shortcut: two rows for one code on the same date (e.g. rubber- and metal-seated
 * on one price list) take the higher cost, so the price is never under cost;
 * split the RM CODEs in the sheet to tell them apart.
 */
export function sheetCosts(rows: unknown[][], usdInr: number): Map<string, number> {
  const best = new Map<string, { date: number; cost: number }>();
  for (const r of rows) {
    const codes = String(r[20] ?? '').split(',').map(normalizeCode).filter((c) => c && c !== 'RM CODE');
    const rateText = String(r[7] ?? '').trim();
    const basis = String(r[14] ?? '');
    let rate = positive(rateText);
    if (codes.length === 0 || rate === null) continue;
    const usd = rateText.startsWith('$') || /\bUSD\b/i.test(basis);
    if (!usd && !/\bINR\b/i.test(basis)) continue; // currency not stated: never guess
    const previous = positive(/old rates:\s*\$?([\d.,]+\d)/i.exec(basis)?.[1]);
    if (previous !== null && previous < rate) rate = previous;
    let cost = usd ? rate * usdInr * 1.0825 : rate;
    if (/new global/i.test(String(r[15] ?? ''))) cost *= 0.85;
    const date = offerDate(r[17]) ?? -Infinity;
    for (const code of codes) {
      const b = best.get(code);
      if (!b || date > b.date || (date === b.date && cost > b.cost)) best.set(code, { date, cost });
    }
  }
  return new Map([...best].map(([code, b]) => [code, round2(b.cost)]));
}

/** The pushed snapshot with every code the sheet prices replaced by the sheet's cost (the sheet wins). */
export function withSheetCosts(snapshot: CostEntry[], sheet: Map<string, number>): CostEntry[] {
  return [
    ...snapshot.filter((e) => !sheet.has(normalizeCode(e.erpItemCode))),
    ...[...sheet].map(([erpItemCode, cost]) => ({ erpItemCode, cost })),
  ];
}

/**
 * Snapshot -> the price each catalogue row should have.
 * A positive cost becomes the price, rounded to paise. Everything else - cost 0
 * or empty, or a code not in the snapshot - becomes null ("Price on request"),
 * because the push is a full snapshot: absent means not priced there.
 * Rows sharing an item code (same code, different spec) get the same price.
 * Returns only the rows whose price actually changes.
 */
export function planPriceUpdates(rows: PriceRow[], snapshot: CostEntry[]) {
  const costByCode = new Map<string, number | null>();
  for (const e of snapshot) costByCode.set(normalizeCode(e.erpItemCode), e.cost);

  const updates: { id: string; price: number | null }[] = [];
  let priced = 0;
  for (const row of rows) {
    const cost = costByCode.get(normalizeCode(row.itemCode));
    const price = cost != null && Number.isFinite(cost) && cost > 0 ? round2(cost) : null;
    if (price !== null) priced++;
    if (price !== row.price) updates.push({ id: row.id, price });
  }
  return { updates, priced, onRequest: rows.length - priced };
}
