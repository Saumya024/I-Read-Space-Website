// POST /api/whatsapp/flow
// Meta WhatsApp Flows data-exchange endpoint. Configure this URL as the
// Flow endpoint_uri in WhatsApp Manager / Flows API after uploading the
// RSA public key for the business phone number.
import { verifySignature, fetchCalSlots, defaultDeps } from '../_whatsapp.js';
import { calSlotAvailable } from '../_razorpay.js';
import {
  decryptFlowRequest, encryptFlowResponse, handleFlowPayload,
  flowDeps, verifyFlowTokenSignature
} from '../_whatsapp_flow.js';

export const config = { api: { bodyParser: false } };

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const raw = await readRaw(req);
  const appSecret = (process.env.WHATSAPP_APP_SECRET || '').trim();
  if (appSecret && !verifySignature(raw, req.headers['x-hub-signature-256'], appSecret)) {
    return res.status(432).send('Invalid signature');
  }
  let body;
  try { body = JSON.parse(raw); } catch { return res.status(400).send('Invalid JSON'); }
  let decrypted;
  try {
    decrypted = decryptFlowRequest(body, process.env.WHATSAPP_FLOW_PRIVATE_KEY || '');
  } catch {
    return res.status(421).send('Decryption failed');
  }
  const payload = decrypted.payload;
  if (!verifyFlowTokenSignature(payload.flow_token_signature, payload.flow_token, appSecret)) {
    return res.status(427).send('Invalid flow token');
  }
  try {
    const response = await handleFlowPayload(payload, {
      ...flowDeps,
      fetchSlots: (duration) => fetchCalSlots(duration),
      slotAvailable: (duration, slotStart) => calSlotAvailable(duration, slotStart),
      createOrderAndLink: defaultDeps.createOrderAndLink,
      createInternationalPending: defaultDeps.createInternationalPending,
      handoffAlert: defaultDeps.handoffAlert
    });
    res.setHeader('Content-Type', 'text/plain');
    return res.status(200).send(encryptFlowResponse(response, decrypted.aesKey, decrypted.iv));
  } catch (e) {
    if (e.status === 427) return res.status(427).send('Flow token expired');
    console.error('WhatsApp Flow endpoint failed:', e.message);
    return res.status(500).send('Flow endpoint failed');
  }
}
