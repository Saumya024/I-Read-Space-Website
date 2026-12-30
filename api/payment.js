import crypto from 'crypto';
import { json, appsScript, calSlotAvailable, razorpay, createRazorpayPaymentLink, validRazorpayPaymentLink, razorpayKeyId } from './_razorpay.js';
import { makeBookingToken, parseBookingToken } from './_booking_token.js';
import { geoCountry, sessionGeoPrice, inrEquivalent } from './_geo_pricing.js';
import { lookupReturning, mergeReturning, bookingEmail } from './_returning.js';

// Single serverless function for all geo-priced payment actions. Keeping
// start/session/link/manual in one file avoids exceeding Vercel's function
// limit. No price/country is accepted or stored as pricing authority; the
// payment page request's geo header decides the regional price.
//
// India geo and non-India "Pay in INR" both redirect straight to a
// server-created Razorpay Payment Link. There is no intermediate checkout
// modal to auto-open: payment.html location.replace()s to the link URL.
// Fulfilment stays with the Razorpay webhook, which reads irs_order_id from
// the payment link notes and fulfils the pending sheet row keyed by it.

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
  const booking = { ...body, duration: Number(body.duration), email: bookingEmail(body.email, body.phone), holdId, channel: 'website' };
  delete booking.country; delete booking.region; delete booking.investment; delete booking.price;
  const pending = await appsScript({ action: 'pendingBooking', orderId: holdId, amount: null, currency: null, data: booking }).catch(() => null);
  if (!pending || !pending.success) return json(res, 502, { error: 'Your details could not be saved. Please try again.' });
  return json(res, 200, { url: '/payment.html?t=' + encodeURIComponent(makeBookingToken(booking)), holdId });
}

function publicBooking(booking) {
  return { duration: booking.duration, sessionType: booking.sessionType, slotStart: booking.slotStart, timeZone: booking.timeZone || 'Asia/Kolkata', name: booking.name || '' };
}

// One Razorpay Payment Link per token + geo country + instrument. Reloads
// and double taps reuse the same link (and the same pending order row)
// instead of minting a fresh order each time. The deterministic
// reference_id also lets a cold function instance recover the link Razorpay
// already created for this token if it rejects a duplicate reference.
const linkCache = new Map();

function linkKey(booking, country, instrument) {
  return [booking.jti || booking.holdId || '', booking.exp || '', country, instrument].join('|');
}
function referenceId(key) {
  return 'irs_' + crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
}

async function recoverExistingLink(ref, amountRupees) {
  try {
    const list = await razorpay('/payment_links?count=100');
    const items = (list && list.items) || [];
    const found = items.find((l) => validRazorpayPaymentLink(l, { reference_id: ref, amount: amountRupees * 100, currency: 'INR' }));
    return found || null;
  } catch (e) { return null; }
}

async function createLink(booking, country, price, instrument) {
  const key = linkKey(booking, country, instrument);
  const cached = linkCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;

  const promise = (async () => {
    let amountRupees;
    if (country === 'IN') amountRupees = price.amount;
    else {
      try { amountRupees = (await inrEquivalent(price)).amountInr; }
      catch (e) { const err = new Error('INR payment could not be started just now. Please choose International Card or try again.'); err.status = 502; throw err; }
    }

    let full = booking;
    if (full.returning) {
      const lookup = await lookupReturning(full);
      if (lookup.status !== 'matched' || !lookup.client) {
        const err = new Error('We could not match those details. Please message on WhatsApp.');
        err.status = 422; throw err;
      }
      full = mergeReturning(full, lookup.client);
    }
    if (!full.name) { const err = new Error('Name is required.'); err.status = 400; throw err; }
    full = { ...full, email: bookingEmail(full.email, full.phone) };
    const channel = full.channel === 'whatsapp' ? 'whatsapp' : 'website';

    // Recheck before payment: Cal.com availability plus sheet holds. The
    // client's own hold row (same email) does not block their retry.
    const available = await calSlotAvailable(full.duration, full.slotStart);
    if (available === false) {
      const err = new Error('That time was just taken. Please choose another time, or message on WhatsApp.');
      err.status = 409; throw err;
    }
    const hold = await appsScript({ action: 'slotHold', slotStart: full.slotStart, duration: full.duration, email: full.email }).catch(() => null);
    if (hold && hold.held) {
      const err = new Error('That time is being booked by someone else right now. Please choose another time, or try again in a few minutes.');
      err.status = 409; throw err;
    }

    // Order first, pending sheet row keyed by order id, then the Payment
    // Link whose notes carry that order id for webhook fulfilment.
    const receipt = 'irs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    let order;
    try {
      order = await razorpay('/orders', {
        method: 'POST',
        body: {
          amount: amountRupees * 100, currency: 'INR', receipt,
          notes: { kind: 'session', channel, duration: String(full.duration), format: full.sessionType || 'audio', slot: String(full.slotStart) }
        }
      });
    } catch (e) {
      console.error('payment link order failure:', e.message);
      const err = new Error('Payment could not be started. Please try again or message on WhatsApp.');
      err.status = 502; throw err;
    }
    const pending = await appsScript({
      action: 'pendingBooking', orderId: order.id,
      amount: amountRupees, currency: 'INR',
      geoAmount: price.amount, geoCurrency: price.currency, geoCountry: country,
      data: { ...full, investment: price.currency + ' ' + price.amount + (country === 'IN' ? '' : ' (INR ' + amountRupees + ')') }
    }).catch(() => null);
    if (!pending || !pending.success) {
      const err = new Error('Your details could not be saved. Please try again or message on WhatsApp.');
      err.status = 502; throw err;
    }

    const ref = referenceId(key);
    const callback = 'https://ireadspace.com/booking-confirmed.html?kind=session' +
      '&start=' + encodeURIComponent(full.slotStart) +
      '&tz=' + encodeURIComponent(full.timeZone || 'Asia/Kolkata');
    const linkBody = {
      amount: amountRupees * 100, currency: 'INR', accept_partial: false,
      description: 'Clarity Session, I Read Space',
      reference_id: ref,
      customer: { name: full.name, email: full.email, ...(String(full.phone || '').replace(/\D/g, '').length >= 11 ? { contact: '+' + String(full.phone).replace(/\D/g, '') } : {}) },
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 30 * 60,
      callback_url: callback,
      callback_method: 'get',
      notes: { irs_order_id: order.id, kind: 'session', channel }
    };
    let link;
    try {
      link = await createRazorpayPaymentLink(linkBody);
    } catch (e) {
      // A cold instance may re-create for a token whose link already
      // exists; Razorpay rejects the duplicate reference_id. Recover and
      // reuse that link instead of stranding the client.
      link = /reference/i.test(e.message) ? await recoverExistingLink(ref, amountRupees) : null;
      if (!link) {
        console.error('payment link creation failure, checkout fallback:', e.message);
        return { checkoutFallback: { key: razorpayKeyId(), orderId: order.id, amount: amountRupees * 100, currency: 'INR', name: 'I Read Space', description: 'Clarity Session, I Read Space', prefill: { name: full.name, email: full.email, contact: full.phone || '' } }, orderId: order.id, amount: amountRupees, currency: 'INR' };
      }
      // The recovered link fulfils its original pending row; retire the
      // duplicate row created above so it cannot hold the slot twice.
      await appsScript({ action: 'markStatus', orderId: order.id, status: 'Duplicate payment link reused', onlyIfPending: true }).catch(() => null);
      const recoveredOrderId = (link.notes && link.notes.irs_order_id) || order.id;
      return { redirectUrl: link.short_url, paymentUrl: link.short_url, orderId: recoveredOrderId, amount: amountRupees, currency: 'INR', reused: true };
    }
    return { redirectUrl: link.short_url, paymentUrl: link.short_url, orderId: order.id, amount: amountRupees, currency: 'INR' };
  })();

  const expires = Math.min(booking.exp || (Date.now() + 25 * 60000), Date.now() + 25 * 60000);
  linkCache.set(key, { promise, expires });
  promise.catch(() => { if (linkCache.get(key) && linkCache.get(key).promise === promise) linkCache.delete(key); });
  return promise;
}

async function session(req, res) {
  const booking = parseBookingToken((req.body || {}).token);
  if (!booking) return json(res, 410, { error: 'This payment link has expired. Please message on WhatsApp to book again.' });
  const country = geoCountry(req);
  const price = sessionGeoPrice(country, booking.duration, booking.sessionType);
  if (!price) {
    return json(res, 200, {
      booking: publicBooking(booking),
      geoUnknown: true,
      instruments: ['international_card']
    });
  }
  if (country === 'IN') {
    // India geo: create/reuse the Razorpay Payment Link right here so the
    // page can redirect instantly, with no intermediate screen or button.
    try {
      const link = await createLink(booking, country, price, 'inr');
      return json(res, 200, {
        booking: publicBooking(booking),
        geo: { country: price.country, currency: price.currency, amount: price.amount },
        instruments: ['inr'],
        redirectUrl: link.redirectUrl, paymentUrl: link.paymentUrl, checkoutFallback: link.checkoutFallback, orderId: link.orderId
      });
    } catch (e) {
      return json(res, e.status || 502, { error: e.message });
    }
  }
  let inr = null;
  try { inr = await inrEquivalent(price); } catch (e) {}
  return json(res, 200, {
    booking: publicBooking(booking),
    geo: { country: price.country, currency: price.currency, amount: price.amount },
    inrEquivalent: inr ? inr.amountInr : null,
    instruments: ['inr_equivalent', 'international_card']
  });
}

// Non-India "Pay in INR": same geo price, INR-equivalent Payment Link,
// returned for an immediate redirect. Instrument choice never sets price.
async function link(req, res) {
  const booking = parseBookingToken((req.body || {}).token);
  if (!booking) return json(res, 410, { error: 'This payment link has expired. Please message on WhatsApp to book again.' });
  const country = geoCountry(req);
  const price = sessionGeoPrice(country, booking.duration, booking.sessionType);
  if (!price) return json(res, 200, { fallback: 'manual', error: 'We could not confirm your location for pricing. Saumyaa will help you complete payment.' });
  const instrument = country === 'IN' ? 'inr' : 'inr_equivalent';
  if (country !== 'IN' && (req.body || {}).instrument !== 'inr_equivalent') {
    return json(res, 200, { needsInstrument: true, geo: price, instruments: ['inr_equivalent', 'international_card'] });
  }
  try {
    const out = await createLink(booking, country, price, instrument);
    return json(res, 200, { ...out, geo: { country: price.country, currency: price.currency, amount: price.amount } });
  } catch (e) {
    return json(res, e.status || 502, { error: e.message });
  }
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
  if (action === 'link') return link(req, res);
  if (action === 'manual') return manual(req, res);
  return json(res, 400, { error: 'Unknown payment action.' });
}
