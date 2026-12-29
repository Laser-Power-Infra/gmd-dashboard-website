import { markPaid, verifyWebhookSignature } from '@/lib/razorpay';

/**
 * POST /api/razorpay/webhook - backstop for payments whose checkout callback
 * never reached us (closed tab, lost network). Razorpay retries non-2xx, so a
 * verified event is answered 200 even when it is not one we act on. The one
 * exception: a payment without an order whose alert could not be sent.
 */
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyWebhookSignature(raw, req.headers.get('x-razorpay-signature'))) {
    return new Response('bad signature', { status: 400 });
  }

  let event: { event?: string; payload?: { payment?: { entity?: { id?: string; order_id?: string; amount?: number } } } };
  try {
    event = JSON.parse(raw);
  } catch {
    return new Response('bad json', { status: 400 });
  }

  const payment = event.payload?.payment?.entity;
  if (event.event === 'payment.captured' && payment?.id && payment.order_id) {
    const result = await markPaid(payment.order_id, payment.id, payment.amount);
    // Money without an order and nobody told: let Razorpay call again later.
    if (result === 'alert-failed') return new Response('alert not sent', { status: 500 });
  }
  return new Response('ok');
}
