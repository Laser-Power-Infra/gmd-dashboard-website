import { createHmac, timingSafeEqual } from 'node:crypto';
import { rupees } from '@/app/purchase/catalog';
import { prisma } from '@/lib/prisma';
import { sendEnquiry } from '@/lib/notify';
import { costItemLines } from '@/lib/schemas/cost';
import { unmatchedReason } from '@/lib/unmatchedPayment';

/**
 * Razorpay, with plain fetch + node crypto - no SDK.
 *
 *   RAZORPAY_KEY_ID          public key id (sent to the browser as a prop)
 *   RAZORPAY_KEY_SECRET      signs orders and checkout callbacks; server only
 *   RAZORPAY_WEBHOOK_SECRET  signs webhook bodies; server only
 *
 * The amount is always the paise stored on the CostRequest, never anything
 * the browser sends.
 */

const ENDPOINT = 'https://api.razorpay.com/v1/orders';

export { ONLINE_PAYMENT_LIMIT_PAISE, canPayOnline } from '@/lib/paymentLimit';

export function formatRupees(paise: number): string {
  return rupees(paise / 100);
}

export function missingRazorpayConfig(): string[] {
  return [
    !process.env.RAZORPAY_KEY_ID && 'RAZORPAY_KEY_ID',
    !process.env.RAZORPAY_KEY_SECRET && 'RAZORPAY_KEY_SECRET',
    !process.env.RAZORPAY_WEBHOOK_SECRET && 'RAZORPAY_WEBHOOK_SECRET',
  ].filter((name): name is string => Boolean(name));
}

/** Creates a Razorpay order and returns its id. Throws on any failure. `notes` show on the Razorpay dashboard for reconciliation. */
export async function createOrder(amountPaise: number, receipt: string, notes?: Record<string, string>): Promise<string> {
  const keyId = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!keyId || !secret) throw new Error('Razorpay is not configured');

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ amount: amountPaise, currency: 'INR', receipt, ...(notes ? { notes } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`Razorpay order failed: ${response.status} ${await response.text().catch(() => '')}`);
  const order = (await response.json()) as { id?: string };
  if (!order.id) throw new Error('Razorpay order response had no id');
  return order.id;
}

function hmacMatches(secret: string | undefined, payload: string, signature: string | null): boolean {
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(payload).digest('hex'));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Checkout handler callback: signature = HMAC(order_id|payment_id, key secret). */
export function verifyPaymentSignature(orderId: string, paymentId: string, signature: string): boolean {
  return hmacMatches(process.env.RAZORPAY_KEY_SECRET, `${orderId}|${paymentId}`, signature);
}

/** Webhook: X-Razorpay-Signature = HMAC(raw body, webhook secret). */
export function verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
  return hmacMatches(process.env.RAZORPAY_WEBHOOK_SECRET, rawBody, signature);
}

/**
 * Marks the request behind a Razorpay order as paid. Idempotent: the checkout
 * callback and the webhook both call it, only the first one emails.
 * `amountPaise` (the webhook knows it): a payment of any other amount than the stored total is not accepted.
 *
 * A payment that fits no order (the quote was changed while the checkout was open, or the amount differs) is money
 * received with no order marked: the team is alerted. 'alert-failed' = it could not be, so the webhook asks for a retry.
 */
export async function markPaid(orderId: string, paymentId: string, amountPaise?: number): Promise<'paid' | 'already-paid' | 'alerted' | 'alert-failed'> {
  const { count } = await prisma.costRequest.updateMany({
    where: { razorpayOrderId: orderId, status: { not: 'PAID' }, ...(amountPaise == null ? {} : { quotedAmount: amountPaise }) },
    data: { status: 'PAID', razorpayPaymentId: paymentId, paidAt: new Date() },
  });
  if (count === 0) {
    const row = await prisma.costRequest.findUnique({
      where: { razorpayOrderId: orderId },
      select: { id: true, company: true, status: true, quotedAmount: true, razorpayPaymentId: true },
    });
    const reason = unmatchedReason(row, paymentId, amountPaise);
    // Already paid is normal: callback and webhook both arrive.
    if (!reason) return 'already-paid';
    console.error(`Razorpay payment ${paymentId} on order ${orderId}: ${reason}`);
    const sent = await sendEnquiry(
      `Payment received without an order: ${amountPaise == null ? paymentId : formatRupees(amountPaise)}`,
      [
        'Money came in on Razorpay, but no order was marked as paid. Please check it on the Razorpay dashboard and contact the customer.',
        '',
        `  Reason:     ${reason}`,
        ...(amountPaise == null ? [] : [`  Amount:     ${formatRupees(amountPaise)}`]),
        `  Payment id: ${paymentId}`,
        `  Order id:   ${orderId}`,
        ...(row ? [`  Request id: ${row.id} (${row.company})`] : []),
      ].join('\n')
    );
    return sent.ok ? 'alerted' : 'alert-failed';
  }

  const row = await prisma.costRequest.findUnique({ where: { razorpayOrderId: orderId } });
  if (row) {
    const items = costItemLines(row.items);
    await sendEnquiry(
      `Order confirmed: ${formatRupees(row.quotedAmount ?? 0)} paid - ${row.company}`,
      [
        'This order is confirmed. The customer paid the quoted amount online via Razorpay.',
        '',
        'Customer',
        `  Full name: ${row.name}`,
        `  Company:   ${row.company}`,
        `  Email:     ${row.email}`,
        `  GSTIN:     ${row.gst}`,
        '',
        `Items (${items.length})`,
        ...items.map((line, n) => `  ${n + 1}. ${line}`),
        '',
        ...(row.freightAmount == null
          ? []
          : [
              'Order total',
              `  Goods:           ${formatRupees(row.goodsAmount ?? 0)}`,
              `  Delivery charge: ${formatRupees(row.freightAmount)} (${row.chargeableKg} kg to pincode ${row.pincode}, zone ${row.freightZone})`,
              `  GST 18%:         ${formatRupees(row.gstAmount ?? 0)}`,
              '',
            ]),
        'Payment',
        `  Amount:     ${formatRupees(row.quotedAmount ?? 0)}`,
        `  Payment id: ${paymentId}`,
        `  Order id:   ${orderId}`,
        `  Request id: ${row.id}`,
        `  Paid:       ${new Date().toISOString()}`,
      ].join('\n')
    );
  }
  return 'paid';
}
