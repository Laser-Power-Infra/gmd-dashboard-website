import { randomUUID } from 'node:crypto';
import amqp from 'amqplib';

const QUEUE = 'notifications';

/**
 * One WhatsApp text on the company broker's "notifications" queue (RABBITMQ_URL). True only when the broker accepted
 * it; the sender service delivers it, so true is not yet "delivered".
 * `to`: "9198…" for a person, "<id>@g.us" for a group. The service refuses a message with a field it does not know.
 */
// shortcut: one connection per message; share a connection if sends reach many per second.
export async function publishWhatsapp(recipient: { to: string }, text: string, tag: string, sender?: string): Promise<boolean> {
  const url = process.env.RABBITMQ_URL;
  if (!url) {
    console.error('%s NOT SENT - missing RABBITMQ_URL', tag);
    return false;
  }
  const id = randomUUID();
  try {
    const conn = await amqp.connect(url, { timeout: 8000 });
    try {
      const ch = await conn.createConfirmChannel();
      await ch.checkQueue(QUEUE); // the queue belongs to the sender service: fail if missing, never create it
      const message = { id, version: 1, type: 'whatsapp_text', notification_platform: 'whatsapp', ...(sender ? { sender } : {}), recipient, text };
      ch.sendToQueue(QUEUE, Buffer.from(JSON.stringify(message)), { persistent: true, contentType: 'application/json', messageId: id });
      await ch.waitForConfirms();
    } finally {
      await conn.close().catch(() => {});
    }
    return true;
  } catch (err) {
    console.error('%s NOT SENT - queue failed: %s', tag, err instanceof Error ? err.message : err);
    return false;
  }
}
