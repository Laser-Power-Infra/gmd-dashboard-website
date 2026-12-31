import 'server-only';

import {
  catalogWhere,
  needsOtp,
  priceShown,
  cleanItemName,
  stockKey,
  toStockItem,
  type CatalogFilters,
} from '@/app/purchase/catalog';
import { computeCart, freightConfig } from '@/app/purchase/freight';
import { claimPriceViews } from '@/app/purchase/priceAccess';
import type { Prisma } from '@/generated/prisma/client';
import { prisma } from '@/lib/prisma';

/**
 * /purchase reads PurchaseItemPrice page by page: filtering is a WHERE on the
 * specs stored in metadata, paging is OFFSET/LIMIT, and only one page of rows
 * is ever loaded.
 */

const where = (f: Omit<CatalogFilters, 'page'>) => catalogWhere(f) as Prisma.PurchaseItemPriceWhereInput;

export function countCatalog(f: Omit<CatalogFilters, 'page'>) {
  return prisma.purchaseItemPrice.count({ where: where(f) });
}

/**
 * The one place a price is released: the ids of the rows whose price may leave the server.
 * `viewer` is the id of an account approved to see prices (getPriceAccess), else null. The test item
 * is open to anyone; every other priced row needs a viewer with room left in today's limit.
 * `limited` = that limit hid at least one price here.
 */
async function openPrices(rows: { id: string; itemCode: string; finalPrice: unknown }[], viewer: string | null) {
  const priced = rows.filter((r) => priceShown(r.itemCode) && r.finalPrice != null);
  const gated = priced.filter((r) => needsOtp(r.itemCode));
  const claim = viewer && gated.length > 0 ? await claimPriceViews(viewer, gated.map((r) => r.id)) : null;
  const open = new Set(priced.filter((r) => !needsOtp(r.itemCode) || claim?.open.has(r.id)).map((r) => r.id));
  return { open, limited: claim?.limited ?? false };
}

/**
 * One page of matching items, the page clamped to the last one.
 * `viewer`: see openPrices.
 */
export async function getCatalogPage(f: CatalogFilters, pageSize: number, viewer: string | null) {
  const total = await countCatalog(f);
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(f.page, pageCount);
  const rows = await prisma.purchaseItemPrice.findMany({
    where: where(f),
    select: { id: true, itemCode: true, itemName: true, imageUrl: true, metadata: true, finalPrice: true },
    orderBy: { id: 'asc' }, // cuids are time-ordered, so this is the original sheet order
    skip: (page - 1) * pageSize,
    take: pageSize,
  });
  // Not open to this visitor: the price is dropped here, on the server, so it never reaches the browser.
  const { open, limited } = await openPrices(rows, viewer);
  const items = rows.map(({ id, finalPrice, ...r }) => toStockItem({ ...r, price: open.has(id) ? finalPrice : null }));
  return { items, total, page, pageCount, limited };
}

/**
 * Dropdown values and catalogue size, straight from the stored specs. Not
 * cached: four DISTINCTs over ~900 rows are cheap, and a cache would keep
 * serving stale options after items are added or re-specced.
 */
export async function getCatalogOptions() {
  // Keys are fixed literals below, never user input.
  const distinct = (key: string, order = key) =>
    prisma.$queryRawUnsafe<{ v: string }[]>(
      `SELECT v FROM (SELECT DISTINCT metadata->>'${key}' AS v, metadata->>'${order}' AS o FROM purchase_item_prices) t
       WHERE v IS NOT NULL ORDER BY ${order === key ? 'v' : 'o::numeric'}`
    );
  const [types, sizes, pns, mocs, catalogSize] = await Promise.all([
    distinct('type'),
    distinct('size', 'sizeMm'),
    distinct('pressure'),
    distinct('moc'),
    prisma.purchaseItemPrice.count(),
  ]);
  const vals = (r: { v: string }[]) => [...new Set(r.map((x) => x.v))];
  return { types: vals(types), sizes: vals(sizes), pns: vals(pns), mocs: vals(mocs), catalogSize };
}

export type StockLineInput = { itemCode: string; itemName: string; quantity: number; remarks: string };

/**
 * Re-resolves submitted list lines against PurchaseItemPrice (only those rows,
 * max 50). Name, category, unit, stock figure and unit price come from the
 * database, never from the browser. `unknown` lists codes with no match.
 * `viewer`: see openPrices.
 */
export async function resolveStockLines(input: StockLineInput[], viewer: string | null) {
  const rows = await prisma.purchaseItemPrice.findMany({
    where: {
      OR: input.map((l) => ({
        itemCode: l.itemCode,
        itemName: { equals: cleanItemName(l.itemName), mode: 'insensitive' as const },
      })),
    },
    select: { id: true, itemCode: true, itemName: true, metadata: true, finalPrice: true, unitWeightKg: true },
  });
  const { open } = await openPrices(rows, viewer);
  const byKey = new Map(rows.map((r) => [stockKey(r.itemCode, r.itemName), r]));

  const lines = [];
  const unknown: string[] = [];
  for (const line of input) {
    const row = byKey.get(stockKey(line.itemCode, cleanItemName(line.itemName)));
    if (!row) {
      unknown.push(line.itemCode);
      continue;
    }
    const m = row.metadata as { category?: string; unit?: string; rowCount?: number; stockQty?: number };
    lines.push({
      /** kg per unit, kept on the saved order so it does not change when weights are corrected later. */
      unitWeightKg: row.unitWeightKg == null ? null : Number(row.unitWeightKg),
      /** Most that can be ordered (stock actuators); null = no cap. Written by scripts/seed-final-prices.mjs. */
      stockQty: typeof m.stockQty === 'number' ? m.stockQty : null,
      itemCode: row.itemCode,
      itemName: row.itemName,
      category: m.category ?? '',
      unit: m.unit ?? '',
      inStock: m.rowCount ?? 1,
      quantity: line.quantity,
      remarks: line.remarks,
      /** Rupees from the DB; the Buy Now total is built from this, never from the browser. */
      unitPrice: open.has(row.id) ? Number(row.finalPrice) : null,
    });
  }
  return { lines, unknown };
}

/** Rates, zones and thresholds from the freight tables. Throws if they were never seeded. */
async function loadFreightConfig() {
  const [settings, zones, prefixes] = await Promise.all([
    prisma.freightSetting.findMany(),
    prisma.freightZone.findMany(),
    prisma.pincodeZone.findMany(),
  ]);
  return freightConfig({
    settings: settings.map((s) => ({ key: s.key, value: Number(s.value) })),
    zones: zones.map((z) => ({ zone: z.zone, name: z.name, ratePerKg: Number(z.ratePerKg), minCharge: Number(z.minCharge) })),
    prefixes,
  });
}

/**
 * Goods, delivery charge, GST and total for a list, all from the database.
 * `viewer`: see openPrices. Without one the priced items come back as NO_PRICE, so no price or
 * delivery charge leaves the server.
 * `lines` are the resolved lines to save on an order.
 */
export async function quoteCart(input: StockLineInput[], pincode: string, viewer: string | null) {
  const [{ lines, unknown }, cfg] = await Promise.all([resolveStockLines(input, viewer), loadFreightConfig()]);
  const byKey = new Map(lines.map((l) => [stockKey(l.itemCode, l.itemName), l]));
  const seen = new Set<string>();
  const quote = computeCart(
    cfg,
    input.map((l) => {
      const key = stockKey(l.itemCode, cleanItemName(l.itemName));
      // A repeated line is refused (the list cannot produce one): two lines would each pass the stock cap.
      const row = seen.has(key) ? undefined : byKey.get(key);
      seen.add(key);
      return {
        code: l.itemCode,
        qty: l.quantity,
        item: row ? { price: row.unitPrice, unitWeightKg: row.unitWeightKg, stockQty: row.stockQty } : null,
      };
    }),
    pincode
  );
  return { quote, lines, unknown };
}

export type TypeTile ={ type: string; count: number; image: string | null };

/**
 * One entry per item type for the /purchase "Valve type" filter: how many
 * are in stock and one photo to show (null for types without photos, such as spares).
 */
export async function getTypeShowcase(): Promise<TypeTile[]> {
  const rows = await prisma.$queryRaw<{ type: string | null; count: number; image: string | null }[]>`
    SELECT metadata->>'type' AS type,
           count(*)::int AS count,
           (array_agg("imageUrl" ORDER BY id) FILTER (WHERE "imageUrl" IS NOT NULL))[1] AS image
    FROM purchase_item_prices
    GROUP BY 1
    ORDER BY count DESC`;
  return rows.filter((r): r is TypeTile => r.type !== null);
}
