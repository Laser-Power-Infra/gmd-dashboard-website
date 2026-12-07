/**
 * Loads the delivery-charge (freight) data into the database: settings, zone rate card,
 * pincode-to-zone map, and each item's unit weight.
 *
 *   node scripts/seed-freight.mjs [file.json]           dry run: prints what would change
 *   node scripts/seed-freight.mjs [file.json] --apply   writes it
 *
 * Default file: prisma/seeds/freight_config.json. Needs DATABASE_URL in .env and the
 * 20261207140000_freight migration. Safe to re-run with a newer file: the three freight
 * tables are replaced by the file's contents, weights are set per item code.
 * Prices and stock quantities are NOT touched here (scripts/seed-final-prices.mjs owns them).
 * After changing rates or weights, run `node scripts/check-freight.mjs` and update its expected values.
 */
import 'dotenv/config';
import fs from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { cleanItemName } from '../app/purchase/catalog.ts';
import { freightConfig, freightRows } from '../app/purchase/freight.ts';
import { normalizeCode } from '../app/purchase/priceSnapshot.ts';

const file = process.argv.slice(2).find((a) => a.endsWith('.json')) ?? 'prisma/seeds/freight_config.json';
const apply = process.argv.includes('--apply');

const json = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = freightRows(json);
freightConfig(rows); // throws on a missing setting or empty rate card, before anything is written
for (const p of rows.prefixes) {
  if (!/^\d{2,3}$/.test(p.prefix) || !rows.zones.some((z) => z.zone === p.zone)) throw new Error(`Bad pincode prefix row: ${JSON.stringify(p)}`);
}
const bad = json.items.filter((i) => !(i.unit_weight_kg > 0) || i.unit_weight_kg >= 1e8);
if (bad.length) throw new Error(`Items with no usable weight, nothing was written:\n${bad.map((i) => `${i.code} ${i.item}`).join('\n')}`);

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL in .env');
const sql = neon(process.env.DATABASE_URL);
const db = await sql`SELECT "id", "itemCode", "itemName", "unitWeightKg", "weightSource" FROM "purchase_item_prices"`;
const byCode = Map.groupBy(db, (r) => normalizeCode(r.itemCode));

const updates = [];
const missing = [];
let unchanged = 0;
for (const i of json.items) {
  const same = byCode.get(normalizeCode(i.code)) ?? [];
  // A code can carry two specs on the site; then the name must match too.
  const name = cleanItemName(i.item).toUpperCase();
  const row = same.length === 1 ? same[0] : same.find((r) => r.itemName.toUpperCase() === name);
  if (!row) missing.push(`${i.code}  ${i.item}`);
  else if (Number(row.unitWeightKg) === i.unit_weight_kg && row.weightSource === i.weight_source) unchanged++;
  else updates.push({ id: row.id, kg: i.unit_weight_kg, source: i.weight_source });
}

console.log(`${file} (version ${json.version})`);
console.log(`  settings: ${rows.settings.map((s) => `${s.key}=${s.value}`).join(', ')}`);
console.log(`  zones:    ${rows.zones.map((z) => `${z.zone} ${z.ratePerKg}/kg min ${z.minCharge}`).join(' | ')}`);
console.log(`  pincode prefixes: ${rows.prefixes.length}`);
console.log(`  item weights to set: ${updates.length} (already correct: ${unchanged})`);
if (missing.length) console.log(`  SKIPPED, item not on the site (${missing.length}):\n      ${missing.join('\n      ')}`);

if (!apply) {
  console.log('\nDry run - nothing written. Run again with --apply to write.');
  process.exit(0);
}

// All or nothing: a failure leaves the old rates and weights in place.
await sql.transaction([
  sql`DELETE FROM "freight_settings"`,
  sql`DELETE FROM "freight_zones"`,
  sql`DELETE FROM "pincode_zone"`,
  ...rows.settings.map((s) => sql`INSERT INTO "freight_settings" ("key", "value") VALUES (${s.key}, ${s.value})`),
  ...rows.zones.map((z) => sql`INSERT INTO "freight_zones" ("zone", "name", "ratePerKg", "minCharge") VALUES (${z.zone}, ${z.name}, ${z.ratePerKg}, ${z.minCharge})`),
  ...rows.prefixes.map((p) => sql`INSERT INTO "pincode_zone" ("prefix", "prefixLen", "state", "zone") VALUES (${p.prefix}, ${p.prefixLen}, ${p.state}, ${p.zone})`),
  ...updates.map((u) => sql`UPDATE "purchase_item_prices" SET "unitWeightKg" = ${u.kg}, "weightSource" = ${u.source}, "updatedAt" = now() WHERE "id" = ${u.id}`),
]);
console.log('\nWritten.');
