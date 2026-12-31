// Shared Razorpay helpers. Secrets come from Vercel env vars only:
// RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET,
// APPS_SCRIPT_SHARED_SECRET, APPS_SCRIPT_URL (optional override).
import crypto from 'crypto';

export const APPS_SCRIPT_URL = process.env.APPS_SCRIPT_URL ||
  'https://script.google.com/macros/s/AKfycbwL-3NpOQHeVfwFjEUBvsFwqi3NNKsU773OuOy3YNLSLhogTD9q1GCr4KRwZaoWU061/exec';

// Server-side India pricing in rupees. Mirror of js/booking-shared.js
// REGION_PRICING.in.individual and Mentorship India price. Never trust a
// client-sent amount. scripts/test-razorpay-pricing.mjs guards drift.
export const SESSION_PRICES_INR = {
  30: { audio: 1200, video: 1500 },
  60: { audio: 2400, video: 3000 },
  90: { audio: 3600, video: 4500 }
};
export const MENTORSHIP_PRICE_INR = 12000;

// Geo Mentorship amounts, recorded in the sheet once International Payments
// is approved. India-first launch charges INR only; non-INR falls back to
// the WhatsApp payment-link flow.
export const MENTORSHIP_GEO = {
  IN: { amount: 12000, currency: 'INR' }, CA: { amount: 335, currency: 'CAD' },
  AU: { amount: 390, currency: 'AUD' }, AE: { amount: 845, currency: 'AED' },
  GB: { amount: 200, currency: 'GBP' }, SG: { amount: 350, currency: 'SGD' },
  NZ: { amount: 475, currency: 'NZD' }, JP: { amount: 30500, currency: 'JPY' },
  KR: { amount: 310000, currency: 'KRW' }, IL: { amount: 810, currency: 'ILS' },
  PL: { amount: 610, currency: 'PLN' }
};
export const EUROZONE = ['AT','BE','CY','EE','FI','FR','DE','GR','IE','IT','LV','LT','LU','MT','NL','PT','SK','SI','ES','HR'];

export function mentorshipGeo(country) {
  if (!country) return null;
  if (EUROZONE.includes(country)) return { amount: 235, currency: 'EUR' };
  return MENTORSHIP_GEO[country] || { amount: 270, currency: 'USD' };
}

export function priceFor(kind, body) {
  if (kind === 'mentorship') return MENTORSHIP_PRICE_INR;
  const d = SESSION_PRICES_INR[body.duration];
  if (!d) return null;
  return ['audio','video'].includes(body.sessionType) ? (d[body.sessionType] || null) : null;
}

// India determination: Vercel country header wins. Without it (local or
// preview), fall back to what the client resolved.
export function isIndia(req, body) {
  const header = (req.headers['x-vercel-ip-country'] || '').toUpperCase();
  if (header) return header === 'IN';
  if (body.country) return String(body.country).toUpperCase() === 'IN';
  if (body.region) return body.region === 'in';
  return true;
}

export function razorpayAuth() {
  const id = (process.env.RAZORPAY_KEY_ID || '').trim();
  const secret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  if (!id || !secret) return null;
  return 'Basic ' + Buffer.from(id + ':' + secret).toString('base64');
}

export async function razorpay(path, options = {}) {
  const auth = razorpayAuth();
  if (!auth) throw new Error('Razorpay keys not configured');
  const res = await fetch('https://api.razorpay.com/v1' + path, {
    method: options.method || 'GET',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: options.body ? JSON.stringify(options.body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = (data.error && data.error.description) || ('Razorpay error ' + res.status);
    console.error('Razorpay API error', res.status, msg);
    throw new Error(msg);
  }
  return data;
}

export function hmacHex(secret, text) {
  return crypto.createHmac('sha256', secret).update(text).digest('hex');
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export async function appsScript(payload) {
  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: JSON.stringify({ ...payload, sharedSecret: (process.env.APPS_SCRIPT_SHARED_SECRET || '').trim() }),
    redirect: 'follow'
  });
  const text = await res.text();
  try { return JSON.parse(text); } catch (e) { return { success: false, error: 'Apps Script returned non-JSON' }; }
}

// Idempotent fulfilment, shared by verify and webhook. Apps Script finds the
// pending row by Order ID, creates the Cal.com booking for sessions (only
// after verified payment), and flips Status to Paid. A second call for the
// same order returns alreadyPaid without creating a second booking.
export async function fulfil(orderId, paymentId) {
  let result = await appsScript({ action: 'fulfilPaid', orderId, paymentId });
  if (result && !result.success && /not found/i.test(result.error || '')) {
    // Geo checkout pending rows are keyed by order receipt so the sheet
    // write can run parallel with order creation. Reconcile via Razorpay.
    try {
      const order = await razorpay('/orders/' + encodeURIComponent(orderId));
      const receipt = order && (order.receipt || (order.notes && order.notes.irs_receipt));
      if (receipt && receipt !== orderId) {
        const retry = await appsScript({ action: 'fulfilPaid', orderId: receipt, paymentId });
        if (retry && (retry.success || retry.slotLost)) { retry.receipt = receipt; result = retry; }
      }
    } catch (e) {}
  }
  if (result && !result.success) {
    // Sanitised Cal.com detail from Apps Script (status + message, no PII).
    console.error('fulfilPaid failed', JSON.stringify({
      slotLost: !!result.slotLost, bookingFailed: !!result.bookingFailed,
      errorDetail: result.errorDetail || null,
      error: result.errorDetail ? undefined : String(result.error || '').slice(0, 200)
    }));
  }
  if (result && result.slotLost) {
    // Paid but the slot was taken during checkout. Refund in full and mark
    // the row, per plan section 7.
    const markBoth = async (status) => {
      await appsScript({ action: 'markStatus', orderId, paymentId, status }).catch(() => {});
      if (result.receipt && result.receipt !== orderId) {
        await appsScript({ action: 'markStatus', orderId: result.receipt, paymentId, status }).catch(() => {});
      }
    };
    try {
      await razorpay('/payments/' + encodeURIComponent(paymentId) + '/refund', {
        method: 'POST', body: { speed: 'normal' }
      });
      await markBoth('Paid, slot lost, refunded');
      return { success: false, slotLost: true, refunded: true };
    } catch (e) {
      // Duplicate verify/webhook: a second refund attempt fails because the
      // payment is already refunded. That is success, not refund failure.
      let alreadyRefunded = false;
      try {
        const refunds = await razorpay('/payments/' + encodeURIComponent(paymentId) + '/refunds');
        alreadyRefunded = !!(refunds && Array.isArray(refunds.items) && refunds.items.length);
      } catch (e2) {}
      await markBoth(alreadyRefunded ? 'Paid, slot lost, refunded' : 'Paid, slot lost, refund failed');
      return { success: false, slotLost: true, refunded: alreadyRefunded, error: alreadyRefunded ? undefined : e.message };
    }
  }
  return result;
}

export async function markPaymentFailed(orderId, paymentId) {
  let result = await appsScript({ action: 'markStatus', orderId, paymentId: paymentId || '', status: 'Payment Failed', onlyIfPending: true });
  if (result && !result.success && /not found/i.test(result.error || '')) {
    try {
      const order = await razorpay('/orders/' + encodeURIComponent(orderId));
      const receipt = order && (order.receipt || (order.notes && order.notes.irs_receipt));
      if (receipt && receipt !== orderId) {
        result = await appsScript({ action: 'markStatus', orderId: receipt, paymentId: paymentId || '', status: 'Payment Failed', onlyIfPending: true });
      }
    } catch (e) {}
  }
  return result;
}

export function json(res, status, body) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(status).json(body);
}

// A taken slot must never reach payment. Paid bookings exist in Cal.com, so
// its availability no longer lists them; recheck the exact slot server-side
// immediately before creating the Razorpay order. Returns true/false, or
// null when Cal.com cannot be reached (caller decides; sheet holds still
// apply and slotLost+refund remains the last resort).
const CAL_SLUGS = { 30: '30min', 60: '60min', 90: '90min' };
const calCache = new Map();
export async function calSlotAvailable(duration, slotStart) {
  const cacheKey = duration + '|' + slotStart;
  const hit = calCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.promise;
  const promise = calSlotAvailableUncached(duration, slotStart);
  calCache.set(cacheKey, { expires: Date.now() + 60000, promise });
  promise.catch(() => calCache.delete(cacheKey));
  return promise;
}
async function calSlotAvailableUncached(duration, slotStart) {
  const target = new Date(slotStart).getTime();
  if (!target || !CAL_SLUGS[duration]) return null;
  const day = 86400000;
  const start = new Date(target - day).toISOString().slice(0, 10);
  const end = new Date(target + day).toISOString().slice(0, 10);
  try {
    const url = 'https://api.cal.com/v2/slots?username=i-read-space' +
      '&eventTypeSlug=' + CAL_SLUGS[duration] +
      '&start=' + start + '&end=' + end + '&timeZone=Asia%2FKolkata';
    const res = await fetch(url, { headers: { 'cal-api-version': '2024-09-04' } });
    if (!res.ok) return null;
    const data = (await res.json()).data || {};
    for (const slots of Object.values(data)) {
      for (const slot of slots || []) {
        if (new Date(slot.start).getTime() === target) return true;
      }
    }
    return false;
  } catch (e) { return null; }
}

// Razorpay Payment Links use the same focused method set as website
// Checkout: UPI, Cards and Wallets only.
export const RAZORPAY_PAYMENT_LINK_OPTIONS = {
  checkout: {
    method: { netbanking: false, upi: true, card: true, wallet: true },
    config: {
      display: {
        sequence: ['upi', 'card', 'wallet'],
        preferences: { show_default_blocks: false },
        hide: [
          { method: 'netbanking' },
          { method: 'emi' },
          { method: 'cardless_emi' },
          { method: 'paylater' }
        ]
      }
    }
  }
};

// A display-config rejection must never strand the client without a link.
// Retry once with method switches only, then bare.
export async function createRazorpayPaymentLink(linkBody) {
  let link;
  try {
    link = await razorpay('/payment_links', { method: 'POST',
      body: { ...linkBody, options: RAZORPAY_PAYMENT_LINK_OPTIONS } });
  } catch (e) {
    console.error('Payment link with display config failed, retrying:', e.message);
    try {
      link = await razorpay('/payment_links', { method: 'POST', body: { ...linkBody,
        options: { checkout: { method: { netbanking: false, upi: true, card: true, wallet: true } } } } });
    } catch (e2) {
      console.error('Payment link with method options failed, retrying bare:', e2.message);
      link = await razorpay('/payment_links', { method: 'POST', body: linkBody });
    }
  }
  const valid = validRazorpayPaymentLink(link, linkBody);
  if (!valid) { const e = new Error('Payment link missing or expired URL'); e.code='invalid_payment_link'; e.link=link; throw e; }
  return link;
}

export function validRazorpayPaymentLink(link, expected = {}) {
  if (!link || !link.short_url || !['created','partially_paid'].includes(link.status)) return false;
  if (link.expire_by && link.expire_by * 1000 <= Date.now() + 60000) return false;
  if (expected.amount && link.amount !== expected.amount) return false;
  if (expected.currency && link.currency !== expected.currency) return false;
  if (expected.reference_id && link.reference_id !== expected.reference_id) return false;
  try { const u = new URL(link.short_url); return u.protocol === 'https:' && /(^|\.)rzp\.io$|(^|\.)razorpay\.com$/.test(u.hostname) && u.pathname.length > 1; }
  catch { return false; }
}
export function razorpayKeyId(){ return (process.env.RAZORPAY_KEY_ID||'').trim(); }
