import { setPriceAccessAction } from '@/app/admin/buyers/actions';
import { PRICE_VIEWS_PER_DAY } from '@/app/purchase/catalog';
import { priceDay } from '@/app/purchase/priceAccess';
import { requireAdmin } from '@/lib/auth/require-auth';
import { prisma } from '@/lib/prisma';
import type { Metadata } from 'next';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Buyers',
  robots: { index: false, follow: false },
};

const STATUS: Record<string, { text: string; badge: string }> = {
  PENDING: { text: 'Waiting', badge: 'bg-amber-100 text-amber-700' },
  APPROVED: { text: 'Approved', badge: 'bg-green-100 text-green-700' },
  REJECTED: { text: 'Not approved', badge: 'bg-slate-200 text-slate-600' },
  BLOCKED: { text: 'Blocked', badge: 'bg-red-100 text-red-700' },
};

const button = 'rounded-md px-3 py-1.5 text-xs font-bold';

/**
 * /admin/buyers - who may see prices on /purchase (ADMIN or DEVELOPER).
 *
 * A buyer appears here once they send a company GST number from /purchase. The site only checks
 * that the number is well formed, so staff check it against the company before approving.
 * Blocking an approved buyer hides prices at that buyer's very next request, and they cannot ask again.
 */
export default async function BuyersPage() {
  await requireAdmin('/admin/buyers');

  const buyers = await prisma.user.findMany({
    where: { gstStatus: { not: null } },
    orderBy: { gstSubmittedAt: 'desc' },
    select: { id: true, name: true, email: true, mobile: true, company: true, gstNumber: true, gstStatus: true, gstSubmittedAt: true },
  });
  // Waiting first; the sort is stable, so each group stays newest first.
  buyers.sort((a, b) => Number(b.gstStatus === 'PENDING') - Number(a.gstStatus === 'PENDING'));

  const gstNumbers = [...new Set(buyers.flatMap((b) => (b.gstNumber ? [b.gstNumber] : [])))];
  const [holders, views] = await Promise.all([
    prisma.user.groupBy({ by: ['gstNumber'], where: { gstNumber: { in: gstNumbers } }, _count: true }),
    prisma.priceView.groupBy({ by: ['userId'], where: { day: priceDay() }, _count: true }),
  ]);
  const accountsWith = new Map(holders.map((h) => [h.gstNumber, h._count]));
  const seenToday = new Map(views.map((v) => [v.userId, v._count]));
  // A blocked buyer can come back with another mobile number and the same GSTIN.
  const blockedGst = new Set(buyers.filter((b) => b.gstStatus === 'BLOCKED').map((b) => b.gstNumber));
  const waiting = buyers.filter((b) => b.gstStatus === 'PENDING').length;

  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-800">Buyers</h1>
          <p className="text-sm text-slate-500">
            Who may see prices on the purchase page. Check each GST number against the company before approving.
          </p>
        </div>
        {waiting > 0 && (
          <span className="rounded-full bg-amber-100 px-4 py-1.5 text-sm font-bold text-amber-700">{waiting} waiting</span>
        )}
      </div>

      {buyers.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-16 text-center">
          <p className="text-slate-500">No buyer has sent a GST number yet.</p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full min-w-180 text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-4 py-3 font-semibold">Sent</th>
                <th className="px-4 py-3 font-semibold">Company</th>
                <th className="px-4 py-3 font-semibold">GSTIN</th>
                <th className="px-4 py-3 font-semibold">Contact</th>
                <th className="px-4 py-3 font-semibold">Prices seen today</th>
                <th className="px-4 py-3 font-semibold">Status</th>
                <th className="px-4 py-3 font-semibold">Decide</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {buyers.map((b) => {
                const others = (accountsWith.get(b.gstNumber) ?? 1) - 1;
                const seen = seenToday.get(b.id) ?? 0;
                const status = STATUS[b.gstStatus ?? ''];
                return (
                  <tr key={b.id} className="align-top hover:bg-slate-50">
                    <td className="px-4 py-3 text-slate-500">
                      {b.gstSubmittedAt
                        ? new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(b.gstSubmittedAt)
                        : '-'}
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-800">{b.company ?? '-'}</td>
                    <td className="px-4 py-3 font-mono text-slate-600">
                      {b.gstNumber ?? '-'}
                      {others > 0 && (
                        <span className="mt-1 block rounded-full bg-red-100 px-2.5 py-0.5 text-center font-sans text-xs font-bold text-red-700">
                          {b.gstStatus !== 'BLOCKED' && blockedGst.has(b.gstNumber)
                            ? 'Blocked on another account'
                            : `Also on ${others} other account${others === 1 ? '' : 's'}`}
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {b.name && <span className="block">{b.name}</span>}
                      {b.mobile && (
                        <a href={`tel:${b.mobile}`} className="block hover:text-[#8a4f50]">
                          {b.mobile}
                        </a>
                      )}
                      {b.email && (
                        <a href={`mailto:${b.email}`} className="block hover:text-[#8a4f50]">
                          {b.email}
                        </a>
                      )}
                    </td>
                    <td className={`px-4 py-3 ${seen >= PRICE_VIEWS_PER_DAY ? 'font-bold text-red-700' : 'text-slate-600'}`}>
                      {seen} of {PRICE_VIEWS_PER_DAY}
                    </td>
                    <td className="px-4 py-3">
                      <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-bold ${status?.badge ?? 'bg-slate-100 text-slate-600'}`}>
                        {status?.text ?? b.gstStatus}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <form action={setPriceAccessAction} className="flex gap-2">
                        <input type="hidden" name="userId" value={b.id} />
                        <input type="hidden" name="gstNumber" value={b.gstNumber ?? ''} />
                        {b.gstStatus !== 'APPROVED' && (
                          <button type="submit" name="status" value="APPROVED" className={`${button} bg-[#8a4f50] text-white`}>
                            Approve
                          </button>
                        )}
                        {(b.gstStatus === 'PENDING' || b.gstStatus === 'APPROVED') && (
                          <button
                            type="submit"
                            name="status"
                            value={b.gstStatus === 'APPROVED' ? 'BLOCKED' : 'REJECTED'}
                            className={`${button} border border-slate-300 bg-white text-slate-700`}
                          >
                            {b.gstStatus === 'APPROVED' ? 'Block' : 'Reject'}
                          </button>
                        )}
                      </form>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
