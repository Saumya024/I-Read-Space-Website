import { json, appsScript, calSlotAvailable } from './_razorpay.js';
import { makeBookingToken, parseBookingToken } from './_booking_token.js';
import { geoCountry, sessionGeoPrice, inrEquivalent } from './_geo_pricing.js';
import { lookupReturning, mergeReturning, bookingEmail } from './_returning.js';

// Single serverless function for all geo-priced payment actions. Keeping
// start/session/manual in one file avoids exceeding Vercel's function limit.
// No price/country is accepted or stored as pricing authority; the payment
// page request's geo header decides the regional price.

async function start(req, res) {
  const body = { ...(req.body || {}) };
  delete body.action;
  if (body.website) return json(res, 200, { fallback: 'whatsapp' });
  if (!body.slotStart || ![30, 60, 90].includes(Number(body.duration))) {
    return json(res, 400, { error: 'Please choose a time slot.' });
  }
  const available = await calSlotAvailable(Number(body.duration), body.slotStart);
  if (available === false) return json(res, 409, { error: 'That time was just taken. Please choose another time.' });
  const holdId = 'irs_hold_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const booking = { ...body, duration: Number(body.duration), email: bookingEmail(body.email, body.phone), holdId };
  delete booking.country; delete booking.region; delete booking.investment; delete booking.price;
  const pending = await appsScript({ action: 'pendingBooking', orderId: holdId, amount: null, currency: null, data: booking }).catch(() => null);
  if (!pending || !pending.success) return json(res, 502, { error: 'Your details could not be saved. Please try again.' });
  return json(res, 200, { url: '/payment.html?t=' + encodeURIComponent(makeBookingToken(booking)), holdId });
}

async function session(req, res) {
  const booking = parseBookingToken((req.body || {}).token);
  if (!booking) return json(res, 410, { error: 'This payment link has expired. Please message on WhatsApp to book again.' });
  const country = geoCountry(req);
  const price = sessionGeoPrice(country, booking.duration, booking.sessionType);
  if (!price) {
    return json(res, 200, {
      booking: { duration: booking.duration, sessionType: booking.sessionType, slotStart: booking.slotStart, timeZone: booking.timeZone || 'Asia/Kolkata' },
      geoUnknown: true,
      instruments: ['international_card']
    });
  }
  let inr = null;
  try { inr = await inrEquivalent(price); } catch (e) {}
  return json(res, 200, {
    booking: { duration: booking.duration, sessionType: booking.sessionType, slotStart: booking.slotStart, timeZone: booking.timeZone || 'Asia/Kolkata', name: booking.name || '' },
    geo: { country: price.country, currency: price.currency, amount: price.amount },
    inrEquivalent: inr ? inr.amountInr : null,
    instruments: country === 'IN' ? ['inr'] : ['inr_equivalent', 'international_card']
  });
}

// International-card instrument: same geo price, Saumyaa handles manually.
async function manual(req, res) {
  let booking = parseBookingToken((req.body || {}).token);
  if (!booking) return json(res, 410, { error: 'This payment link has expired. Please message on WhatsApp to book again.' });
  const country = geoCountry(req);
  const price = sessionGeoPrice(country, booking.duration, booking.sessionType);
  if (booking.returning) {
    const out = await lookupReturning(booking);
    if (out.status === 'matched' && out.client) booking = mergeReturning(booking, out.client);
  }
  booking.email = bookingEmail(booking.email, booking.phone);
  const manualId = 'irs_intl_' + String(booking.phone || '').replace(/\D/g, '') + '_' + new Date(booking.slotStart).getTime();
  const pending = await appsScript({
    action: 'pendingBooking', orderId: manualId,
    amount: price ? price.amount : null, currency: price ? price.currency : null,
    status: 'Pending International Payment',
    data: { ...booking, investment: price ? (price.currency + ' ' + price.amount + ' international card') : 'International manual' }
  }).catch(() => null);
  if (!pending || !pending.success) return json(res, 502, { error: 'That did not go through. Please try again or message on WhatsApp.' });
  const details = [
    'Name: ' + (booking.name || ''),
    'Session: ' + booking.duration + ' minutes, ' + (booking.sessionType === 'video' ? 'Video' : 'Audio'),
    'Slot: ' + booking.slotStart,
    'Phone: +' + String(booking.phone || '').replace(/\D/g, ''),
    'Geo country: ' + (country || 'unknown'),
    'Geo price: ' + (price ? price.currency + ' ' + price.amount : 'unknown'),
    'Instrument: International card (manual)'
  ].join('\n');
  await appsScript({
    action: 'waHandoff', waId: String(booking.phone || '').replace(/\D/g, ''),
    name: booking.name || '', reason: 'international_card',
    lastMessage: 'International card payment requested', details
  }).catch(() => null);
  return json(res, 200, { success: true, manualId, geo: price });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const action = (req.body && req.body.action) || (req.query && req.query.action) || '';
  if (action === 'start') return start(req, res);
  if (action === 'session') return session(req, res);
  if (action === 'manual') return manual(req, res);
  return json(res, 400, { error: 'Unknown payment action.' });
}
