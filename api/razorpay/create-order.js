// POST /api/razorpay/create-order
// India-first: INR orders only. Non-India visitors get { fallback: 'whatsapp' }
// and the client runs the existing WhatsApp payment-link flow until
// International Payments is approved.
import { priceFor, isIndia, razorpay, appsScript, json, mentorshipGeo, calSlotAvailable } from '../_razorpay.js';
import { lookupReturning, mergeReturning, bookingEmail } from '../_returning.js';
import { geoCountry, sessionGeoPrice, inrEquivalent } from '../_geo_pricing.js';
import { parseBookingToken } from '../_booking_token.js';

export default async function handler(req, res) {

  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  let body = req.body || {};
  const kind = body.kind === 'mentorship_application' ? 'mentorship_application' : (body.kind === 'mentorship' ? 'mentorship' : 'session');
  if (body.website) return json(res, 200, { fallback: 'whatsapp' }); // honeypot

  // Geo pricing authority: IP country header only. Body country/region,
  // timezone, phone and instrument choice are never pricing authority.
  const country = geoCountry(req);
  let geoPrice = null; let amountRupees = null;
  if (kind === 'session' && body.token) {
    const tokenBooking = parseBookingToken(body.token);
    if (!tokenBooking) return json(res, 410, { error: 'This payment link has expired. Please message on WhatsApp to book again.' });
    body = { ...tokenBooking, instrument: body.instrument };
  }

  if (kind === 'mentorship_application') {
    if (!body.name || !body.email || !body.whatsapp || !body.dob) return json(res, 400, { error: 'Please complete the required application details.' });
    const geo = mentorshipGeo(country);
    const saved = await appsScript({ action: 'mentorship', ...body, amount: geo ? geo.amount : null, currency: geo ? geo.currency : '', geoCountry: country || '', status: 'Application Received', data: body }).catch(() => null);
    if (!saved || !saved.success) return json(res, 502, { error: 'Your application could not be saved. Please try again or message on WhatsApp.' });
    return json(res, 200, { success: true, applicationReceived: true, reviewHours: 48 });
  }
  if (kind === 'mentorship') {
    if (country !== 'IN') return json(res, 200, { fallback: 'whatsapp' });
    amountRupees = priceFor(kind, body);
  } else {
    geoPrice = sessionGeoPrice(country, Number(body.duration), body.sessionType);
    if (!geoPrice) return json(res, 200, { fallback: 'manual', error: 'We could not confirm your location for pricing. Saumyaa will help you complete payment.' });
    if (country === 'IN') amountRupees = geoPrice.amount;
    else if (body.instrument === 'inr_equivalent') {
      try { amountRupees = (await inrEquivalent(geoPrice)).amountInr; }
      catch (e) { return json(res, 502, { error: 'INR payment could not be started just now. Please choose International Card or try again.' }); }
    } else return json(res, 200, { needsInstrument: true, geo: geoPrice, instruments: ['inr_equivalent', 'international_card'] });
  }
  if (!amountRupees) return json(res, 400, { error: 'Invalid session selection.' });
  // Start slow checks together: returning lookup (Apps Script), Cal
  // availability and sheet hold (Apps Script) run in parallel below
  // instead of stacking serially before Checkout can open.
  const lookupPromise = (kind === 'session' && body.returning)
    ? lookupReturning(body) : Promise.resolve(null);
  if (kind === 'session' && (!['audio','video'].includes(body.sessionType) ||
      !(new Date(body.slotStart).getTime() > Date.now() + 60000))) {
    return json(res, 400, { error: 'Please choose a valid upcoming time slot.' });
  }
  if (!body.name && !body.returning) return json(res, 400, { error: 'Name is required.' });
  if (kind === 'mentorship' && !body.email) return json(res, 400, { error: 'Email is required.' });
  if (kind === 'session') body.email = bookingEmail(body.email, body.phone || body.whatsapp);
  if (kind === 'session' && !body.slotStart) return json(res, 400, { error: 'Please choose a time slot.' });

  if (kind === 'session') {
    const [lookup, available, hold] = await Promise.all([
      lookupPromise,
      calSlotAvailable(body.duration, body.slotStart),
      appsScript({ action: 'slotHold', slotStart: body.slotStart, duration: body.duration, email: body.email }).catch(() => null)
    ]);
    if (body.returning) {
      if (!lookup || lookup.status !== 'matched' || !lookup.client) {
        return json(res, 422, { status: lookup && lookup.status, error: 'We could not match those details. Please complete the form, or message on WhatsApp.' });
      }
      body = mergeReturning(body, lookup.client);
    }
    if (available === false) {
      return json(res, 409, { error: 'That time was just taken. Please choose another time, or message on WhatsApp.' });
    }
    if (hold && hold.held) {
      return json(res, 409, { error: 'That time is being booked by someone else right now. Please choose another time, or try again in a few minutes.' });
    }
  }

  const receipt = 'irs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  // Order creation and pending sheet row in parallel (same pattern as
  // api/payment.js): pending row keyed by receipt, known before Razorpay
  // responds; fulfil() reconciles order id -> receipt. Both are awaited
  // before responding, so Checkout never opens without a saved row.
  let order, pending;
  try {
    [order, pending] = await Promise.all([
      razorpay('/orders', {
        method: 'POST',
        body: {
          amount: amountRupees * 100,
          currency: 'INR',
          receipt,
          notes: {
            kind,
            duration: kind === 'session' ? String(body.duration) : '',
            format: kind === 'session' ? (body.sessionType || 'audio') : '',
            slot: kind === 'session' ? String(body.slotStart) : '',
            irs_receipt: receipt
          }
        }
      }),
      appsScript({
        action: kind === 'mentorship' ? 'pendingMentorship' : 'pendingBooking',
        orderId: receipt,
        amount: amountRupees,
        currency: 'INR',
        geoAmount: kind === 'mentorship' ? (mentorshipGeo('IN') || {}).amount : (geoPrice ? geoPrice.amount : amountRupees), geoCurrency: geoPrice ? geoPrice.currency : 'INR', geoCountry: country,
        data: body
      }).catch(() => ({ success: false }))
    ]);
  } catch (e) {
    console.error('create-order Razorpay failure:', e.message);
    return json(res, 502, { error: 'Payment could not be started. Please try again or message on WhatsApp.' });
  }
  if (!pending || !pending.success) {
    return json(res, 502, { error: 'Your details could not be saved. Please try again or message on WhatsApp.' });
  }

  return json(res, 200, {
    orderId: order.id,
    keyId: (process.env.RAZORPAY_KEY_ID || '').trim(),
    amount: order.amount,
    currency: order.currency,
    name: 'I Read Space',
    description: kind === 'mentorship' ? 'Four-Week Mentorship' : 'Clarity Session',
    // Returning profile name/email never return to the browser: phone-only
    // lookup must not become a profile disclosure. Contact is user-supplied.
    prefill: body.returning
      ? { name: '', email: '', contact: body.phone || body.whatsapp || '' }
      : { name: body.name || '', email: /^booking\+/.test(body.email || '') ? '' : (body.email || ''), contact: body.phone || body.whatsapp || '' }
  });
}
