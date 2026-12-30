// WhatsApp Flows booking endpoint logic. Flow JSON 7.3, Data API 4.0.
// Private key comes only from WHATSAPP_FLOW_PRIVATE_KEY env. Never commit it.
import crypto from 'crypto';
import { appsScript } from './_razorpay.js';
import { lookupReturning, validEmail } from './_returning.js';

function tokenSecret() {
  return (process.env.WHATSAPP_FLOW_TOKEN_SECRET || process.env.WHATSAPP_APP_SECRET || '').trim();
}
export function makeFlowToken(waId, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({
    wa: String(waId).replace(/\D/g, ''), exp: now + 2 * 3600000,
    nonce: crypto.randomBytes(12).toString('base64url')
  })).toString('base64url');
  const sig = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  return payload + '.' + sig;
}
export function parseFlowToken(token, now = Date.now()) {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig || !tokenSecret()) return null;
  const expected = crypto.createHmac('sha256', tokenSecret()).update(payload).digest('base64url');
  const a = Buffer.from(sig), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.wa && data.exp > now ? data : null;
  } catch { return null; }
}
export function verifyFlowTokenSignature(jwt, flowToken, appSecret) {
  if (!jwt) return true; // optional in Data API 4.0
  const parts = String(jwt).split('.');
  if (parts.length !== 3 || !appSecret) return false;
  const expected = crypto.createHmac('sha256', appSecret).update(parts[0] + '.' + parts[1]).digest('base64url');
  const a = Buffer.from(parts[2]), b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.flow_token === flowToken || payload.flowToken === flowToken;
  } catch { return false; }
}
export function decryptFlowRequest(body, privateKeyPem) {
  const key = crypto.createPrivateKey(String(privateKeyPem || '').replace(/\\n/g, '\n'));
  const aesKey = crypto.privateDecrypt(
    { key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
    Buffer.from(body.encrypted_aes_key, 'base64'));
  const flowData = Buffer.from(body.encrypted_flow_data, 'base64');
  const iv = Buffer.from(body.initial_vector, 'base64');
  const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, iv);
  decipher.setAuthTag(flowData.subarray(-16));
  const plain = Buffer.concat([decipher.update(flowData.subarray(0, -16)), decipher.final()]).toString('utf8');
  return { payload: JSON.parse(plain), aesKey, iv };
}
export function encryptFlowResponse(response, aesKey, iv) {
  const flipped = Buffer.from(Array.from(iv, (byte) => byte ^ 0xff));
  const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, flipped);
  return Buffer.concat([
    cipher.update(JSON.stringify(response), 'utf8'), cipher.final(), cipher.getAuthTag()
  ]).toString('base64');
}
export function flowMsg(to, flowId, flowToken, recognized = false) {
  return {
    to, type: 'interactive',
    interactive: {
      type: 'flow',
      body: { text: recognized ? 'Welcome back. Pick your session and a time that suits you.' : 'Book your session here. Pick a time, add your details, then pay securely.' },
      action: { name: 'flow', parameters: {
        flow_message_version: '3', flow_token: flowToken, flow_id: String(flowId),
        flow_cta: 'Book a Session', flow_action: 'data_exchange'
      } }
    }
  };
}

const CARRY = ['client_type','returning_name','duration','format','appointment_date','slot_start',
  'name','email','dob','knows_tob','tob','pob','area','unclear','payment_method'];
function carry(data = {}) {
  const out = {};
  for (const key of CARRY) out[key] = data[key] == null ? '' : String(data[key]);
  return out;
}
function istDateKey(iso) { return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }); }
function istTimeLabel(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', {
    timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true
  }).toUpperCase() + ' IST';
}
export const flowDeps = {
  lookup: (phone, name, email) => lookupReturning({ phone, returningName: name, returningEmail: email }),
  fetchSlots: null, // injected by _whatsapp to avoid a cycle
  heldSlots: async () => {
    const out = await appsScript({ action: 'heldSlots' }).catch(() => null);
    return out && Array.isArray(out.slots) ? out.slots : [];
  },
  slotAvailable: null,
  slotHold: async (slotStart, email) => {
    const out = await appsScript({ action: 'slotHold', slotStart, email }).catch(() => null);
    return !!(out && out.held);
  },
  createOrderAndLink: null,
  createInternationalPending: null,
  handoffAlert: async () => null
};

export async function handleFlowPayload(payload, deps) {
  const action = payload.action;
  if (action === 'ping') return { data: { status: 'active' } };
  if (payload.data && payload.data.error) return { data: { acknowledged: true } };
  const token = parseFlowToken(payload.flow_token);
  if (!token) {
    const err = new Error('Flow token expired'); err.status = 427; throw err;
  }
  const waId = token.wa;
  const data = carry(payload.data || {});

  if (action === 'INIT' || action === 'BACK') {
    const found = await deps.lookup(waId, '', '');
    const recognized = found.status !== 'not_found';
    return { screen: 'START', data: {
      recognized, client_type: recognized ? 'returning' : 'first',
      intro: recognized
        ? 'Welcome back. We have your saved details, so this will be quick.'
        : 'Lovely. Is this your first session with Saumyaa, or have you booked with her before?'
    } };
  }
  if (action !== 'data_exchange') return { data: { acknowledged: true } };

  switch (payload.screen) {
    case 'START': {
      if (data.client_type !== 'returning') return { screen: 'SESSION', data };
      const found = await deps.lookup(waId, data.returning_name, '');
      if (found.status === 'name_required') return { screen: 'NAME_CHECK', data };
      if (found.status === 'not_found') {
        return { screen: 'START', data: { recognized: false, client_type: 'first',
          intro: 'We could not match this number to a previous booking. Please continue as a first booking, or close this and tap Chat with Saumyaa.',
          error_message: 'We could not match this number.' } };
      }
      return { screen: 'SESSION', data };
    }
    case 'NAME_CHECK': {
      const found = await deps.lookup(waId, data.returning_name, '');
      if (found.status === 'not_found' || found.status === 'name_required') {
        return { screen: 'NAME_CHECK', data: { ...data, error_message: 'Please check the full name used for your previous booking.' } };
      }
      return { screen: 'SESSION', data };
    }
    case 'SESSION': {
      if (!['30','60','90'].includes(data.duration) || !['audio','video'].includes(data.format)) {
        return { screen: 'SESSION', data: { ...data, error_message: 'Please choose a session length and format.' } };
      }
      const min = new Date(); const max = new Date(Date.now() + 30 * 86400000);
      return { screen: 'DATE', data: { ...data,
        min_date: min.toISOString().slice(0, 10), max_date: max.toISOString().slice(0, 10) } };
    }
    case 'DATE': {
      let slots = [];
      try { slots = await deps.fetchSlots(Number(data.duration)); } catch { slots = []; }
      const held = new Set((await deps.heldSlots().catch(() => [])).map((x) => new Date(x).getTime()));
      const open = slots.filter((x) => istDateKey(x) === data.appointment_date && !held.has(new Date(x).getTime())).slice(0, 20);
      if (!open.length) return { screen: 'DATE', data: { ...data,
        min_date: new Date().toISOString().slice(0, 10),
        max_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
        error_message: 'No open times on that date. Please pick another date.' } };
      return { screen: 'SLOTS', data: { ...data,
        slots: open.map((iso) => ({ id: iso, title: istTimeLabel(iso) })) } };
    }
    case 'SLOTS': {
      if (!data.slot_start) return { screen: 'DATE', data: { ...data, error_message: 'Please pick a time.' } };
      if (data.client_type === 'returning') {
        const found = await deps.lookup(waId, data.returning_name, '');
        return { screen: 'DETAILS_RETURNING', data: { ...data, email_needed: found.status === 'email_required' } };
      }
      return { screen: 'DETAILS_NEW', data };
    }
    case 'DETAILS_NEW': {
      if (!data.name || !validEmail(data.email) || !data.dob || !data.pob ||
          (data.knows_tob === 'yes' && !data.tob)) {
        return { screen: 'DETAILS_NEW', data: { ...data, error_message: 'Please complete your details. Email is needed for your calendar invite.' } };
      }
      if (data.knows_tob === 'no') data.tob = 'Exact time not known';
      return { screen: 'AREA', data };
    }
    case 'DETAILS_RETURNING': {
      const found = await deps.lookup(waId, data.returning_name, data.email);
      if (found.status === 'email_required') {
        return { screen: 'DETAILS_RETURNING', data: { ...data, email_needed: true,
          error_message: 'Please add your email once for your calendar invite.' } };
      }
      if (found.status !== 'matched') {
        return { screen: 'DETAILS_RETURNING', data: { ...data, email_needed: true,
          error_message: 'Please check your email and try again.' } };
      }
      return { screen: 'AREA', data };
    }
    case 'AREA': {
      if (!data.area) return { screen: 'AREA', data: { ...data, error_message: 'Please choose a primary area.' } };
      const when = new Date(data.slot_start).toLocaleString('en-IN', {
        timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long',
        hour: 'numeric', minute: '2-digit', hour12: true });
      return { screen: 'SUMMARY', data: { ...data,
        summary_text: data.duration + ' minutes, ' + data.format + '\n' + when + ' IST\nFocus: ' + data.area } };
    }
    case 'SUMMARY': {
      let booking;
      if (data.client_type === 'returning') {
        const found = await deps.lookup(waId, data.returning_name, data.email);
        if (found.status !== 'matched' || !found.client) {
          return { screen: 'DETAILS_RETURNING', data: { ...data, email_needed: true,
            error_message: 'Please add your email once for your calendar invite.' } };
        }
        booking = { name: found.client.name, email: found.client.email, phone: waId,
          dob: found.client.dob, tob: found.client.tob, pob: found.client.pob,
          clientType: 'returning_client' };
      } else {
        booking = { name: data.name, email: data.email, phone: waId, dob: data.dob,
          tob: data.tob, pob: data.pob, clientType: 'new_client' };
      }
      booking = { ...booking, area: data.area, unclear: data.unclear,
        sessionType: data.format, duration: Number(data.duration), slotStart: data.slot_start };
      const available = await deps.slotAvailable(booking.duration, booking.slotStart).catch(() => null);
      const held = available === false ? true : await deps.slotHold(booking.slotStart, booking.email).catch(() => false);
      if (available === false || held) {
        return { screen: 'DATE', data: { ...data, slot_start: '',
          min_date: new Date().toISOString().slice(0, 10),
          max_date: new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
          error_message: 'That time was just taken. Please pick another date.' } };
      }
      if (data.payment_method === 'international') {
        const manual = await deps.createInternationalPending(booking);
        const details = [
          'Name: ' + booking.name,
          'Session: ' + booking.duration + ' minutes, ' + (booking.sessionType === 'video' ? 'Video' : 'Audio'),
          'Slot: ' + new Date(booking.slotStart).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) + ' IST',
          'Phone: +' + booking.phone,
          'Email: ' + booking.email,
          'Area: ' + booking.area
        ].join('\n');
        await deps.handoffAlert({ waId, name: booking.name, reason: 'international_payment',
          lastMessage: 'International manual payment requested', details }).catch(() => null);
        return { screen: 'SUCCESS', data: { extension_message_response: { params: {
          flow_token: payload.flow_token, payment_method: 'international',
          manual_id: manual.manualId, slot_start: booking.slotStart,
          duration: String(booking.duration), format: booking.sessionType
        } } } };
      }
      if (data.payment_method !== 'inr') {
        return { screen: 'SUMMARY', data: { ...data, error_message: 'Please choose how you would like to pay.' } };
      }
      const result = await deps.createOrderAndLink(booking);
      return { screen: 'SUCCESS', data: { extension_message_response: { params: {
        flow_token: payload.flow_token, payment_url: result.paymentUrl,
        order_id: result.orderId, slot_start: booking.slotStart,
        duration: String(booking.duration), format: booking.sessionType
      } } } };
    }
    default:
      return { screen: 'START', data: { recognized: false, client_type: 'first',
        intro: 'Lovely. Is this your first session with Saumyaa, or have you booked with her before?' } };
  }
}
