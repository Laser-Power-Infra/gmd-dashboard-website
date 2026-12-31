'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';

import { SITE_URL } from '@/components/seo/JsonLd';
import { requireAdmin } from '@/lib/auth/require-auth';
import { prisma } from '@/lib/prisma';
import { publishWhatsapp } from '@/lib/whatsappQueue';

const decisionSchema = z.object({
  userId: z.string().min(1),
  gstNumber: z.string().min(1),
  status: z.enum(['APPROVED', 'REJECTED', 'BLOCKED']),
});

const TEXT = {
  APPROVED: `Your company GST is approved. You can now see prices and order at ${SITE_URL}/purchase - GM Dalui & Sons`,
  REJECTED: `We could not approve the GST number you sent at ${SITE_URL}/purchase. Please check it and send it again, or contact us. - GM Dalui & Sons`,
};

/**
 * Approve / Reject / Block on /admin/buyers. It takes effect at the buyer's next request, because
 * the price rule reads the user row every time (app/purchase/priceAccess.ts). A rejected buyer may
 * send the GST again; a blocked one may not, and stays blocked until staff approve it here.
 */
export async function setPriceAccessAction(formData: FormData) {
  const staff = await requireAdmin('/admin/buyers');
  revalidatePath('/admin/buyers');
  const parsed = decisionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return;
  const { userId, gstNumber, status } = parsed.data;

  const buyer = await prisma.user.findUnique({ where: { id: userId }, select: { gstStatus: true, mobile: true } });
  if (!buyer?.gstStatus || buyer.gstStatus === status) return;
  // Only the number staff were looking at is decided: if the buyer sent another one meanwhile,
  // nothing is written and the refreshed page shows the new number.
  const { count } = await prisma.user.updateMany({
    where: { id: userId, gstNumber, gstStatus: buyer.gstStatus },
    data: { gstStatus: status },
  });
  if (count !== 1) return;
  console.log('[price-access] %s set %s (%s) to %s', staff.email ?? staff.id, userId, gstNumber, status);

  // The buyer hears about a decision on their request. A block is not announced to the account.
  if (buyer.mobile && status !== 'BLOCKED') {
    await publishWhatsapp({ to: `91${buyer.mobile}` }, TEXT[status], '[price-access]');
  }
}
