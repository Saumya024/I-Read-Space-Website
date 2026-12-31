// /api/whatsapp/webhook
// GET: Meta verification handshake (hub.mode / hub.verify_token /
// hub.challenge) against WHATSAPP_VERIFY_TOKEN.
// POST: Cloud API message webhooks, HMAC verified with WHATSAPP_APP_SECRET
// (x-hub-signature-256) over the raw body, then greeting/button/Flow routing in
// api/_whatsapp.js. Status callbacks are acknowledged and ignored.
import { verifySignature, handleMessage } from '../_whatsapp.js';
import { extractDmMessages, handleDmMessage } from '../_meta_dm.js';
import { json } from '../_razorpay.js';

export const config = { api: { bodyParser: false } };

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function extractMessages(payload) {
  const out = [];
  for (const entry of payload.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};
      const names = {};
      for (const c of value.contacts || []) names[c.wa_id] = c.profile && c.profile.name;
      for (const m of value.message_echoes || []) {
        out.push({ from: m.to, id: m.id, name: '', text: '', buttonId: '', listId: '', echo: true });
      }
      for (const m of value.messages || []) {
        const msg = { from: m.from, id: m.id, name: names[m.from] || '', text: '', buttonId: '', listId: '' };
        if (m.type === 'text') msg.text = (m.text && m.text.body) || '';
        if (m.type === 'interactive' && m.interactive) {
          if (m.interactive.button_reply) msg.buttonId = m.interactive.button_reply.id || '';
          if (m.interactive.list_reply) msg.listId = m.interactive.list_reply.id || '';
          if (m.interactive.nfm_reply) {
            try { msg.flowResponse = JSON.parse(m.interactive.nfm_reply.response_json || '{}'); }
            catch { msg.flowResponse = {}; }
          }
        }
        if (m.type === 'button') msg.text = (m.button && m.button.text) || '';
        out.push(msg);
      }
    }
  }
  return out;
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    const q = req.query || {};
    const expected = (process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    if (q['hub.mode'] === 'subscribe' && expected && q['hub.verify_token'] === expected) {
      res.setHeader('Content-Type', 'text/plain');
      return res.status(200).send(String(q['hub.challenge'] || ''));
    }
    return json(res, 403, { error: 'Verification failed' });
  }
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  const appSecret = (process.env.META_DM_APP_SECRET || process.env.WHATSAPP_APP_SECRET || '').trim();
  if (!appSecret) return json(res, 500, { error: 'Webhook not configured' });
  const raw = await readRaw(req);
  if (!verifySignature(raw, req.headers['x-hub-signature-256'], appSecret)) {
    return json(res, 401, { error: 'Invalid signature' });
  }
  let payload;
  try { payload = JSON.parse(raw); } catch (e) { return json(res, 400, { error: 'Invalid JSON' }); }

  // Instagram/Facebook DMs share this function (no extra serverless slot).
  if (payload.object === 'page' || payload.object === 'instagram') {
    if (process.env.META_DM_AUTOMATION_ENABLED !== 'true') {
      return json(res, 200, { received: true, automation: 'paused' });
    }
    try {
      for (const msg of extractDmMessages(payload)) await handleDmMessage(msg);
    } catch (e) {
      console.error('Meta DM webhook handling failed:', e.message);
      return json(res, 500, { error: 'Handling failed, retry' });
    }
    return json(res, 200, { received: true });
  }

  if (process.env.WHATSAPP_AUTOMATION_ENABLED !== 'true') {
    return json(res, 200, { received: true, automation: 'paused' });
  }

  // Process before responding so serverless does not freeze mid-flow.
  // Meta retries on non-200; message-id dedupe in state makes retries safe.
  try {
    for (const msg of extractMessages(payload)) await handleMessage(msg);
  } catch (e) {
    console.error('WhatsApp webhook handling failed:', e.message);
    return json(res, 500, { error: 'Handling failed, retry' });
  }
  return json(res, 200, { received: true });
}
