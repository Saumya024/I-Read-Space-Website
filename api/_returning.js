// Returning-client lookup helpers. Profile data stays server-side: browser
// endpoints expose only a status, never name, email or birth details.
import { appsScript } from './_razorpay.js';

export const RETURNING_STATUSES = ['matched', 'name_required', 'not_found'];

export function dummyEmail(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return 'booking+' + (digits || 'client') + '@ireadspace.com';
}
export function bookingEmail(email, phone) {
  const clean = String(email || '').trim();
  return validEmail(clean) ? clean : dummyEmail(phone);
}

export function validPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15;
}
export function validEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

const lookupCache = new Map();
export async function lookupReturning(body, callAppsScript = appsScript) {
  if (!validPhone(body && body.phone)) return { status: 'not_found', client: null };
  const cacheKey = [body.phone, body.returningName || body.name || '', body.returningEmail || body.email || ''].join('|').toLowerCase();
  if (callAppsScript === appsScript) {
    const hit = lookupCache.get(cacheKey);
    if (hit && hit.expires > Date.now()) return hit.promise;
  }
  const request = (async () => {
  const out = await callAppsScript({
    action: 'returningClientLookup',
    phone: String(body.phone),
    name: String(body.returningName || body.name || '').trim(),
    email: String(body.returningEmail || body.email || '').trim()
  }).catch(() => null);
  // Legacy Apps Script versions may still return email_required. Email is
  // never asked now: a matched client proceeds with a dummy address.
  const rawStatus = out && out.status === 'email_required' ? 'matched' : (out && out.status);
  const status = RETURNING_STATUSES.includes(rawStatus) ? rawStatus : 'not_found';
  const client = status === 'matched' && out.client ? { ...out.client, email: bookingEmail(out.client.email, body.phone) } : null;
  return { status, client };
  })();
  if (callAppsScript === appsScript) {
    lookupCache.set(cacheKey, { expires: Date.now() + 60000, promise: request });
    request.catch(() => lookupCache.delete(cacheKey));
  }
  return request;
}

export function mergeReturning(body, client) {
  return {
    ...body,
    returning: true,
    clientType: 'returning_client',
    name: client.name || '',
    email: bookingEmail(client.email, body.phone),
    phone: body.phone,
    dob: client.dob || '',
    tob: client.tob || '',
    pob: client.pob || '',
    timeOfBirthAccuracy: client.timeOfBirthAccuracy || ''
  };
}
