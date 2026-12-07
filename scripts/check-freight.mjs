/**
 * Acceptance tests for the delivery charge (app/purchase/freight.ts): the 12 carts in
 * Puja's developer guide of 7-Dec-2026 (section 11; inputs from the workbook's TEST_CASES sheet).
 *
 *   node scripts/check-freight.mjs
 *
 * Runs on prisma/seeds/freight_config.json pushed through the same rows the seed writes
 * and the site reads (freightRows -> freightConfig), so it covers the database path too.
 * The expected values belong to that file's rate card and weights: when Puja replaces
 * them, replace the file and these numbers together.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { computeCart, freightConfig, freightRows, zoneForPincode } from '../app/purchase/freight.ts';

const json = JSON.parse(fs.readFileSync(new URL('../prisma/seeds/freight_config.json', import.meta.url), 'utf8'));
const cfg = freightConfig(freightRows(json));

const items = new Map(json.items.map((i) => [i.code, { price: i.price, unitWeightKg: i.unit_weight_kg, stockQty: i.stock_qty }]));
const cart = (pincode, ...lines) =>
  computeCart(cfg, lines.map(([code, qty]) => ({ code, qty, item: items.get(code) ?? null })), pincode);
const errors = (q) => q.errors.map((e) => e.error).join(',');

// [id, quote, status, zone, chargeable kg, goods, freight, gst, total, payment mode]
const CASES = [
  ['T1', cart('700001', ['RSD110001', 1]), 'OK', 'Z1', 19, 2904.07, 256.04, 568.82, 3728.93, 'razorpay'],
  ['T2', cart('110001', ['RSD110045', 2], ['RO1010014', 1]), 'OK', 'Z3', 454, 93884, 4649.73, 17736.07, 116269.8, 'razorpay'],
  ['T3', cart('', ['RSD110001', 2]), 'PINCODE_REQUIRED', null, 38, 5808.14, null, null, null, null],
  ['T4', cart('700001', ['RZS050001', 1]), 'QUOTE_REQUIRED', null, 4785, 1256452.88, null, null, null, 'quote'],
  ['T5', cart('700001', ['RPD010027', 3]), 'OK', 'Z1', 1188, 809719.41, 5475.21, 146735.03, 961929.65, 'proforma'],
  ['T6', cart('700001', ['RCD020029', 141]), 'FIX_CART', null, 0, 0, null, null, null, null],
  ['T7', cart('700001', ['RSD110068', 1], ['RSD110099', 6]), 'QUOTE_REQUIRED', null, 3449, 774377.98, null, null, null, 'quote'],
  ['T8', cart('600001', ['RED140003', 10]), 'OK', 'Z4', 176, 35881.6, 2343.3, 6880.48, 45105.38, 'razorpay'],
  ['T9', cart('12345', ['RSD110001', 1]), 'PINCODE_INVALID', null, 19, 2904.07, null, null, null, null],
  ['T10', cart('700001', ['XXX', 1], ['RSD110001', 0]), 'FIX_CART', null, 0, 0, null, null, null, null],
  ['T11', cart('400001', ['RSD130035', 2], ['RSD110023', 5]), 'OK', 'Z3', 1169, 276478.93, 11972.55, 51921.27, 340372.75, 'razorpay'],
];
for (const [id, q, status, zone, kg, goods, freight, gst, total, mode] of CASES) {
  assert.deepEqual(
    [q.status, q.zone, q.chargeableKg, q.goods, q.freight, q.gst, q.total, q.paymentMode],
    [status, zone, kg, goods, freight, gst, total, mode],
    id
  );
}
assert.equal(errors(CASES[5][1]), 'EXCEEDS_STOCK', 'T6');
assert.equal(CASES[5][1].errors[0].stock, 140, 'T6 says how many are in stock');
assert.equal(errors(CASES[9][1]), 'UNKNOWN_ITEM,BAD_QTY', 'T10 reports every bad line');

// T12: 440 kg x 1.10 is 484.00000000000006 in floating point; it must charge 484 kg, not 485.
const t12 = computeCart(cfg, [{ code: 'W', qty: 1, item: { price: 1, unitWeightKg: 440, stockQty: null } }], '700001');
assert.equal(t12.chargeableKg, 484, 'T12');

/* Rules the guide states without a numbered test. */
const dn100 = items.get('RSD110001');
assert.equal(computeCart(cfg, [], '700001').status, 'EMPTY');
assert.equal(cart('', ['RZS050001', 1]).status, 'QUOTE_REQUIRED', 'heavy is decided before the pincode');
assert.equal(cart('012345', ['RSD110001', 1]).status, 'PINCODE_INVALID', 'first digit 1-9');
assert.equal(cart('990001', ['RSD110001', 1]).status, 'PINCODE_INVALID', 'prefix not in the map');
assert.equal(cart('7000o1', ['RSD110001', 1]).status, 'PINCODE_INVALID');
assert.deepEqual(zoneForPincode(cfg, '737101'), { zone: 'Z2', state: 'Sikkim' }, '3-digit override beats the 2-digit prefix');
assert.equal(zoneForPincode(cfg, '744101').zone, 'Z4', 'Andaman');
assert.equal(computeCart(cfg, [{ code: 'A', qty: 1.5, item: dn100 }], '700001').status, 'FIX_CART', 'whole quantities only');

// Price not shown, or no weight on file: a quote, with no freight and never 0 kg.
const noPrice = computeCart(cfg, [{ code: 'A', qty: 1, item: { ...dn100, price: null } }], '700001');
assert.deepEqual([noPrice.status, noPrice.reason, noPrice.goods, noPrice.total], ['QUOTE_REQUIRED', 'NO_PRICE', 0, null]);
const noWeight = computeCart(cfg, [{ code: 'A', qty: 1, item: { ...dn100, unitWeightKg: null } }], '700001');
assert.deepEqual([noWeight.status, noWeight.reason, noWeight.freight, noWeight.total], ['QUOTE_REQUIRED', 'NO_WEIGHT', null, null]);

// The online limit is inclusive and comes from the settings.
const at = (limit) => computeCart({ ...cfg, onlineLimit: limit }, [{ code: 'A', qty: 1, item: dn100 }], '700001').paymentMode;
assert.equal(at(3728.93), 'razorpay', 'a total equal to the limit is paid online');
assert.equal(at(3728.92), 'proforma');

// A missing setting must stop the site from quoting, not default to something.
const rows = freightRows(json);
assert.throws(() => freightConfig({ ...rows, settings: rows.settings.filter((s) => s.key !== 'gst_rate') }), /gst_rate/);
assert.throws(() => freightConfig({ ...rows, zones: [] }), /zones/);

console.log('check-freight: ok');
