import { publishWhatsapp } from '@/lib/whatsappQueue';

/**
 * Each website form goes to its own staff WhatsApp group. The group ids are settings ("<digits>@g.us"), so a group can be
 * changed without a code change; no id = nothing is posted for that form.
 *
 *   WA_GROUP_ENQUIRY    Contact page, Get a Quote, valve enquiry, performance review
 *   WA_GROUP_COMPLAINT  Complaints
 *   WA_GROUP_AMC        Apply AMC
 *   WA_GROUP_SENDER     optional: the sender service's name of the number that posts (it must be in the groups)
 */
export type GroupStatus = 'SENT' | 'FAILED' | 'NO_GROUP';

type Post = { kind: string; subject: string; details: string };

export const groupFor = (kind: string): string | null => {
  const id = (
    kind === 'complaint' ? process.env.WA_GROUP_COMPLAINT : kind === 'amc' ? process.env.WA_GROUP_AMC : process.env.WA_GROUP_ENQUIRY
  )?.trim();
  if (!id) return null;
  if (/^\d{15,}(-\d+)?@g\.us$/.test(id) || /^\d{8,}-\d{8,}@g\.us$/.test(id)) return id;
  console.error('[group] the group id for %s is not of the form <digits>@g.us', kind);
  return null;
};

export const groupText = (row: Post) => `*${row.subject.replace(/[*\r\n]+/g, ' ').trim()}*\n\n${row.details}`;

/** Never throws: the saved enquiry is the record. A FAILED post is tried again by retryPending (lib/enquiryStore.ts). */
export async function postToGroup(row: Post): Promise<GroupStatus> {
  const to = groupFor(row.kind);
  if (!to) return 'NO_GROUP';
  const ok = await publishWhatsapp({ to }, groupText(row), '[group]', process.env.WA_GROUP_SENDER?.trim() || undefined);
  return ok ? 'SENT' : 'FAILED';
}
