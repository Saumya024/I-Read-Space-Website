// Audit regressions (31 Dec 2026): geo authority, false confirmation,
// webhook retry, returning-profile disclosure, slot-hold overlap inputs.
import assert from 'assert';
import fs from 'fs';
import crypto from 'crypto';
process.env.APPS_SCRIPT_SHARED_SECRET = 'test-shared-secret';
process.env.RAZORPAY_KEY_ID = 'rzp_test_key';
process.env.RAZORPAY_KEY_SECRET = 'test-key-secret';
process.env.RAZORPAY_WEBHOOK_SECRET = 'test-webhook-secret';

const read = (f) => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const mockRes = () => ({ statusCode: 0, body: null, headers: {},
  setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
  json(b) { this.body = b; return this; }, send(b) { this.body = b; return this; } });

// Geo authority in display/routing code: no timezone/locale/URL pricing.
for (const f of ['js/booking-shared.js', 'js/faq-chat.js', 'js/mentorship-geo.js', 'js/faq-geo.js', 'links.html']) {
  const src = read(f);
  assert(!src.includes('ipapi.co'), f + ' must not use third-party IP geo');
  assert(!/TIMEZONE_TO_REGION|LOCALE_SUFFIX_TO_REGION/.test(src), f);
}
assert(read('js/booking-shared.js').includes("fetch('/api/geo')"));
assert(!read('links.html').includes("get('region')"));
assert(!read('mentorship-apply.html').includes('forced'));

// False confirmation guards.
assert(read('intake.html').includes('payResult.needsInstrument'));
assert(read('intake.html').includes('forcePaymentStart'));
const applySrc = read('mentorship-apply.html');
assert(applySrc.includes('mentorship_application') && applySrc.includes('Application received.'));
assert(applySrc.includes('No payment has been taken') && applySrc.includes('reply within 48 hours'));
assert(!applySrc.includes('Submit and Pay') && !applySrc.includes('IRSRazorpay.pay'));
assert(read('api/razorpay/create-order.js').includes("action: 'mentorshipApplication'"));
assert(read('google-apps-script.js').includes("action === 'mentorshipApplication'"));
const paymentSrc = read('api/payment.js');
assert(paymentSrc.includes('kind=slotlost') && paymentSrc.includes('kind=pending'));
assert(!paymentSrc.includes('.finally(function(){location.replace(c.callback)})'));

// Format cannot fall back to audio pricing.
const { sessionGeoPrice } = await import('../api/_geo_pricing.js');
assert.strictEqual(sessionGeoPrice('IN', 60, 'Video'), null);
assert.strictEqual(sessionGeoPrice('IN', 60, 'video').amount, 3000);
const { priceFor } = await import('../api/_razorpay.js');
assert.strictEqual(priceFor('session', { duration: 60, sessionType: 'Video' }), null);

// Webhook: fulfilment failure returns 500 so Razorpay retries; slot-lost
// refunded returns 200; payment.failed reconciles receipt-keyed rows.
let appsMode = 'bookingFailed';
let appsCalls = [];
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('script.google.com')) {
    const body = JSON.parse(opts.body); appsCalls.push(body);
    if (body.action === 'fulfilPaid') {
      const out = appsMode === 'bookingFailed'
        ? { success: false, bookingFailed: true, error: 'cal down' }
        : { success: false, slotLost: true };
      return { ok: true, text: async () => JSON.stringify(out) };
    }
    if (body.action === 'markStatus') {
      const out = body.orderId === 'order_1' ? { success: false, error: 'Order not found in sheet' } : { success: true };
      return { ok: true, text: async () => JSON.stringify(out) };
    }
    return { ok: true, text: async () => JSON.stringify({ success: true }) };
  }
  if (u.includes('api.razorpay.com')) {
    if (u.endsWith('/refund')) return { ok: true, json: async () => ({ id: 'rfnd_1' }) };
    if (u.includes('/orders/')) return { ok: true, json: async () => ({ id: 'order_1', receipt: 'irs_receipt1', notes: {} }) };
    return { ok: true, json: async () => ({}) };
  }
  throw new Error('unexpected fetch ' + u);
};
const { default: webhook } = await import('../api/razorpay/webhook.js');
function webhookReq(event) {
  const raw = JSON.stringify(event);
  const sig = crypto.createHmac('sha256', 'test-webhook-secret').update(raw).digest('hex');
  return { method: 'POST', headers: { 'x-razorpay-signature': sig },
    on(ev, cb) { if (ev === 'data') cb(Buffer.from(raw)); if (ev === 'end') cb(); } };
}
let res = mockRes();
await webhook(webhookReq({ event: 'payment.captured', payload: { payment: { entity:
  { id: 'pay_1', order_id: 'order_1', status: 'captured', currency: 'INR', amount: 240000, notes: {} } } } }), res);
assert.strictEqual(res.statusCode, 500, 'bookingFailed must retry via non-200');

appsMode = 'slotLost'; appsCalls = []; res = mockRes();
await webhook(webhookReq({ event: 'payment.captured', payload: { payment: { entity:
  { id: 'pay_1', order_id: 'order_1', status: 'captured', currency: 'INR', amount: 240000, notes: {} } } } }), res);
assert.strictEqual(res.statusCode, 200, 'slot lost + refunded is terminal');
assert(appsCalls.some((c) => c.action === 'markStatus' && c.status === 'Paid, slot lost, refunded'));

appsCalls = []; res = mockRes();
await webhook(webhookReq({ event: 'payment.failed', payload: { payment: { entity:
  { id: 'pay_2', order_id: 'order_1', status: 'failed', currency: 'INR', amount: 240000, notes: {} } } } }), res);
assert.strictEqual(res.statusCode, 200);
assert(appsCalls.some((c) => c.action === 'markStatus' && c.orderId === 'irs_receipt1'),
  'payment.failed reconciles to receipt-keyed pending row');

// Verify: authorized is not booked.
global.fetch = async (url) => {
  if (String(url).includes('/payments/')) {
    return { ok: true, json: async () => ({ id: 'pay_3', order_id: 'order_3', status: 'authorized', currency: 'INR', amount: 240000 }) };
  }
  throw new Error('fulfil must not run for authorized payment');
};
const { default: verify } = await import('../api/razorpay/verify.js');
const sig = crypto.createHmac('sha256', 'test-key-secret').update('order_3|pay_3').digest('hex');
res = mockRes();
await verify({ method: 'POST', body: { orderId: 'order_3', paymentId: 'pay_3', signature: sig } }, res);
assert.deepStrictEqual(res.body, { success: true, fulfilmentPending: true });

// Apps Script: locks, overlap, formula guard, refunded guard, exact name.
const apps = read('google-apps-script.js');
for (const needle of ['savePendingBookingLocked_', 'savePendingMentorshipLocked_', 'markStatusLocked_',
  'function sheetSafe_', 'alreadyRefunded', 'target < rowEnd && rowStart < targetEnd',
  "status === 'Paid, booking needs manual confirmation'", 'return key === suppliedName;']) {
  assert(apps.includes(needle), 'Apps Script missing ' + needle);
}
assert(!apps.includes('suppliedName.indexOf(key)'), 'partial-name returning match must stay removed');

// WhatsApp state never stores birth details; stale buttons cannot mint links.
const wa = read('api/_whatsapp.js');
assert(wa.includes('delete state.dob'));
assert(wa.includes('That booking did not complete'));

assert(read('api/razorpay/create-order.js').includes('/^booking\\+/'));
console.log('All audit regression tests passed.');
