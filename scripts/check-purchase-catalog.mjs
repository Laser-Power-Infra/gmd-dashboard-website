/**
 * Self-check for the /purchase catalogue logic in app/purchase/catalog.ts:
 * name cleaning, spec parsing, URL params and the Prisma `where` the page
 * filters with. Pure functions only - no database, no files.
 *
 *   node scripts/check-purchase-catalog.mjs
 *
 * No test runner in this repo, so this is a plain assert script.
 */
import assert from 'node:assert/strict';

import {
  catalogQuery,
  catalogWhere,
  cleanItemName,
  displayName,
  filterableSpecs,
  parseCatalogParams,
  toggle,
  parseItemSpecs,
  toStockItem,
  PRICE_TEST_CODE,
  SHOW_PRICES,
  priceShown,
  needsOtp,
  priceAccess,
  canSendGst,
  allowPriceViews,
  PRICE_VIEWS_PER_DAY,
} from '../app/purchase/catalog.ts';
import { canPayOnline } from '../lib/paymentLimit.ts';
import { gstVerifySchema, isGstin, purchaseLinesSchema } from '../lib/schemas/cost.ts';
import { normalizeCode, planPriceUpdates, sheetCosts, withSheetCosts } from '../app/purchase/priceSnapshot.ts';

/* Cost from CONSOLIDATED_VALVES: currency, New Global less 15%, no increases, latest quote wins. */
{
  // Columns: H(7) rate, O(14) rate basis, P(15) supplier, R(17) offer date, U(20) RM codes.
  const sheetRow = (rate, basis, supplier, date, codes) => {
    const r = Array(21).fill('');
    Object.assign(r, { 7: rate, 14: basis, 15: supplier, 17: date, 20: codes });
    return r;
  };
  const USD = 'Tina (China) latest rate, USD/pc, mostly CIF Kolkata';
  const INR = 'Supplier price list, INR, before 5% discount';
  const costs = sheetCosts(
    [
      sheetRow('RATE', 'Rate Basis', 'supplier name', 'offer date', 'RM CODE'), // header row is ignored
      sheetRow('10', USD, 'Tianjin Tangfa', '19-Jun-2025', 'aaa1, AAA2'), // 10 x 90 x 1.0825
      sheetRow('$7.00', '', '', '', 'BBB1'), // "$" alone marks USD; undated
      sheetRow('43000', INR, 'New Global Engineering Concern, Howrah', '01-Apr-2022', 'CCC1'), // less 15%
      sheetRow('47,240', INR, 'New Global Engineering Concern, Howrah', '01-Apr-2022', 'CCC1'), // same date -> higher
      sheetRow('21.59', `${USD}; old rates: $21.16 (05-Jul-2025), $21.59 (28-Mar-2025)`, 'Tianjin Tangfa', '06-Jul-2025', 'DDD1'), // increase refused
      sheetRow('10.39', `${USD}; old rates: $10.71 (13-Feb-2025)`, 'Tianjin Tangfa', '31-Jul-2026', 'EEE1'), // decrease accepted
      sheetRow('500', INR, 'Old Supplier', '01-Jan-2024', 'FFF1'),
      sheetRow('400', INR, 'New Supplier', '01-Jan-2025', 'FFF1'), // latest quote wins, even if lower
      sheetRow('999', INR, 'Undated', '', 'FFF1'), // undated never beats dated
      sheetRow('123', 'no currency stated', 'X', '01-Jan-2025', 'GGG1'), // currency unknown -> skipped
      sheetRow('55', INR, 'X', '01-Jan-2025', ''), // no RM code -> skipped
    ],
    90
  );
  assert.deepEqual(Object.fromEntries(costs), {
    AAA1: 974.25,
    AAA2: 974.25,
    BBB1: 681.98,
    CCC1: 40154,
    DDD1: 2061.51,
    EEE1: 1012.25,
    FFF1: 400,
  });
  assert.deepEqual(
    withSheetCosts([{ erpItemCode: ' aaa1 ', cost: 5 }, { erpItemCode: 'ZZZ9', cost: 7 }], new Map([['AAA1', 974.25]])),
    [{ erpItemCode: 'ZZZ9', cost: 7 }, { erpItemCode: 'AAA1', cost: 974.25 }],
    'sheet cost replaces the pushed cost; other codes keep theirs'
  );
}

/* ── Price push from gmd-quotation (RawMaterial.cost by erpItemCode) ── */
assert.equal(normalizeCode('  rsd120013 '), 'RSD120013');
{
  const rows = [
    { id: 'a', itemCode: 'RSD120013', price: 1 }, // matched -> real cost
    { id: 'b', itemCode: 'RSD130024', price: 1 }, // cost 0 -> on request
    { id: 'c', itemCode: 'RSD999999', price: 1 }, // not in snapshot -> on request
    { id: 'd', itemCode: 'RBD010030', price: 4250.5 }, // unchanged -> no write
    { id: 'e', itemCode: 'FBC010201', price: null }, // same code, two specs -> both priced
    { id: 'f', itemCode: 'FBC010201', price: null },
    { id: 'g', itemCode: '#N/A', price: 1 }, // leaked sheet error never matches
    { id: 'h', itemCode: 'RSD110042', price: null }, // null cost, already null -> no write
  ];
  const snapshot = [
    { erpItemCode: ' rsd120013', cost: 12345.678 },
    { erpItemCode: 'RSD130024', cost: 0 },
    { erpItemCode: 'RBD010030', cost: 4250.5 },
    { erpItemCode: 'FBC010201', cost: 980 },
    { erpItemCode: 'RSD110042', cost: null },
  ];
  const { updates, priced, onRequest } = planPriceUpdates(rows, snapshot);
  assert.deepEqual(updates, [
    { id: 'a', price: 12345.68 },
    { id: 'b', price: null },
    { id: 'c', price: null },
    { id: 'e', price: 980 },
    { id: 'f', price: 980 },
    { id: 'g', price: null },
  ]);
  assert.equal(priced, 4); // a, d, e, f
  assert.equal(onRequest, 4); // b, c, g, h
}

/* ── List validation: readable messages at the trust boundary ── */
const firstIssue = (input) => purchaseLinesSchema.safeParse(input).error?.issues[0]?.message;
const QTY_MSG = 'Quantity must be a whole number from 1 to 9,999';
assert.equal(firstIssue([{ itemCode: 'A', itemName: 'X', quantity: 2000000 }]), QTY_MSG);
assert.equal(firstIssue([{ itemCode: 'A', itemName: 'X', quantity: 0 }]), QTY_MSG);
assert.equal(firstIssue([{ itemCode: 'A', itemName: 'X', quantity: 1.5 }]), QTY_MSG);
assert.equal(firstIssue([{ itemCode: 'A', itemName: 'X', quantity: 'abc' }]), QTY_MSG);
assert.equal(firstIssue([]), 'Add at least one item to your list');
assert.equal(firstIssue([{ itemCode: 'A', itemName: 'X', quantity: 1, remarks: 'x'.repeat(501) }]), 'Remarks must be 500 characters or fewer');
assert.equal(purchaseLinesSchema.safeParse([{ itemCode: 'A', itemName: 'X', quantity: '9999' }]).success, true);

/* ── cleanItemName ───────────────────────────────────────── */
assert.equal(
  cleanItemName('SLUICE VALVE 80MM PN-16 METAL TO RUBBER DUCTILE IRON NON-RISING-9523'),
  'SLUICE VALVE 80MM PN-16 METAL TO RUBBER DUCTILE IRON NON-RISING'
);
assert.equal(cleanItemName('BUTTERFLY  VALVE   500MM'), 'BUTTERFLY VALVE 500MM'); // double spaces
assert.equal(cleanItemName('  CHECK VALVE 100MM PN-16  '), 'CHECK VALVE 100MM PN-16'); // PN-16 survives
assert.equal(cleanItemName('NON RETURN VALVE IS5312 PART-1.'), 'NON RETURN VALVE IS5312 PART-1'); // trailing dot
assert.equal(cleanItemName('ACTUATOR WD9200'), 'ACTUATOR WD9200'); // no hyphen, digits kept
assert.equal(cleanItemName(''), '');

/* ── Spec parsing: what the cards show and the filters match ── */
const BFV = 'BUTTERFLY VALVE 200MM PN-16 METAL TO RUBBER DUCTILE IRON DOUBLE FLANGE GEAR OPERATED';
const p = parseItemSpecs(BFV);
assert.equal(p.size, '200MM');
assert.equal(p.sizeMm, 200);
assert.equal(p.pressure, 'PN-16');
assert.equal(p.moc, 'Ductile Iron');
assert.equal(p.title, 'BUTTERFLY VALVE METAL TO RUBBER DUCTILE IRON DOUBLE FLANGE GEAR OPERATED');
assert.deepEqual(
  p.specs.map((s) => `${s.label}:${s.value}`),
  ['Seat:Metal to Rubber', 'Operation:Gear', 'End:Double Flanged', 'MOC:Ductile Iron']
);
assert.equal(parseItemSpecs('GATE VALVE 50MM CLASS 150 CAST STEEL').pressure, 'Class 150#');
assert.equal(parseItemSpecs('ACTUATOR WD9200').size, null);

/* The seed stores filterableSpecs in metadata and the card re-parses the name:
   the two must agree, or a filter would show cards whose badge disagrees. */
assert.deepEqual(filterableSpecs(BFV), {
  type: 'BUTTERFLY VALVE',
  size: '200MM',
  sizeMm: 200,
  pressure: 'PN-16',
  moc: 'Ductile Iron',
});
const card = toStockItem({ itemCode: 'RBD1', itemName: BFV, imageUrl: null, metadata: { category: 'TRADING VALVES', unit: 'NO', rowCount: 2 } });
const fs = filterableSpecs(BFV);
assert.deepEqual([card.type, card.size, card.pressure, card.moc], [fs.type, fs.size, fs.pressure, fs.moc]);
assert.equal(card.qty, 2);
assert.equal(card.key, `RBD1|${BFV}`);

/* Price label: rupees, Indian digit grouping, formatted once on the server. */
const row = { itemCode: 'X1', itemName: BFV, imageUrl: null, metadata: {} };
assert.equal(card.price, null, 'no price column -> no label');
// The stored figure is the FINAL price from the price sheet: shown exactly, nothing added.
assert.equal(toStockItem({ ...row, price: 1 }).price, '₹1.00');
assert.equal(toStockItem({ ...row, price: 1250000.5 }).price, '₹12,50,000.50');
assert.equal(toStockItem({ ...row, price: { toString: () => '2958.28' } }).price, '₹2,958.28'); // Prisma Decimal
assert.equal(toStockItem({ ...row, price: { toString: () => '2958.28' } }).unitPrice, 2958.28);
assert.equal(card.unitPrice, null);

/* Buy Now vs Request Quote: online up to Rs 5 lakh inclusive, never for 0 or unknown. */
assert.equal(canPayOnline(5_00_000 * 100), true);
assert.equal(canPayOnline(5_00_000 * 100 + 1), false);
assert.equal(canPayOnline(0), false);
assert.equal(canPayOnline(null), false);

/* ── displayName: ERP capitals -> readable sentence case ── */
assert.equal(displayName('SLUICE VALVE 40MM PN-16 METAL TO RUBBER DUCTILE IRON NON-RISING'), 'Sluice valve 40 mm PN 16, metal to rubber, ductile iron, non-rising');
assert.equal(displayName(BFV), 'Butterfly valve 200 mm PN 16, metal to rubber, ductile iron, double flange, gear operated');
assert.equal(displayName('SLUICE VALVE METAL TO METAL GUN METAL RISING'), 'Sluice valve, metal to metal, gun metal, rising');
assert.equal(displayName('NON RETURN VALVE IS5312 PART-1'), 'Non return valve IS5312 PART-1');
assert.equal(displayName('SPARE 20 x 110 HEX BOLT & NUT STAINLESS STEEL AISI 304'), 'Spare 20 x 110 hex bolt & nut, stainless steel AISI 304');
assert.equal(displayName(''), '');
assert.equal(displayName('COMPANION FLANGE'), 'Companion flange'); // a type name, not an attribute list

/* ── URL params (trust boundary) ─────────────────────────── */
assert.deepEqual(parseCatalogParams({}), { q: '', type: [], size: [], pn: [], moc: [], page: 1 });
assert.equal(parseCatalogParams({ page: 'junk' }).page, 1);
assert.equal(parseCatalogParams({ page: '-3' }).page, 1);
assert.equal(parseCatalogParams({ page: '2.7' }).page, 2);
assert.equal(parseCatalogParams({ q: 'x'.repeat(500) }).q.length, 100);
// Multi-select: repeated params -> trimmed, de-duplicated, empties dropped, capped.
assert.deepEqual(parseCatalogParams({ type: ['A', ' B ', 'A', ''] }).type, ['A', 'B']);
assert.deepEqual(parseCatalogParams({ size: '200MM' }).size, ['200MM']);
assert.equal(parseCatalogParams({ moc: Array.from({ length: 50 }, (_, i) => `m${i}`) }).moc.length, 30);
assert.equal(parseCatalogParams({ pn: ['y'.repeat(300)] }).pn[0].length, 100);

assert.equal(catalogQuery({ q: '', type: ['SLUICE VALVE'], page: 1 }), '?type=SLUICE+VALVE');
assert.equal(catalogQuery({ type: ['A', 'B'], size: ['200MM'] }), '?type=A&type=B&size=200MM');
assert.equal(catalogQuery({ page: 3 }), '?page=3');
assert.equal(catalogQuery({}), '');
// query -> params -> query round-trips with several values per facet
const rt = parseCatalogParams(Object.fromEntries(
  [...new URLSearchParams('type=A&type=B&pn=PN-16&page=2')].reduce((m, [k, v]) => m.set(k, [...(m.get(k) ?? []), v]), new Map())
));
assert.equal(catalogQuery(rt), '?type=A&type=B&pn=PN-16&page=2');

assert.deepEqual(toggle(['A'], 'B'), ['A', 'B']);
assert.deepEqual(toggle(['A', 'B'], 'A'), ['B']);
assert.deepEqual(toggle([], 'A'), ['A']);

/* ── Prisma where ────────────────────────────────────────── */
assert.deepEqual(catalogWhere(parseCatalogParams({})), {});
assert.deepEqual(catalogWhere(parseCatalogParams({ type: 'SLUICE VALVE', size: '200MM', pn: 'PN-16' })), {
  AND: [
    { metadata: { path: ['type'], equals: 'SLUICE VALVE' } },
    { metadata: { path: ['size'], equals: '200MM' } },
    { metadata: { path: ['pressure'], equals: 'PN-16' } },
  ],
});
// Several values in one facet widen (OR); facets still narrow each other (AND).
assert.deepEqual(catalogWhere(parseCatalogParams({ type: ['SLUICE VALVE', 'BUTTERFLY VALVE'], pn: 'PN-16' })), {
  AND: [
    {
      OR: [
        { metadata: { path: ['type'], equals: 'SLUICE VALVE' } },
        { metadata: { path: ['type'], equals: 'BUTTERFLY VALVE' } },
      ],
    },
    { metadata: { path: ['pressure'], equals: 'PN-16' } },
  ],
});
assert.deepEqual(catalogWhere(parseCatalogParams({ q: 'rsd12' })), {
  AND: [
    {
      OR: [
        { itemName: { contains: 'rsd12', mode: 'insensitive' } },
        { itemCode: { contains: 'rsd12', mode: 'insensitive' } },
      ],
    },
  ],
});

// Only the payment-test item escapes SHOW_PRICES = false.
assert.equal(priceShown(PRICE_TEST_CODE), true, 'test item always priced');
assert.equal(priceShown('RVBA00001'), SHOW_PRICES, 'real items follow SHOW_PRICES');
assert.equal(needsOtp(PRICE_TEST_CODE), false, 'test item skips the OTP');
assert.equal(needsOtp('RVBA00001'), true, 'real items still need the OTP');

/* ── Who may see a price: verified mobile AND a company GST approved by staff ── */
const MOBILE = '9876543210';
assert.equal(priceAccess(null), 'SIGNED_OUT');
assert.equal(priceAccess({ mobile: null, gstStatus: 'APPROVED' }), 'NO_MOBILE', 'an approved GST never replaces the OTP');
assert.equal(priceAccess({ mobile: MOBILE, gstStatus: null }), 'NO_GST', 'old accounts start without access');
for (const status of ['PENDING', 'REJECTED', 'APPROVED', 'BLOCKED']) assert.equal(priceAccess({ mobile: MOBILE, gstStatus: status }), status);
assert.equal(priceAccess({ mobile: MOBILE, gstStatus: 'approved' }), 'NO_GST', 'an unknown status opens nothing');
// The GST form is offered only where sending it can change something (sign-in page and /purchase).
for (const a of ['NO_GST', 'REJECTED']) assert.equal(canSendGst(a), true, `${a} may send the GST`);
for (const a of ['SIGNED_OUT', 'NO_MOBILE', 'PENDING', 'APPROVED', 'BLOCKED']) assert.equal(canSendGst(a), false, `${a} is not asked for the GST`);

/* ── Daily price limit: distinct items per account per day ── */
assert.equal(PRICE_VIEWS_PER_DAY, 300);
const views = (wanted, seen, used, limit) => {
  const { open, fresh } = allowPriceViews(wanted, new Set(seen), used, limit);
  return { open: [...open].sort(), fresh };
};
assert.deepEqual(views(['a', 'b'], [], 0, 3), { open: ['a', 'b'], fresh: ['a', 'b'] });
assert.deepEqual(views(['a', 'b', 'c'], [], 1, 3), { open: ['a', 'b'], fresh: ['a', 'b'] }, 'new items fill only what is left, in order');
assert.deepEqual(views(['a', 'b', 'c'], ['a'], 3, 3), { open: ['a'], fresh: [] }, 'at the limit, prices already seen today stay');
assert.deepEqual(views(['a', 'a', 'b'], [], 1, 3), { open: ['a', 'b'], fresh: ['a', 'b'] }, 'a repeated item counts once');
assert.deepEqual(views(['a'], [], 9, 3), { open: [], fresh: [] }, 'over the limit opens nothing new');
assert.equal(allowPriceViews(['a'], new Set(), PRICE_VIEWS_PER_DAY).open.size, 0, 'the default limit is PRICE_VIEWS_PER_DAY');

/* ── GSTIN on the "Verify company GST" form: format and check digit ── */
assert.equal(isGstin('27AAPFU0939F1ZV'), true);
assert.equal(isGstin('27AAPFU0939F1ZW'), false, 'one wrong character fails the check digit');
assert.equal(isGstin('27AAPFU0993F1ZV'), false, 'two swapped digits fail the check digit');
assert.equal(isGstin('19ABCDE1234F1Z5'), false, 'right shape, invented number');
assert.equal(isGstin('19ABCDE1234F1ZX'), true, 'the example shown on the form must itself pass');
assert.equal(isGstin('ABC'), false);
assert.deepEqual(gstVerifySchema.parse({ company: ' Acme Valves ', gst: ' 27aapfu0939f1zv ' }), {
  company: 'Acme Valves',
  gst: '27AAPFU0939F1ZV',
});
assert.equal(gstVerifySchema.safeParse({ company: 'Acme Valves', gst: '27AAPFU0939F1ZW' }).success, false);
assert.equal(gstVerifySchema.safeParse({ company: 'A', gst: '27AAPFU0939F1ZV' }).success, false);

console.log('OK - all catalogue checks hold');
