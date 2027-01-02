// Razorpay Checkout client helper. India INR checkout on site; the server
// returns { fallback: 'whatsapp' } for non-India visitors and the caller
// runs the existing WhatsApp payment-link flow.
(function (global) {
  'use strict';
  var scriptPromise = null;
  // Keep Checkout focused: UPI, Cards and Wallets only.
  var PAYMENT_METHODS_CONFIG = {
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
  };
  function loadCheckout() {
    if (global.Razorpay) return Promise.resolve();
    if (!scriptPromise) {
      scriptPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = 'https://checkout.razorpay.com/v1/checkout.js';
        s.onload = resolve;
        s.onerror = function () { reject(new Error('Checkout could not load. Please try again or message on WhatsApp.')); };
        document.head.appendChild(s);
      });
    }
    return scriptPromise;
  }

  // payload: create-order body. prefill: { name, email, contact }.
  // Resolves { fallback:true } or { success:true, ... }; rejects with a
  // plain message on failure or dismissed checkout (retry reuses the page).
  function fetchJson(url, body, timeoutMs) {
    var ctrl = ('AbortController' in global) ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 25000) : null;
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (r) {
      if (timer) clearTimeout(timer);
      return r.text().then(function (t) {
        var d = null;
        try { d = JSON.parse(t); } catch (e) { /* non-JSON: auth wall or proxy error */ }
        return { ok: r.ok, status: r.status, d: d };
      });
    }).catch(function (err) {
      if (timer) clearTimeout(timer);
      if (err && err.name === 'AbortError') {
        throw new Error('Payment is taking too long to start. Please try again or message on WhatsApp.');
      }
      throw new Error('Payment could not be started. Please check your connection and try again, or message on WhatsApp.');
    });
  }

  // Razorpay docs: prefill.contact format is +<country code><number>
  // (example +919000090000). Intake and Mentorship forms already collected
  // name, email and phone, so normalise here. Email stays readonly.
  // Contact is deliberately NOT readonly: in the 30 Dec 2026 preview test
  // a correctly formatted +91 contact rendered blank under readonly, which
  // forces re-entry; prefilled-but-editable shows the number and still
  // never asks the customer to type it from scratch.
  function normaliseContact(raw) {
    var v = String(raw || '').trim().replace(/[\s\-()]/g, '');
    if (!v) return '';
    if (v.charAt(0) === '+') return v;
    var digits = v.replace(/\D/g, '');
    if (digits.length === 10) return '+91' + digits;
    if (digits.length === 12 && digits.indexOf('91') === 0) return '+' + digits;
    if (digits.length === 11 && digits.charAt(0) === '0') return '+91' + digits.slice(1);
    return digits ? '+' + digits : '';
  }

  function pay(payload, prefill) {
    var cleanPrefill = {
      name: (prefill && prefill.name) || '',
      email: ((prefill && prefill.email) || '').trim(),
      contact: normaliseContact(prefill && prefill.contact)
    };
    // Load Checkout.js in parallel with order creation, not after it.
    var checkoutReady = loadCheckout();
    checkoutReady.catch(function () {}); // surfaced below if order succeeds
    return fetchJson('/api/razorpay/create-order', payload, 25000)
    .then(function (out) {
      if (out.d && out.d.fallback === 'whatsapp') return { fallback: true };
      if (out.d && out.d.needsInstrument) return { needsInstrument: true, geo: out.d.geo, instruments: out.d.instruments };
      if (!out.ok || !out.d || !out.d.orderId) {
        var orderError = new Error((out.d && out.d.error) || 'Payment could not be started (error ' + out.status + '). Please try again or message on WhatsApp.');
        orderError.returningStatus = out.d && out.d.status;
        throw orderError;
      }
      var order = out.d;
      if (order.prefill) {
        cleanPrefill = {
          name: order.prefill.name || cleanPrefill.name,
          email: String(order.prefill.email || cleanPrefill.email || '').trim(),
          contact: normaliseContact(order.prefill.contact || cleanPrefill.contact)
        };
      }
      return checkoutReady.then(function () {
        return new Promise(function (resolve, reject) {
          var rzp = new global.Razorpay({
            key: order.keyId,
            amount: order.amount,
            currency: order.currency,
            order_id: order.orderId,
            name: order.name,
            description: order.description,
            prefill: cleanPrefill,
            config: PAYMENT_METHODS_CONFIG,
            readonly: { email: !!cleanPrefill.email },
            theme: { color: '#431039' },
            modal: { ondismiss: function () { reject(new Error('Payment was not completed. Your slot is not booked yet. You can try again when ready.')); } },
            handler: function (response) {
              fetchJson('/api/razorpay/verify', {
                  orderId: response.razorpay_order_id,
                  paymentId: response.razorpay_payment_id,
                  signature: response.razorpay_signature
              }, 30000).then(function (out) { return out.d || {}; })
                .then(function (d) {
                  if (d && d.slotLost) { resolve({ slotLost: true, refunded: d.refunded }); return; }
                  if (d && d.success) { resolve(d); return; }
                  reject(new Error((d && d.error) || 'Payment verification is delayed. If money left your account, message on WhatsApp and it will be sorted.'));
                })
                .catch(function () {
                  reject(new Error('Payment verification is delayed. If money left your account, message on WhatsApp and it will be sorted.'));
                });
            }
          });
          // A failed attempt is not the end: Checkout stays open for retry
          // and a later attempt can still succeed. Rejecting here showed
          // "did not go through" even when the retry captured. Only
          // dismissing Checkout ends the flow.
          rzp.on('payment.failed', function () { /* retry inside Checkout */ });
          rzp.open();
        });
      });
    });
  }

  global.IRSRazorpay = { pay: pay, preload: loadCheckout, paymentMethodsConfig: PAYMENT_METHODS_CONFIG };
})(window);
