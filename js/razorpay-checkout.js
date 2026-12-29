// Razorpay Checkout client helper. India INR checkout on site; the server
// returns { fallback: 'whatsapp' } for non-India visitors and the caller
// runs the existing WhatsApp payment-link flow.
(function (global) {
  'use strict';
  var scriptPromise = null;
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
  function pay(payload, prefill) {
    return fetch('/api/razorpay/create-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (out) {
      if (out.d && out.d.fallback === 'whatsapp') return { fallback: true };
      if (!out.ok || !out.d.orderId) throw new Error((out.d && out.d.error) || 'Payment could not be started. Please try again.');
      var order = out.d;
      return loadCheckout().then(function () {
        return new Promise(function (resolve, reject) {
          var rzp = new global.Razorpay({
            key: order.keyId,
            amount: order.amount,
            currency: order.currency,
            order_id: order.orderId,
            name: order.name,
            description: order.description,
            prefill: prefill || {},
            theme: { color: '#431039' },
            modal: { ondismiss: function () { reject(new Error('Payment was not completed. Your slot is not booked yet. You can try again when ready.')); } },
            handler: function (response) {
              fetch('/api/razorpay/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  orderId: response.razorpay_order_id,
                  paymentId: response.razorpay_payment_id,
                  signature: response.razorpay_signature
                })
              }).then(function (r) { return r.json(); })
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
          rzp.on('payment.failed', function () {
            reject(new Error('That payment did not go through. No booking has been made. Please try again or message on WhatsApp.'));
          });
          rzp.open();
        });
      });
    });
  }

  global.IRSRazorpay = { pay: pay };
})(window);
