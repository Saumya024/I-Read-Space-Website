// GET /api/razorpay/held-slots
// Slot start times currently held by a pending or paid checkout, so the
// schedule page never shows a taken slot as selectable. Returns start
// times only, no personal data. Empty list when Apps Script is unreachable
// or not yet redeployed; Cal.com availability still governs paid slots.
// Short in-function cache: Apps Script measured about 3s live, and holds
// change slowly. Create-order still rechecks holds before payment.
import { appsScript, json } from '../_razorpay.js';

let cache = null;
export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  if (!cache || cache.expires <= Date.now()) {
    const promise = appsScript({ action: 'heldSlots' })
      .then((out) => out && Array.isArray(out.slots) ? out.slots : [])
      .catch(() => []);
    cache = { expires: Date.now() + 10000, promise };
  }
  const slots = await cache.promise;
  return json(res, 200, { slots });
}
