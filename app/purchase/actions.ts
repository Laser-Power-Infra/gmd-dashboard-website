'use server';

import { needsOtp, rupees } from '@/app/purchase/catalog';
import { quoteCart } from '@/app/purchase/data';
import type { Quote } from '@/app/purchase/freight';
import { getCurrentUser } from '@/lib/auth/session';
import { prisma } from '@/lib/prisma';
import { canPayOnline, createOrder } from '@/lib/razorpay';
import { purchaseLinesSchema } from '@/lib/schemas/cost';

const paise = (rupeesAmount: number) => Math.round(rupeesAmount * 100);
const cleanPincode = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 12) : '');

/**
 * Live figures for the /purchase list: goods, delivery charge, GST and total, computed
 * on the server from the database (app/purchase/freight.ts). Called on every list or
 * pincode change. Prices and delivery charge are returned only to a mobile-verified
 * session (the same rule as the catalogue). null = the list itself is not valid.
 */
export async function quoteCartAction(input: unknown, pincode: unknown): Promise<Quote | null> {
  const parsed = purchaseLinesSchema.safeParse(input);
  if (!parsed.success) return null;
  const session = await getCurrentUser();
  return (await quoteCart(parsed.data, cleanPincode(pincode), !!session?.mobile)).quote;
}

const REFUSED: Record<Quote['status'], string> = {
  OK: 'Orders above the online limit are paid by bank transfer against a proforma invoice.',
  EMPTY: 'Your list is empty.',
  FIX_CART: 'Please fix the items marked in your list.',
  PINCODE_REQUIRED: 'Enter your delivery pincode.',
  PINCODE_INVALID: 'We could not find this pincode. Please check.',
  QUOTE_REQUIRED: 'This list needs a quotation. Please request a quote.',
};

/**
 * "Pay online" on the /purchase list. Everything is recomputed here from the database:
 * prices, weights, delivery charge, GST and total. `expectedPaise` is the total the buyer
 * was shown; if ours differs (a price, weight or rate changed) nothing is charged and the
 * new figures go back for the buyer to confirm.
 *
 * The list is saved as a CostRequest already QUOTED at that total, with the breakdown
 * and one Razorpay order. From here it is the /cost payment flow: confirmPayment or
 * the webhook calls markPaid, and an abandoned checkout stays payable on /cost.
 */
export async function startPurchase(input: unknown, pincode: unknown, expectedPaise: unknown): Promise<
  | { ok: true; orderId: string; amount: number; keyId: string; prefill: { name: string; email: string; contact?: string } }
  | { ok: false; message: string; needsOtp?: true; quote?: Quote }
> {
  const parsed = purchaseLinesSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Invalid list.' };

  const session = await getCurrentUser();
  // A list of only the payment-test item needs a signed-in account (the order is tied to it) but no OTP.
  const otpFree = parsed.data.every((l) => !needsOtp(l.itemCode));
  // No session (also: it ended after 1 hour idle) or no verified mobile: the browser keeps the list and asks for the OTP.
  if (!session || (!session.mobile && !otpFree)) {
    return { ok: false, needsOtp: true, message: 'Verify your mobile number to buy.' };
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  if (!keyId) return { ok: false, message: 'Online payment is not available right now. Please request a quote.' };

  let quote: Quote;
  let lines;
  try {
    ({ quote, lines } = await quoteCart(parsed.data, cleanPincode(pincode), !!session.mobile));
  } catch (err) {
    console.error('Delivery charge could not be computed:', err);
    return { ok: false, message: 'The delivery charge is not available right now. Please request a quote.' };
  }
  if (quote.status !== 'OK' || quote.paymentMode !== 'razorpay' || quote.total == null) {
    return { ok: false, quote, message: REFUSED[quote.status] };
  }
  const amount = paise(quote.total);
  if (!canPayOnline(amount)) return { ok: false, quote, message: REFUSED.OK };
  if (amount !== expectedPaise) {
    return { ok: false, quote, message: `The order total is now ${rupees(quote.total)}. Please check it and press Pay again.` };
  }

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { name: true, email: true, company: true, gstNumber: true },
  });
  if (!user) return { ok: false, needsOtp: true, message: 'Verify your mobile number to buy.' };
  const name = user.name ?? user.email ?? session.mobile ?? '';
  const email = user.email ?? '';

  const row = await prisma.costRequest.create({
    data: {
      name,
      company: user.company ?? '',
      email,
      gst: user.gstNumber ?? '',
      items: lines,
      userId: session.id,
      status: 'QUOTED',
      quotedAmount: amount,
      pincode: cleanPincode(pincode),
      freightZone: quote.zone,
      chargeableKg: quote.chargeableKg,
      goodsAmount: paise(quote.goods),
      freightAmount: paise(quote.freight!),
      gstAmount: paise(quote.gst!),
      paymentMode: 'razorpay',
    },
  });

  try {
    const orderId = await createOrder(amount, row.id, {
      requestId: row.id,
      pincode: row.pincode!,
      chargeableKg: String(quote.chargeableKg),
    });
    await prisma.costRequest.update({ where: { id: row.id }, data: { razorpayOrderId: orderId } });
    return { ok: true, orderId, amount, keyId, prefill: { name, email, ...(session.mobile ? { contact: session.mobile } : {}) } };
  } catch (err) {
    console.error('Razorpay order failed for Buy Now:', err);
    // No order means nothing to pay; drop the row rather than leave a dead QUOTED request.
    await prisma.costRequest.delete({ where: { id: row.id } }).catch(() => {});
    return { ok: false, message: 'Could not start the payment. Please try again.' };
  }
}
