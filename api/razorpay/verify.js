// POST /api/razorpay/verify
// Verifies the Checkout signature server-side, confirms the payment with
// Razorpay, then fulfils: Cal.com booking for sessions, sheet row to Paid.
import { hmacHex, safeEqual, razorpay, fulfil, json } from '../_razorpay.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const { orderId, paymentId, signature } = req.body || {};
  if (!orderId || !paymentId || !signature) return json(res, 400, { error: 'Missing payment details.' });

  const secret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!secret) return json(res, 500, { error: 'Payments are not configured yet.' });
  const expected = hmacHex(secret, orderId + '|' + paymentId);
  if (!safeEqual(expected, signature)) return json(res, 400, { error: 'Payment could not be verified.' });

  let payment;
  try {
    payment = await razorpay('/payments/' + encodeURIComponent(paymentId));
  } catch (e) {
    return json(res, 502, { error: 'Payment verification is delayed. If money left your account, message on WhatsApp and it will be sorted.' });
  }
  if (payment.order_id !== orderId) {
    return json(res, 400, { error: 'Payment could not be verified.' });
  }
  if (payment.status === 'authorized') {
    // Not captured yet: do not book. The captured webhook fulfils.
    return json(res, 200, { success: true, fulfilmentPending: true });
  }
  if (payment.status !== 'captured' || payment.currency !== 'INR' || !(payment.amount > 0)) {
    return json(res, 400, { error: 'Payment is not complete yet.' });
  }

  const result = await fulfil(orderId, paymentId).catch(() => ({ success: false }));
  if (result && result.slotLost) {
    return json(res, 200, { success: false, slotLost: true, refunded: !!result.refunded });
  }
  if (!result || !result.success) {
    // Payment is real even if fulfilment hiccuped. Webhook retries the same
    // idempotent fulfilment, so tell the client the truth without panic.
    return json(res, 200, { success: true, fulfilmentPending: true });
  }
  return json(res, 200, { success: true, kind: result.kind || null, bookingUid: result.bookingUid || null });
}
