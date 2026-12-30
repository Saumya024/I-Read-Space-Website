// Local tests, ephemeral keys only. Run: node scripts/test-whatsapp-flow.mjs
import fs from 'fs';
import assert from 'assert';
import crypto from 'crypto';
process.env.WHATSAPP_APP_SECRET = 'test_app_secret';
import {
  decryptFlowRequest, encryptFlowResponse, handleFlowPayload,
  makeFlowToken, parseFlowToken, flowMsg
} from '../api/_whatsapp_flow.js';
import { handleMessage, greetingMsg, COPY } from '../api/_whatsapp.js';
import { extractMessages } from '../api/whatsapp/webhook.js';

// Flow JSON structure
const flow = JSON.parse(fs.readFileSync(new URL('../whatsapp/booking-flow.json', import.meta.url), 'utf8'));
assert.strictEqual(flow.version, '7.3');
assert.strictEqual(flow.data_api_version, '4.0');
const ids = flow.screens.map((s) => s.id);
assert.deepStrictEqual(ids, ['START','NAME_CHECK','SESSION','DATE','SLOTS','DETAILS_NEW','DETAILS_RETURNING','AREA','SUMMARY']);
for (const [from, next] of Object.entries(flow.routing_model)) {
  assert(ids.includes(from), from);
  for (const n of next) assert(ids.includes(n), n);
}
assert.strictEqual(flow.screens.at(-1).terminal, true);
const flowText = JSON.stringify(flow);
assert(!/₹|Rs\.?\s?\d|\$\d/.test(flowText), 'no prices in Flow');
assert(!flowText.includes('—'), 'no em dash in Flow');
assert(flowText.includes('Pay in INR') && flowText.includes('International Payment'));

// Crypto roundtrip exactly as Meta client does it
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const aesKey = crypto.randomBytes(16);
const iv = crypto.randomBytes(16);
const requestPayload = { version: '4.0', action: 'ping' };
const cipher = crypto.createCipheriv('aes-128-gcm', aesKey, iv);
const encryptedData = Buffer.concat([
  cipher.update(JSON.stringify(requestPayload), 'utf8'), cipher.final(), cipher.getAuthTag()]);
const encryptedKey = crypto.publicEncrypt(
  { key: publicKey, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, aesKey);
const decrypted = decryptFlowRequest({
  encrypted_flow_data: encryptedData.toString('base64'),
  encrypted_aes_key: encryptedKey.toString('base64'),
  initial_vector: iv.toString('base64')
}, privatePem);
assert.deepStrictEqual(decrypted.payload, requestPayload);
const responseB64 = encryptFlowResponse({ data: { status: 'active' } }, decrypted.aesKey, decrypted.iv);
const flipped = Buffer.from(Array.from(iv, (b) => b ^ 0xff));
const rawResponse = Buffer.from(responseB64, 'base64');
const decipher = crypto.createDecipheriv('aes-128-gcm', aesKey, flipped);
decipher.setAuthTag(rawResponse.subarray(-16));
const plainResponse = Buffer.concat([
  decipher.update(rawResponse.subarray(0, -16)), decipher.final()]).toString('utf8');
assert.deepStrictEqual(JSON.parse(plainResponse), { data: { status: 'active' } });

// Token carries sender phone, tamper-proof
const waId = '919876543210';
const token = makeFlowToken(waId);
assert.strictEqual(parseFlowToken(token).wa, waId);
assert.strictEqual(parseFlowToken(token.slice(0, -2) + 'xx'), null);

// Endpoint actions with mocked deps: returning, missing email, slots, payment
let lookupStatus = 'email_required';
const deps = {
  lookup: async (phone, name, email) => {
    assert.strictEqual(phone, waId);
    if (email) return { status: 'matched', client: {
      name: 'Old Client', email, dob: '1 Jan 1990', tob: '9 am', pob: 'Pune, India' } };
    return { status: lookupStatus, client: null };
  },
  fetchSlots: async () => ['2027-01-27T15:00:00.000Z', '2027-01-27T16:00:00.000Z'],
  heldSlots: async () => ['2027-01-27T16:00:00.000Z'],
  slotAvailable: async () => true,
  slotHold: async () => false,
  createOrderAndLink: async (booking) => {
    assert.strictEqual(booking.phone, waId);
    assert.strictEqual(booking.email, 'old@example.com');
    assert.strictEqual(booking.dob, '1 Jan 1990');
    assert.strictEqual(booking.clientType, 'returning_client');
    assert.strictEqual(booking.duration, 60);
    return { orderId: 'order_flow', paymentUrl: 'https://rzp.io/rzp/flow' };
  },
  lastInternational: null, alerts: [],
  createInternationalPending: async (booking) => { deps.lastInternational = booking; return { manualId: 'irs_intl_flow' }; },
  handoffAlert: async (info) => { deps.alerts.push(info); }
};
const call = (screen, data, action = 'data_exchange') =>
  handleFlowPayload({ version: '4.0', action, screen, data, flow_token: token }, deps);

let out = await handleFlowPayload({ version: '4.0', action: 'ping' }, deps);
assert.deepStrictEqual(out, { data: { status: 'active' } });
out = await handleFlowPayload({ version: '4.0', action: 'INIT', flow_token: token }, deps);
assert.strictEqual(out.screen, 'START');
assert.strictEqual(out.data.recognized, true);
assert.strictEqual(out.data.client_type, 'returning');
out = await call('START', { client_type: 'returning' });
assert.strictEqual(out.screen, 'SESSION');
out = await call('SESSION', { client_type: 'returning', duration: '60', format: 'audio' });
assert.strictEqual(out.screen, 'DATE');
out = await call('DATE', { client_type: 'returning', duration: '60', format: 'audio', appointment_date: '2027-01-27' });
assert.strictEqual(out.screen, 'SLOTS');
assert.strictEqual(out.data.slots.length, 1, 'held slot excluded');
assert(out.data.slots[0].title.includes('IST'));
const base = { client_type: 'returning', duration: '60', format: 'audio',
  appointment_date: '2027-01-27', slot_start: '2027-01-27T15:00:00.000Z' };
out = await call('SLOTS', base);
assert.strictEqual(out.screen, 'DETAILS_RETURNING');
assert.strictEqual(out.data.email_needed, true);
out = await call('DETAILS_RETURNING', { ...base, email: '' });
assert.strictEqual(out.screen, 'DETAILS_RETURNING');
assert(out.data.error_message.includes('email'));
out = await call('DETAILS_RETURNING', { ...base, email: 'old@example.com' });
assert.strictEqual(out.screen, 'AREA');
out = await call('AREA', { ...base, email: 'old@example.com', area: 'Career & Finances', unclear: '' });
assert.strictEqual(out.screen, 'SUMMARY');
assert(out.data.summary_text.includes('60 minutes'));
out = await call('SUMMARY', { ...base, email: 'old@example.com', area: 'Career & Finances', unclear: '', payment_method: 'inr' });
assert.strictEqual(out.screen, 'SUCCESS');
assert.strictEqual(out.data.extension_message_response.params.payment_url, 'https://rzp.io/rzp/flow');
out = await call('SUMMARY', { ...base, email: 'old@example.com', area: 'Career & Finances', unclear: '', payment_method: 'international' });
assert.strictEqual(out.screen, 'SUCCESS');
assert.strictEqual(out.data.extension_message_response.params.payment_method, 'international');
assert.strictEqual(out.data.extension_message_response.params.manual_id, 'irs_intl_flow');
assert.strictEqual(deps.lastInternational.clientType, 'returning_client');
assert.strictEqual(deps.alerts.at(-1).reason, 'international_payment');
for (const bit of ['Old Client','60 minutes, Audio','IST','+'+waId,'old@example.com','Area: Career & Finances']) assert(deps.alerts.at(-1).details.includes(bit), bit);
assert.strictEqual(out.data.extension_message_response.params.flow_token, token);

// New client validation: email required once
lookupStatus = 'not_found';
out = await call('DETAILS_NEW', { client_type: 'first', duration: '30', format: 'video',
  appointment_date: '2027-01-27', slot_start: '2027-01-27T15:00:00.000Z',
  name: 'New Client', email: '', dob: '1992-08-14', knows_tob: 'no', tob: '', pob: 'Delhi, India' });
assert.strictEqual(out.screen, 'DETAILS_NEW');
out = await call('DETAILS_NEW', { client_type: 'first', duration: '30', format: 'video',
  appointment_date: '2027-01-27', slot_start: '2027-01-27T15:00:00.000Z',
  name: 'New Client', email: 'new@example.com', dob: '1992-08-14', knows_tob: 'no', tob: '', pob: 'Delhi, India' });
assert.strictEqual(out.screen, 'AREA');

// Flow send payload + greeting list + completion webhook to Pay Securely CTA
const sentFlow = flowMsg(waId, '123456', token, true);
assert.strictEqual(sentFlow.interactive.type, 'flow');
assert.strictEqual(sentFlow.interactive.action.parameters.flow_message_version, '3');
assert.strictEqual(sentFlow.interactive.action.parameters.flow_action, 'data_exchange');
const greet = greetingMsg(waId, false);
assert.strictEqual(greet.interactive.body.text, COPY.welcome);
assert.strictEqual(greet.interactive.type, 'button');
assert.deepStrictEqual(greet.interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);

const extracted = extractMessages({ entry: [{ changes: [{ value: {
  contacts: [{ wa_id: waId, profile: { name: 'Old' } }],
  messages: [{ from: waId, id: 'nfm1', type: 'interactive', interactive: {
    type: 'nfm_reply',
    nfm_reply: { name: 'flow', response_json: JSON.stringify({
      flow_token: token, payment_url: 'https://rzp.io/rzp/flow',
      order_id: 'order_flow', slot_start: '2027-01-27T15:00:00.000Z' }) }
  } }]
} }] }] });
assert.strictEqual(extracted[0].flowResponse.payment_url, 'https://rzp.io/rzp/flow');

const sent = []; let state = null;
const waDeps = {
  send: async (p) => { sent.push(p); return {}; },
  getState: async () => state,
  setState: async (id, s) => { state = JSON.parse(JSON.stringify(s)); },
  handoffAlert: async () => {},
  clientLookup: async () => ({ tags: ['existing_client'], name: 'Old Client' }),
  flowId: '123456', makeFlowToken: () => token
};
await handleMessage({ from: waId, id: 'f1', name: 'Old', text: '', buttonId: 'intent:book' }, waDeps);
assert.strictEqual(sent.at(-1).interactive.type, 'flow');
await handleMessage(extracted[0], waDeps);
assert.strictEqual(sent.at(-1).interactive.type, 'cta_url');
assert.strictEqual(sent.at(-1).interactive.action.parameters.display_text, 'Pay Securely');
assert.strictEqual(sent.at(-1).interactive.action.parameters.url, 'https://rzp.io/rzp/flow');
// Duplicate completion does not resend payment CTA
const count = sent.length;
await handleMessage({ ...extracted[0], id: 'nfm2' }, waDeps);
assert.strictEqual(sent.length, count);
// International Flow completion: exact copy, handed off, duplicate suppressed
state = null; sent.length = 0;
const manualMsg = { from: waId, id: 'nfm3', name: 'Old', text: '', flowResponse: {
  payment_method: 'international', manual_id: 'irs_intl_flow', slot_start: '2027-01-27T15:00:00.000Z' } };
await handleMessage(manualMsg, waDeps);
assert.strictEqual(sent.at(-1).text.body, COPY.internationalPayment);
assert.strictEqual(state.handedOff, true);
const manualCount = sent.length;
await handleMessage({ ...manualMsg, id: 'nfm4' }, waDeps);
assert.strictEqual(sent.length, manualCount);

// No secrets in new files
for (const f of ['api/_whatsapp_flow.js', 'api/whatsapp/flow.js', 'whatsapp/booking-flow.json']) {
  const text = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert(!/BEGIN (RSA )?PRIVATE KEY/.test(text), f);
  assert(!/EAA[A-Za-z0-9]{20,}/.test(text), f);
  assert(!text.includes('—'), f);
}
console.log('All WhatsApp Flow tests passed.');
