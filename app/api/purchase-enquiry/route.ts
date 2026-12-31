import { z } from 'zod';

import { rupees } from '@/app/purchase/catalog';
import { quoteCart, resolveStockLines } from '@/app/purchase/data';
import type { Quote } from '@/app/purchase/freight';
import { getPriceAccess } from '@/app/purchase/priceAccess';
import { purchaseLinesSchema } from '@/lib/schemas/cost';
import { sendEnquiry } from '@/lib/notify';
import { prisma } from '@/lib/prisma';

/**
 * POST /api/purchase-enquiry
 *
 * Receives the item list a signed-in customer built on /purchase. The item
 * lines are re-resolved against the PurchaseItemPrice catalogue on the server, so
 * the saved description/category/stock figure is ours and not whatever the
 * browser sent. Buyer identity comes from the account, not the form.
 *
 * The list is saved as a CostRequest (same table as /cost), so the admin can
 * quote it on /admin/cost-requests and the customer can pay on /cost. The row
 * is the record; the email is best-effort on top.
 */

const enquirySchema = z.object({
  message: z.string().trim().max(2000, 'Notes must be 2000 characters or fewer').optional().default(''),
  items: purchaseLinesSchema,
  pincode: z.string().trim().max(12).optional().default(''),
});

const paise = (r: number | null) => (r == null ? null : Math.round(r * 100));

export async function POST(request: Request) {
  const { session, viewer } = await getPriceAccess();
  if (!session) {
    return Response.json({ ok: false, error: 'Please sign in to submit a request.' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Malformed request body.' }, { status: 400 });
  }

  const parsed = enquirySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { ok: false, errors: z.flattenError(parsed.error).fieldErrors },
      { status: 400 }
    );
  }

  // Never trust the client's description, stock figure or price - look each line up.
  // The saved lines are shown back on /cost, so they carry prices only for an approved buyer (getPriceAccess).
  // The delivery charge is worked out too, so sales see the same figures the buyer saw. A list over the
  // online limit arrives here as a proforma invoice request; a heavy one as a quote request.
  const { pincode } = parsed.data;
  let lines, unknown: string[];
  let quote: Quote | null = null;
  try {
    ({ lines, unknown, quote } = await quoteCart(parsed.data.items, pincode, viewer));
  } catch (err) {
    // Freight tables missing or unreadable: the request is still taken, without figures.
    console.error('Delivery charge could not be computed:', err);
    ({ lines, unknown } = await resolveStockLines(parsed.data.items, viewer));
  }
  const priced = quote?.status === 'OK' ? quote : null;
  const proforma = priced?.paymentMode === 'proforma';

  if (unknown.length > 0) {
    return Response.json(
      { ok: false, error: `Unknown item code(s): ${unknown.join(', ')}` },
      { status: 400 }
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: session.id },
    select: { name: true, email: true, company: true, gstNumber: true, contactNumber: true },
  });
  if (!user) {
    return Response.json({ ok: false, error: 'Please sign in to submit a request.' }, { status: 401 });
  }

  const name = user.name ?? user.email ?? session.mobile ?? '';
  const company = user.company ?? '';
  try {
    await prisma.costRequest.create({
      data: {
        name,
        company,
        email: user.email ?? '',
        gst: user.gstNumber ?? '',
        items: lines,
        userId: session.id,
        pincode: pincode || null,
        chargeableKg: quote?.chargeableKg || null,
        freightZone: priced?.zone ?? null,
        goodsAmount: paise(priced?.goods ?? null),
        freightAmount: paise(priced?.freight ?? null),
        gstAmount: paise(priced?.gst ?? null),
        paymentMode: proforma ? 'proforma' : 'quote',
      },
    });
  } catch (err) {
    console.error('Failed to save purchase request:', err);
    return Response.json(
      { ok: false, error: 'We could not save your request just now. Please try again.' },
      { status: 500 }
    );
  }

  const { message } = parsed.data;
  // Best-effort notification; the saved row is the record and the customer sees it on /cost.
  await sendEnquiry(
    `${proforma ? 'Proforma invoice request' : 'Stock request'}: ${lines.length} item(s) - ${company || name}`,
    [
      proforma
        ? 'The order total is above the online payment limit. Send a proforma invoice for bank transfer (NEFT/RTGS).'
        : 'New stock request from the /purchase catalogue. Quote it on /admin/cost-requests.',
      '',
      `Name:    ${name}`,
      `Company: ${company || '-'}`,
      `Email:   ${user.email ?? '-'}`,
      `Phone:   ${user.contactNumber ?? '-'}`,
      `GSTIN:   ${user.gstNumber ?? '-'}`,
      '',
      'Message:',
      message || '-',
      '',
      `Items (${lines.length}):`,
      ...lines.map(
        (l) =>
          `  ${l.itemCode}  ${l.itemName}  [${l.category}]  qty ${l.quantity} ${l.unit}  ` +
          `(in stock: ${l.inStock})${l.remarks ? `  remarks: ${l.remarks}` : ''}`
      ),
      '',
      `Delivery pincode: ${pincode || '-'}${quote?.state ? ` (${quote.state}, zone ${quote.zone})` : ''}`,
      `Chargeable weight: ${quote?.chargeableKg != null ? `${quote.chargeableKg} kg` : '-'}${quote?.reason === 'HEAVY' ? ' (heavy load: transport to be quoted)' : ''}`,
      ...(priced
        ? [
            `Goods:           ${rupees(priced.goods)}`,
            `Delivery charge: ${rupees(priced.freight!)}`,
            `GST 18%:         ${rupees(priced.gst!)}`,
            `Order total:     ${rupees(priced.total!)}`,
          ]
        : []),
      '',
      `Received: ${new Date().toISOString()}`,
    ].join('\n')
  );

  return Response.json({ ok: true, items: lines.length });
}
