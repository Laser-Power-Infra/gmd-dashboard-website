import { z } from 'zod';

const required = (label: string) =>
  z.string().trim().min(1, { message: `${label} is required` }).max(100, { message: `${label} is too long` });

// valveType/size/pressure/material are LookupOption dropdowns; the server action
// also checks each value is a live option (see lib/lookupOptions.ts).
export const costItemSchema = z.object({
  valveType: required('Valve type'),
  size: required('Size'),
  pressure: required('Pressure rating'),
  material: required('Material'),
  endConnection: required('End connection'),
  quantity: z.coerce
    .number({ message: 'Quantity is required' })
    .int({ message: 'Quantity must be a whole number' })
    .min(1, { message: 'Quantity must be at least 1' })
    .max(9999, { message: 'Quantity must be 9999 or less' }),
  remarks: z.string().trim().max(500, { message: 'Remarks must be 500 characters or fewer' }).optional().default(''),
});

export type CostItem = z.infer<typeof costItemSchema>;

/** The /purchase list as the browser sends it (Request Quote and Buy Now). Prices are never taken from here. */
const GONE = 'This item is no longer in the catalogue. Please remove it.';
const QTY = 'Quantity must be a whole number from 1 to 9,999';

export const purchaseLinesSchema = z
  .array(
    z.object({
      itemCode: z.string({ message: GONE }).trim().min(1, GONE).max(40, GONE),
      itemName: z.string({ message: GONE }).trim().min(1, GONE).max(300, GONE),
      quantity: z.coerce.number({ message: QTY }).int(QTY).min(1, QTY).max(9999, QTY),
      remarks: z.string().trim().max(500, 'Remarks must be 500 characters or fewer').optional().default(''),
    }),
    { message: 'Add at least one item to your list' }
  )
  .min(1, 'Add at least one item to your list')
  .max(50, 'Please split requests of more than 50 items');

/** A /purchase catalogue line, saved on a CostRequest by app/api/purchase-enquiry or Buy Now. */
export type PurchaseLine = {
  itemCode: string;
  itemName: string;
  unit: string;
  quantity: number;
  remarks?: string;
  /** Rupees, from PurchaseItemPrice at the time of the request. */
  unitPrice?: number | null;
};

/** One line per item for tables; rows saved before items existed hold []. */
export function costItemLines(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  return (items as (CostItem | PurchaseLine)[]).map((i) => {
    const head =
      'itemCode' in i
        ? `${i.itemCode} · ${i.itemName} · qty ${i.quantity} ${i.unit}` +
          (i.unitPrice != null ? ` @ ₹${i.unitPrice.toLocaleString('en-IN')}` : '')
        : `${i.valveType} · ${i.size} · ${i.pressure} · ${i.material} · ${i.endConnection} · qty ${i.quantity}`;
    return head + (i.remarks ? ` (${i.remarks})` : '');
  });
}

// Official GSTIN format: 2-digit state code + 10-char PAN + entity code + "Z" + check digit
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const GSTIN_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Format plus the check digit: the 15th character of a real GSTIN is worked out from the first 14
 * (mod 36), so a typo or an invented number fails. It does not prove the number is registered.
 */
export function isGstin(value: string): boolean {
  if (!GSTIN_REGEX.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = GSTIN_CHARS.indexOf(value[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return value[14] === GSTIN_CHARS[(36 - (sum % 36)) % 36];
}

export const costRequestSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, { message: 'Name is required' })
    .max(100, { message: 'Name must be 100 characters or fewer' }),
  company: z
    .string()
    .trim()
    .min(2, { message: 'Company is required' })
    .max(150, { message: 'Company must be 150 characters or fewer' }),
  email: z
    .string()
    .trim()
    .email({ message: 'Enter a valid email address' })
    .max(254, { message: 'Email must be 254 characters or fewer' }),
  gst: z
    .string()
    .trim()
    .toUpperCase()
    .regex(GSTIN_REGEX, { message: 'Enter a valid 15-character GSTIN' }),
  items: z
    .array(costItemSchema)
    .min(1, { message: 'Add at least one item' })
    .max(50, { message: 'Please split requests of more than 50 items' }),
});

export type CostRequestInput = z.input<typeof costRequestSchema>;

/** The "Verify company GST" form on /purchase, which unlocks prices: the check digit must match too. */
export const gstVerifySchema = costRequestSchema.pick({ company: true }).extend({
  gst: z
    .string()
    .trim()
    .toUpperCase()
    .refine(isGstin, { message: 'This is not a valid GSTIN. Please check each character.' }),
});

/** Field errors keyed by zod path: "name", "items" (list-level), "items.0.size", ... */
export type CostRequestFormState = {
  ok: boolean;
  errors?: Record<string, string>;
};

export function costErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.join('.');
    out[key] ??= issue.message;
  }
  return out;
}
