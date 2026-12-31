// Instagram + Facebook DM greeting flow for I Read Space.
// Same safe rules as WhatsApp: automation starts only on an exact
// hi/hello/menu (or a button tap we sent). No keyword automation anywhere.
// Free text hands over silently. Once Saumyaa replies herself (echo) or a
// handover happens, automation stays silent for 7 days from the last human
// activity; every message in that window extends it. After 7 quiet days an
// exact greeting/menu brings the menu back; free text re-hands over silently.
//
// Runs inside the existing /api/whatsapp/webhook function (routed by
// payload.object) so no new serverless function is added.
// Env: META_DM_PAGE_TOKEN (Page access token for the I Read Space Facebook
// Page linked to @ireadspace), META_DM_AUTOMATION_ENABLED=true to enable.
// State reuses the Apps Script WhatsApp State sheet with ig:/fb: keys.
import { appsScript } from './_razorpay.js';
import { COPY, LINKS_URL, HANDOVER_SILENCE_MS, normalise } from './_whatsapp.js';

export const BOOK_URL = 'https://ireadspace.com/links.html';

export function isDmGreeting(text) {
  const t = normalise(text).trim();
  return t === 'hi' || t === 'hello' || t === 'menu';
}

// Extract normalised DM events from a Messenger/Instagram webhook payload.
// object: 'page' (Facebook) or 'instagram'. Echoes are Saumyaa's own replies.
export function extractDmMessages(payload) {
  const channel = payload && payload.object === 'instagram' ? 'ig' : 'fb';
  const out = [];
  for (const entry of (payload && payload.entry) || []) {
    for (const ev of entry.messaging || []) {
      const senderId = ev.sender && ev.sender.id;
      if (!senderId) continue;
      if (ev.message && ev.message.is_echo) {
        // Echo recipient is the client; sender is the Page/IG account.
        const to = ev.recipient && ev.recipient.id;
        if (to) out.push({ channel, from: to, id: ev.message.mid || '', text: '', payload: '', echo: true });
        continue;
      }
      if (ev.delivery || ev.read) continue;
      const msg = { channel, from: senderId, id: '', text: '', payload: '', echo: false };
      if (ev.message) {
        msg.id = ev.message.mid || '';
        msg.text = ev.message.text || '';
        if (ev.message.quick_reply) msg.payload = ev.message.quick_reply.payload || '';
      }
      if (ev.postback) {
        msg.id = ev.postback.mid || '';
        msg.payload = ev.postback.payload || '';
      }
      if (msg.text || msg.payload) out.push(msg);
    }
  }
  return out;
}

export function greetingMessage(psid) {
  return {
    recipient: { id: psid },
    messaging_type: 'RESPONSE',
    message: {
      attachment: {
        type: 'template',
        payload: {
          template_type: 'button',
          text: COPY.welcome + ' ' + COPY.welcomeSession + ' ' + COPY.welcomeStart,
          buttons: [
            { type: 'web_url', url: BOOK_URL, title: 'Book a Session' },
            { type: 'web_url', url: LINKS_URL, title: 'View Prices/Services' },
            { type: 'postback', title: 'Chat with Saumyaa', payload: 'dm:chat' }
          ]
        }
      }
    }
  };
}

export function textMessage(psid, text) {
  return { recipient: { id: psid }, messaging_type: 'RESPONSE', message: { text } };
}

export async function sendDm(payload, fetchImpl = fetch) {
  const token = (process.env.META_DM_PAGE_TOKEN || '').trim();
  if (!token) throw new Error('META_DM_PAGE_TOKEN not configured');
  const res = await fetchImpl('https://graph.facebook.com/v21.0/me/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('Meta DM send error', res.status, JSON.stringify(data).slice(0, 300));
    throw new Error('Meta DM send failed ' + res.status);
  }
  return data;
}

export const dmDeps = {
  send: (payload) => sendDm(payload),
  getState: async (key) => {
    const out = await appsScript({ action: 'waGetState', waId: key }).catch(() => null);
    return out && out.state ? out.state : null;
  },
  setState: async (key, state) => { await appsScript({ action: 'waSetState', waId: key, state }).catch(() => null); },
  handoffAlert: async (info) => { await appsScript({ action: 'waHandoff', ...info }).catch(() => null); }
};

function touch(state, now = Date.now()) {
  state.lastHumanActivity = now;
  state.handoverUntil = now + HANDOVER_SILENCE_MS;
  state.pausedUntil = state.handoverUntil;
}

export async function handleDmMessage(msg, deps = dmDeps, now = Date.now()) {
  const key = msg.channel + ':' + msg.from;
  let state = (await deps.getState(key)) || { step: null, seen: false };
  if (msg.id && state.lastMsgId === msg.id) return; // Meta retry dedupe
  if (msg.id) state.lastMsgId = msg.id;

  // Saumyaa replied herself: human takeover, 7-day silence, no reply/alert.
  if (msg.echo) {
    state.handedOff = true;
    state.handoverReason = state.handoverReason || 'human_reply';
    touch(state, now);
    await deps.setState(key, state);
    return;
  }

  if (state.handedOff) {
    const until = state.handoverUntil || (state.lastHumanActivity ? state.lastHumanActivity + HANDOVER_SILENCE_MS : 0);
    if (until > now) {
      // Inside the window: extend, stay silent, no repeat alert.
      touch(state, now);
      await deps.setState(key, state);
      return;
    }
    state.handedOff = false;
    state.handoverUntil = 0;
    state.handoverReason = '';
  }

  if (msg.payload === 'dm:chat') {
    state.handedOff = true;
    state.handoverReason = 'chat_request';
    touch(state, now);
    await deps.setState(key, state); // no email alert, same as WhatsApp
    await deps.send(textMessage(msg.from, COPY.bookChat));
    return;
  }

  if (!msg.payload && isDmGreeting(msg.text)) {
    state.seen = true;
    await deps.setState(key, state);
    await deps.send(greetingMessage(msg.from));
    return;
  }

  // Any other free text (including charges/book/discount wording): silent
  // handover with one email alert. Never a keyword reply.
  state.handedOff = true;
  state.handoverReason = 'free_text';
  touch(state, now);
  await Promise.all([
    deps.setState(key, state),
    deps.handoffAlert({ waId: key, name: '', reason: 'free_text', lastMessage: String(msg.text || '').slice(0, 500), details: msg.channel === 'ig' ? 'Instagram DM' : 'Facebook DM' })
  ]);
}
