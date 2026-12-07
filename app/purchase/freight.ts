/**
 * Delivery charge (freight) for a /purchase cart - Puja's developer guide of 7-Dec-2026, section 3.
 * One cart = one shipment from the Kharagpur factory, charged on the combined weight.
 *
 * Pure: no database, no React, no `@/` aliases, so scripts/check-freight.mjs runs the
 * guide's acceptance tests against it under plain node. Rates, zones and thresholds
 * arrive as a FreightConfig (loaded from the freight tables by app/purchase/data.ts).
 */

export type FreightConfig = {
  packingFactor: number;
  gstRate: number;
  /** Recovers the Razorpay fee; already inside item prices, applied here to freight. */
  razorpayMultiplier: number;
  /** Rupees. Order totals up to and including this are paid online; above it by proforma invoice. */
  onlineLimit: number;
  heavyCartKg: number;
  heavyUnitKg: number;
  zones: Record<string, { name: string; ratePerKg: number; minCharge: number }>;
  /** 2-digit pincode prefixes plus 3-digit overrides. */
  prefixes: Record<string, { zone: string; state: string }>;
};

const SETTING_KEYS = ['packing_factor', 'gst_rate', 'razorpay_multiplier', 'online_limit', 'heavy_cart_kg', 'heavy_unit_kg'] as const;

export type FreightRows = {
  settings: { key: string; value: number }[];
  zones: { zone: string; name: string; ratePerKg: number; minCharge: number }[];
  prefixes: { prefix: string; prefixLen: number; state: string; zone: string }[];
};

/** The shape of prisma/seeds/freight_config.json, as far as the tables need it. */
type FreightJson = {
  packing_factor: number;
  gst_rate: number;
  razorpay_multiplier: number;
  online_payment_max_total_inr: number;
  heavy_rule: { cart_chargeable_kg_over: number; single_unit_kg_over: number };
  rate_card: Record<string, { name: string; rate_per_kg: number; min_charge: number }>;
  pincode_prefix2_zone: Record<string, { zone: string; state: string }>;
  pincode_prefix3_overrides: Record<string, { zone: string; state: string }>;
};

/** freight_config.json -> the rows of the three freight tables (used by the seed script). */
export function freightRows(json: FreightJson): FreightRows {
  return {
    settings: [
      { key: 'packing_factor', value: json.packing_factor },
      { key: 'gst_rate', value: json.gst_rate },
      { key: 'razorpay_multiplier', value: json.razorpay_multiplier },
      { key: 'online_limit', value: json.online_payment_max_total_inr },
      { key: 'heavy_cart_kg', value: json.heavy_rule.cart_chargeable_kg_over },
      { key: 'heavy_unit_kg', value: json.heavy_rule.single_unit_kg_over },
    ],
    zones: Object.entries(json.rate_card).map(([zone, z]) => ({ zone, name: z.name, ratePerKg: z.rate_per_kg, minCharge: z.min_charge })),
    prefixes: Object.entries({ ...json.pincode_prefix2_zone, ...json.pincode_prefix3_overrides }).map(([prefix, p]) => ({
      prefix,
      prefixLen: prefix.length,
      state: p.state,
      zone: p.zone,
    })),
  };
}

/** Table rows -> config. Throws on a missing or non-positive setting: a silent default would mis-charge. */
export function freightConfig(rows: FreightRows): FreightConfig {
  const s = new Map(rows.settings.map((r) => [r.key, Number(r.value)]));
  for (const k of SETTING_KEYS) {
    if (!(s.get(k)! > 0)) throw new Error(`Freight setting "${k}" is missing - run scripts/seed-freight.mjs`);
  }
  if (rows.zones.length === 0 || rows.prefixes.length === 0) throw new Error('Freight zones are missing - run scripts/seed-freight.mjs');
  return {
    packingFactor: s.get('packing_factor')!,
    gstRate: s.get('gst_rate')!,
    razorpayMultiplier: s.get('razorpay_multiplier')!,
    onlineLimit: s.get('online_limit')!,
    heavyCartKg: s.get('heavy_cart_kg')!,
    heavyUnitKg: s.get('heavy_unit_kg')!,
    zones: Object.fromEntries(rows.zones.map((z) => [z.zone, { name: z.name, ratePerKg: Number(z.ratePerKg), minCharge: Number(z.minCharge) }])),
    prefixes: Object.fromEntries(rows.prefixes.map((p) => [p.prefix, { zone: p.zone, state: p.state }])),
  };
}

/** Zone for a pincode: first 3 digits (overrides) else first 2. null = not a pincode we can deliver to. */
export function zoneForPincode(cfg: FreightConfig, pincode: string): { zone: string; state: string } | null {
  if (!/^[1-9]\d{5}$/.test(pincode)) return null;
  const hit = cfg.prefixes[pincode.slice(0, 3)] ?? cfg.prefixes[pincode.slice(0, 2)];
  return hit && cfg.zones[hit.zone] ? hit : null;
}

export type CartLine = {
  code: string;
  qty: number;
  /** null = no such item in the catalogue. */
  item: { price: number | null; unitWeightKg: number | null; stockQty: number | null } | null;
};

export type LineError = { line: number; code: string; error: 'UNKNOWN_ITEM' | 'BAD_QTY' | 'EXCEEDS_STOCK'; stock?: number };

export type Quote = {
  status: 'OK' | 'PINCODE_REQUIRED' | 'PINCODE_INVALID' | 'QUOTE_REQUIRED' | 'FIX_CART' | 'EMPTY';
  /** Why a quote is needed: HEAVY load, an item with NO_PRICE shown, or an item with NO_WEIGHT on file. */
  reason: 'HEAVY' | 'NO_PRICE' | 'NO_WEIGHT' | null;
  zone: string | null;
  state: string | null;
  chargeableKg: number;
  goods: number;
  freight: number | null;
  taxable: number | null;
  gst: number | null;
  total: number | null;
  paymentMode: 'razorpay' | 'proforma' | 'quote' | null;
  errors: LineError[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The whole calculation, in the guide's step order. All money in rupees, rounded to
 * 2 decimals at each step so the cart, the saved order and the Razorpay amount agree to the paisa.
 */
export function computeCart(cfg: FreightConfig, lines: CartLine[], pincode: string): Quote {
  const quote: Quote = {
    status: 'EMPTY', reason: null, zone: null, state: null, chargeableKg: 0, goods: 0,
    freight: null, taxable: null, gst: null, total: null, paymentMode: null, errors: [],
  };
  if (lines.length === 0) return quote;

  // 1. Every line must be a real item, a whole quantity of at least 1, and within stock.
  lines.forEach((l, line) => {
    if (!l.item) quote.errors.push({ line, code: l.code, error: 'UNKNOWN_ITEM' });
    else if (!Number.isInteger(l.qty) || l.qty < 1) quote.errors.push({ line, code: l.code, error: 'BAD_QTY' });
    else if (l.item.stockQty != null && l.qty > l.item.stockQty) {
      quote.errors.push({ line, code: l.code, error: 'EXCEEDS_STOCK', stock: l.item.stockQty });
    }
  });
  if (quote.errors.length) return { ...quote, status: 'FIX_CART' };

  // An item whose price is not shown (price on request, or hidden from this session) is quoted, never auto-priced.
  if (lines.some((l) => l.item!.price == null)) return { ...quote, status: 'QUOTE_REQUIRED', reason: 'NO_PRICE', paymentMode: 'quote' };

  // 2. Goods: ex-GST, Razorpay fee already inside the price.
  quote.goods = r2(lines.reduce((sum, l) => sum + r2(l.qty * l.item!.price!), 0));

  // A missing weight is never treated as 0 kg.
  if (lines.some((l) => !(l.item!.unitWeightKg! > 0))) return { ...quote, status: 'QUOTE_REQUIRED', reason: 'NO_WEIGHT', paymentMode: 'quote' };

  // 3. Chargeable weight. Rounded to 6 decimals before the ceil: 440 x 1.10 is 484.00000000000006 in floating point.
  const netKg = lines.reduce((sum, l) => sum + l.qty * l.item!.unitWeightKg!, 0);
  quote.chargeableKg = Math.ceil(Number((netKg * cfg.packingFactor).toFixed(6)));

  // 4. Heavy loads go on actuals.
  if (quote.chargeableKg > cfg.heavyCartKg || lines.some((l) => l.item!.unitWeightKg! > cfg.heavyUnitKg)) {
    return { ...quote, status: 'QUOTE_REQUIRED', reason: 'HEAVY', paymentMode: 'quote' };
  }

  // 5, 6. Pincode -> zone.
  const pin = pincode.trim();
  if (!pin) return { ...quote, status: 'PINCODE_REQUIRED' };
  const where = zoneForPincode(cfg, pin);
  if (!where) return { ...quote, status: 'PINCODE_INVALID' };
  const rate = cfg.zones[where.zone];

  // 7, 8, 9.
  const freight = r2(Math.max(rate.minCharge, rate.ratePerKg * quote.chargeableKg) * cfg.razorpayMultiplier);
  const taxable = r2(quote.goods + freight);
  const gst = r2(taxable * cfg.gstRate);
  const total = r2(taxable + gst);
  return {
    ...quote, status: 'OK', zone: where.zone, state: where.state, freight, taxable, gst, total,
    paymentMode: total <= cfg.onlineLimit ? 'razorpay' : 'proforma',
  };
}
