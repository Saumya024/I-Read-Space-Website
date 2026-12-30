// Local tests, no network, no real keys. Run: node scripts/test-razorpay.mjs
import fs from 'fs';
import assert from 'assert';
import { SESSION_PRICES_INR, MENTORSHIP_PRICE_INR, priceFor, isIndia, hmacHex, safeEqual, mentorshipGeo } from '../api/_razorpay.js';

// 1. Server INR table matches client display strings in booking-shared.js
const client = fs.readFileSync(new URL('../js/booking-shared.js', import.meta.url), 'utf8');
for (const [dur, p] of Object.entries(SESSION_PRICES_INR)) {
  for (const fmt of ['audio', 'video']) {
    const display = '₹' + p[fmt].toLocaleString('en-IN');
    assert(client.includes(display), `client missing ${dur} ${fmt} ${display}`);
  }
}
assert.strictEqual(MENTORSHIP_PRICE_INR, 12000);
assert.strictEqual(priceFor('session', { duration: 60, sessionType: 'audio' }), 2400);
assert.strictEqual(priceFor('session', { duration: 90, sessionType: 'video' }), 4500);
assert.strictEqual(priceFor('session', { duration: 45 }), null);
assert.strictEqual(priceFor('mentorship', {}), 12000);

// 2. India determination: header wins, then client country/region
assert.strictEqual(isIndia({ headers: { 'x-vercel-ip-country': 'IN' } }, { region: 'intl' }), true);
assert.strictEqual(isIndia({ headers: { 'x-vercel-ip-country': 'US' } }, { region: 'in' }), false);
assert.strictEqual(isIndia({ headers: {} }, { country: 'GB' }), false);
assert.strictEqual(isIndia({ headers: {} }, { region: 'in' }), true);
assert.strictEqual(isIndia({ headers: {} }, {}), true);

// 3. Signature verification round trip and tamper rejection
const sig = hmacHex('test_secret', 'order_123|pay_456');
assert(safeEqual(sig, hmacHex('test_secret', 'order_123|pay_456')));
assert(!safeEqual(sig, hmacHex('test_secret', 'order_123|pay_999')));
assert(!safeEqual(sig, 'short'));

// 4. Mentorship geo table sanity for later international switch-on
assert.deepStrictEqual(mentorshipGeo('IN'), { amount: 12000, currency: 'INR' });
assert.deepStrictEqual(mentorshipGeo('DE'), { amount: 235, currency: 'EUR' });
assert.deepStrictEqual(mentorshipGeo('US'), { amount: 270, currency: 'USD' });
assert.deepStrictEqual(mentorshipGeo('JP'), { amount: 30500, currency: 'JPY' });

// 5. No secret-shaped strings in new code
for (const f of ['api/_razorpay.js', 'api/razorpay/create-order.js', 'api/razorpay/verify.js',
                 'api/razorpay/webhook.js', 'js/razorpay-checkout.js', 'booking-confirmed.html']) {
  const text = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert(!/rzp_(test|live)_[A-Za-z0-9]/.test(text), f + ' contains a Razorpay key');
  assert(!text.includes('—'), f + ' contains an em dash');
}

// 6. Mentorship confirmation copy exact
const confirmed = fs.readFileSync(new URL('../booking-confirmed.html', import.meta.url), 'utf8');
assert(confirmed.includes('You are in.'));
assert(confirmed.includes('Saumyaa will message you on WhatsApp to schedule your first session.'));

// 7. Phone prefill normalisation: valid-format numbers reach Razorpay as
// +91 E.164, so Checkout never asks the customer to re-enter contact.
// (+919999999999 is format-valid here; Razorpay blanked it in the test
// because it is not a real subscriber number, not a format problem.)
const checkoutJs = fs.readFileSync(new URL('../js/razorpay-checkout.js', import.meta.url), 'utf8');
const fnMatch = checkoutJs.match(/function normaliseContact\(raw\) \{[\s\S]*?\n  \}/);
assert(fnMatch, 'normaliseContact not found');
const normaliseContact = new Function(fnMatch[0] + '; return normaliseContact;')();
assert.strictEqual(normaliseContact('98765 43210'), '+919876543210');
assert.strictEqual(normaliseContact('+91 98765-43210'), '+919876543210');
assert.strictEqual(normaliseContact('09876543210'), '+919876543210');
assert.strictEqual(normaliseContact('919876543210'), '+919876543210');
assert.strictEqual(normaliseContact('(98765) 43210'), '+919876543210');
assert.strictEqual(normaliseContact(''), '');
assert(checkoutJs.includes('readonly: { email:'), 'email prefill must be readonly in Checkout');
assert(!checkoutJs.includes('contact: !!cleanPrefill.contact'), 'contact must not be readonly: it rendered blank in preview test');

assert(checkoutJs.includes('config: PAYMENT_METHODS_CONFIG'), 'website Checkout must pass payment methods config');
const configMatch = checkoutJs.match(/var PAYMENT_METHODS_CONFIG = (\{[\s\S]*?\n  \});/);
assert(configMatch, 'PAYMENT_METHODS_CONFIG not found');
const paymentMethodsConfig = new Function('return ' + configMatch[1])();
assert.deepStrictEqual(paymentMethodsConfig, {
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
});
const createOrder = fs.readFileSync(new URL('../api/razorpay/create-order.js', import.meta.url), 'utf8');
assert(!createOrder.includes('diag'), 'temporary diag endpoint must be removed before main');

console.log('All Razorpay checkout tests passed.');
