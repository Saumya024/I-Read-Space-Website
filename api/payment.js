import { json, appsScript, calSlotAvailable, razorpay, razorpayKeyId } from './_razorpay.js';
import { makeBookingToken, parseBookingToken } from './_booking_token.js';
import { geoCountry, sessionGeoPrice, inrEquivalent } from './_geo_pricing.js';
import { lookupReturning, mergeReturning, bookingEmail, validPhone } from './_returning.js';
import crypto from 'crypto';
function validBookingSlot(b){return [30,60,90].includes(Number(b&&b.duration))&&['audio','video'].includes(b&&b.sessionType)&&new Date(b&&b.slotStart).getTime()>Date.now()+60000;}
function holdIdFor(b){return 'irs_hold_'+crypto.createHash('sha256').update([String(b.phone||'').replace(/\D/g,''),b.slotStart,b.duration,b.sessionType].join('|')).digest('hex').slice(0,20);}

// Single serverless function for all geo-priced payment actions. Keeping
// start/session/link/manual in one file avoids exceeding Vercel's function
// limit. No price/country is accepted or stored as pricing authority; the
// payment page request's geo header decides the regional price.
//
// The WhatsApp Complete Payment CTA points straight at GET /api/payment?t=…
// India geo gets an instant static branded summary card while Checkout opens
// Razorpay Checkout (the bottom sheet) for a server-created order. There is
// no visible loading/intermediate page and no Payment Link request page.
// Non-India gets only the instrument choice; Pay in INR opens the same
// Checkout. Fulfilment stays with the Razorpay webhook, which fulfils the
// pending sheet row keyed by the Checkout order id.

async function start(req, res) {
  const body = { ...(req.body || {}) };
  delete body.action;
  if (body.website) return json(res, 200, { fallback: 'whatsapp' });
  if (!validBookingSlot(body) || !validPhone(body.phone) || (!body.returning && !String(body.name||'').trim())) {
    return json(res, 400, { error: 'Please complete your details and choose a valid upcoming time slot.' });
  }
  const [available, hold] = await Promise.all([
    calSlotAvailable(Number(body.duration), body.slotStart),
    appsScript({ action: 'slotHold', slotStart: body.slotStart, duration: Number(body.duration), email: bookingEmail(body.email, body.phone) }).catch(() => null)
  ]);
  if (available === false || (hold && hold.held)) return json(res, 409, { error: 'That time was just taken. Please choose another time.' });
  const holdId = holdIdFor(body);
  const booking = { ...body, duration: Number(body.duration), email: bookingEmail(body.email, body.phone), holdId, channel: 'website' };
  delete booking.country; delete booking.region; delete booking.investment; delete booking.price;
  const pending = await appsScript({ action: 'pendingBooking', orderId: holdId, amount: null, currency: null, data: booking }).catch(() => null);
  if (!pending || !pending.success) return json(res, 502, { error: 'Your details could not be saved. Please try again.' });
  return json(res, 200, { url: '/api/payment?t=' + encodeURIComponent(makeBookingToken(booking)), holdId });
}

function publicBooking(booking) {
  return { duration: booking.duration, sessionType: booking.sessionType, slotStart: booking.slotStart, timeZone: booking.timeZone || 'Asia/Kolkata', name: booking.name || '' };
}

// One Razorpay Checkout order per token + geo country + instrument.
// Reloads and double taps reuse the same order (and pending sheet row)
// instead of minting a fresh order each time.
const orderCache = new Map();

function orderKey(booking, country, instrument) {
  return [booking.jti || booking.holdId || '', booking.exp || '', country, instrument].join('|');
}

async function createCheckout(booking, country, price, instrument) {
  if (!validBookingSlot(booking)) { const err = new Error('Please choose a valid upcoming time slot.'); err.status = 400; throw err; }
  const key = orderKey(booking, country, instrument);
  const cached = orderCache.get(key);
  if (cached && cached.expires > Date.now()) return cached.promise;

  const promise = (async () => {
    // Parallel: FX, returning lookup, Cal availability and sheet hold all
    // start together. Hold uses the booking email up front; a returning
    // merge does not change the phone-derived dummy email.
    const email0 = bookingEmail(booking.email, booking.phone);
    const [amountRupees, lookup, available, hold] = await Promise.all([
      country === 'IN' ? Promise.resolve(price.amount)
        : inrEquivalent(price).then((r) => r.amountInr).catch(() => { const err = new Error('INR payment could not be started just now. Please choose International Card or try again.'); err.status = 502; throw err; }),
      booking.returning ? lookupReturning(booking) : Promise.resolve(null),
      calSlotAvailable(booking.duration, booking.slotStart),
      appsScript({ action: 'slotHold', slotStart: booking.slotStart, duration: booking.duration, email: email0 }).catch(() => null)
    ]);
    let full = booking;
    if (full.returning) {
      if (!lookup || lookup.status !== 'matched' || !lookup.client) {
        const err = new Error('We could not match those details. Please message on WhatsApp.');
        err.status = 422; throw err;
      }
      full = mergeReturning(full, lookup.client);
    }
    if (!full.name) { const err = new Error('Name is required.'); err.status = 400; throw err; }
    full = { ...full, email: bookingEmail(full.email, full.phone) };
    const channel = full.channel === 'whatsapp' ? 'whatsapp' : 'website';
    if (available === false) {
      const err = new Error('That time was just taken. Please choose another time, or message on WhatsApp.');
      err.status = 409; throw err;
    }
    if (hold && hold.held) {
      const err = new Error('That time is being booked by someone else right now. Please choose another time, or try again in a few minutes.');
      err.status = 409; throw err;
    }

    // Create Checkout order and pending sheet row in parallel. Pending row
    // is keyed by the order receipt (known before Razorpay responds);
    // fulfil() reconciles order id -> receipt, so Apps Script latency no
    // longer stacks after Razorpay latency on the checkout-opening path.
    const receipt = 'irs_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    let order, pending;
    try {
      [order, pending] = await Promise.all([
        razorpay('/orders', { method: 'POST', body: {
          amount: amountRupees * 100, currency: 'INR', receipt,
          notes: { kind: 'session', channel, duration: String(full.duration), format: full.sessionType || 'audio', slot: String(full.slotStart), irs_receipt: receipt }
        }}),
        appsScript({
          action: 'pendingBooking', orderId: receipt,
          amount: amountRupees, currency: 'INR',
          geoAmount: price.amount, geoCurrency: price.currency, geoCountry: country,
          data: { ...full, investment: price.currency + ' ' + price.amount + (country === 'IN' ? '' : ' (INR ' + amountRupees + ')') }
        }).catch(() => null)
      ]);
    } catch (e) {
      console.error('checkout order failure:', e.message);
      const err = new Error('Payment could not be started. Please try again or message on WhatsApp.');
      err.status = 502; throw err;
    }
    if (!pending || !pending.success) {
      const err = new Error('Your details could not be saved. Please try again or message on WhatsApp.');
      err.status = 502; throw err;
    }

    const callback = '/booking-confirmed.html?kind=session' +
      '&start=' + encodeURIComponent(full.slotStart) +
      '&tz=' + encodeURIComponent(full.timeZone || 'Asia/Kolkata') +
      '&duration=' + encodeURIComponent(full.duration) +
      '&format=' + encodeURIComponent(full.sessionType || 'audio');
    return {
      checkout: {
        key: razorpayKeyId(), orderId: order.id, amount: amountRupees * 100,
        currency: 'INR', name: 'I Read Space',
        description: 'Clarity Session, I Read Space',
        prefill: full.returning ? { name: '', email: '', contact: full.phone || '' } : { name: full.name, email: /^booking\+/.test(full.email || '') ? '' : full.email, contact: full.phone || '' },
        callback
      },
      orderId: order.id, amount: amountRupees, currency: 'INR'
    };
  })();

  const expires = Math.min(booking.exp || (Date.now() + 25 * 60000), Date.now() + 25 * 60000);
  orderCache.set(key, { promise, expires });
  promise.catch(() => { if (orderCache.get(key) && orderCache.get(key).promise === promise) orderCache.delete(key); });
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
    // India geo: create/reuse the Checkout order right here.
    try {
      const link = await createCheckout(booking, country, price, 'inr');
      return json(res, 200, {
        booking: publicBooking(booking),
        geo: { country: price.country, currency: price.currency, amount: price.amount },
        instruments: ['inr'],
        checkout: link.checkout, orderId: link.orderId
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

// Non-India "Pay in INR": same geo price, INR-equivalent Checkout order.
// Instrument choice never sets price.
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
    const out = await createCheckout(booking, country, price, instrument);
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
  if (!validBookingSlot(booking)) return json(res, 400, { error: 'Please choose a valid upcoming time slot.' });
  const [available, hold] = await Promise.all([
    calSlotAvailable(booking.duration, booking.slotStart),
    appsScript({ action: 'slotHold', slotStart: booking.slotStart, duration: booking.duration, email: booking.email }).catch(() => null)
  ]);
  if (available === false || (hold && hold.held)) {
    return json(res, 409, { error: 'That time was just taken. Please choose another time, or message on WhatsApp.' });
  }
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
  if (!pending.duplicate) await appsScript({
    action: 'waHandoff', waId: String(booking.phone || '').replace(/\D/g, ''),
    name: booking.name || '', reason: 'international_card',
    lastMessage: 'International card payment requested', details
  }).catch(() => null);
  return json(res, 200, { success: true, manualId, geo: price });
}


function html(res, status, body) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(status).send(body);
}
function esc(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function waLink(message) { return 'https://wa.me/919217679635?text=' + encodeURIComponent(message); }
function sessionSummary(booking, price) {
  const when = new Date(booking.slotStart).toLocaleString('en-IN', { timeZone: booking.timeZone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  return booking.duration + ' minutes, ' + (booking.sessionType === 'video' ? 'Video' : 'Audio') + ' · ' + when + (price ? ' · ' + price.currency + ' ' + price.amount : '');
}
function sessionSummaryLines(booking) {
  const tz = booking.timeZone || 'Asia/Kolkata';
  const d = new Date(booking.slotStart);
  const day = d.toLocaleDateString('en-GB', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString('en-GB', { timeZone: tz, hour: 'numeric', minute: '2-digit', hour12: true }).toLowerCase();
  let label = tz === 'Asia/Kolkata' ? 'IST' : '';
  if (!label) { try { const part = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(d).find(x => x.type === 'timeZoneName'); label = part ? part.value.replace('GMT+0','GMT').replace('GMT-0','GMT') : ''; } catch (e) {} }
  return [booking.duration + ' minutes, ' + (booking.sessionType === 'video' ? 'Video' : 'Audio'), day + ', ' + time + (label ? ' ' + label : '')];
}
function page(inner) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Complete Payment | I Read Space</title><meta name="robots" content="noindex,nofollow"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght@9..144,500;9..144,600&family=Instrument+Sans:wght@400;500;600;700&display=swap" rel="stylesheet"><style>*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:flex;align-items:center;background:#431039;color:#431039;font-family:\'Instrument Sans\',system-ui,sans-serif}.w{width:100%;max-width:560px;margin:auto;padding:24px 20px}.c{background:#f8f6f2;border:1px solid #ba9751;border-radius:24px;padding:40px 32px;text-align:center;line-height:1.65;box-shadow:0 24px 60px rgba(0,0,0,.25)}h1{font-family:Fraunces,serif;font-size:34px;line-height:1.2;margin:0 0 14px;font-weight:600}p{font-size:17px;margin:0 auto 16px;max-width:440px}.summary{font-weight:600}.b{display:block;margin:14px auto 0;max-width:420px;padding:16px 24px;border-radius:999px;background:#40c0c5;color:#431039;font-size:17px;font-weight:700;text-decoration:none;line-height:1.3}.b.s{background:#fff;border:1px solid #ba9751}small{font-weight:500}@media(max-width:480px){.c{padding:32px 22px}h1{font-size:30px}}</style></head><body><main class="w"><section class="c">' + inner + '</section></main></body></html>';
}
function internationalPage(lines, message) {
  // Same visual system as booking-confirmed.html: cream ground, plum site
  // header, Fraunces headline with gold rule, summary pill and sand card.
  // No tick here, because payment is not confirmed yet.
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Almost There | I Read Space</title><meta name="robots" content="noindex,nofollow"><link rel="icon" type="image/png" href="/assets/images/Radicle%20(4).png"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400..700;1,9..144,400..700&family=Instrument+Sans:wght@400;500;600;700&display=swap" rel="stylesheet"><link rel="stylesheet" href="/styles.css?v=221223p"><style>' +
    'html{scrollbar-gutter:auto;width:auto;max-width:none}*{box-sizing:border-box}body{width:auto;max-width:none;margin:0 auto;background:#F8F6F2;min-height:100dvh;display:flex;flex-direction:column;font-family:\'Instrument Sans\',sans-serif;color:#431039}' +
    '.intl-wrap{width:100%;max-width:760px;margin:0 auto;padding:112px 24px 40px;text-align:center;background:#F8F6F2;flex:1;display:flex;align-items:center;justify-content:center}.intl-wrap>div{width:100%;max-width:620px;margin:0 auto}' +
    '.intl-icon{display:flex;align-items:center;justify-content:center;width:76px;height:76px;margin:0 auto 26px;border-radius:50%;background:#40c0c5;box-shadow:0 14px 34px rgba(64,192,197,.28)}.intl-icon svg{width:38px;height:38px}' +
    '.intl-wrap h1{font-family:Fraunces,serif;color:#431039;font-size:54px;font-weight:500;line-height:1.18;letter-spacing:-.01em;text-wrap:balance;margin:0 auto 22px !important;max-width:620px}.intl-wrap h1::after{content:"";display:block;width:56px;height:2px;background:#ba9751;border-radius:999px;margin:24px auto 0}' +
    '.intl-summary{display:block;width:fit-content;max-width:100%;font-weight:400;font-size:21px;line-height:1.45;text-align:center;color:#431039;background:#fff;border:1px solid rgba(186,151,81,.55);border-radius:28px;padding:14px 28px;margin:0 auto;box-shadow:0 10px 28px rgba(67,16,57,.07)}.intl-summary span{display:block}.intl-copy{font-size:17px;line-height:1.65;color:rgba(67,16,57,.82);margin:28px auto 0;max-width:520px;text-wrap:pretty}' +
    '.intl-cta{display:inline-block;margin:36px auto 0;padding:16px 40px;border-radius:999px;background:#40c0c5;color:#431039;font-family:\'Instrument Sans\',sans-serif;font-size:18px;font-weight:500;text-decoration:none;line-height:1.2}' +
    '@media(max-width:768px){.intl-wrap{padding:96px 20px 32px}.intl-wrap h1{font-size:42px}.intl-icon{width:68px;height:68px}.intl-summary{font-size:20px;padding:13px 22px}.intl-cta{display:block;width:min(100%,360px);margin-inline:auto}}' +
    '@media(max-width:400px){.intl-wrap{padding-inline:18px}.intl-wrap h1{font-size:38px}.intl-summary{font-size:19px;padding-inline:18px}}' +
    '</style></head><body>' +
    '<header class="header"><div class="logo"><a href="/index.html"><span class="logo-text"><span style="color:#F8F6F2">I</span> <span style="color:#40c0c5">Read</span> <span style="color:#F8F6F2">Space</span></span></a></div><div class="header-mobile-actions"><button class="hamburger" id="hamburger" aria-label="Toggle menu"><span></span><span></span><span></span></button></div><nav class="nav" id="nav"><a href="/index.html#pricing">Clarity Sessions</a> <a href="/mentorship.html">Mentorship</a> <a href="/about.html">About</a> <a href="/index.html#pricing" class="header-cta">Book a Session →</a></nav></header>' +
    '<main class="intl-wrap"><div><div class="intl-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="#fff"><path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893A11.821 11.821 0 0020.464 3.488"/></svg></div><h1>Almost There.</h1><p class="intl-summary"><span>' + esc(lines[0]) + '</span><span>' + esc(lines[1]) + '</span></p>' +
    '<p class="intl-copy">Complete payment via WhatsApp to confirm your session.</p>' +
    '<a class="intl-cta" href="' + esc(waLink(message)) + '">Pay via WhatsApp</a></div></main>' +
    '<script src="/js/mobile-menu.js?v=39"></script></body></html>';
}
function expiredPage(res) {
  return html(res, 410, page('<p>This payment link has expired. Please message on WhatsApp to book again.</p><a class="b" href="https://wa.me/919217679635">Chat on WhatsApp</a>'));
}
function checkoutPage(res, token, instrument, booking, price) {
  // Instant static branded summary card, rendered in the GET response with
  // no fetch needed. No button, no loading text, no movement. Checkout
  // script preloads while the order is created; the sheet opens over the
  // card. Fallback button appears only on dismiss/failure.
  const t = JSON.stringify(token).replace(/</g, '\\u003c');
  const when = new Date(booking.slotStart).toLocaleString('en-IN', { timeZone: booking.timeZone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
  const amount = price.currency === 'INR' ? '₹' + price.amount.toLocaleString('en-IN') : price.currency + ' ' + price.amount.toLocaleString('en-IN');
  const summary = booking.duration + ' minutes · ' + (booking.sessionType === 'video' ? 'Video' : 'Audio') + ' · ' + when;
  return html(res, 200, '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Complete Payment | I Read Space</title><meta name="robots" content="noindex,nofollow">' +
    '<link rel="preconnect" href="https://checkout.razorpay.com" crossorigin><link rel="dns-prefetch" href="https://checkout.razorpay.com">' +
    '<link rel="preload" as="script" href="https://checkout.razorpay.com/v1/checkout.js">' +
    '<style>*{transition:none!important;animation:none!important;box-sizing:border-box}html,body{margin:0;height:100dvh;overflow:hidden;background:#431039;font-family:system-ui,sans-serif;color:#431039}main{height:100%;display:flex;align-items:flex-start;justify-content:center;padding:48px 20px}.card{background:#f8f6f2;border:1px solid #ba9751;border-radius:24px;padding:32px 28px;text-align:center;max-width:420px;width:100%}h1{margin:0 0 8px;font-size:26px;font-weight:700}.sub{margin:0 0 18px;color:#7a4a6d}.amt{margin:0;font-size:34px;font-weight:800}button{display:none;position:fixed;left:50%;top:62%;transform:translateX(-50%);border:0;border-radius:999px;background:#40c0c5;color:#431039;font-size:17px;font-weight:700;padding:16px 32px;cursor:pointer}</style></head>' +
    '<body><main><section class="card"><h1>I Read Space</h1><p class="sub">Clarity Session · ' + esc(summary) + '</p><p class="amt">' + esc(amount) + '</p></section></main>' +
    '<button id="pay" type="button">Open Secure Payment</button>' +
    '<script src="https://checkout.razorpay.com/v1/checkout.js"></script><script>' +
    'const btn=document.getElementById("pay");let cfg=null;' +
    'function show(){btn.style.display="block"}' +
    'function open(){if(!cfg||!window.Razorpay){show();return}const c=cfg;btn.style.display="none";const rzp=new Razorpay({key:c.key,order_id:c.orderId,amount:c.amount,currency:c.currency,name:c.name,description:c.description,prefill:c.prefill,theme:{color:"#431039"},config:{display:{sequence:["upi","card","wallet"],preferences:{show_default_blocks:false},hide:[{method:"netbanking"},{method:"emi"},{method:"cardless_emi"},{method:"paylater"}]}},modal:{ondismiss:show},handler:function(r){fetch("/api/razorpay/verify",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({orderId:r.razorpay_order_id,paymentId:r.razorpay_payment_id,signature:r.razorpay_signature})}).then(function(x){return x.json()}).then(function(d){location.replace(d&&d.slotLost?\'/booking-confirmed.html?kind=slotlost\':(d&&d.success&&!d.fulfilmentPending?c.callback:\'/booking-confirmed.html?kind=pending\'))}).catch(function(){location.replace(\'/booking-confirmed.html?kind=pending\')})}});rzp.on("payment.failed",function(){});rzp.open()}' +
    'btn.addEventListener("click",open);' +
    'fetch("/api/payment",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({action:' + (instrument === 'inr_equivalent' ? '"link",instrument:"inr_equivalent"' : '"session"') + ',token:' + t + '})})' +
    '.then(function(r){return r.json()}).then(function(d){cfg=d.checkout;if(cfg)open();else show()}).catch(show);' +
    '</script></body></html>');
}

// GET entry point for the WhatsApp CTA and website start redirect.
// Geo header on THIS request is the sole pricing authority.
async function go(req, res) {
  const q = req.query || {};
  const token = q.t || q.token || '';
  const booking = parseBookingToken(token);
  if (!booking) return expiredPage(res);
  const country = geoCountry(req);
  const price = sessionGeoPrice(country, booking.duration, booking.sessionType);
  try {
    if (country === 'IN' && price) {
      return checkoutPage(res, token, 'inr', booking, price);
    }
    if (price && q.instrument === 'inr_equivalent') {
      return checkoutPage(res, token, 'inr_equivalent', booking, price);
    }
    if (q.instrument === 'international_card') {
      // Reuse manual flow, then a simple confirmation page.
      const capture = { statusCode: 200, body: null, setHeader() {}, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
      await manual({ ...req, body: { token } }, capture);
      if (capture.statusCode >= 400) return html(res, capture.statusCode, page('<p>' + esc((capture.body && capture.body.error) || 'That did not go through. Please try again.') + '</p><a class="b" href="https://wa.me/919217679635">Chat on WhatsApp</a>'));
      const summary = sessionSummary(booking, price);
      const message = "Hello, I've reserved a session slot with I Read Space. Session details: " + summary + ". Please share payment details and next steps.";
      return html(res, 200, internationalPage(sessionSummaryLines(booking), message));
    }
    // Non-India (or geo unknown): minimal instrument choice only.
    let inr = null;
    if (price) { try { inr = await inrEquivalent(price); } catch (e) {} }
    const when = new Date(booking.slotStart).toLocaleString('en-IN', { timeZone: booking.timeZone || 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
    const summary = booking.duration + ' minutes, ' + (booking.sessionType === 'video' ? 'Video' : 'Audio') + ' · ' + when + (price ? ' · ' + price.currency + ' ' + price.amount : '');
    const base = '/api/payment?t=' + encodeURIComponent(token);
    return html(res, 200, page('<h1>Complete Payment</h1><p class="summary">' + esc(summary) + '</p>' +
      (inr ? '<a class="b" href="' + base + '&instrument=inr_equivalent">Pay in INR · ₹' + inr.amountInr.toLocaleString('en-IN') + '<br><small>Indian card or UPI</small></a>' : '') +
      '<a class="b s" href="' + base + '&instrument=international_card">International Card<br><small>Saumyaa will send payment details</small></a>'));
  } catch (e) {
    return html(res, e.status || 502, page('<p>' + esc(e.message) + '</p><a class="b" href="https://wa.me/919217679635">Chat on WhatsApp</a>'));
  }
}

export default async function handler(req, res) {
  if (req.method === 'GET') return go(req, res);
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const action = (req.body && req.body.action) || (req.query && req.query.action) || '';
  if (action === 'start') return start(req, res);
  if (action === 'session') return session(req, res);
  if (action === 'link') return link(req, res);
  if (action === 'manual') return manual(req, res);
  return json(res, 400, { error: 'Unknown payment action.' });
}
