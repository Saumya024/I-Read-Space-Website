// WhatsApp Business Platform (Cloud API) automation for I Read Space.
// Secrets from Vercel env only: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
// WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET. Optional WHATSAPP_ALERT_NUMBER
// (Dhanushri, digits with country code) for handoff alerts inside the
// 24 hour window; Apps Script email alert is the reliable channel.
//
// Copy and intents mirror keyword-flows.md (30 Dec 2026): charges are never
// quoted in chat and country is never asked or inferred from the number.
// Pricing replies send the links page, which auto-detects regional pricing.
import crypto from 'crypto';
import { appsScript, razorpay, priceFor, calSlotAvailable } from './_razorpay.js';

export const LINKS_URL = 'https://ireadspace.com/links.html';
export const RETURNING_LINKS_URL = LINKS_URL + '?returning=1';
export const MENTORSHIP_URL = 'https://ireadspace.com/mentorship.html';
export const REGIONAL_LINE = 'Regional pricing applies. International bookings use global rates.';

export const COPY = {
  welcome: 'Hello! Welcome to I Read Space. How may we help you today?',
  welcomeBack: 'Welcome back. Lovely to hear from you again. How may we help you today?',
  charges: 'You can explore all our session formats, mentorship options, and pricing in your local currency right here: 👉 ' + LINKS_URL + ', or reply CHAT if you\'d like Saumyaa to connect with you directly.',
  discount: 'Prices are fixed for everyone, and we do not offer discounts. See all charges here: ' + LINKS_URL,
  bookChoice: 'Sure! Just pick your booking option:\n🌐 Book via Website (Fastest)\n💬 Book Here in Chat',
  bookWebsite: 'Here’s the link to view all services, see pricing in your currency, pick your slot, and complete your booking in one go: 👉 ' + LINKS_URL,
  bookChat: 'Sure! Please share a brief note on what you\'d like to discuss. Saumyaa will connect with you shortly to help set this up.',
  slots: 'See live slots in your timezone here: ' + LINKS_URL,
  mentorship: 'Four-Week Mentorship: four 60-minute one-to-one sessions, See, Decide, Act, Shift. Details and charges: ' + MENTORSHIP_URL,
  handoff: 'Please write your question in one message. Saumyaa will reply here herself.',
  online: 'All Consultations are online, over WhatsApp phone or Google Meet.',
  language: 'Sessions are in Hindi, English or Hinglish, whichever suits you.',
  details: 'Please keep your date, time and place of birth ready. If you do not know your exact birth time, share what you know.',
  reschedule: 'Please share your booked date and time, and your preferred new time.',
  fallback: 'How can we help you today?'
};

// Priority order: explicit human requests and payment or complaint issues
// hand off first. Specific Mentorship, charges and booking requests then
// outrank broad handoff words, so "Saumyaa, mentorship charges", "help me
// book" and "doubt about charges" reach the useful flow. Discount outranks
// Charges so "discount on charges" gets the fixed-price reply.
const INTENTS = [
  ['handoff', ['talk to saumyaa', 'speak to saumyaa', 'real person', 'call karna', 'refund', 'complaint', 'payment failed', 'payment problem', 'paid but', 'money deducted']],
  ['reschedule', ['reschedule', 'cancellation', 'cancel', 'change time', 'time change', 'date change', 'postpone', 'nahi aa paunga', 'nahi aa paungi', 'shift karna']],
  ['discount', ['discount', 'coupon', 'kam karo', 'kam kar do', 'sasta', 'too expensive', 'mehenga', 'price kam', 'concession', 'offer']],
  ['mentorship', ['mentorship charges', 'mentorship price', 'four week', '4 week', 'guidance programme', 'weekly sessions', 'long term', 'mentorship', 'mentor', 'programme', 'program', 'course']],
  ['charges', ['charges kya hai', 'price kya hai', 'kitna lagega', 'payment kitna', 'session charges', 'consultation fees', 'how much', 'charges', 'charge', 'pricing', 'price', 'fees', 'fee', 'cost', 'kitna', 'kitne', 'paisa', 'paise', 'rate', 'rates', 'amount']],
  ['book', ['book karna hai', 'book karna', 'session book', 'slot book', 'session chahiye', 'baat karni hai', 'milna hai', 'appointment', 'consultation', 'consult', 'booking', 'book', 'reserve']],
  ['slots', ['kab milega', 'kab available', 'next available', 'time kya hai', 'appointment kab', 'date milegi', 'this week', 'weekend', 'slots', 'slot', 'timings', 'timing', 'availability', 'available', 'earliest']],
  ['details', ['birth details', 'date of birth', 'birth time', 'time nahi pata', 'place of birth', 'birth place', 'kundli details', 'kya chahiye', 'what do you need', 'details', 'dob', 'janam']],
  ['online', ['in person', 'online', 'offline', 'location', 'kahan', 'address', 'city', 'delhi', 'mumbai', 'meet', 'personally', 'studio', 'office']],
  ['language', ['hindi me', 'hindi mein', 'english me', 'bol sakti', 'hindi', 'english', 'hinglish', 'language', 'bhasha', 'samajh']],
  ['handoff', ['question hai', 'saumyaa', 'human', 'person', 'directly', 'khud', 'owner', 'doubt', 'help', 'urgent']]
];

export function normalise(text) {
  return ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
}

export function matchIntent(text) {
  const t = normalise(text);
  for (const [intent, keywords] of INTENTS) {
    for (const kw of keywords) {
      if (t.includes(' ' + kw + ' ')) return intent;
    }
  }
  return null;
}

export function isGreeting(text) {
  const t = normalise(text).trim();
  return /^(hi+|hello+|hey+|namaste|namaskar|good morning|good afternoon|good evening|good night|hii+|helo|hola)( saumyaa?| maam| ma'am| mam| ji)?$/.test(t) ||
    /^(hi|hello|hey) (there|saumyaa?|team|i read space)$/.test(t) || t === 'menu' || t === 'start';
}

export function verifySignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret || !signatureHeader) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signatureHeader));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// --- Cloud API sending -----------------------------------------------------
export async function sendWhatsApp(payload, fetchImpl = fetch) {
  const token = (process.env.WHATSAPP_TOKEN || '').trim();
  const phoneId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  if (!token || !phoneId) throw new Error('WhatsApp env not configured');
  const res = await fetchImpl('https://graph.facebook.com/v21.0/' + phoneId + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...payload })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('WhatsApp send error', res.status, JSON.stringify(data).slice(0, 300));
    throw new Error('WhatsApp send failed ' + res.status);
  }
  return data;
}

export function textMsg(to, body) {
  return { to, type: 'text', text: { body, preview_url: true } };
}

// Reply buttons, max 3, titles max 20 chars (Cloud API limits).
export function buttonsMsg(to, body, buttons) {
  return {
    to, type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: body },
      action: { buttons: buttons.slice(0, 3).map(([id, title]) => ({ type: 'reply', reply: { id, title: title.slice(0, 20) } })) }
    }
  };
}

// List message, max 10 rows total. Rows: [id, title, description].
export function listMsg(to, body, buttonText, rows) {
  return {
    to, type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: body },
      action: {
        button: buttonText.slice(0, 20),
        sections: [{ title: 'Choose one', rows: rows.slice(0, 10).map(([id, title, description]) => ({ id, title: title.slice(0, 24), description: (description || '').slice(0, 72) })) }]
      }
    }
  };
}

export function ctaUrlMsg(to, body, title, url) {
  return { to, type: 'interactive', interactive: { type: 'cta_url', body: { text: body }, action: { name: 'cta_url', parameters: { display_text: title.slice(0, 20), url } } } };
}

const MAIN_BUTTONS = [['intent:book', 'Book a Session'], ['intent:charges', 'Prices & Services'], ['intent:faqs', 'FAQs']];
const EXISTING_BUTTONS = MAIN_BUTTONS;

export const FAQ_ANSWERS = {
  birth_time: 'An exact birth time allows deeper chart analysis. If you do not know it, you can still book. Share what you know, and Tarot or numerology may support the reading.',
  session_length: 'Sessions are 30, 60 or 90 minutes, Audio or Video. Choose by how much you would like to cover.',
  online: 'All Consultations are online, over WhatsApp phone or Google Meet, in Hindi, English or Hinglish.',
  booking: 'Choose your session, share your birth details, pick a live slot and pay on the website. Your booking confirms on payment.',
  mentorship: 'Four-Week Mentorship has four 60-minute one-to-one sessions, one each week: See, Decide, Act, Shift.'
};
export function faqListMsg(to) {
  return listMsg(to, 'Choose a question.', 'View FAQs', [
    ['faq:birth_time', 'Exact birth time?', 'What if I do not know it?'],
    ['faq:session_length', 'Session lengths', '30, 60 or 90 minutes'],
    ['faq:online', 'Online and language', 'Where and how sessions happen'],
    ['faq:booking', 'How booking works', 'Slots, details and payment'],
    ['faq:mentorship', 'Mentorship', 'Four weeks, four sessions']
  ]);
}
export function replyForIntent(to, intent, existing = false) {
  switch (intent) {
    case 'charges': return buttonsMsg(to, COPY.charges, [['intent:book', 'Book a Session'], ['intent:faqs', 'FAQs']]);
    case 'discount': return buttonsMsg(to, COPY.discount, [['intent:book', 'Book a Session'], ['intent:mentorship', 'Mentorship']]);
    case 'slots': return buttonsMsg(to, COPY.slots, [['intent:book', 'Book a Session'], ['intent:faqs', 'FAQs']]);
    case 'mentorship': return buttonsMsg(to, COPY.mentorship, [['intent:book', 'Book a Session'], ['intent:faqs', 'FAQs']]);
    case 'online': return buttonsMsg(to, COPY.online, MAIN_BUTTONS);
    case 'language': return buttonsMsg(to, COPY.language, MAIN_BUTTONS);
    case 'details': return buttonsMsg(to, COPY.details, [['intent:book', 'Book a Session'], ['intent:faqs', 'FAQs']]);
    case 'faqs': return faqListMsg(to);
    case 'welcome': return existing ? buttonsMsg(to, COPY.welcomeBack, EXISTING_BUTTONS) : buttonsMsg(to, COPY.welcome, MAIN_BUTTONS);
    default: return existing ? buttonsMsg(to, COPY.welcomeBack, EXISTING_BUTTONS) : buttonsMsg(to, COPY.fallback, MAIN_BUTTONS);
  }
}

// --- Live Cal.com slots ----------------------------------------------------
const CAL_SLUGS = { 30: '30min', 60: '60min', 90: '90min' };
export async function fetchCalSlots(duration, fetchImpl = fetch, days = 14) {
  const start = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const url = 'https://api.cal.com/v2/slots?username=i-read-space&eventTypeSlug=' + CAL_SLUGS[duration] +
    '&start=' + start + '&end=' + end + '&timeZone=Asia%2FKolkata';
  const res = await fetchImpl(url, { headers: { 'cal-api-version': '2024-09-04' } });
  if (!res.ok) throw new Error('Cal slots ' + res.status);
  const data = (await res.json()).data || {};
  const slots = [];
  for (const day of Object.keys(data).sort()) {
    for (const slot of data[day] || []) slots.push(slot.start);
  }
  return slots.sort();
}

export function slotLabel(iso) {
  const d = new Date(iso);
  const date = d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
  const time = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
  return date + ', ' + time + ' IST';
}

// --- Conversation state (Apps Script sheet, shared-secret gated) -----------
// State shape: { step, duration, format, slotStart, name, email, dob, tob,
// pob, area, fallbackCount, pausedUntil, lastMsgId, seen }
export const defaultDeps = {
  send: (payload) => sendWhatsApp(payload),
  getState: async (waId) => {
    const out = await appsScript({ action: 'waGetState', waId }).catch(() => null);
    return out && out.state ? out.state : null;
  },
  setState: async (waId, state) => { await appsScript({ action: 'waSetState', waId, state }).catch(() => null); },
  handoffAlert: async (info) => { await appsScript({ action: 'waHandoff', ...info }).catch(() => null); },
  clientLookup: async (waId) => { const out = await appsScript({ action: 'waClientLookup', waId }).catch(() => null); return out && out.client ? out.client : null; },
  fetchSlots: (duration) => fetchCalSlots(duration),
  heldSlots: async () => {
    const out = await appsScript({ action: 'heldSlots' }).catch(() => null);
    return out && Array.isArray(out.slots) ? out.slots : [];
  },
  slotAvailable: (duration, slotStart) => calSlotAvailable(duration, slotStart),
  slotHold: async (slotStart, email) => {
    const out = await appsScript({ action: 'slotHold', slotStart, email }).catch(() => null);
    return !!(out && out.held);
  },
  createOrderAndLink: async (booking) => {
    // Order first, pending sheet row keyed by order id (30 minute hold),
    // then a Razorpay Payment Link whose notes carry that order id. The
    // existing Razorpay webhook fulfils on payment.captured / order.paid /
    // payment_link.paid, creating the Cal.com booking only after payment.
    const amount = priceFor('session', booking);
    if (!amount) throw new Error('Invalid session selection');
    const receipt = 'irs_wa_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    const order = await razorpay('/orders', {
      method: 'POST',
      body: { amount: amount * 100, currency: 'INR', receipt, notes: { kind: 'session', channel: 'whatsapp', duration: String(booking.duration), format: booking.sessionType, slot: booking.slotStart } }
    });
    const pending = await appsScript({
      action: 'pendingBooking', orderId: order.id, amount, currency: 'INR',
      data: { ...booking, investment: 'INR ' + amount, slotLabel: slotLabel(booking.slotStart), timeZone: 'Asia/Kolkata' }
    });
    if (!pending || !pending.success) throw new Error('Pending row failed');
    const link = await razorpay('/payment_links', {
      method: 'POST',
      body: {
        amount: amount * 100, currency: 'INR', accept_partial: false,
        description: 'Clarity Session, I Read Space',
        customer: { name: booking.name, email: booking.email, contact: '+' + booking.phone },
        notify: { sms: false, email: false },
        reminder_enable: false,
        expire_by: Math.floor(Date.now() / 1000) + 30 * 60,
        notes: { irs_order_id: order.id, kind: 'session', channel: 'whatsapp' }
      }
    });
    return { orderId: order.id, paymentUrl: link.short_url };
  }
};

// Name comes from the WhatsApp profile and phone from the chat itself,
// so neither is asked. Birth details are collected one by one.
const DETAIL_STEPS = [
  ['name', 'Happy to set it up here. Your full name?'],
  ['dob', 'Your date of birth? Example: 14 Aug 1992.'],
  ['tob', 'Your exact time of birth?'],
  ['pob', 'Your place of birth, city and country?']
];

// Internal placeholder only: Cal.com attendee and sheet rows need an email
// value, WhatsApp clients are never asked for one. Never shown to client.
function placeholderEmail(waId) { return 'wa-' + waId + '@ireadspace.com'; }
function msgName(state) { return state.name || ''; }

async function startHandoff(deps, waId, state, name, lastText, reason, replyText = COPY.handoff) {
  state.step = null;
  state.handedOff = true;
  state.pausedUntil = Date.now() + 24 * 3600000;
  await deps.setState(waId, state);
  await deps.handoffAlert({ waId, name: name || '', reason, lastMessage: String(lastText || '').slice(0, 500) });
  const alertNumber = (process.env.WHATSAPP_ALERT_NUMBER || '').replace(/\D/g, '');
  if (alertNumber && alertNumber !== waId) {
    // Best effort only: business-initiated text needs an open 24 hour
    // window or an approved utility template. Email alert always fires.
    await deps.send(textMsg(alertNumber, 'I Read Space WhatsApp handoff (' + reason + ') from ' + (name || waId) + ': ' + String(lastText || '').slice(0, 300))).catch(() => null);
  }
  if (replyText) await deps.send(textMsg(waId, replyText));
}

// Handles one inbound message. msg: { from, id, text, buttonId, listId, name }
export async function handleMessage(msg, deps = defaultDeps) {
  const waId = String(msg.from || '').replace(/\D/g, '');
  if (!waId) return;
  let state = (await deps.getState(waId)) || { step: null, fallbackCount: 0, seen: false, tags: [] };
  if (msg.id && state.lastMsgId === msg.id) return;
  state.lastMsgId = msg.id || state.lastMsgId;
  if (msg.name && !state.profileName) state.profileName = msg.name;

  const rawText = msg.text || '';
  const actionId = msg.buttonId || msg.listId || '';
  const intent = actionId.startsWith('intent:') ? actionId.slice(7) : matchIntent(rawText);
  const greeting = !actionId && isGreeting(rawText);
  if (msg.echo) {
    state.handedOff = true; state.step = null;
    await deps.setState(waId, state);
    return;
  }
  if (state.handedOff) {
    await deps.setState(waId, state);
    return;
  }

  async function identify() {
    if (state.clientChecked) return !!state.existingClient;
    state.clientChecked = true;
    const client = deps.clientLookup ? await deps.clientLookup(waId).catch(() => null) : null;
    if (client) {
      state.existingClient = true;
      state.tags = Array.from(new Set([...(state.tags || []), 'existing_client']));
      state.name = client.name || state.name || state.profileName || '';
      state.dob = client.dob || state.dob || '';
      state.tob = client.tob || state.tob || '';
      state.pob = client.pob || state.pob || '';
    }
    return !!state.existingClient;
  }

  if (state.pausedUntil && state.pausedUntil > Date.now() && !greeting && !actionId) {
    await deps.setState(waId, state);
    return;
  }
  if (greeting && !state.step) {
    const existing = await identify();
    state.pausedUntil = 0; state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'welcome', existing));
    return;
  }
  if (intent === 'ask') {
    await startHandoff(deps, waId, state, msg.name, rawText || 'Quick question', 'quick_question');
    return;
  }
  if (intent === 'handoff' || intent === 'reschedule') {
    if (intent === 'reschedule' && state.step !== 'reschedule_details') {
      state.step = 'reschedule_details';
      await deps.setState(waId, state);
      await deps.send(textMsg(waId, COPY.reschedule));
      return;
    }
    await startHandoff(deps, waId, state, msg.name, rawText || actionId, intent);
    return;
  }
  if (state.step === 'reschedule_details' && rawText) {
    await startHandoff(deps, waId, state, msg.name, rawText, 'reschedule');
    return;
  }

  if (!actionId && normalise(rawText).trim() === 'chat') {
    await startHandoff(deps, waId, state, msg.name, rawText, 'chat_request', COPY.bookChat);
    return;
  }
  if (!actionId && !intent && /\b(career|job|business|money|marriage|relationship|partner|health|kundli|chart|prediction|remedy|remedies|gemstone|mantra|future|divorce|pregnancy|child|children)\b/i.test(rawText)) {
    await startHandoff(deps, waId, state, msg.name, rawText, 'personal_question', COPY.bookChat);
    return;
  }
  if (actionId === 'book:website') {
    const existing = await identify();
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(ctaUrlMsg(waId, COPY.bookWebsite, 'Open Booking', existing ? RETURNING_LINKS_URL : LINKS_URL));
    return;
  }
  if (actionId === 'book:chat') {
    await startHandoff(deps, waId, state, msg.name, 'Book Here in Chat', 'book_in_chat', COPY.bookChat);
    return;
  }
  if (actionId.startsWith('faq:')) {
    const answer = FAQ_ANSWERS[actionId.slice(4)];
    if (answer) {
      await deps.setState(waId, state);
      await deps.send(ctaUrlMsg(waId, answer + '\n\nReady to book? Tap here: 👉 ' + LINKS_URL, 'Open Booking', LINKS_URL));
      return;
    }
  }
  if (actionId === 'tob:unknown') {
    state.tob = 'Exact time not known';
    state.step = 'detail:3';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, DETAIL_STEPS[3][1]));
    return;
  }
  if (state.step && state.step.startsWith('detail:') && rawText) {
    const idx = Number(state.step.slice(7));
    const [field] = DETAIL_STEPS[idx];
    state[field] = rawText.trim();
    if (idx + 1 < DETAIL_STEPS.length) {
      state.step = 'detail:' + (idx + 1);
      await deps.setState(waId, state);
      if (DETAIL_STEPS[idx + 1][0] === 'tob') {
        await deps.send(buttonsMsg(waId, DETAIL_STEPS[idx + 1][1], [['tob:unknown', "Don't Know Time"]]));
      } else {
        await deps.send(textMsg(waId, DETAIL_STEPS[idx + 1][1]));
      }
      return;
    }
    state.step = 'themes';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'What would you like to discuss? Share the key themes.'));
    return;
  }
  if (state.step === 'themes' && rawText) {
    state.area = rawText.trim();
    state.step = 'duration';
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, 'How long would you like?', [['duration:30', '30 Minutes'], ['duration:60', '60 Minutes'], ['duration:90', '90 Minutes']]));
    return;
  }
  if (actionId.startsWith('duration:')) {
    state.duration = Number(actionId.slice(9));
    state.step = 'format';
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, 'Audio or Video?', [['format:audio', 'Audio'], ['format:video', 'Video']]));
    return;
  }
  if (actionId.startsWith('format:')) {
    state.format = actionId.slice(7);
    state.step = 'slot_date';
    await deps.setState(waId, state);
    await sendSlotDates(deps, waId, state);
    return;
  }
  if (actionId.startsWith('slotdate:')) {
    state.slotDate = actionId.slice(9);
    state.step = 'slot_time';
    await deps.setState(waId, state);
    await sendSlotTimes(deps, waId, state);
    return;
  }
  if (actionId.startsWith('slot:')) {
    state.slotStart = actionId.slice(5);
    state.step = 'pay_choice';
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId,
      state.duration + ' min ' + state.format + '\n' + slotLabel(state.slotStart) + '\n\nCharges: ' + LINKS_URL,
      [['pay:inr', 'Pay in INR'], ['pay:other', 'Other Currency']]));
    return;
  }
  if (actionId === 'pay:inr') { await createPayment(deps, waId, state); return; }
  if (actionId === 'pay:other') {
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(ctaUrlMsg(waId, 'Book here with pricing for your country and slots in your timezone.', 'Open Booking', LINKS_URL));
    return;
  }

  if (intent === 'book') {
    state.step = null; state.fallbackCount = 0;
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, COPY.bookChoice, [['book:website', 'Website (Fastest)'], ['book:chat', 'Book Here in Chat']]));
    return;
  }
  if (intent) {
    const existing = await identify();
    state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, intent, existing));
    return;
  }
  if (!state.seen) {
    const existing = await identify();
    state.seen = true; state.fallbackCount = 0;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'welcome', existing));
    return;
  }
  state.fallbackCount = (state.fallbackCount || 0) + 1;
  if (state.fallbackCount >= 2) {
    await startHandoff(deps, waId, state, msg.name, rawText, 'fallback');
    return;
  }
  const existing = await identify();
  await deps.setState(waId, state);
  await deps.send(replyForIntent(waId, 'fallback', existing));
}

async function openSlots(deps, state) {
  let slots = [];
  try { slots = await deps.fetchSlots(state.duration); } catch (e) { slots = []; }
  const held = new Set((await deps.heldSlots().catch(() => [])).map((x) => new Date(x).getTime()));
  return slots.filter((x) => !held.has(new Date(x).getTime()));
}
function istDateKey(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
function istDateLabel(iso) {
  return new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short' });
}
function istTimeLabel(iso) {
  return new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase() + ' IST';
}
async function sendSlotDates(deps, waId, state) {
  const open = await openSlots(deps, state);
  const byDate = new Map();
  for (const slot of open) {
    const key = istDateKey(slot);
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(slot);
  }
  const dates = Array.from(byDate.entries()).slice(0, 10);
  if (!dates.length) {
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(ctaUrlMsg(waId, 'No open times here just now. See live slots on the website.', 'Open Booking', LINKS_URL));
    return;
  }
  const rows = dates.map(([key, slots]) => ['slotdate:' + key, istDateLabel(slots[0]), slots.length + ' open times, IST']);
  await deps.send(listMsg(waId, 'Pick a date. Times are IST.', 'Pick Date', rows));
}
async function sendSlotTimes(deps, waId, state) {
  const open = (await openSlots(deps, state)).filter((slot) => istDateKey(slot) === state.slotDate).slice(0, 10);
  if (!open.length) {
    state.step = 'slot_date';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'Those times just filled. Pick another date.'));
    await sendSlotDates(deps, waId, state);
    return;
  }
  const rows = open.map((slot) => ['slot:' + slot, istTimeLabel(slot), istDateLabel(slot) + ', ' + state.duration + ' min ' + state.format]);
  await deps.send(listMsg(waId, istDateLabel(open[0]) + '. Pick a time, IST.', 'Pick Time', rows));
}

async function createPayment(deps, waId, state) {
  // Recheck before payment: Cal availability plus sheet holds, same as
  // website checkout. A taken slot never reaches payment.
  const available = await deps.slotAvailable(state.duration, state.slotStart).catch(() => null);
  const held = available === false ? true : await deps.slotHold(state.slotStart, placeholderEmail(waId)).catch(() => false);
  if (available === false || held) {
    state.step = 'slot_date';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'That time was just taken. Pick another date.'));
    await sendSlotDates(deps, waId, state);
    return;
  }
  let result;
  try {
    result = await deps.createOrderAndLink({
      name: state.name || 'WhatsApp client', email: placeholderEmail(waId), phone: waId, dob: state.dob, tob: state.tob,
      pob: state.pob, area: state.area, sessionType: state.format, duration: state.duration,
      slotStart: state.slotStart
    });
  } catch (e) {
    console.error('WhatsApp payment creation failed:', e.message);
    await startHandoff(deps, waId, state, state.name || msgName(state), 'Payment link creation failed', 'payment_failure');
    return;
  }
  state.step = null; state.orderId = result.orderId;
  await deps.setState(waId, state);
  await deps.send(textMsg(waId,
    'Held for 30 minutes: ' + slotLabel(state.slotStart) + '.\nPay here to confirm: ' + result.paymentUrl));
}

// Confirmation message after Razorpay fulfilment, called from the Razorpay
// webhook when the paid row came from WhatsApp. Utility template territory
// outside the 24 hour window; text works inside it.
export async function sendBookingConfirmation(waId, slotStart, deps = defaultDeps) {
  const to = String(waId || '').replace(/\D/g, '');
  if (!to) return;
  await deps.send(textMsg(to,
    'Your session is confirmed.\n' + slotLabel(slotStart) + '\nSaumyaa will meet you then.'));
}
