/**
 * Adds (or removes) one ₹100 test valve on /purchase, to check that a live Razorpay
 * payment reaches the bank.
 *
 *   node scripts/seed-test-valve.mjs           add it, or put it back to ₹100
 *   node scripts/seed-test-valve.mjs --remove  delete it after the test
 *
 * Needs DATABASE_URL in .env. The hourly price sync clears its price (its item code is
 * not in the cost sheet), so run the add again if it shows "Price on request".
 * Its price shows even while SHOW_PRICES = false (PRICE_TEST_CODE in app/purchase/catalog.ts).
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { neon } from '@neondatabase/serverless';
import { PRICE_TEST_CODE, cleanItemName, filterableSpecs, sellingPrice } from '../app/purchase/catalog.ts';

const ID = 'test-payment-valve-100';
const CODE = PRICE_TEST_CODE;
const NAME = 'TEST VALVE PAYMENT CHECK';
const COST = 100;

// The buyer pays sellingPrice(cost); this name carries no VA%, so the charge is exactly ₹100.
assert.equal(cleanItemName(NAME), NAME, 'name must already be in cleaned form');
assert.equal(sellingPrice(COST, NAME), 100, 'test valve must sell at ₹100');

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
    INSERT INTO "purchase_item_prices" ("id", "itemCode", "itemName", "price", "metadata", "updatedAt")
    VALUES (${ID}, ${CODE}, ${NAME}, ${COST}, ${metadata}::jsonb, now())
    ON CONFLICT ("itemCode", "itemName") DO UPDATE SET "price" = ${COST}, "updatedAt" = now()`;
  console.log(`Test valve ready at ₹${COST}: search "${CODE}" on /purchase.`);
}
