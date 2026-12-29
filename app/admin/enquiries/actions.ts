'use server';

import { revalidatePath } from 'next/cache';

import { requireAdmin } from '@/lib/auth/require-auth';
import { retryPending } from '@/lib/enquiryStore';

/** The "Send again" button: mails and group posts of the last 14 days that did not get out. */
export async function sendAgainAction() {
  await requireAdmin('/admin/enquiries');
  await retryPending(25);
  revalidatePath('/admin/enquiries');
}
