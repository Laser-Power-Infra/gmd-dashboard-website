/**
 * Mobile OTP rules (director's brief, 28-Nov-2026) and the one outbound path
 * for the code. No database and no server-only imports, so
 * scripts/check-otp.mjs can test the rules directly.
 *
 *   RABBITMQ_URL  the company broker; the code goes as a WhatsApp text on the
 *                 "notifications" queue, which the sender service (Evolution) delivers
 */
import { createHmac, randomUUID } from 'node:crypto';
import amqp from 'amqplib';

const QUEUE = 'notifications';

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

/** The WhatsApp text for a code. */
export const otpText = (otp: string) =>
  `Your GMD verification code is ${otp}. It is valid for ${OTP_TTL_MS / 60_000} minutes. Do not share it with anyone.`;

/** True only when the broker accepted the message; the sender service delivers it to WhatsApp. */
// shortcut: one connection per OTP (same as curing-dashboard); share a connection if sends reach many per second.
export async function sendOtp(mobile: string, otp: string): Promise<boolean> {
  const url = process.env.RABBITMQ_URL;
  if (!url) {
    // Local testing without the broker: the code is read from the server log.
    if (process.env.NODE_ENV !== 'production') {
      console.log('[otp] RABBITMQ_URL not set - OTP for %s is %s', mobile, otp);
      return true;
    }
    console.error('[otp] NOT SENT - missing RABBITMQ_URL');
    return false;
  }
  const id = randomUUID();
  try {
    const conn = await amqp.connect(url, { timeout: 8000 });
    try {
      const ch = await conn.createConfirmChannel();
      await ch.checkQueue(QUEUE); // the queue belongs to the sender service: fail if missing, never create it
      const message = { id, version: 1, type: 'whatsapp_text', notification_platform: 'whatsapp', recipient: { to: `91${mobile}` }, text: otpText(otp) };
      ch.sendToQueue(QUEUE, Buffer.from(JSON.stringify(message)), { persistent: true, contentType: 'application/json', messageId: id });
      await ch.waitForConfirms();
    } finally {
      await conn.close().catch(() => {});
    }
    return true;
  } catch (err) {
    console.error('[otp] NOT SENT - queue failed: %s', err instanceof Error ? err.message : err);
    return false;
  }
}
