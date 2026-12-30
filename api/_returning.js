// Returning-client lookup helpers. Profile data stays server-side: browser
// endpoints expose only a status, never name, email or birth details.
import { appsScript } from './_razorpay.js';

export const RETURNING_STATUSES = ['matched', 'email_required', 'name_required', 'not_found'];

export function validPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}
export function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

export async function lookupReturning(body, callAppsScript = appsScript) {
  if (!validPhone(body && body.phone)) return { status: 'not_found', client: null };
  const out = await callAppsScript({
    action: 'returningClientLookup',
    phone: String(body.phone),
    name: String(body.returningName || body.name || '').trim(),
    email: String(body.returningEmail || body.email || '').trim()
  }).catch(() => null);
  const status = out && RETURNING_STATUSES.includes(out.status) ? out.status : 'not_found';
  return { status, client: status === 'matched' && out.client ? out.client : null };
}

export function mergeReturning(body, client) {
  return {
    ...body,
    returning: true,
    clientType: 'returning_client',
    name: client.name || '',
    email: client.email || '',
    phone: body.phone,
    dob: client.dob || '',
    tob: client.tob || '',
    pob: client.pob || '',
    timeOfBirthAccuracy: client.timeOfBirthAccuracy || ''
  };
}
