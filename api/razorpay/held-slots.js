// GET /api/razorpay/held-slots
// Slot start times currently held by a pending or paid checkout, so the
// schedule page never shows a taken slot as selectable. Returns start
// times only, no personal data. Empty list when Apps Script is unreachable
// or not yet redeployed; Cal.com availability still governs paid slots.
import { appsScript, json } from '../_razorpay.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  const out = await appsScript({ action: 'heldSlots' }).catch(() => null);
  const slots = out && Array.isArray(out.slots) ? out.slots : [];
  return json(res, 200, { slots });
}
