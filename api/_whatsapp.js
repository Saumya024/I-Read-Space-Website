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
export const MENTORSHIP_URL = 'https://ireadspace.com/mentorship.html';
export const REGIONAL_LINE = 'Regional pricing applies. International bookings use global rates.';

export const COPY = {
  welcome: 'Hello, welcome to I Read Space. Saumyaa S Singh is a Vedic Astrologer and Tarot Reader. Consultations are online, in English and Hindi, for Career, Business, Money, Relationships and Health.\n\nWhat would you like to do?',
  charges: 'Hello, thank you for writing to I Read Space. All charges are listed here: ' + LINKS_URL + ' Which one would you like to book?',
  discount: 'Thank you for asking. Prices are fixed for everyone, and we do not offer discounts. This keeps pricing fair and sessions focused on your questions. You can choose 30, 60 or 90 minutes, Audio or Video, here: ' + LINKS_URL,
  bookIntro: 'Hello, thank you for writing to I Read Space. You can book a Clarity Session with Saumyaa here, with all charges listed and live slots in your timezone: ' + LINKS_URL + '\n\nChoose 30, 60 or 90 minutes, Audio or Video. Your booking confirms as soon as payment is done, and the slot is then blocked for you.\n\nOr book here in chat. How long would you like?',
  slots: 'Open slots are live here, shown in your timezone, with all charges listed: ' + LINKS_URL + '\n\nPick a time that suits you and the booking confirms on payment. If nothing there works for you, tell me the days and times that suit you and Saumyaa will check.',
  mentorship: 'The Four-Week Mentorship is one-to-one work with Saumyaa: four sessions of 60 minutes each, one each week, with about 30 minutes of personalised daily action between sessions. The four stages are See, Decide, Act and Shift.\n\nAll charges are listed here, with full programme details and the application form: ' + MENTORSHIP_URL + '\n\n' + REGIONAL_LINE + '\n\nOnce you apply and pay, Saumyaa will message you on WhatsApp to schedule your first session. Sessions are online, in English or Hindi.',
  handoff: 'Of course. I have passed your message to Saumyaa, and she will reply here herself.\n\nPlease write your question in one message, with your name. If it is about a booking, add the date and time you booked.\n\nMeanwhile, session details, all charges and open slots are listed here: ' + LINKS_URL,
  online: 'All Consultations at I Read Space are online, over WhatsApp phone or Google Meet, so you can join from wherever you are.\n\nSlots, all charges and booking are listed here: ' + LINKS_URL,
  language: 'Sessions are available in Hindi, English and Hinglish, whichever suits you. Tell Saumyaa your preference when you book, or simply start speaking in the language you are comfortable in.\n\nBooking, all charges and open slots are listed here: ' + LINKS_URL,
  details: 'For a Birth Chart Reading, Saumyaa needs your date of birth, time of birth and place of birth. The booking form asks for these, along with the area you want to look at: Career, Business, Money, Relationships or Health.\n\nIf you do not know your exact birth time, book anyway and write what you do know, for example morning or evening, or the time on your birth certificate if you have it. Saumyaa will tell you honestly what can and cannot be read from it.\n\nBooking: ' + LINKS_URL,
  reschedule: 'I can help with that. Sessions can be rescheduled once, with at least 24 hours notice.\n\nPlease share your name and the date and time of your current booking, and Saumyaa will confirm the new time with you here.',
  fallback: 'Hello, thank you for writing to I Read Space. Saumyaa offers Vedic Astrology and Tarot Consultations online, in English and Hindi.\n\nWhat would you like to do?'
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
        sections: [{ title: 'Open slots (IST)', rows: rows.slice(0, 10).map(([id, title, description]) => ({ id, title: title.slice(0, 24), description: (description || '').slice(0, 72) })) }]
      }
    }
  };
}

const MAIN_BUTTONS = [['intent:charges', 'See Charges'], ['intent:book', 'Book a Session'], ['intent:handoff', 'Talk to Saumyaa']];

export function replyForIntent(to, intent) {
  switch (intent) {
    case 'charges': return buttonsMsg(to, COPY.charges, [['intent:book', 'Book a Session'], ['intent:handoff', 'Further Questions']]);
    case 'discount': return buttonsMsg(to, COPY.discount, [['intent:book', 'Book a Session'], ['intent:mentorship', 'Mentorship Details']]);
    case 'slots': return buttonsMsg(to, COPY.slots, [['intent:slots', 'See Open Slots'], ['intent:book', 'Book a Session'], ['intent:handoff', 'Talk to Saumyaa']]);
    case 'mentorship': return buttonsMsg(to, COPY.mentorship, [['intent:mentorship', 'Mentorship Details'], ['intent:book', 'Book a Session'], ['intent:handoff', 'Talk to Saumyaa']]);
    case 'online': return buttonsMsg(to, COPY.online, MAIN_BUTTONS);
    case 'language': return buttonsMsg(to, COPY.language, MAIN_BUTTONS);
    case 'details': return buttonsMsg(to, COPY.details, [['intent:book', 'Book a Session'], ['intent:handoff', 'Talk to Saumyaa']]);
    case 'welcome': return buttonsMsg(to, COPY.welcome, [['intent:charges', 'See Charges'], ['intent:book', 'Book a Session'], ['intent:mentorship', 'Mentorship']]);
    default: return buttonsMsg(to, COPY.fallback, MAIN_BUTTONS);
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
  ['dob', 'Your date of birth, for example 14 Aug 1992.'],
  ['tob', 'Your time of birth, as exact as you know it. If you do not know it, write what you do know, for example morning or evening.'],
  ['pob', 'Your place of birth, city and country.'],
  ['area', 'Which area would you like to look at: Career, Business, Money, Relationships or Health? You can add your main question in the same message.']
];

// Internal placeholder only: Cal.com attendee and sheet rows need an email
// value, WhatsApp clients are never asked for one. Never shown to client.
function placeholderEmail(waId) { return 'wa-' + waId + '@ireadspace.com'; }
function msgName(state) { return state.name || ''; }

async function startHandoff(deps, waId, state, name, lastText, reason) {
  state.step = null;
  state.pausedUntil = Date.now() + 24 * 3600000;
  await deps.setState(waId, state);
  await deps.handoffAlert({ waId, name: name || '', reason, lastMessage: String(lastText || '').slice(0, 500) });
  const alertNumber = (process.env.WHATSAPP_ALERT_NUMBER || '').replace(/\D/g, '');
  if (alertNumber && alertNumber !== waId) {
    // Best effort only: business-initiated text needs an open 24 hour
    // window or an approved utility template. Email alert always fires.
    await deps.send(textMsg(alertNumber, 'I Read Space WhatsApp handoff (' + reason + ') from ' + (name || waId) + ': ' + String(lastText || '').slice(0, 300))).catch(() => null);
  }
  await deps.send(buttonsMsg(waId, COPY.handoff, [['intent:book', 'Book a Session'], ['intent:charges', 'See Charges']]));
}

// Handles one inbound message. msg: { from, id, text, buttonId, listId, name }
export async function handleMessage(msg, deps = defaultDeps) {
  const waId = String(msg.from || '').replace(/\D/g, '');
  if (!waId) return;
  let state = (await deps.getState(waId)) || { step: null, fallbackCount: 0, seen: false };
  if (msg.id && state.lastMsgId === msg.id) return; // webhook retry dedupe
  state.lastMsgId = msg.id || state.lastMsgId;

  const rawText = msg.text || '';
  const actionId = msg.buttonId || msg.listId || '';
  const intent = actionId.startsWith('intent:') ? actionId.slice(7) : matchIntent(rawText);
  const isMenuReset = ['menu', 'start', 'hi', 'hello', 'hey', 'namaste'].includes(normalise(rawText).trim());

  // Paused for human: stay silent. Explicit menu/start resumes automation.
  if (state.pausedUntil && state.pausedUntil > Date.now() && !isMenuReset && !actionId) {
    await deps.setState(waId, state);
    return;
  }
  if (isMenuReset && !state.step) {
    state.pausedUntil = 0; state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'welcome'));
    return;
  }

  // Booking flow steps take precedence over keyword routing, except an
  // explicit human request, which always hands off.
  if (intent === 'handoff' || intent === 'reschedule') {
    if (intent === 'reschedule' && state.step !== 'reschedule_details') {
      state.step = 'reschedule_details';
      await deps.setState(waId, state);
      await deps.send(buttonsMsg(waId, COPY.reschedule, [['intent:handoff', 'Talk to Saumyaa'], ['intent:book', 'Book a Session']]));
      return;
    }
    await startHandoff(deps, waId, state, msg.name, rawText || actionId, intent);
    return;
  }
  if (state.step === 'reschedule_details' && rawText) {
    await startHandoff(deps, waId, state, msg.name, rawText, 'reschedule');
    return;
  }

  if (actionId.startsWith('duration:')) {
    state.duration = Number(actionId.slice(9));
    state.step = 'format';
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, 'Audio or Video?', [['format:audio', 'Audio'], ['format:video', 'Video'], ['intent:charges', 'See Charges']]));
    return;
  }
  if (actionId.startsWith('format:')) {
    state.format = actionId.slice(7);
    state.step = 'slot';
    await deps.setState(waId, state);
    await sendSlotList(deps, waId, state);
    return;
  }
  if (actionId.startsWith('slot:')) {
    state.slotStart = actionId.slice(5);
    if (msg.name) state.name = msg.name;
    state.step = 'detail:0';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'Good choice: ' + slotLabel(state.slotStart) + '.\n\n' + DETAIL_STEPS[0][1]));
    return;
  }
  if (actionId === 'pay:inr') { await createPayment(deps, waId, state); return; }
  if (actionId === 'pay:other') {
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, 'No problem. All charges are listed here with regional pricing for your country, and open slots in your timezone: ' + LINKS_URL + '\n\n' + REGIONAL_LINE, [['intent:book', 'Book a Session'], ['intent:handoff', 'Talk to Saumyaa']]));
    return;
  }
  if (state.step && state.step.startsWith('detail:') && rawText) {
    const idx = Number(state.step.slice(7));
    const [field] = DETAIL_STEPS[idx];
    const value = rawText.trim();
    state[field] = value;
    if (idx + 1 < DETAIL_STEPS.length) {
      state.step = 'detail:' + (idx + 1);
      await deps.setState(waId, state);
      await deps.send(textMsg(waId, DETAIL_STEPS[idx + 1][1]));
      return;
    }
    state.step = 'pay_choice';
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId,
      'Thank you' + (state.name ? ', ' + state.name : '') + '. You selected a ' + state.duration + ' minute ' + state.format + ' session on ' + slotLabel(state.slotStart) + '. This time is not held yet.\n\nAll charges are listed here: ' + LINKS_URL + '\n' + REGIONAL_LINE + '\n\nChoose Pay in INR and we will recheck the time, then hold it for 30 minutes while you complete payment. Or use the page for pricing in your country currency.',
      [['pay:inr', 'Pay in INR'], ['pay:other', 'Other Currency'], ['intent:handoff', 'Talk to Saumyaa']]));
    return;
  }

  if (intent === 'book') {
    state.step = 'duration'; state.fallbackCount = 0;
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, COPY.bookIntro, [['duration:30', '30 Minutes'], ['duration:60', '60 Minutes'], ['duration:90', '90 Minutes']]));
    return;
  }
  if (intent) {
    state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, intent));
    return;
  }

  // No intent matched. First time: menu. Second in a row: human.
  if (!state.seen) {
    state.seen = true; state.fallbackCount = 0;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'welcome'));
    return;
  }
  state.fallbackCount = (state.fallbackCount || 0) + 1;
  if (state.fallbackCount >= 2) {
    await startHandoff(deps, waId, state, msg.name, rawText, 'fallback');
    return;
  }
  await deps.setState(waId, state);
  await deps.send(replyForIntent(waId, 'fallback'));
}

async function sendSlotList(deps, waId, state) {
  let slots = [];
  try { slots = await deps.fetchSlots(state.duration); } catch (e) { slots = []; }
  const held = new Set((await deps.heldSlots().catch(() => [])).map((s) => new Date(s).getTime()));
  const open = slots.filter((s) => !held.has(new Date(s).getTime())).slice(0, 10);
  if (!open.length) {
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(buttonsMsg(waId, COPY.slots, [['intent:slots', 'See Open Slots'], ['intent:handoff', 'Talk to Saumyaa']]));
    return;
  }
  const rows = open.map((s) => ['slot:' + s, slotLabel(s).split(', ')[0] + ' ' + slotLabel(s).split(', ')[1], state.duration + ' min ' + state.format + ' session']);
  await deps.send(listMsg(waId,
    'Here are the next open times for a ' + state.duration + ' minute ' + state.format + ' session, in IST. For slots in your own timezone, use: ' + LINKS_URL,
    'See Open Slots', rows));
}

async function createPayment(deps, waId, state) {
  // Recheck before payment: Cal availability plus sheet holds, same as
  // website checkout. A taken slot never reaches payment.
  const available = await deps.slotAvailable(state.duration, state.slotStart).catch(() => null);
  const held = available === false ? true : await deps.slotHold(state.slotStart, placeholderEmail(waId)).catch(() => false);
  if (available === false || held) {
    state.step = 'slot';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'That time was just taken. Here are the next open times.'));
    await sendSlotList(deps, waId, state);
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
    'Your slot is held for 30 minutes: ' + slotLabel(state.slotStart) + '.\n\nComplete payment here to confirm your booking: ' + result.paymentUrl + '\n\nYour booking confirms as soon as payment is done, and the slot is then blocked for you. If payment does not go through, reply here and Saumyaa will help.'));
}

// Confirmation message after Razorpay fulfilment, called from the Razorpay
// webhook when the paid row came from WhatsApp. Utility template territory
// outside the 24 hour window; text works inside it.
export async function sendBookingConfirmation(waId, slotStart, deps = defaultDeps) {
  const to = String(waId || '').replace(/\D/g, '');
  if (!to) return;
  await deps.send(textMsg(to,
    'Your session is confirmed.\n' + slotLabel(slotStart) + '\n\nSaumyaa will meet you at your booked time. Please keep your birth details handy, and join from a quiet place where you can speak freely.'));
}
