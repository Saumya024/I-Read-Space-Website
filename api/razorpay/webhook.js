// POST /api/razorpay/webhook
// Safety net for paid-but-tab-closed. Raw-body HMAC with the webhook secret,
// then the same idempotent fulfilment as verify.
import { hmacHex, safeEqual, fulfil, appsScript, json } from '../_razorpay.js';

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
  const paymentId = entity && entity.id;
  const orderId = (entity && entity.order_id) || (orderEntity && orderEntity.id);

  try {
    if ((event.event === 'payment.captured' || event.event === 'order.paid') && orderId && paymentId) {
      await fulfil(orderId, paymentId);
    } else if (event.event === 'payment.failed' && orderId) {
      await appsScript({ action: 'markStatus', orderId, paymentId: paymentId || '', status: 'Payment Failed', onlyIfPending: true });
    }
  } catch (e) {
    // Non-200 makes Razorpay retry, which is what we want for fulfilment.
    return json(res, 500, { error: 'Fulfilment failed, retry' });
  }
  return json(res, 200, { received: true });
}
