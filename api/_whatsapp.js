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
import { flowMsg, makeFlowToken } from './_whatsapp_flow.js';
import { lookupReturning, validEmail } from './_returning.js';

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
  internationalPayment: 'Thank you. Saumyaa will send your payment details here shortly. Your selected time is held while payment is completed.',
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
    /^(hi|hello|hey) (there|saumyaa?|team|i read space)$/.test(t) || t === 'menu' || t === 'start' || t === 'reset';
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

const MAIN_BUTTONS = [['intent:book', 'Book a Session'], ['intent:charges', 'View Prices/Services'], ['intent:chat', 'Chat with Saumyaa']];
const EXISTING_BUTTONS = MAIN_BUTTONS;
export function greetingMsg(to, existing = false) {
  return buttonsMsg(to, existing ? COPY.welcomeBack : COPY.welcome, MAIN_BUTTONS);
}

export function replyForIntent(to, intent, existing = false) {
  switch (intent) {
    case 'charges': return buttonsMsg(to, COPY.charges, [['intent:book', 'Book a Session'], ['intent:chat', 'Chat with Saumyaa']]);
    case 'discount': return buttonsMsg(to, COPY.discount, [['intent:book', 'Book a Session'], ['intent:mentorship', 'Mentorship']]);
    case 'slots': return buttonsMsg(to, COPY.slots, [['intent:book', 'Book a Session'], ['intent:chat', 'Chat with Saumyaa']]);
    case 'mentorship': return buttonsMsg(to, COPY.mentorship, [['intent:book', 'Book a Session'], ['intent:chat', 'Chat with Saumyaa']]);
    case 'online': return buttonsMsg(to, COPY.online, MAIN_BUTTONS);
    case 'language': return buttonsMsg(to, COPY.language, MAIN_BUTTONS);
    case 'details': return buttonsMsg(to, COPY.details, [['intent:book', 'Book a Session'], ['intent:chat', 'Chat with Saumyaa']]);
    case 'welcome': return greetingMsg(to, existing);
    default: return greetingMsg(to, existing);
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
  returningLookup: async (waId, name, email) => lookupReturning({ phone: waId, name: name || '', email: email || '' }),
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
  },
  createInternationalPending: async (booking) => {
    const manualId = 'irs_intl_' + String(booking.phone).replace(/\D/g, '') + '_' + new Date(booking.slotStart).getTime();
    const pending = await appsScript({
      action: 'pendingBooking', orderId: manualId, amount: null, currency: null,
      status: 'Pending International Payment',
      data: { ...booking, investment: 'International manual', slotLabel: slotLabel(booking.slotStart), timeZone: 'Asia/Kolkata' }
    });
    if (!pending || !pending.success) throw new Error('Pending international row failed');
    return { manualId };
  }
};

async function startHandoff(deps, waId, state, name, lastText, reason, replyText = COPY.handoff, details = '') {
  state.step = null;
  state.handedOff = true;
  state.pausedUntil = Date.now() + 24 * 3600000;
  await deps.setState(waId, state);
  await deps.handoffAlert({ waId, name: name || '', reason, lastMessage: String(lastText || '').slice(0, 500), details: String(details || '').slice(0, 1000) });
  const alertNumber = (process.env.WHATSAPP_ALERT_NUMBER || '').replace(/\D/g, '');
  if (alertNumber && alertNumber !== waId) {
    await deps.send(textMsg(alertNumber, 'I Read Space WhatsApp handoff (' + reason + ') from ' + (name || waId) + ': ' + String(lastText || '').slice(0, 300))).catch(() => null);
  }
  if (replyText) await deps.send(textMsg(waId, replyText));
}

// --- Native button/list booking (fallback until WhatsApp Flow publishes) ---
// Phone is the sender number, never asked. Returning profile and birth
// details stay server-side: state keeps only lookup status plus any name or
// email the client typed to disambiguate, and payment re-looks-up the
// profile to merge into the pending row. No prices, predictions, remedies,
// or country questions/inference in chat.
const AREAS = ['Career', 'Business', 'Money', 'Relationships', 'Health'];

async function returningLookup(deps, waId, name, email) {
  if (deps.returningLookup) {
    const out = await deps.returningLookup(waId, name || '', email || '').catch(() => null);
    if (out && out.status) return out;
    return { status: 'not_found', client: null };
  }
  const client = deps.clientLookup ? await deps.clientLookup(waId).catch(() => null) : null;
  return client ? { status: 'matched', client } : { status: 'not_found', client: null };
}

function bk(state) {
  if (!state.booking) state.booking = {};
  return state.booking;
}
async function save(deps, waId, state) { await deps.setState(waId, state); }

async function sendDuration(deps, waId, state) {
  state.step = 'bk:duration';
  await save(deps, waId, state);
  await deps.send(buttonsMsg(waId, 'How long would you like with Saumyaa?',
    [['bk:duration:30', '30 Minutes'], ['bk:duration:60', '60 Minutes'], ['bk:duration:90', '90 Minutes']]));
}
async function sendFormat(deps, waId, state) {
  state.step = 'bk:format';
  await save(deps, waId, state);
  await deps.send(buttonsMsg(waId, 'Audio or Video?',
    [['bk:format:audio', 'Audio'], ['bk:format:video', 'Video']]));
}
async function sendNoMatch(deps, waId, state) {
  state.step = 'bk:no_match';
  await save(deps, waId, state);
  await deps.send(buttonsMsg(waId,
    'I could not find a previous booking with this number. No trouble at all. You can continue here with your details, book on the website, or chat with Saumyaa.',
    [['bk:continue_full', 'Continue Here'], ['book:website', 'Website (Fastest)'], ['intent:chat', 'Chat with Saumyaa']]));
}

async function startChatBooking(deps, waId, state) {
  state.booking = {};
  const out = await returningLookup(deps, waId);
  const b = bk(state);
  b.lookupStatus = out.status;
  if (out.status === 'matched' || out.status === 'email_required' || out.status === 'name_required') {
    b.mode = 'returning';
    state.existingClient = true;
    state.tags = Array.from(new Set([...(state.tags || []), 'existing_client']));
    state.step = 'bk:confirm_returning';
    await save(deps, waId, state);
    await deps.send(buttonsMsg(waId,
      'Welcome back. It looks like you have booked with Saumyaa before. Is that right?',
      [['bk:returning_yes', 'Yes, Booked Before'], ['bk:first_time', 'First Time'], ['intent:chat', 'Chat with Saumyaa']]));
    return;
  }
  b.mode = 'new';
  state.step = 'bk:first_or_returning';
  await save(deps, waId, state);
  await deps.send(buttonsMsg(waId,
    'Lovely. Is this your first session with Saumyaa, or have you booked before?',
    [['bk:first_time', 'First Time'], ['bk:booked_before', 'Booked Before'], ['intent:chat', 'Chat with Saumyaa']]));
}

// After returning confirmation: ask only what the lookup still needs.
async function returningNext(deps, waId, state) {
  const b = bk(state);
  if (b.lookupStatus === 'name_required' && !b.returningName) {
    state.step = 'bk:returning_name';
    await save(deps, waId, state);
    await deps.send(textMsg(waId, 'This number has more than one booking on it. Your full name, please, so I pick the right details.'));
    return;
  }
  if (b.lookupStatus === 'email_required' && !b.returningEmail) {
    state.step = 'bk:returning_email';
    await save(deps, waId, state);
    await deps.send(textMsg(waId, 'One thing I still need: your email, for the calendar invite and meeting link.'));
    return;
  }
  await sendDuration(deps, waId, state);
}

const DETAIL_PROMPTS = {
  name: 'Your full name?',
  email: 'Your email, for the calendar invite and meeting link?',
  dob: 'Your date of birth? Example: 14 Aug 1992.',
  tob: 'Your exact time of birth? Example: 9:40 am.',
  pob: 'Your place of birth, city and country?'
};
function detailSequence(b) {
  return b.mode === 'returning'
    ? ['area', 'unclear', 'additional']
    : ['name', 'email', 'dob', 'tob', 'pob', 'area', 'unclear', 'additional'];
}
async function askDetail(deps, waId, state, field) {
  const b = bk(state);
  if (field === 'additional' && Number(b.duration) === 30) return sendSummary(deps, waId, state);
  state.step = 'bk:detail:' + field;
  await save(deps, waId, state);
  if (field === 'area') {
    await deps.send(listMsg(waId, 'What is the primary area for this session?', 'Choose Area',
      [...AREAS.map((a) => ['bk:area:' + a, a, '']), ['bk:area:Other', 'Other', 'Tell us in your words']]));
  } else if (field === 'unclear') {
    await deps.send(buttonsMsg(waId, 'Anything unclear you would like Saumyaa to keep in mind?',
      [['bk:add_unclear', 'Add a Note'], ['bk:skip', 'Skip']]));
  } else if (field === 'additional') {
    await deps.send(buttonsMsg(waId, 'Would you like to add one more chart to this session?',
      [['bk:add_chart', 'Add a Chart'], ['bk:skip', 'Skip']]));
  } else if (field === 'tob') {
    await deps.send(buttonsMsg(waId, DETAIL_PROMPTS.tob, [['bk:tob_unknown', "Don't Know Time"]]));
  } else {
    await deps.send(textMsg(waId, DETAIL_PROMPTS[field]));
  }
}
async function nextDetail(deps, waId, state, field) {
  const seq = detailSequence(bk(state));
  const next = seq[seq.indexOf(field) + 1];
  if (!next) return sendSummary(deps, waId, state);
  return askDetail(deps, waId, state, next);
}

async function sendSummary(deps, waId, state) {
  const b = bk(state);
  b.detailsDone = true;
  state.step = 'bk:summary';
  await save(deps, waId, state);
  const lines = [
    'Here is your session:',
    b.duration + ' minutes, ' + (b.format === 'video' ? 'Video' : 'Audio'),
    slotLabel(b.slotStart),
    'Primary area: ' + b.area
  ];
  if (b.mode === 'returning') lines.push('Your saved details will be used, nothing to re-enter.');
  if (b.chart2_name) lines.push('Additional chart: ' + b.chart2_name);
  lines.push('', 'How would you like to pay?');
  await deps.send(listMsg(waId, lines.join('\n'), 'Choose Payment', [
    ['bk:pay_inr', 'Pay in INR', 'Automatic secure payment link'],
    ['bk:pay_international', 'International Payment', 'Saumyaa will send payment details'],
    ['bk:change', 'Change', 'Change time or session'],
    ['bk:cancel', 'Cancel Booking', '']
  ]));
}

async function handleBooking(deps, waId, state, actionId, rawText, profileName) {
  const b = bk(state);
  const text = String(rawText || '').trim();

  if (actionId === 'bk:returning_yes') return returningNext(deps, waId, state);
  if (actionId === 'bk:first_time') { b.mode = 'new'; b.lookupStatus = 'not_found'; return sendDuration(deps, waId, state); }
  if (actionId === 'bk:booked_before') return sendNoMatch(deps, waId, state);
  if (actionId === 'bk:continue_full') { b.mode = 'new'; return sendDuration(deps, waId, state); }

  if (state.step === 'bk:returning_name' && text) {
    b.returningName = text;
    const out = await returningLookup(deps, waId, b.returningName, b.returningEmail);
    b.lookupStatus = out.status;
    if (out.status === 'not_found') return sendNoMatch(deps, waId, state);
    if (out.status === 'name_required') {
      b.returningName = '';
      await save(deps, waId, state);
      await deps.send(textMsg(waId, 'I still see more than one match. Please share the full name exactly as booked.'));
      return;
    }
    return returningNext(deps, waId, state);
  }
  if (state.step === 'bk:returning_email' && text) {
    if (!validEmail(text)) {
      await save(deps, waId, state);
      await deps.send(textMsg(waId, 'That email looks incomplete. Please share it once more.'));
      return;
    }
    b.returningEmail = text;
    const out = await returningLookup(deps, waId, b.returningName, b.returningEmail);
    b.lookupStatus = out.status;
    if (out.status === 'not_found') return sendNoMatch(deps, waId, state);
    return returningNext(deps, waId, state);
  }

  if (actionId.startsWith('bk:duration:')) {
    b.duration = Number(actionId.slice(12));
    return sendFormat(deps, waId, state);
  }
  if (actionId.startsWith('bk:format:')) {
    b.format = actionId.slice(10);
    state.step = 'bk:slot_date';
    await save(deps, waId, state);
    return sendSlotDates(deps, waId, state);
  }
  if (actionId.startsWith('bk:slotdate:')) {
    b.slotDate = actionId.slice(12);
    state.step = 'bk:slot_time';
    await save(deps, waId, state);
    return sendSlotTimes(deps, waId, state);
  }
  if (actionId.startsWith('bk:slot:')) {
    b.slotStart = actionId.slice(8);
    if (b.detailsDone) return sendSummary(deps, waId, state);
    return askDetail(deps, waId, state, detailSequence(b)[0]);
  }

  if (actionId.startsWith('bk:area:')) {
    const area = actionId.slice(8);
    if (area === 'Other') {
      state.step = 'bk:detail:area_text';
      await save(deps, waId, state);
      await deps.send(textMsg(waId, 'Tell me the primary area in your words.'));
      return;
    }
    b.area = area;
    return nextDetail(deps, waId, state, 'area');
  }
  if (actionId === 'bk:add_unclear') {
    state.step = 'bk:detail:unclear_text';
    await save(deps, waId, state);
    await deps.send(textMsg(waId, 'Share it in one message.'));
    return;
  }
  if (actionId === 'bk:add_chart') {
    state.step = 'bk:chart:name';
    await save(deps, waId, state);
    await deps.send(textMsg(waId, 'Additional chart: their full name?'));
    return;
  }
  if (actionId === 'bk:skip') {
    const field = state.step === 'bk:detail:unclear' ? 'unclear' : 'additional';
    return nextDetail(deps, waId, state, field);
  }
  if (actionId === 'bk:tob_unknown') {
    if (state.step === 'bk:chart:tob') {
      b.chart2_tob = 'Exact time not known';
      state.step = 'bk:chart:pob';
      await save(deps, waId, state);
      await deps.send(textMsg(waId, 'Their place of birth, city and country?'));
      return;
    }
    b.tob = 'Exact time not known';
    b.timeOfBirthAccuracy = "Don't know time of birth";
    return nextDetail(deps, waId, state, 'tob');
  }

  if (state.step && state.step.startsWith('bk:chart:') && text) {
    const field = state.step.slice(9);
    b['chart2_' + field] = text;
    const order = ['name', 'dob', 'tob', 'pob'];
    const next = order[order.indexOf(field) + 1];
    if (!next) return sendSummary(deps, waId, state);
    state.step = 'bk:chart:' + next;
    await save(deps, waId, state);
    const prompts = { dob: 'Their date of birth? Example: 14 Aug 1992.', tob: 'Their exact time of birth?', pob: 'Their place of birth, city and country?' };
    if (next === 'tob') await deps.send(buttonsMsg(waId, prompts.tob, [['bk:tob_unknown', "Don't Know Time"]]));
    else await deps.send(textMsg(waId, prompts[next]));
    return;
  }

  if (state.step && state.step.startsWith('bk:detail:') && text) {
    const field = state.step.slice(10);
    if (field === 'area_text') { b.area = text; return nextDetail(deps, waId, state, 'area'); }
    if (field === 'unclear_text') { b.unclear = text; return nextDetail(deps, waId, state, 'unclear'); }
    if (field === 'email' && !validEmail(text)) {
      await save(deps, waId, state);
      await deps.send(textMsg(waId, 'That email looks incomplete. Please share it once more.'));
      return;
    }
    b[field] = text;
    if (field === 'tob') b.timeOfBirthAccuracy = 'Provided time of birth';
    return nextDetail(deps, waId, state, field);
  }

  if (actionId === 'bk:change') {
    state.step = 'bk:change_menu';
    await save(deps, waId, state);
    await deps.send(buttonsMsg(waId, 'What would you like to change?',
      [['bk:change_time', 'Change Time'], ['bk:change_session', 'Change Session'], ['bk:cancel', 'Cancel Booking']]));
    return;
  }
  if (actionId === 'bk:change_time') {
    b.slotStart = '';
    state.step = 'bk:slot_date';
    await save(deps, waId, state);
    return sendSlotDates(deps, waId, state);
  }
  if (actionId === 'bk:change_session') return sendDuration(deps, waId, state);
  if (actionId === 'bk:cancel') {
    state.booking = {};
    state.step = null;
    await save(deps, waId, state);
    await deps.send(buttonsMsg(waId, 'No trouble, I have cancelled that booking attempt. How may we help you today?', MAIN_BUTTONS));
    return;
  }
  if (actionId === 'bk:confirm' || actionId === 'bk:pay_inr') return confirmBooking(deps, waId, state, profileName, 'inr');
  if (actionId === 'bk:pay_international') return confirmBooking(deps, waId, state, profileName, 'international');

  // Unrecognised input mid-booking: gently re-ask the current step.
  await save(deps, waId, state);
  await deps.send(textMsg(waId, 'Please use the options above, or tap Chat with Saumyaa from the menu if you would rather write to her.'));
}

async function confirmBooking(deps, waId, state, profileName, paymentMethod = 'inr') {
  const b = bk(state);
  let payload;
  if (b.mode === 'returning') {
    const out = await returningLookup(deps, waId, b.returningName, b.returningEmail);
    if (out.status !== 'matched' || !out.client) {
      await startHandoff(deps, waId, state, profileName, 'Returning lookup changed at payment', 'payment_failure', COPY.bookChat);
      return;
    }
    const c = out.client;
    payload = {
      name: c.name || '', email: c.email || b.returningEmail || '', phone: waId,
      dob: c.dob || '', tob: c.tob || '', pob: c.pob || '',
      timeOfBirthAccuracy: c.timeOfBirthAccuracy || '',
      clientType: 'returning_client', returning: true
    };
  } else {
    payload = {
      name: b.name || profileName || '', email: b.email || '', phone: waId,
      dob: b.dob || '', tob: b.tob || '', pob: b.pob || '',
      timeOfBirthAccuracy: b.timeOfBirthAccuracy || '', clientType: 'new_client'
    };
  }
  Object.assign(payload, {
    area: b.area || '', unclear: b.unclear || '',
    sessionType: b.format, duration: b.duration, slotStart: b.slotStart,
    chart2_name: b.chart2_name || '', chart2_dob: b.chart2_dob || '',
    chart2_tob: b.chart2_tob || '', chart2_pob: b.chart2_pob || ''
  });

  // Recheck before payment: Cal availability plus sheet holds. A taken
  // slot never reaches payment.
  const available = await deps.slotAvailable(b.duration, b.slotStart).catch(() => null);
  const held = available === false ? true
    : await deps.slotHold(b.slotStart, payload.email).catch(() => false);
  if (available === false || held) {
    b.slotStart = '';
    state.step = 'bk:slot_date';
    await save(deps, waId, state);
    await deps.send(textMsg(waId, 'That time was just taken. Pick another date, your details are saved.'));
    return sendSlotDates(deps, waId, state);
  }

  if (paymentMethod === 'international') {
    try {
      const manual = await deps.createInternationalPending(payload);
      if (!manual || !manual.manualId) throw new Error('No manual pending id');
    } catch (e) {
      console.error('International pending creation failed:', e.message);
      await startHandoff(deps, waId, state, payload.name || profileName, 'International pending creation failed', 'payment_failure', COPY.bookChat);
      return;
    }
    state.booking = {};
    const details = [
      'Name: ' + payload.name,
      'Session: ' + payload.duration + ' minutes, ' + (payload.sessionType === 'video' ? 'Video' : 'Audio'),
      'Slot: ' + slotLabel(payload.slotStart),
      'Phone: +' + payload.phone,
      'Email: ' + payload.email,
      'Area: ' + payload.area
    ].join('\n');
    await startHandoff(deps, waId, state, payload.name || profileName,
      'International manual payment requested', 'international_payment', COPY.internationalPayment, details);
    return;
  }
  let result;
  try {
    result = await deps.createOrderAndLink(payload);
    if (!result || !result.paymentUrl) throw new Error('No payment link');
  } catch (e) {
    // Includes non-India payment, which Razorpay cannot take yet. Country
    // is never asked or inferred; Saumyaa takes it from here.
    console.error('WhatsApp payment creation failed:', e.message);
    await startHandoff(deps, waId, state, payload.name || profileName, 'Payment link creation failed', 'payment_failure', COPY.bookChat);
    return;
  }
  state.step = null;
  state.orderId = result.orderId;
  state.booking = {};
  await save(deps, waId, state);
  await deps.send(ctaUrlMsg(waId,
    'Your slot is held for 30 minutes: ' + slotLabel(payload.slotStart) + '.\nPay securely to confirm your session.',
    'Pay Securely', result.paymentUrl));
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
  // Escape hatch: a greeting/menu/reset always interrupts any booking or
  // detail step (and clears a handover, so testing can restart), and typed
  // cancel/stop exits a booking in progress. Without this, a client stuck
  // mid-details can never get back to the main menu.
  const typed = normalise(rawText).trim();
  const exitBooking = !actionId && state.step &&
    ['cancel', 'stop', 'cancel booking', 'stop booking'].includes(typed);
  if (greeting || exitBooking) {
    const existing = await identify();
    state.step = null; state.booking = {}; state.pausedUntil = 0;
    state.handedOff = false; state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'welcome', existing));
    return;
  }
  if (state.handedOff) {
    await deps.setState(waId, state);
    return;
  }

  if (msg.flowResponse) {
    const r = msg.flowResponse;
    if (r.payment_method === 'international' && state.lastFlowManualId !== r.manual_id) {
      state.lastFlowManualId = r.manual_id || r.slot_start;
      state.step = null; state.handedOff = true;
      state.pausedUntil = Date.now() + 24 * 3600000;
      await deps.setState(waId, state);
      await deps.send(textMsg(waId, COPY.internationalPayment));
    } else if (r.payment_url && state.lastFlowOrderId !== r.order_id) {
      state.lastFlowOrderId = r.order_id || r.payment_url;
      state.step = null;
      await deps.setState(waId, state);
      await deps.send(ctaUrlMsg(waId,
        'Your slot is held for 30 minutes: ' + slotLabel(r.slot_start) + '.\nPay securely to confirm your session.',
        'Pay Securely', r.payment_url));
    } else {
      await deps.setState(waId, state);
    }
    return;
  }
  if (actionId === 'intent:chat') {
    await startHandoff(deps, waId, state, msg.name, 'Chat with Saumyaa', 'chat_request', COPY.bookChat);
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
  if (!actionId && ['faq', 'faqs', 'frequently asked questions'].includes(normalise(rawText).trim())) {
    const existing = await identify();
    state.step = null;
    await deps.setState(waId, state);
    await deps.send(greetingMsg(waId, existing));
    return;
  }
  // Mid-booking input belongs to the booking state machine, so detail
  // answers mentioning career, marriage etc never trigger handover.
  // Explicit human requests still hand over.
  if (state.step && state.step.startsWith('bk:') && intent !== 'handoff' && actionId !== 'book:website' &&
      !(normalise(rawText).trim() === 'chat')) {
    await handleBooking(deps, waId, state, actionId, rawText, msg.name);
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
    await startChatBooking(deps, waId, state);
    return;
  }
  if (intent === 'book') {
    state.step = null; state.fallbackCount = 0;
    const flowId = deps.flowId !== undefined ? deps.flowId : (process.env.WHATSAPP_BOOKING_FLOW_ID || '').trim();
    if (flowId) {
      const existing = await identify();
      await deps.setState(waId, state);
      const token = deps.makeFlowToken ? deps.makeFlowToken(waId) : makeFlowToken(waId);
      await deps.send(flowMsg(waId, flowId, token, existing));
      return;
    }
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
  try { slots = await deps.fetchSlots(bk(state).duration); } catch (e) { slots = []; }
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
  const rows = dates.map(([key, slots]) => ['bk:slotdate:' + key, istDateLabel(slots[0]), slots.length + ' open times, IST']);
  await deps.send(listMsg(waId, 'Pick a date. Times are IST.', 'Pick Date', rows));
}
async function sendSlotTimes(deps, waId, state) {
  const open = (await openSlots(deps, state)).filter((slot) => istDateKey(slot) === bk(state).slotDate).slice(0, 10);
  if (!open.length) {
    state.step = 'bk:slot_date';
    await deps.setState(waId, state);
    await deps.send(textMsg(waId, 'Those times just filled. Pick another date.'));
    await sendSlotDates(deps, waId, state);
    return;
  }
  const rows = open.map((slot) => ['bk:slot:' + slot, istTimeLabel(slot), istDateLabel(slot) + ', ' + bk(state).duration + ' min ' + bk(state).format]);
  await deps.send(listMsg(waId, istDateLabel(open[0]) + '. Pick a time, IST.', 'Pick Time', rows));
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
