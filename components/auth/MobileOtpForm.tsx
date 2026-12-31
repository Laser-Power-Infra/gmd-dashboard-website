'use client';

import { useState } from 'react';
import type { FormEvent } from 'react';
import Link from 'next/link';
import { signIn } from 'next-auth/react';
import { requestOtp } from '@/lib/auth/actions';

export const field =
  'w-full rounded-md border border-gray-300 bg-slate-50 px-4 py-3 text-gray-900 placeholder:text-gray-400 focus:border-[#7b3e41] focus:outline-none focus:ring-2 focus:ring-[#7b3e41]';
export const label = 'mb-1 block text-xs font-bold uppercase tracking-wide text-gray-700';
export const primary =
  'w-full rounded-md bg-[#7b3e41] px-4 py-3 text-sm font-bold text-white transition hover:bg-[#5a2c2f] focus:outline-none focus:ring-2 focus:ring-[#7b3e41] focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-75';
const link = 'font-semibold text-[#7b3e41] hover:underline disabled:opacity-60';

/**
 * Mobile number -> 6-digit OTP -> signed in. The number becomes the login ID:
 * a new number gets an account, a known one logs in, and for a signed-in
 * email user it is linked to that account (see the 'otp' provider in
 * lib/auth/options.ts). `onVerified` runs once the session exists.
 */
export default function MobileOtpForm({ onVerified }: { onVerified: () => void }) {
  const [mobile, setMobile] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function send() {
    setPending(true);
    setError(null);
    setNotice(null);
    const res = await requestOtp(mobile).catch(() => ({ ok: false as const, message: 'We could not send the OTP just now. Please try again.' }));
    setPending(false);
    if (!res.ok) return setError(res.message);
    setNotice(`OTP sent to ${mobile}. It is valid for 5 minutes.`);
    setSent(true);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!sent) return send();
    setPending(true);
    setError(null);
    const code = String(new FormData(e.currentTarget).get('code') ?? '').trim();
    const res = await signIn('otp', { mobile, code, redirect: false });
    if (res?.ok) return onVerified();
    setPending(false);
    // NextAuth reports a thrown authorize() message as-is, and anything else as a code.
    setError(res?.error && res.error !== 'CredentialsSignin' ? res.error : 'Could not verify the OTP. Please try again.');
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="otp-mobile" className={label}>
          Mobile number
        </label>
        <input
          id="otp-mobile"
          type="tel"
          inputMode="numeric"
          autoComplete="tel-national"
          maxLength={10}
          placeholder="10-digit mobile number"
          className={field}
          value={mobile}
          readOnly={sent}
          onChange={(e) => setMobile(e.target.value.replace(/\D/g, ''))}
          aria-describedby="otp-consent"
        />
        <p id="otp-consent" className="mt-2 text-xs text-gray-500">
          By continuing, you agree to receive a one-time password on this number and to be contacted by GM Dalui
          about your enquiry. See our{' '}
          <Link href="/privacy-policy" target="_blank" className={link}>
            Privacy Policy
          </Link>
          .
        </p>
      </div>

      {sent && (
        <div>
          <label htmlFor="otp-code" className={label}>
            OTP
          </label>
          <input
            id="otp-code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            placeholder="6-digit OTP"
            className={field}
            autoFocus
          />
        </div>
      )}

      {notice && !error && (
        <p role="status" className="text-sm text-green-700">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-600">
          {error}
        </p>
      )}

      <button type="submit" disabled={pending || mobile.length !== 10} className={primary}>
        {pending ? 'Please wait…' : sent ? 'Verify' : 'Send OTP'}
      </button>

      {sent && (
        <p className="flex justify-between text-sm">
          <button type="button" className={link} disabled={pending} onClick={send}>
            Resend OTP
          </button>
          <button
            type="button"
            className={link}
            disabled={pending}
            onClick={() => {
              setSent(false);
              setError(null);
              setNotice(null);
            }}
          >
            Change number
          </button>
        </p>
      )}
    </form>
  );
}
