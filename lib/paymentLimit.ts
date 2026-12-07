/**
 * The online-payment rule, kept free of server imports so the /purchase list
 * (a client component) can decide between "Buy Now" and "Request Quote" with
 * the same rule the server enforces.
 */

/** Totals up to Rs 5,00,000 inclusive (GST and delivery included) are paid online; above that, by bank transfer. Same figure as freight_settings.online_payment_max_total_inr. */
export const ONLINE_PAYMENT_LIMIT_PAISE = 5_00_000 * 100;

export function canPayOnline(amountPaise: number | null): amountPaise is number {
  // Razorpay rejects orders under 100 paise.
  return amountPaise != null && amountPaise >= 100 && amountPaise <= ONLINE_PAYMENT_LIMIT_PAISE;
}
