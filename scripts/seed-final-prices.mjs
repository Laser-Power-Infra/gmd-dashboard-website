/**
 * Loads the final website prices (sheet FINAL_PRICE_LIST) into PurchaseItemPrice.finalPrice.
 *
 *   node scripts/seed-final-prices.mjs [file.xlsx]           dry run: prints what would change
 *   node scripts/seed-final-prices.mjs [file.xlsx] --apply   writes it
 *
 * Default file: tmp/GMD_WEBSITE_FINAL_PRICES_7Dec.xlsx. Needs DATABASE_URL in .env.
 * Safe to re-run with a newer sheet.
 *  - Item code already on the site: its finalPrice is set (KEEP LIVE PRICE rows too; the sheet has their live price).
 *  - Item code not on the site: the item is created.
 *  - Rows with no item code yet ("NEW - create item code") are skipped and listed.
 *  - Items that have a finalPrice but are no longer in the sheet go back to "Price on request"
 *    (sheet rule 6), except the payment-test item.
 * The hourly cost sync writes `price`, never finalPrice, so it does not undo this.
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { neon } from '@neondatabase/serverless';
import XLSX from 'xlsx';
import { PRICE_TEST_CODE, cleanItemName, filterableSpecs } from '../app/purchase/catalog.ts';
import { normalizeCode } from '../app/purchase/priceSnapshot.ts';

const file = process.argv.find((a) => a.endsWith('.xlsx')) ?? 'tmp/GMD_WEBSITE_FINAL_PRICES_7Dec.xlsx';
const apply = process.argv.includes('--apply');

const COL = {
  code: 'Item code',
  name: 'Item',
  price: 'PRICE TO SHOW on website (Rs, ex-GST, excl. freight, incl. Razorpay fee)',
  qty: 'Stock qty to show',
  section: 'Section',
};
const sheet = XLSX.readFile(file).Sheets['FINAL_PRICE_LIST'];
if (!sheet) throw new Error(`${file} has no FINAL_PRICE_LIST sheet`);
const raw = XLSX.utils.sheet_to_json(sheet, { defval: null });
for (const c of Object.values(COL)) {
  if (!(c in (raw[0] ?? {}))) throw new Error(`Column "${c}" missing - was the sheet layout changed?`);
}

/** Type for the "Valve type" filter, where the name alone would give a brand ("Rotork") or a long form. */
function typeFor(name, specs) {
  if (/\bactuator\b/i.test(name)) return 'ACTUATOR';
  if (/^TAMPERPROOF AIR VALVE/i.test(name)) return 'TPAV';
  return specs.type;
}

// --- Read and validate the sheet (trust boundary: a hand-edited file) ---
const items = [];
const noCode = [];
const bad = [];
for (const [i, r] of raw.entries()) {
  const code = normalizeCode(String(r[COL.code] ?? ''));
  const name = cleanItemName(String(r[COL.name] ?? ''));
  const price = r[COL.price];
  const qty = r[COL.qty];
  if (!/^[A-Z0-9]{5,15}$/.test(code)) {
    noCode.push(`${code || '(blank)'}  ${name}`);
    continue;
  }
  // Decimal(12,2) holds up to 9,999,999,999.99.
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0 || price >= 1e10 || !name) {
    bad.push(`sheet row ${i + 2}: ${code} ${name} price=${price}`);
    continue;
  }
  items.push({ code, name, price: Math.round(price * 100) / 100, qty: Number.isInteger(qty) && qty >= 0 ? qty : null, actuator: r[COL.section].startsWith('C') });
}
if (bad.length) throw new Error(`Fix these rows first, nothing was written:\n${bad.join('\n')}`);
const keys = items.map((x) => `${x.code}|${x.name.toUpperCase()}`);
const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
if (dup.length) throw new Error(`Same item twice in the sheet: ${dup.join(', ')}`);

// --- Plan against the database ---
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in .env');
const sql = neon(process.env.DATABASE_URL);
const rows = await sql`SELECT "id", "itemCode", "itemName", "finalPrice", "metadata" FROM "purchase_item_prices"`;
const byCode = Map.groupBy(rows, (r) => normalizeCode(r.itemCode));

const updates = [];
const creates = [];
const ambiguous = [];
const matched = new Set();
let unchanged = 0;
for (const x of items) {
  const same = byCode.get(x.code) ?? [];
  // A code can carry two specs on the site; then the name must match too.
  const row = same.length === 1 ? same[0] : same.find((r) => r.itemName.toUpperCase() === x.name.toUpperCase());
  if (same.length > 1 && !row) {
    ambiguous.push(`${x.code}  ${x.name}  (site has: ${same.map((r) => r.itemName).join(' / ')})`);
    continue;
  }
  if (row) {
    matched.add(row.id);
    const qtyChanged = x.qty != null && row.metadata?.stockQty !== x.qty;
    if (row.finalPrice != null && Number(row.finalPrice) === x.price && !qtyChanged) unchanged++;
    else updates.push({ id: row.id, code: x.code, from: row.finalPrice, to: x.price, qty: x.qty });
  } else {
    const specs = filterableSpecs(x.name);
    const metadata = {
      ...specs,
      type: typeFor(x.name, specs),
      unit: 'NO',
      ...(x.qty != null ? { stockQty: x.qty } : {}),
      ...(x.actuator ? { note: 'Old wiring diagram - customer to accept wiring; approve each order manually' } : {}),
    };
    creates.push({ ...x, metadata });
  }
}
const cleared = rows.filter(
  (r) => r.finalPrice != null && !matched.has(r.id) && normalizeCode(r.itemCode) !== PRICE_TEST_CODE
);

console.log(`Sheet: ${raw.length} rows, ${items.length} with an item code.`);
console.log(`  set price on existing items: ${updates.length} (already correct: ${unchanged})`);
console.log(`  new items to create:         ${creates.length}`);
console.log(`  back to "Price on request":  ${cleared.length}`);
for (const r of cleared) console.log(`      ${r.itemCode}  ${r.itemName}  (was ₹${r.finalPrice})`);
if (noCode.length) console.log(`  SKIPPED, no item code yet (${noCode.length}):\n      ${noCode.join('\n      ')}`);
if (ambiguous.length) console.log(`  SKIPPED, code matches several items (${ambiguous.length}):\n      ${ambiguous.join('\n      ')}`);

if (!apply) {
  console.log('\nDry run - nothing written. Run again with --apply to write.');
  process.exit(0);
}

// cuid-like ids that sort after every existing row, in sheet order (the catalogue orders by id).
const stamp = Date.now().toString(36);
const queries = [
  ...updates.map((u) =>
    u.qty == null
      ? sql`UPDATE "purchase_item_prices" SET "finalPrice" = ${u.to}, "updatedAt" = now() WHERE "id" = ${u.id}`
      : sql`UPDATE "purchase_item_prices" SET "finalPrice" = ${u.to}, "metadata" = "metadata" || ${JSON.stringify({ stockQty: u.qty })}::jsonb, "updatedAt" = now() WHERE "id" = ${u.id}`
  ),
  ...creates.map(
    (c, i) => sql`INSERT INTO "purchase_item_prices" ("id", "itemCode", "itemName", "finalPrice", "metadata", "updatedAt")
      VALUES (${`c${stamp}fp${String(i).padStart(4, '0')}`}, ${c.code}, ${c.name}, ${c.price}, ${JSON.stringify(c.metadata)}::jsonb, now())`
  ),
  ...cleared.map((r) => sql`UPDATE "purchase_item_prices" SET "finalPrice" = NULL, "updatedAt" = now() WHERE "id" = ${r.id}`),
];
// All or nothing: a failure leaves the old prices in place.
await sql.transaction(queries);

const [{ priced }] = await sql`SELECT count(*)::int AS priced FROM "purchase_item_prices" WHERE "finalPrice" IS NOT NULL`;
assert.ok(priced >= items.length - ambiguous.length, 'every sheet item should now carry a price');
console.log(`\nWritten. ${priced} items now show a price on /purchase.`);
