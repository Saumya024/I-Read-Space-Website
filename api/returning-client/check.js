// POST /api/returning-client/check
// Returns only { status }. Stored profile details never reach the browser.
import { json } from '../_razorpay.js';
import { lookupReturning } from '../_returning.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  const body = req.body || {};
  if (body.website) return json(res, 200, { status: 'not_found' });
  const result = await lookupReturning(body);
  return json(res, 200, { status: result.status });
}
