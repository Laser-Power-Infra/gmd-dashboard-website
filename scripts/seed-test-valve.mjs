/**
 * Adds (or removes) one ₹100 test valve on /purchase, to check that a live Razorpay
 * payment reaches the bank.
 *
 *   node scripts/seed-test-valve.mjs           add it, or put it back to ₹100
 *   node scripts/seed-test-valve.mjs --remove  delete it after the test
 *
 * Needs DATABASE_URL in .env. Its price shows even while SHOW_PRICES = false
 * (PRICE_TEST_CODE in app/purchase/catalog.ts).
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { neon } from '@neondatabase/serverless';
import { PRICE_TEST_CODE, cleanItemName, filterableSpecs } from '../app/purchase/catalog.ts';

const ID = 'test-payment-valve-100';
const CODE = PRICE_TEST_CODE;
const NAME = 'TEST VALVE PAYMENT CHECK';
const PRICE = 100; // finalPrice: what the buyer pays, shown as-is
const WEIGHT_KG = 1; // without a weight the list is quote-only; with it the minimum delivery charge and GST are added

assert.equal(cleanItemName(NAME), NAME, 'name must already be in cleaned form');

if (!process.env.DATABASE_URL) {
  console.error('Set DATABASE_URL in .env');
  process.exit(1);
}
const sql = neon(process.env.DATABASE_URL);

if (process.argv.includes('--remove')) {
  const rows = await sql`DELETE FROM "purchase_item_prices" WHERE "id" = ${ID} RETURNING "id"`;
  console.log(rows.length ? 'Test valve removed.' : 'No test valve to remove.');
} else {
  const metadata = JSON.stringify({ ...filterableSpecs(NAME), description: 'Payment test item - delete after testing' });
  await sql`
    INSERT INTO "purchase_item_prices" ("id", "itemCode", "itemName", "finalPrice", "unitWeightKg", "weightSource", "metadata", "updatedAt")
    VALUES (${ID}, ${CODE}, ${NAME}, ${PRICE}, ${WEIGHT_KG}, 'test', ${metadata}::jsonb, now())
    ON CONFLICT ("itemCode", "itemName") DO UPDATE SET "finalPrice" = ${PRICE}, "unitWeightKg" = ${WEIGHT_KG}, "weightSource" = 'test', "updatedAt" = now()`;
  console.log(`Test valve ready at ₹${PRICE}: search "${CODE}" on /purchase.`);
}
