import { prisma } from '@/lib/prisma';
import { postToGroup, type GroupStatus } from '@/lib/enquiryGroup';
import { sendEnquiry, type NotifyResult } from '@/lib/notify';

/**
 * The one inbound path for every enquiry on this site - the mirror of
 * lib/notify.ts, which is the one outbound path.
 *
 * The row is the record of the enquiry; mail is best-effort on top. The row is
 * written *before* the send is attempted, so a crash or timeout inside the mail
 * provider cannot lose the enquiry, and `mailed` tells /admin/enquiries which
 * rows still need chasing by hand.
 *
 * `subject` and `details` are the same strings the email carries, so the admin
 * list and the mailbox show one enquiry in one format.
 */

export type EnquiryRow = {
  kind: 'quote' | 'valve' | 'purchase' | 'review' | 'contact' | 'complaint' | 'amc';
  name: string;
  company: string;
  email: string;
  phone: string;
  message: string;
  subject: string;
  details: string;
};

/** The mailbox has its own rule that posts mails with "complaint" in the subject to the group; ours is posted already. */
const mailSubject = (row: { kind: string; subject: string }) =>
  row.kind === 'complaint' ? row.subject.replace(/complaint/gi, 'Customer issue') : row.subject;

export async function recordEnquiry(row: EnquiryRow): Promise<{ saved: boolean; sent: NotifyResult }> {
  let id: string | null = null;
  try {
    id = (await prisma.enquiry.create({ data: row })).id;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    console.error(
      '[enquiry] NOT SAVED - %s. Mail is the only remaining path; full enquiry below:\n%s\n%s',
      detail,
      row.subject,
      row.details
    );
  }

  // sendEnquiry logs the full enquiry itself whenever it fails.
  const [sent, groupStatus]: [NotifyResult, GroupStatus] = await Promise.all([
    sendEnquiry(mailSubject(row), row.details),
    postToGroup(row),
  ]);

  if (id !== null) {
    try {
      await prisma.enquiry.update({ where: { id }, data: { groupStatus, ...(sent.ok ? { mailed: true } : {}) } });
    } catch (err) {
      // The enquiry is safe; only the "needs chasing" flags are stale.
      console.error('[enquiry] %s was saved, but its mail / group flags could not be written:', id, err);
    }
  }

  return { saved: id !== null, sent };
}

/**
 * Sends again what did not get out in the last 14 days: the mail, the group post, or both. Runs after each new enquiry,
 * so a short outage of the mail or WhatsApp service heals by itself. Older rows (no groupStatus) are left alone.
 */
export async function retryPending(limit = 10): Promise<number> {
  const rows = await prisma.enquiry.findMany({
    where: {
      groupStatus: { not: null },
      createdAt: { gte: new Date(Date.now() - 14 * 86_400_000), lt: new Date(Date.now() - 5 * 60_000) },
      OR: [{ mailed: false }, { groupStatus: 'FAILED' }],
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  let sent = 0;
  for (const row of rows) {
    // Claimed first, so two runs at the same time never send the same thing twice.
    const mail = !row.mailed;
    const group = row.groupStatus === 'FAILED';
    const claim = await prisma.enquiry.updateMany({
      where: { id: row.id, mailed: row.mailed, groupStatus: row.groupStatus },
      data: { mailed: true, ...(group ? { groupStatus: 'SENT' } : {}) },
    });
    if (!claim.count) continue;
    const mailOk = !mail || (await sendEnquiry(mailSubject(row), row.details)).ok;
    const groupStatus = group ? await postToGroup(row) : row.groupStatus;
    if (!mailOk || groupStatus !== 'SENT') {
      await prisma.enquiry.update({ where: { id: row.id }, data: { mailed: mailOk, groupStatus } });
    }
    if (!mailOk || groupStatus === 'FAILED') break; // still down: the rest wait for the next run
    sent++;
  }
  return sent;
}
