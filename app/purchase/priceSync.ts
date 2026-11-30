import 'server-only';

import { planPriceUpdates, sheetCosts, withSheetCosts, type CostEntry } from '@/app/purchase/priceSnapshot';
import { getAccessToken } from '@/lib/googleAuth';
import { prisma } from '@/lib/prisma';

/** "GMD CLIENTS WISE". Not a secret - it is in the sheet's URL. */
const COST_SHEET_ID = '1sf-uCfCSAUovNAWJSiSyojTPFvUSzmp23keF0ymkjIE';

/** Every row of CONSOLIDATED_VALVES (A:U), read-only. */
async function fetchCostSheet(): Promise<unknown[][]> {
  const url =
    `https://sheets.googleapis.com/v4/spreadsheets/${COST_SHEET_ID}/values/` +
    `${encodeURIComponent('CONSOLIDATED_VALVES!A2:U')}?valueRenderOption=FORMATTED_VALUE`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${await getAccessToken()}` },
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`Cost sheet read failed (${res.status}) ${(await res.text()).slice(0, 200)}`);
  return ((await res.json()) as { values?: unknown[][] }).values ?? [];
}

/**
 * Latest RBI reference rate, rupees per US dollar, as published by FBIL (the
 * body that sets it). Ten days back covers weekends and holiday runs.
 */
async function fetchUsdInr(): Promise<number> {
  const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const now = Date.now();
  const res = await fetch(
    `https://www.fbil.org.in/wasdm/refrates/fetchfiltered?fromDate=${day(now - 10 * 864e5)}&toDate=${day(now)}&authenticated=false`,
    { cache: 'no-store', signal: AbortSignal.timeout(20_000) }
  );
  if (!res.ok) throw new Error(`RBI reference rate fetch failed (${res.status})`);
  const rows = (await res.json()) as { processRunDate: string; subProdName: string; rate: number }[];
  const usd = rows
    .filter((r) => r.subProdName === 'INR / 1 USD')
    .sort((a, b) => b.processRunDate.localeCompare(a.processRunDate))[0];
  // Trust boundary: a public feed. A rate outside this band is a broken feed, not a price input.
  if (!usd || !(usd.rate > 50 && usd.rate < 200)) throw new Error('RBI reference rate missing or out of range');
  return usd.rate;
}

/**
 * Applies one full cost snapshot from gmd-quotation to PurchaseItemPrice.
 * Writes only rows whose price changed. Never touches imageUrl or metadata.
 */
export async function applyPriceSnapshot(snapshot: CostEntry[]) {
  // An empty snapshot would turn every item into "Price on request"; that is a
  // broken sender, not a real price list.
  if (snapshot.length === 0) throw new Error('Empty cost snapshot - refusing to clear every price');

  // Sheet cost wins over the pushed cost. Either fetch failing throws, so the
  // stored prices stay as they are instead of swinging back to the pushed cost.
  const [sheetRows, usdInr] = await Promise.all([fetchCostSheet(), fetchUsdInr()]);
  const sheet = sheetCosts(sheetRows, usdInr);
  if (sheet.size === 0) throw new Error('Cost sheet priced no item code - refusing to fall back to pushed costs');

  const rows = await prisma.purchaseItemPrice.findMany({ select: { id: true, itemCode: true, price: true } });
  const { updates, priced, onRequest } = planPriceUpdates(
    rows.map((r) => ({ id: r.id, itemCode: r.itemCode, price: r.price == null ? null : Number(r.price) })),
    withSheetCosts(snapshot, sheet)
  );

  // One statement, one round trip: per-row updates over Neon took minutes on the
  // first fill and the sender timed out. Raw SQL skips @updatedAt, so set it here.
  if (updates.length > 0) {
    await prisma.$executeRaw`
      UPDATE "purchase_item_prices" AS p
      SET "price" = v.price, "updatedAt" = now()
      FROM unnest(${updates.map((u) => u.id)}::text[], ${updates.map((u) => u.price)}::numeric[]) AS v(id, price)
      WHERE p."id" = v.id`;
  }

  const result = {
    total: rows.length, priced, onRequest, changed: updates.length, received: snapshot.length,
    sheetCodes: sheet.size, usdInr,
  };
  console.log('[price-sync] applied', result);
  return result;
}
