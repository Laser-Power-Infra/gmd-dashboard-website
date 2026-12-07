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
  sellingPrice,
  toStockItem,
  vaRule,
  PRICE_TEST_CODE,
  SHOW_PRICES,
  priceShown,
  needsOtp,
} from '../app/purchase/catalog.ts';
import { canPayOnline } from '../lib/paymentLimit.ts';
import { purchaseLinesSchema } from '../lib/schemas/cost.ts';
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
// The stored figure is COST; the card shows cost + VA% (this 200 mm butterfly: 20%).
assert.equal(toStockItem({ ...row, price: 1 }).price, '₹1.20');
assert.equal(toStockItem({ ...row, price: 1250000.5 }).price, '₹15,00,000.60');
assert.equal(toStockItem({ ...row, price: { toString: () => '99.99' } }).price, '₹119.99'); // Prisma Decimal
assert.equal(toStockItem({ ...row, price: { toString: () => '99.99' } }).unitPrice, 119.99);

/* Minimum VA% by product line. */
const va = (n) => vaRule(n)?.pct ?? null;
assert.equal(va('SLUICE VALVE 80MM PN-16 METAL TO RUBBER DUCTILE IRON NON-RISING'), 15);
assert.equal(va('SLUICE VALVE 80MM PN-16 METAL TO METAL CAST IRON RISING'), 30);
assert.equal(va('CHECK VALVE 80MM PN-16 METAL TO METAL DUCTILE IRON SWING TYPE'), 30);
assert.equal(va('BUTTERFLY VALVE 450MM PN-16 GEAR OP DUCTILE IRON FLANGE TYPE'), 20);
assert.equal(va('BUTTERFLY VALVE 500MM PN-16 GEAR OP DUCTILE IRON FLANGE TYPE'), 35);
assert.equal(va('TPAV 250MM BODY DUCTILE IRON STD'), 35);
assert.equal(va('DPCV 600MM PN-16 METAL TO RUBBER DUCTILE IRON FLANGE TYPE'), 20);
assert.equal(va('DPCV 700MM PN-16 METAL TO RUBBER DUCTILE IRON FLANGE TYPE'), 35);
assert.equal(va('ACTUATOR K300/RPM48 ACTUATOR WD1612Z00'), 5);
assert.equal(va('GEAR BOX 6000 NM WORM GEAR BOX DUCTILE IRON STD'), 5);
assert.equal(va('PLUG VALVE 100MM PN-16 DUCTILE IRON'), 100);
assert.equal(va('SPARE 20MM BOLT STAINLESS STEEL'), null, 'no rule given -> stays at cost');
assert.equal(sellingPrice(1700, 'SLUICE VALVE 80MM PN-16 METAL TO RUBBER DUCTILE IRON NON-RISING'), 1955);
assert.equal(sellingPrice(250, 'SPARE 20MM BOLT STAINLESS STEEL'), 250);
for (const c of [0.01, 1335.21, 4430.9, 999999.99]) assert.ok(sellingPrice(c, BFV) >= c, 'VA is never negative');
assert.equal(card.unitPrice, null);

/* Buy Now vs Request Quote: online only strictly below 20 lakh, never for 0 or unknown. */
assert.equal(canPayOnline(20_00_000 * 100 - 1), true);
assert.equal(canPayOnline(20_00_000 * 100), false);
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

console.log('OK - all catalogue checks hold');
