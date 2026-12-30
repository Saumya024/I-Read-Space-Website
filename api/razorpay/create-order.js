// POST /api/razorpay/create-order
// India-first: INR orders only. Non-India visitors get { fallback: 'whatsapp' }
// and the client runs the existing WhatsApp payment-link flow until
// International Payments is approved.
import { priceFor, isIndia, razorpay, appsScript, json, mentorshipGeo, calSlotAvailable } from '../_razorpay.js';

export default async function handler(req, res) {

  if (req.method === 'GET' && req.query && req.query.diag) {
    const id = (process.env.RAZORPAY_KEY_ID || '');
    const out = {
      keyIdPresent: !!id.trim(), keyIdLen: id.length, keyIdTrimLen: id.trim().length,
      keyIdMode: id.trim().startsWith('rzp_test_') ? 'test' : id.trim().startsWith('rzp_live_') ? 'live' : 'unknown',
      secretPresent: !!(process.env.RAZORPAY_KEY_SECRET || '').trim(),
      secretLen: (process.env.RAZORPAY_KEY_SECRET || '').length,
      secretTrimLen: (process.env.RAZORPAY_KEY_SECRET || '').trim().length,
      sharedSecretPresent: !!(process.env.APPS_SCRIPT_SHARED_SECRET || '').trim()
    };
    try { await razorpay('/orders?count=1'); out.razorpayAuth = 'ok'; }
    catch (e) { out.razorpayAuth = 'failed: ' + e.message; }
    return json(res, 200, out);
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const body = req.body || {};
  const kind = body.kind === 'mentorship' ? 'mentorship' : 'session';
  if (body.website) return json(res, 200, { fallback: 'whatsapp' }); // honeypot

  if (!isIndia(req, body)) return json(res, 200, { fallback: 'whatsapp' });

  const amountRupees = priceFor(kind, body);
  if (!amountRupees) return json(res, 400, { error: 'Invalid session selection.' });
  if (!body.name || !body.email) return json(res, 400, { error: 'Name and email are required.' });
  if (kind === 'session' && !body.slotStart) return json(res, 400, { error: 'Please choose a time slot.' });

  if (kind === 'session') {
    // Recheck before payment: Cal.com availability (paid bookings vanish
    // from it) plus sheet holds (a checkout already in progress).
    const available = await calSlotAvailable(body.duration, body.slotStart);
    if (available === false) {
      return json(res, 409, { error: 'That time was just taken. Please choose another time, or message on WhatsApp.' });
    }
    const hold = await appsScript({ action: 'slotHold', slotStart: body.slotStart, duration: body.duration, email: body.email })
      .catch(() => null);
    if (hold && hold.held) {
      return json(res, 409, { error: 'That time is being booked by someone else right now. Please choose another time, or try again in a few minutes.' });
    }
  }

  const receipt = 'irs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  let order;
  try {
    order = await razorpay('/orders', {
      method: 'POST',
      body: {
        amount: amountRupees * 100,
        currency: 'INR',
        receipt,
        notes: {
          kind,
          duration: kind === 'session' ? String(body.duration) : '',
          format: kind === 'session' ? (body.sessionType || 'audio') : '',
          slot: kind === 'session' ? String(body.slotStart) : ''
        }
      }
    });
  } catch (e) {
    console.error('create-order Razorpay failure:', e.message);
    return json(res, 502, { error: 'Payment could not be started. Please try again or message on WhatsApp.' });
  }

  // Pending row first, so intake data survives a closed tab. If the sheet
  // write fails, do not open checkout: the client retries cleanly.
  const pending = await appsScript({
    action: kind === 'mentorship' ? 'pendingMentorship' : 'pendingBooking',
    orderId: order.id,
    amount: amountRupees,
    currency: 'INR',
    geoAmount: kind === 'mentorship' ? (mentorshipGeo('IN') || {}).amount : amountRupees,
    data: body
  }).catch(() => ({ success: false }));
  if (!pending || !pending.success) {
    return json(res, 502, { error: 'Your details could not be saved. Please try again or message on WhatsApp.' });
  }

  return json(res, 200, {
    orderId: order.id,
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    amount: order.amount,
    currency: order.currency,
    name: 'I Read Space',
    description: kind === 'mentorship' ? 'Four-Week Mentorship' : 'Clarity Session'
  });
}
