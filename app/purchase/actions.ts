'use server';

import { after } from 'next/server';

import { canSendGst, needsOtp, rupees } from '@/app/purchase/catalog';
import { quoteCart } from '@/app/purchase/data';
import type { Quote } from '@/app/purchase/freight';
import { getPriceAccess } from '@/app/purchase/priceAccess';
import { sendEnquiry } from '@/lib/notify';
import { prisma } from '@/lib/prisma';
import { canPayOnline, createOrder } from '@/lib/razorpay';
import { gstVerifySchema, purchaseLinesSchema } from '@/lib/schemas/cost';

const paise = (rupeesAmount: number) => Math.round(rupeesAmount * 100);
const cleanPincode = (v: unknown) => (typeof v === 'string' ? v.trim().slice(0, 12) : '');

/**
 * Live figures for the /purchase list: goods, delivery charge, GST and total, computed
 * on the server from the database (app/purchase/freight.ts). Called on every list or
 * pincode change. Prices and delivery charge are returned only to an approved buyer
 * (getPriceAccess, the same rule as the catalogue). null = the list itself is not valid.
 */
export async function quoteCartAction(input: unknown, pincode: unknown): Promise<Quote | null> {
  const parsed = purchaseLinesSchema.safeParse(input);
  if (!parsed.success) return null;
  const { viewer } = await getPriceAccess();
  return (await quoteCart(parsed.data, cleanPincode(pincode), viewer)).quote;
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

  const { session, access, viewer } = await getPriceAccess();
  // A list of only the payment-test item needs a signed-in account (the order is tied to it) but no OTP and no GST.
  const otpFree = parsed.data.every((l) => !needsOtp(l.itemCode));
  // No session (also: it ended after 1 hour idle) or no verified mobile: the browser keeps the list and asks for the OTP.
  if (!session || (access === 'NO_MOBILE' && !otpFree)) {
    return { ok: false, needsOtp: true, message: 'Verify your mobile number to buy.' };
  }
  // Mobile verified but the company GST is not approved: an OTP would not help, so the buyer is told what is missing.
  if (access !== 'APPROVED' && !otpFree) {
    return { ok: false, message: 'Your company GST must be approved before you can buy.' };
  }
  const keyId = process.env.RAZORPAY_KEY_ID;
  if (!keyId) return { ok: false, message: 'Online payment is not available right now. Please request a quote.' };

  let quote: Quote;
  let lines;
  try {
    ({ quote, lines } = await quoteCart(parsed.data, cleanPincode(pincode), viewer));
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

/**
 * For the sign-in page, right after signing in: what to start the GST form with when this buyer should be
 * asked for their company GST next. null = do not ask (staff, no verified mobile, or already sent/approved/blocked).
 */
export async function gstToAsk(): Promise<{ company: string; gst: string; rejected: boolean } | null> {
  const { session, access, company, gstNumber } = await getPriceAccess();
  if (session?.role !== 'USER' || !canSendGst(access)) return null;
  return { company, gst: gstNumber, rejected: access === 'REJECTED' };
}

/**
 * "Verify company GST" on /purchase and on the sign-in page. Saves the company and GSTIN on the signed-in
 * account and puts it in the staff queue at /admin/buyers. Nothing unlocks here: prices show only once staff approve.
 */
export async function submitGst(input: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
  const parsed = gstVerifySchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0]?.message ?? 'Please check the details.' };

  const { session, access, company: savedCompany, gstNumber: savedGst } = await getPriceAccess();
  if (!session || access === 'NO_MOBILE') return { ok: false, message: 'Verify your mobile number first.' };
  // An approval belongs to the number it was given for, so an approved account cannot swap its GSTIN here.
  if (access === 'APPROVED') return { ok: false, message: 'Your company GST is already approved.' };
  // Staff cut this account off: sending the GST again must not put it back in the queue.
  if (access === 'BLOCKED') return { ok: false, message: 'Prices are not available for this account. Please contact us.' };
  const { company, gst } = parsed.data;
  // Sent again unchanged while waiting: nothing new for staff to look at.
  if (access === 'PENDING' && company === savedCompany && gst === savedGst) return { ok: true };

  const user = await prisma.user.update({
    where: { id: session.id },
    data: { company, gstNumber: gst, gstStatus: 'PENDING', gstSubmittedAt: new Date() },
    select: { name: true, mobile: true, email: true },
  });
  // The saved row is the request; the mail only tells staff it is there, so it does not hold up the reply.
  after(async () => {
    const others = await prisma.user.count({ where: { gstNumber: gst, id: { not: session.id } } });
    await sendEnquiry(
      `Price access request: ${company}`,
      [
        'A buyer on /purchase asked to see prices. Approve or reject at /admin/buyers.',
        '',
        `Company: ${company}`,
        `GSTIN:   ${gst}${others > 0 ? ` (already on ${others} other account${others === 1 ? '' : 's'})` : ''}`,
        `Name:    ${user.name ?? '-'}`,
        `Mobile:  ${user.mobile ?? '-'}`,
        `Email:   ${user.email ?? '-'}`,
      ].join('\n')
    );
  });
  return { ok: true };
}
