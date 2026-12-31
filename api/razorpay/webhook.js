// POST /api/razorpay/webhook
// Safety net for paid-but-tab-closed. Raw-body HMAC with the webhook secret,
// then the same idempotent fulfilment as verify.
import { hmacHex, safeEqual, fulfil, markPaymentFailed, json } from '../_razorpay.js';
import { sendBookingConfirmation } from '../_whatsapp.js';

export const config = { api: { bodyParser: false } };

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const secret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  if (!secret) return json(res, 500, { error: 'Webhook not configured' });
  const raw = await readRaw(req);
  const signature = req.headers['x-razorpay-signature'] || '';
  if (!safeEqual(hmacHex(secret, raw), signature)) return json(res, 400, { error: 'Invalid signature' });

  let event;
  try { event = JSON.parse(raw); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }
  const entity = event.payload && event.payload.payment && event.payload.payment.entity;
  const orderEntity = event.payload && event.payload.order && event.payload.order.entity;
  const linkEntity = event.payload && event.payload.payment_link && event.payload.payment_link.entity;
  const paymentId = entity && entity.id;
  // WhatsApp bookings pre-create an order and carry its id in the payment
  // link notes, so fulfilment finds the pending sheet row by that id.
  const notes = (entity && entity.notes) || (linkEntity && linkEntity.notes) || {};
  const orderId = notes.irs_order_id || (entity && entity.order_id) ||
    (orderEntity && orderEntity.id) || (linkEntity && linkEntity.order_id);
  const fromWhatsApp = notes.channel === 'whatsapp';

  try {
    if ((event.event === 'payment.captured' || event.event === 'order.paid' ||
         event.event === 'payment_link.paid') && orderId && paymentId) {
      if (entity && (entity.status !== 'captured' || entity.currency !== 'INR' || !(entity.amount > 0))) {
        return json(res, 200, { received: true, ignored: 'not captured INR payment' });
      }
      if (linkEntity && linkEntity.amount_paid != null && linkEntity.amount != null &&
          linkEntity.amount_paid < linkEntity.amount) {
        return json(res, 200, { received: true, ignored: 'partial payment link' });
      }
      const result = await fulfil(orderId, paymentId);
      if (result && result.alreadyRefunded) return json(res, 200, { received: true });
      if (result && !result.success && !result.slotLost) {
        // Booking failed or pending row not found yet: non-200 so Razorpay
        // retries the idempotent fulfilment instead of dropping it.
        return json(res, 500, { error: 'Fulfilment incomplete, retry' });
      }
      if (result && result.slotLost && !result.refunded) {
        return json(res, 500, { error: 'Refund incomplete, retry' });
      }
      if (fromWhatsApp && result && result.success && !result.alreadyPaid && result.phone) {
        // Best effort: confirmation inside the 24 hour window. Failure
        // here must not make Razorpay retry fulfilment.
        await sendBookingConfirmation(result.phone, result.slotStart).catch(() => null);
      }
    } else if (event.event === 'payment.failed' && orderId) {
      await markPaymentFailed(orderId, paymentId || '');
    }
  } catch (e) {
    // Non-200 makes Razorpay retry, which is what we want for fulfilment.
    return json(res, 500, { error: 'Fulfilment failed, retry' });
  }
  return json(res, 200, { received: true });
}
