'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import { submitGst } from '@/app/purchase/actions';
import { field, label, primary } from '@/components/auth/MobileOtpForm';
import { gstVerifySchema } from '@/lib/schemas/cost';

/**
 * Company name and GSTIN, sent to the staff queue (submitGst). `account` is what the account already
 * holds. `onSent` runs once the request is saved; prices show only after staff approve it.
 */
export default function GstForm({ account, onSent }: { account: { company: string; gst: string }; onSent: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    // Checked here so a typo is caught at once; submitGst checks again on the server.
    const parsed = gstVerifySchema.safeParse({ company: String(form.get('company') ?? ''), gst: String(form.get('gst') ?? '') });
    if (!parsed.success) return setError(parsed.error.issues[0].message);
    setPending(true);
    setError(null);
    const res = await submitGst(parsed.data).catch(() => ({ ok: false as const, message: 'We could not send this just now. Please try again.' }));
    setPending(false);
    if (!res.ok) return setError(res.message);
    onSent();
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="gst-company" className={label}>
          Company name
        </label>
        <input
          id="gst-company"
          name="company"
          autoComplete="organization"
          maxLength={150}
          defaultValue={account.company}
          placeholder="As on your GST certificate"
          className={field}
        />
      </div>
      <div>
        <label htmlFor="gst-number" className={label}>
          GST number
        </label>
        <input
          id="gst-number"
          name="gst"
          maxLength={15}
          autoCapitalize="characters"
          spellCheck={false}
          defaultValue={account.gst}
          placeholder="15 characters, e.g. 19ABCDE1234F1ZX"
          className={`${field} uppercase placeholder:normal-case`}
          aria-describedby="gst-note"
        />
        <p id="gst-note" className="mt-2 text-xs text-gray-500">
          Our team checks the number against your company before prices are shown. We message you on WhatsApp
          once it is approved.
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}

      <button type="submit" disabled={pending} className={primary}>
        {pending ? 'Please wait…' : 'Send for approval'}
      </button>
    </form>
  );
}
