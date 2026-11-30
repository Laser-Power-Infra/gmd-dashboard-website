/**
 * Mobile OTP rules (director's brief, 28-Nov-2026) and the one outbound path
 * for the code. No database and no server-only imports, so
 * scripts/check-otp.mjs can test the rules directly.
 *
 *   OTP_WEBHOOK_URL    n8n production webhook that sends the SMS / WhatsApp
 *                      message; receives { mobile, otp, validMinutes }
 *   OTP_WEBHOOK_TOKEN  optional; sent as `Authorization: Bearer <token>`
 */
import { createHmac } from 'node:crypto';

export const OTP_TTL_MS = 5 * 60_000;
export const OTP_MAX_ATTEMPTS = 5;
/** Sends are counted over this window, per mobile / device / IP. */
export const OTP_WINDOW_MS = 10 * 60_000;
export const OTP_SEND_LIMIT = { mobile: 3, device: 5, ip: 10 };

/** Only the keyed hash is stored, and it is bound to the number it was sent to. */
export const hashOtp = (mobile: string, code: string) =>
  createHmac('sha256', process.env.NEXTAUTH_SECRET ?? '').update(`${mobile}:${code}`).digest('hex');

/** Why the newest unverified challenge cannot be tried, or null when it can. */
export function otpBlocked(challenge: { expiresAt: Date; attempts: number } | null, now: Date): string | null {
  if (!challenge || challenge.expiresAt <= now) return 'This OTP has expired. Please request a new one.';
  if (challenge.attempts >= OTP_MAX_ATTEMPTS) return 'Too many wrong attempts. Please request a new OTP.';
  return null;
}

/** True only when the provider accepted the message. */
export async function sendOtp(mobile: string, otp: string): Promise<boolean> {
  const url = process.env.OTP_WEBHOOK_URL;
  const token = process.env.OTP_WEBHOOK_TOKEN;
  if (!url) {
    // Local testing without a provider: the code is read from the server log.
    if (process.env.NODE_ENV !== 'production') {
      console.log('[otp] OTP_WEBHOOK_URL not set - OTP for %s is %s', mobile, otp);
      return true;
    }
    console.error('[otp] NOT SENT - missing OTP_WEBHOOK_URL');
    return false;
  }
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ mobile, otp, validMinutes: OTP_TTL_MS / 60_000 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) console.error('[otp] NOT SENT - provider rejected: %s', response.status);
    return response.ok;
  } catch (err) {
    console.error('[otp] NOT SENT - request failed: %s', err instanceof Error ? err.message : err);
    return false;
  }
}
