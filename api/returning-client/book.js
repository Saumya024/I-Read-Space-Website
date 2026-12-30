// POST /api/returning-client/book
// Non-India returning flow: Apps Script merges the stored profile, creates
// the Cal booking and saves intake server-side. Browser receives status/uid.
import { json } from '../_razorpay.js';
import { appsScript } from '../_razorpay.js';
import { validPhone } from '../_returning.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const body = req.body || {};
  if (body.website) return json(res, 200, { status: 'not_found' });
  if (!validPhone(body.phone) || !body.slotStart || !body.area) {
    return json(res, 400, { status: 'not_found', error: 'Please complete the highlighted fields.' });
  }
  const out = await appsScript({ action: 'returningBooking', data: body }).catch(() => null);
  if (!out || !out.status) return json(res, 502, { error: 'Booking could not be completed. Please try again or message on WhatsApp.' });
  if (out.status !== 'matched') return json(res, 422, { status: out.status });
  if (!out.success) return json(res, 502, { status: 'matched', error: out.error || 'That time is no longer available. Please choose another slot.' });
  return json(res, 200, { status: 'matched', uid: out.uid || '' });
}
