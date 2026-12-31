import 'server-only';

import { after } from 'next/server';

import { PRICE_VIEWS_PER_DAY, allowPriceViews, priceAccess } from '@/app/purchase/catalog';
import { getCurrentUser } from '@/lib/auth/session';
import { sendEnquiry } from '@/lib/notify';
import { prisma } from '@/lib/prisma';

/**
 * Server side of the price rule in app/purchase/catalog.ts (priceAccess, allowPriceViews). Every place
 * that hands out a price goes through here: the catalogue, the list total, quote requests and payment.
 */

/**
 * Where the visitor stands, read from the user row on every call. The session token only changes at
 * the next sign-in, so a status kept there could not be taken back from an account already signed in.
 * `viewer` is the account id when prices may be sent, else null. `session` is null when the account is gone.
 */
export async function getPriceAccess() {
  const session = await getCurrentUser();
  const user = session
    ? await prisma.user.findUnique({
        where: { id: session.id },
        select: { mobile: true, gstStatus: true, company: true, gstNumber: true },
      })
    : null;
  const access = priceAccess(user);
  return {
    session: user ? session : null,
    access,
    viewer: session && access === 'APPROVED' ? session.id : null,
    company: user?.company ?? '',
    gstNumber: user?.gstNumber ?? '',
  };
}

/** Today's date in India, as the DATE the daily limit is keyed on. */
export const priceDay = () => new Date(new Date(Date.now() + 5.5 * 60 * 60_000).toISOString().slice(0, 10));

/**
 * Counts these items (PurchaseItemPrice ids) against the account's daily limit. `open` = the ids
 * whose price may be sent; `limited` = the limit held some back. If the count cannot be written,
 * no price is sent.
 */
export async function claimPriceViews(userId: string, itemIds: string[]): Promise<{ open: Set<string>; limited: boolean }> {
  const day = priceDay();
  const wanted = new Set(itemIds);
  let claim: { open: Set<string>; reachedLimit: boolean };
  try {
    // Everything asked for was already counted today (the list re-prices on every quantity change): nothing to write.
    const known = await prisma.priceView.count({ where: { userId, day, itemId: { in: itemIds } } });
    if (known === wanted.size) return { open: wanted, limited: false };
    claim = await prisma.$transaction(async (tx) => {
      // One request at a time per account: requests sent in parallel would all read the same count and all pass.
      await tx.$queryRaw`SELECT 1 FROM "users" WHERE "id" = ${userId} FOR UPDATE`;
      const seen = await tx.priceView.findMany({ where: { userId, day, itemId: { in: itemIds } }, select: { itemId: true } });
      const used = await tx.priceView.count({ where: { userId, day } });
      const { open, fresh } = allowPriceViews(itemIds, new Set(seen.map((v) => v.itemId)), used);
      if (fresh.length > 0) await tx.priceView.createMany({ data: fresh.map((itemId) => ({ userId, day, itemId })) });
      return { open, reachedLimit: used < PRICE_VIEWS_PER_DAY && used + fresh.length >= PRICE_VIEWS_PER_DAY };
    });
  } catch (err) {
    console.error('[price-access] views of %s could not be counted, so no price was sent:', userId, err);
    return { open: new Set(), limited: false };
  }
  if (claim.reachedLimit) after(() => alertLimitReached(userId));
  return { open: claim.open, limited: claim.open.size < wanted.size };
}

/** Tells staff, once a day per account, that it used up its allowance. A buyer browsing normally rarely does. */
async function alertLimitReached(userId: string) {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, company: true, gstNumber: true, mobile: true, email: true },
  });
  await sendEnquiry(
    `Price limit reached: ${u?.company || u?.mobile || userId}`,
    [
      `This account has seen the prices of ${PRICE_VIEWS_PER_DAY} different items today, which is the daily limit.`,
      'It sees no new prices until tomorrow. If this looks like copying, block it at /admin/buyers.',
      '',
      `Company: ${u?.company ?? '-'}`,
      `GSTIN:   ${u?.gstNumber ?? '-'}`,
      `Name:    ${u?.name ?? '-'}`,
      `Mobile:  ${u?.mobile ?? '-'}`,
      `Email:   ${u?.email ?? '-'}`,
    ].join('\n')
  );
}
