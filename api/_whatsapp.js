// WhatsApp Business Platform (Cloud API) automation for I Read Space.
// Secrets from Vercel env only: WHATSAPP_TOKEN, WHATSAPP_PHONE_NUMBER_ID,
// WHATSAPP_VERIFY_TOKEN, WHATSAPP_APP_SECRET. Handoff alerts go by email only.
//
// No keyword automation: only an exact greeting/menu/start/reset or a
// button/list/Flow action starts automation. Free text outside an active
// booking hands over silently. Charges are never quoted in chat and country
// is never asked or inferred from the number.
import crypto from 'crypto';
import { appsScript, razorpay, priceFor, calSlotAvailable, createRazorpayPaymentLink, RAZORPAY_PAYMENT_LINK_OPTIONS } from './_razorpay.js';
export { RAZORPAY_PAYMENT_LINK_OPTIONS };
import { flowMsg, makeFlowToken } from './_whatsapp_flow.js';
import { lookupReturning, bookingEmail, dummyEmail } from './_returning.js';
import { parseCityTimezone, timezoneLabel } from './_timezones.js';
import { paymentUrl } from './_booking_token.js';

export const LINKS_URL = 'https://ireadspace.com/links.html';
export const RETURNING_LINKS_URL = LINKS_URL + '?returning=1';
export const MENTORSHIP_URL = 'https://ireadspace.com/mentorship.html';
export const REGIONAL_LINE = 'Regional pricing applies. International bookings use global rates.';

export const COPY = {
  welcome: 'Hello, and welcome to I Read Space!',
  welcomeBack: 'Welcome back. Lovely to hear from you again.',
  welcomeSession: 'Saumyaa may be in a session at the moment, so a personal response might take a little time.',
  welcomeStart: 'For a quicker and smoother experience, you can explore our offerings, check session prices and book your consultation directly through our website.',
  charges: 'Here you go:',
  bookChoice: 'Sure! How would you like to book?',
  bookWebsite: 'Here you go.',
  bookChat: 'Sure! Please share your message here. Saumyaa will read it personally and reply here as soon as she can.',
  internationalPayment: 'Thank you. Saumyaa will send your payment details here shortly. Your selected time is held while payment is completed.',
  paymentLink: 'Your session details are saved and your selected time is held. I have filled everything in for you. Please complete the payment to confirm your booking.'
};


export function normalise(text) {
  return ' ' + String(text || '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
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
export function greetingMsgs(to, existing = false) {
  return [
    textMsg(to, existing ? COPY.welcomeBack : COPY.welcome),
    textMsg(to, COPY.welcomeSession),
    buttonsMsg(to, COPY.welcomeStart, MAIN_BUTTONS)
  ];
}

export async function sendGreeting(deps, to, existing = false) {
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const msgs = greetingMsgs(to, existing);
  for (let i = 0; i < msgs.length; i++) { if (i) await sleep(900); await deps.send(msgs[i]); }
}

export function replyForIntent(to, intent) {
  if (intent === 'charges') return ctaUrlMsg(to, COPY.charges, 'View Prices/Services', LINKS_URL);
  return null;
}

// --- Live Cal.com slots ----------------------------------------------------
const CAL_SLUGS = { 30: '30min', 60: '60min', 90: '90min' };
const calSlotCache = new Map();
export async function fetchCalSlots(duration, fetchImpl = fetch, days = 14) {
  const cacheKey = duration + ':' + days;
  const cached = calSlotCache.get(cacheKey);
  if (fetchImpl === fetch && cached && cached.expires > Date.now()) return cached.promise;
  const start = new Date().toISOString().slice(0, 10);
  const end = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
  const url = 'https://api.cal.com/v2/slots?username=i-read-space&eventTypeSlug=' + CAL_SLUGS[duration] +
    '&start=' + start + '&end=' + end + '&timeZone=Asia%2FKolkata';
  const request = (async () => {
    const res = await fetchImpl(url, { headers: { 'cal-api-version': '2024-09-04' } });
    if (!res.ok) throw new Error('Cal slots ' + res.status);
    const data = (await res.json()).data || {};
    const slots = [];
    for (const day of Object.keys(data).sort()) {
      for (const slot of data[day] || []) slots.push(slot.start);
    }
    return slots.sort();
  })();
  if (fetchImpl === fetch) {
    calSlotCache.set(cacheKey, { expires: Date.now() + 60000, promise: request });
    request.catch(() => calSlotCache.delete(cacheKey));
  }
  return request;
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
  returningLookup: async (waId, name) => lookupReturning({ phone: waId, name: name || '' }),
  fetchSlots: (duration) => fetchCalSlots(duration),
  heldSlots: (() => {
    let cache = null;
    return async () => {
      if (cache && cache.expires > Date.now()) return cache.promise;
      const promise = appsScript({ action: 'heldSlots' })
        .then((out) => out && Array.isArray(out.slots) ? out.slots : [])
        .catch(() => []);
      cache = { expires: Date.now() + 10000, promise };
      return promise;
    };
  })(),
  slotAvailable: (duration, slotStart) => calSlotAvailable(duration, slotStart),
  slotHold: async (slotStart, email, duration) => {
    const out = await appsScript({ action: 'slotHold', slotStart, email, duration }).catch(() => null);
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
    const linkBody = {
      amount: amount * 100, currency: 'INR', accept_partial: false,
      description: 'Clarity Session, I Read Space',
      customer: { name: booking.name, email: booking.email, contact: '+' + booking.phone },
      notify: { sms: false, email: false },
      reminder_enable: false,
      expire_by: Math.floor(Date.now() / 1000) + 30 * 60,
      notes: { irs_order_id: order.id, kind: 'session', channel: 'whatsapp' }
    };
    const link = await createRazorpayPaymentLink(linkBody);
    return { orderId: order.id, paymentUrl: link.short_url };
  },
  createPaymentLink: async (booking) => {
    const holdId = 'irs_hold_' + crypto.createHash('sha256').update([String(booking.phone||'').replace(/\D/g,''),booking.slotStart,booking.duration,booking.sessionType].join('|')).digest('hex').slice(0,20);
    const pending = await appsScript({ action: 'pendingBooking', orderId: holdId, amount: null, currency: null,
      data: { ...booking, holdId, slotLabel: slotLabel(booking.slotStart) } });
    if (!pending || !pending.success) throw new Error('Pending hold failed');
    return { paymentUrl: paymentUrl({ ...booking, holdId, channel: 'whatsapp' }), holdId };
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

export const HANDOVER_SILENCE_MS = 7 * 24 * 3600000;
function touchHumanActivity(state, now = Date.now()) {
  state.lastHumanActivity = now;
  state.handoverUntil = now + HANDOVER_SILENCE_MS;
  state.pausedUntil = state.handoverUntil;
}
async function startHandoff(deps, waId, state, name, lastText, reason, replyText = '', details = '') {
  state.step = null;
  state.handedOff = true;
  state.handoverReason = reason;
  touchHumanActivity(state);
  const writes = [deps.setState(waId, state)];
  // Chat with Saumyaa needs no email alert. Other handovers still alert.
  if (reason !== 'chat_request') {
    writes.push(deps.handoffAlert({ waId, name: name || '', reason, lastMessage: String(lastText || '').slice(0, 500), details: String(details || '').slice(0, 1000) }));
  }
  await Promise.all(writes);
  if (replyText) await deps.send(textMsg(waId, replyText));
}

// --- Native button/list booking (fallback until WhatsApp Flow publishes) ---
// Phone is the sender number, never asked. Returning profile and birth
// details stay server-side: state keeps only lookup status plus any name or
// email the client typed to disambiguate, and payment re-looks-up the
// profile to merge into the pending row. No prices, predictions, remedies,
// or country questions/inference in chat.
const AREAS = ['Career & Wealth', 'Relationships', 'Health & Wellbeing', 'Open Session'];
const AREA_ALIASES = { Career:'Career & Wealth', Business:'Career & Wealth', Money:'Career & Wealth', 'Career & Finances':'Career & Wealth', 'Marriage & Relationships':'Relationships', Health:'Health & Wellbeing', 'Family & Children':'Relationships', 'Personal / Spiritual Growth':'Open Session', 'Open session':'Open Session', Other:'Open Session' };
function normalizeArea(a){ return AREAS.includes(a) ? a : (AREA_ALIASES[a] || 'Open Session'); }

async function returningLookup(deps, waId, name) {
  if (deps.returningLookup) {
    const out = await deps.returningLookup(waId, name || '').catch(() => null);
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
  await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId, 'How long would you like with Saumyaa?',
    [['bk:duration:30', '30 Minutes'], ['bk:duration:60', '60 Minutes'], ['bk:duration:90', '90 Minutes']]))]);
}
async function sendFormat(deps, waId, state) {
  state.step = 'bk:format';
  await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId, 'Audio or Video?',
    [['bk:format:audio', 'Audio'], ['bk:format:video', 'Video']]))]);
}
async function sendTimezoneChoice(deps, waId, state) {
  state.step = 'bk:timezone';
  await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
    'Would you like to see session times in India time, or in your local time?',
    [['bk:tz:ist', 'India Time (IST)'], ['bk:tz:local', 'My Local Time']]))]);
}
async function sendNoMatch(deps, waId, state) {
  state.step = 'bk:no_match';
  await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
    'I could not find a previous booking with this number. No trouble at all. You can continue here with your details, or book on the website.',
    [['bk:continue_full', 'Continue Here'], ['book:website', 'Website (Fastest)']]))]);
}

async function startChatBooking(deps, waId, state) {
  state.booking = {};
  const out = await returningLookup(deps, waId);
  const b = bk(state);
  b.lookupStatus = out.status;
  if (out.status === 'matched' || out.status === 'name_required') {
    b.mode = 'returning';
    state.existingClient = true;
    state.tags = Array.from(new Set([...(state.tags || []), 'existing_client']));
    state.step = 'bk:confirm_returning';
    await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
      'Welcome back. It looks like you have booked with Saumyaa before. Is that right?',
      [['bk:returning_yes', 'Yes, Booked Before'], ['bk:first_time', 'First Time']]))]);
    return;
  }
  b.mode = 'new';
  state.step = 'bk:first_or_returning';
  await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
    'Is this your first session with Saumyaa, or have you booked before?',
    [['bk:first_time', 'First Time'], ['bk:booked_before', 'Booked Before']]))]);
}

// After returning confirmation: ask only what the lookup still needs.
async function returningNext(deps, waId, state) {
  const b = bk(state);
  if (b.lookupStatus === 'name_required' && !b.returningName) {
    state.step = 'bk:returning_name';
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'This number has more than one booking on it. Your full name, please, so I pick the right details.'))]);
    return;
  }
  await sendDuration(deps, waId, state);
}

const BIRTH_PROMPT = 'Please share your details in one message:\nFull name\nDate of birth\nExact time of birth\nPlace of birth, city and country\n\nExample:\nAsha Rao\n14 Aug 1992\n9:40 am\nPune, India';
const CHART_PROMPT = 'Additional chart: please share their full name, date of birth, exact time of birth and place of birth in one message.\n\nExample:\nAsha Rao\n14 Aug 1992\n9:40 am\nPune, India';
const DETAIL_PROMPTS = { name: 'Your full name?' };
function detailSequence(b) {
  return b.mode === 'returning'
    ? ['area', 'unclear', 'additional']
    : ['birth', 'area', 'unclear', 'additional'];
}
async function askDetail(deps, waId, state, field) {
  const b = bk(state);
  if (field === 'additional' && Number(b.duration) === 30) return sendSummary(deps, waId, state);
  state.step = 'bk:detail:' + field;
  await save(deps, waId, state);
  if (field === 'area') {
    await deps.send(listMsg(waId, 'What is the primary area for this session?', 'Choose Area',
      AREAS.map((a) => ['bk:area:' + a, a, ''])));
  } else if (field === 'unclear') {
    await deps.send(buttonsMsg(waId, 'If you would like, please add a note on what feels most unclear right now. It is optional. Saumyaa personally reads every note before your session, and it helps her prepare for you.',
      [['bk:add_unclear', 'Add a Note'], ['bk:skip', 'Skip']]));
  } else if (field === 'additional') {
    await deps.send(buttonsMsg(waId, 'Would you like to add one more chart to this session?',
      [['bk:add_chart', 'Add a Chart'], ['bk:skip', 'Skip']]));
  } else if (field === 'birth') {
    await deps.send(buttonsMsg(waId, BIRTH_PROMPT, [['bk:tob_unknown', "Don't Know Time"]]));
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
  return confirmBooking(deps, waId, state, state.profileName || '');
}


const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const MONTH_NUMBER = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, sept:9, oct:10, nov:11, dec:12 };
function validDateParts(day, month, year) {
  if (year < 100) year += year > 30 ? 1900 : 2000;
  const d = new Date(Date.UTC(year, month - 1, day));
  return day >= 1 && month >= 1 && month <= 12 && year >= 1900 && year <= new Date().getFullYear() &&
    d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}
function isValidDob(value) {
  const text = String(value || '').trim().toLowerCase();
  let m = text.match(/^(\d{4})[-/. ]+(\d{1,2})[-/. ]+(\d{1,2})$/);
  if (m) return validDateParts(+m[3], +m[2], +m[1]);
  m = text.match(/^(\d{1,2})[-/. ]+(\d{1,2})[-/. ]+(\d{2,4})$/);
  if (m) return validDateParts(+m[1], +m[2], +m[3]);
  m = text.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\/-]+([a-z]+)(?:[\s,\/-]+(\d{2,4}))?$/);
  if (m) return !!m[3] && validDateParts(+m[1], MONTH_NUMBER[m[2].slice(0, 4)] || MONTH_NUMBER[m[2].slice(0, 3)], +m[3]);
  m = text.match(/^([a-z]+)[\s]+(\d{1,2})(?:st|nd|rd|th)?(?:[,\s]+(\d{2,4}))?$/);
  if (m) return !!m[3] && validDateParts(+m[2], MONTH_NUMBER[m[1].slice(0, 4)] || MONTH_NUMBER[m[1].slice(0, 3)], +m[3]);
  return false;
}
function extractBirth(text) {
  let rest = ' ' + String(text || '').replace(/\r/g, '\n') + ' ';
  const dateRe = new RegExp('\\b(?:\\d{4}[-/. ]+\\d{1,2}[-/. ]+\\d{1,2}|\\d{1,2}[-/. ]+\\d{1,2}[-/. ]+\\d{2,4}|\\d{1,2}(?:st|nd|rd|th)?[\\s\\/-]+(?:' + MONTHS + ')(?:[\\s,\\/-]+\\d{2,4})?|(?:' + MONTHS + ')[\\s]+\\d{1,2}(?:st|nd|rd|th)?(?:[,\\s]+\\d{2,4})?)\\b', 'i');
  const timeRe = /\b\d{1,2}(?::|\.)\d{2}\s*(?:am|pm)?\b|\b\d{1,2}\s*(?:am|pm)\b/i;
  const date = rest.match(dateRe);
  const dob = date && isValidDob(date[0]) ? date[0].trim() : '';
  if (date) rest = rest.replace(date[0], '\n');
  const time = rest.match(timeRe);
  if (time) rest = rest.replace(time[0], '\n');
  const parts = rest.split(/[\n,;]+/).map((x) => x
    .replace(/\b(date of birth|exact time of birth|time of birth|place of birth|dob|tob|pob|born|birth|at|in)\b/gi, '')
    .replace(/^[\s:.-]+|[\s:.-]+$/g, '').trim()).filter(Boolean);
  return { dob, tob: time ? time[0].trim() : '', parts };
}
export function parseBirthDetails(text) {
  const x = extractBirth(text);
  if (!x.dob || !x.tob || x.parts.length < 2) return null;
  return { name: x.parts[0], dob: x.dob, tob: x.tob, pob: x.parts.slice(1).join(', ') };
}
export function parseChartDetails(text, unknownTime = false) {
  const x = extractBirth(text);
  if (!x.dob || x.parts.length < (unknownTime ? 1 : 2)) return null;
  if (!unknownTime && !x.tob) return null;
  return { name: x.parts[0], dob: x.dob, tob: unknownTime ? 'Exact time not known' : x.tob,
    pob: unknownTime ? '' : x.parts.slice(1).join(', ') };
}
export function parseDobOnly(text) { return extractBirth(text).dob || null; }

async function reaskCurrentStep(deps, waId, state) {
  const step = state.step || '';
  await save(deps, waId, state);
  if (step === 'bk:duration') return sendDuration(deps, waId, state);
  if (step === 'bk:format') return sendFormat(deps, waId, state);
  if (step === 'bk:timezone') return sendTimezoneChoice(deps, waId, state);
  if (step === 'bk:tz_city') return deps.send(textMsg(waId, 'Which city are you in? Example: London, UK.'));
  if (step === 'bk:slot_date') return sendSlotDates(deps, waId, state);
  if (step === 'bk:slot_time') return sendSlotTimes(deps, waId, state);
  if (step === 'bk:no_match') return sendNoMatch(deps, waId, state);
  if (step === 'bk:first_or_returning') return deps.send(buttonsMsg(waId, 'Is this your first session with Saumyaa, or have you booked before?', [['bk:first_time','First Time'],['bk:booked_before','Booked Before']]));
  if (step === 'bk:confirm_returning') return deps.send(buttonsMsg(waId, 'Welcome back. It looks like you have booked with Saumyaa before. Is that right?', [['bk:returning_yes','Yes, Booked Before'],['bk:first_time','First Time']]));
  if (step === 'bk:returning_name') return deps.send(textMsg(waId, 'Your full name, please, exactly as booked.'));
  if (step.startsWith('bk:detail:')) {
    const f = step.slice(10);
    if (f === 'birth') return deps.send(buttonsMsg(waId, BIRTH_PROMPT, [['bk:tob_unknown', "Don't Know Time"]]));
    if (f === 'dob_only') return deps.send(textMsg(waId, 'Please share your full name and date of birth. Example: Asha Rao, 25/06/2006.'));
    if (f === 'unclear_text') return deps.send(textMsg(waId, 'Please share it in one message.'));
    return askDetail(deps, waId, state, f);
  }
  if (step.startsWith('bk:chart:')) return deps.send(buttonsMsg(waId, step.endsWith('dob_only') ? 'Please share their full name and date of birth. Example: Asha Rao, 25/06/2006.' : CHART_PROMPT, step.endsWith('dob_only') ? [] : [['bk:tob_unknown', "Don't Know Time"]]));
  if (step === 'bk:summary') return deps.send(buttonsMsg(waId, 'Please tap Complete Payment to continue.', [['bk:complete_payment','Complete Payment']]));
  return deps.send(textMsg(waId, 'Please share that again.'));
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
    const out = await returningLookup(deps, waId, b.returningName);
    b.lookupStatus = out.status;
    if (out.status === 'not_found') return sendNoMatch(deps, waId, state);
    if (out.status === 'name_required') {
      b.returningName = '';
      await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'I still see more than one match. Please share the full name exactly as booked.'))]);
      return;
    }
    return returningNext(deps, waId, state);
  }
  if (actionId.startsWith('bk:duration:')) {
    b.duration = Number(actionId.slice(12));
    return sendFormat(deps, waId, state);
  }
  if (actionId.startsWith('bk:format:')) {
    b.format = actionId.slice(10);
    return sendTimezoneChoice(deps, waId, state);
  }
  if (actionId === 'bk:tz:ist') {
    b.timeZone = 'Asia/Kolkata'; b.tzCity = 'India';
    state.step = 'bk:slot_date'; await save(deps, waId, state);
    return sendSlotDates(deps, waId, state);
  }
  if (actionId === 'bk:tz:local') {
    state.step = 'bk:tz_city';
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'Which city are you in?'))]);
    return;
  }
  if (actionId.startsWith('bk:tzpick:')) {
    const pick = (b.tzMatches || []).find((m) => m.timezone === actionId.slice(10));
    if (pick) { b.timeZone = pick.timezone; b.tzCity = pick.city; delete b.tzMatches;
      state.step = 'bk:slot_date'; await save(deps, waId, state);
      await deps.send(textMsg(waId, 'Showing times in ' + pick.city + ' time, with India time in brackets.'));
      return sendSlotDates(deps, waId, state); }
  }
  if (state.step === 'bk:tz_city' && text) {
    const parsed = parseCityTimezone(text);
    if (parsed.status === 'matched') {
      b.timeZone = parsed.timezone; b.tzCity = parsed.city;
      state.step = 'bk:slot_date'; await save(deps, waId, state);
      await deps.send(textMsg(waId, 'Showing times in ' + parsed.city + ' time, with India time in brackets.'));
      return sendSlotDates(deps, waId, state);
    }
    if (parsed.status === 'ambiguous') {
      b.tzMatches = parsed.matches; state.step = 'bk:tz_pick'; await save(deps, waId, state);
      await deps.send(listMsg(waId, 'Which one did you mean?', 'Choose City',
        parsed.matches.map((m) => ['bk:tzpick:' + m.timezone, m.city, m.country + ' · ' + m.timezone])));
      return;
    }
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'I could not match that city. Please share your city and country, for example London, UK.'))]);
    return;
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
    b.area = normalizeArea(area);
    return nextDetail(deps, waId, state, 'area');
  }
  if (actionId === 'bk:add_unclear') {
    state.step = 'bk:detail:unclear_text';
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'Please share it in one message.'))]);
    return;
  }
  if (actionId === 'bk:add_chart') {
    state.step = 'bk:chart:details';
    await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId, CHART_PROMPT, [['bk:tob_unknown', "Don't Know Time"]]))]);
    return;
  }
  if (actionId === 'bk:skip') {
    const field = state.step === 'bk:detail:unclear' ? 'unclear' : 'additional';
    return nextDetail(deps, waId, state, field);
  }
  if (actionId === 'bk:tob_unknown') {
    if (state.step && state.step.startsWith('bk:chart:')) {
      state.step = 'bk:chart:dob_only';
      await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'No worries. Just share their full name and date of birth.'))]);
      return;
    }
    state.step = 'bk:detail:dob_only';
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'No worries. Just share your full name and date of birth.'))]);
    return;
  }

  if (state.step && state.step.startsWith('bk:chart:') && text) {
    const unknown = state.step === 'bk:chart:dob_only';
    const chart = parseChartDetails(text, unknown);
    if (!chart) {
      await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId, unknown
        ? 'Please share their full name and date of birth in one message. Example: Asha Rao, 14 Aug 1992.'
        : 'Please share their full name, date of birth, exact time of birth and place of birth in one message. Example: Asha Rao, 14 Aug 1992, 9:40 am, Pune, India.',
        unknown ? [] : [['bk:tob_unknown', "Don't Know Time"]]))]);
      return;
    }
    b.chart2_name = chart.name; b.chart2_dob = chart.dob;
    b.chart2_tob = chart.tob; b.chart2_pob = chart.pob;
    return sendSummary(deps, waId, state);
  }

  if (state.step && state.step.startsWith('bk:detail:') && text) {
    const field = state.step.slice(10);
    if (field === 'area_text') { b.area = text; return nextDetail(deps, waId, state, 'area'); }
    if (field === 'unclear_text') { b.unclear = text; return nextDetail(deps, waId, state, 'unclear'); }
    if (field === 'birth') {
      const birth = parseBirthDetails(text);
      if (!birth) {
        await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
          'Please share all four together in one message: full name, date of birth, exact time of birth, and place of birth. Example: Asha Rao, 14 Aug 1992, 9:40 am, Pune, India.',
          [['bk:tob_unknown', "Don't Know Time"]]))]);
        return;
      }
      Object.assign(b, birth, { timeOfBirthAccuracy: 'Provided time of birth' });
      return nextDetail(deps, waId, state, 'birth');
    }
    if (field === 'dob_only') {
      const x = extractBirth(text);
      if (!x.dob || !x.parts.length) {
        await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'Please share your full name and date of birth. Example: Asha Rao, 14 Aug 1992.'))]);
        return;
      }
      b.name = x.parts[0]; b.dob = x.dob; b.tob = 'Exact time not known'; b.pob = '';
      b.timeOfBirthAccuracy = "Don't know time of birth";
      return nextDetail(deps, waId, state, 'birth');
    }
    b[field] = text;
    return nextDetail(deps, waId, state, field);
  }

  if (actionId === 'bk:complete_payment' || actionId === 'bk:confirm') {
    return confirmBooking(deps, waId, state, profileName);
  }
  if (actionId === 'bk:pay_inr' || actionId === 'bk:pay_international') {
    await deps.send(textMsg(waId, 'Please use the Complete Payment button above. Your details are filled in there.'));
    return;
  }

  return reaskCurrentStep(deps, waId, state);
}

async function confirmBooking(deps, waId, state, profileName) {
  const b = bk(state);
  if (![30,60,90].includes(Number(b.duration)) || !['audio','video'].includes(b.format) ||
      !(new Date(b.slotStart).getTime() > Date.now() + 60000)) {
    state.step = null; state.booking = {};
    await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
      'That booking did not complete. Please start again, or book on the website.',
      [['book:chat', 'Book Here in Chat'], ['book:website', 'Website (Fastest)']]))]);
    return;
  }
  let payload;
  const availablePromise = deps.slotAvailable(b.duration, b.slotStart).catch(() => null);
  if (b.mode === 'returning') {
    const out = await returningLookup(deps, waId, b.returningName);
    if (out.status !== 'matched' || !out.client) {
      state.step = 'bk:summary';
      await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
        'We could not load your saved details just now. Please tap Try Again.',
        [['bk:complete_payment', 'Try Again']]))]);
      return;
    }
    const c = out.client;
    payload = {
      name: c.name || '', email: bookingEmail(c.email, waId), phone: waId,
      dob: c.dob || '', tob: c.tob || '', pob: c.pob || '',
      timeOfBirthAccuracy: c.timeOfBirthAccuracy || '',
      clientType: 'returning_client', returning: true
    };
  } else {
    payload = {
      name: b.name || profileName || '', email: dummyEmail(waId), phone: waId,
      dob: b.dob || '', tob: b.tob || '', pob: b.pob || '',
      timeOfBirthAccuracy: b.timeOfBirthAccuracy || '', clientType: 'new_client'
    };
  }
  Object.assign(payload, {
    area: b.area ? normalizeArea(b.area) : '', unclear: b.unclear || '',
    sessionType: b.format, duration: b.duration, slotStart: b.slotStart, timeZone: b.timeZone || 'Asia/Kolkata',
    chart2_name: b.chart2_name || '', chart2_dob: b.chart2_dob || '',
    chart2_tob: b.chart2_tob || '', chart2_pob: b.chart2_pob || ''
  });

  // Recheck before payment: Cal availability plus sheet holds. A taken
  // slot never reaches payment.
  const [available, held] = await Promise.all([
    availablePromise,
    deps.slotHold(b.slotStart, payload.email, b.duration).catch(() => false)
  ]);
  if (available === false || held) {
    b.slotStart = '';
    state.step = 'bk:slot_date';
    await Promise.all([save(deps, waId, state), deps.send(textMsg(waId, 'That time was just taken. Pick another date, your details are saved.'))]);
    return sendSlotDates(deps, waId, state);
  }

  let result;
  try {
    result = await deps.createPaymentLink(payload);
    if (!result || !result.paymentUrl) throw new Error('No payment link');
  } catch (e) {
    console.error('WhatsApp payment link creation failed:', e.message);
    state.step = 'bk:summary';
    await Promise.all([save(deps, waId, state), deps.send(buttonsMsg(waId,
      'Your payment link did not come through just now. Please tap Try Again.',
      [['bk:complete_payment', 'Try Again']]))]);
    return;
  }
  state.step = null;
  state.paymentLock = { method: 'website', status: 'done', slotStart: payload.slotStart, at: Date.now() };
  state.booking = {};
  const when = payload.timeZone && payload.timeZone !== 'Asia/Kolkata'
    ? timezoneLabel(payload.slotStart, payload.timeZone) + ' (' + slotLabel(payload.slotStart) + ')'
    : slotLabel(payload.slotStart);
  await Promise.all([save(deps, waId, state), deps.send(ctaUrlMsg(waId,
    'Here is your session:\n' + payload.duration + ' minutes, ' + (payload.sessionType === 'video' ? 'Video' : 'Audio') + '\n' + when + '\n\n' + COPY.paymentLink,
    'Complete Payment', result.paymentUrl))]);
}

// Handles one inbound message. msg: { from, id, text, buttonId, listId, name }
// No keyword routing. Automation starts only from an exact greeting/menu/
// start/reset or a button/list/Flow action. Free text is either an answer
// inside an active booking or a silent handover to Saumyaa.
export async function handleMessage(msg, deps = defaultDeps) {
  const waId = String(msg.from || '').replace(/\D/g, '');
  if (!waId) return;
  let state = (await deps.getState(waId)) || { step: null, fallbackCount: 0, seen: false, tags: [] };
  if (msg.id && state.lastMsgId === msg.id) return;
  state.lastMsgId = msg.id || state.lastMsgId;
  if (msg.name && !state.profileName) state.profileName = msg.name;

  const rawText = msg.text || '';
  const actionId = msg.buttonId || msg.listId || '';

  async function identify() {
    if (state.clientChecked) return !!state.existingClient;
    state.clientChecked = true;
    const client = deps.clientLookup ? await deps.clientLookup(waId).catch(() => null) : null;
    if (client) {
      state.existingClient = true;
      state.tags = Array.from(new Set([...(state.tags || []), 'existing_client']));
      state.name = client.name || state.name || state.profileName || '';
      // Birth details stay in the bookings sheet, never in chat state.
      delete state.dob; delete state.tob; delete state.pob;
    }
    return !!state.existingClient;
  }

  // Saumyaa replied herself: automation stays silent for 7 days from the
  // last human activity. Her replies and client messages during that window
  // extend it, with no automated reply or repeat alert.
  if (msg.echo) {
    state.handedOff = true; state.handoverReason = 'human_reply'; state.step = null; state.booking = {};
    touchHumanActivity(state);
    await deps.setState(waId, state);
    return;
  }
  if (state.handedOff) {
    const now = Date.now();
    // Legacy states only stored pausedUntil as handover time plus 24 hours,
    // so their 7-day expiry is six days beyond that timestamp.
    const handoverUntil = state.handoverUntil ||
      (state.lastHumanActivity ? state.lastHumanActivity + HANDOVER_SILENCE_MS :
        (state.pausedUntil ? state.pausedUntil + 6 * 24 * 3600000 : 0));
    if (handoverUntil > now) {
      const stalePayment = actionId === 'bk:pay_inr' || actionId === 'bk:pay_international';
      const staleMenu = ['intent:book', 'intent:charges', 'book:website', 'book:chat'].includes(actionId);
      const automationHandover = ['international_payment', 'chat_request', 'payment_failure'].includes(state.handoverReason) || !!state.paymentLock;
      if ((stalePayment || staleMenu) && automationHandover) {
        // Explicit tap on an old automation button gets one short pointer.
        // Free text and human/echo handovers stay completely silent.
        const lock = state.paymentLock;
        const body = lock && lock.method === 'international'
          ? 'Saumyaa will send your payment details here shortly.'
          : lock
            ? 'Please use the Complete Payment button above. Your details are filled in there.'
            : 'Saumyaa has this conversation now. Please share your note here and she will reply.';
        await deps.send(textMsg(waId, body));
        return;
      }
      touchHumanActivity(state, now);
      await deps.setState(waId, state);
      return;
    }
    // Seven quiet days have passed. Clear the handover and let the normal
    // routing below decide: greeting/menu/start/reset sends the menu, free
    // text silently re-hands over with a fresh alert.
    state.handedOff = false;
    state.handoverUntil = 0;
    state.pausedUntil = 0;
    state.handoverReason = '';
    delete state.paymentLock;
  }

  // Exact greeting/menu/start/reset, or cancel/stop mid-booking, escapes an
  // active booking back to the main menu.
  const greeting = !actionId && isGreeting(rawText);
  const typed = normalise(rawText).trim();
  const exitBooking = !actionId && state.step &&
    ['cancel', 'stop', 'cancel booking', 'stop booking'].includes(typed);
  if (greeting || exitBooking) {
    const existing = await identify();
    state.step = null; state.booking = {}; state.pausedUntil = 0;
    state.handedOff = false; state.handoverUntil = 0; state.handoverReason = ''; delete state.paymentLock;
    state.fallbackCount = 0; state.seen = true;
    await deps.setState(waId, state);
    await sendGreeting(deps, waId, existing);
    return;
  }

  if (msg.flowResponse) {
    const r = msg.flowResponse;
    if (r.payment_url && state.lastFlowOrderId !== r.order_id) {
      state.lastFlowOrderId = r.order_id || r.payment_url;
      state.step = null;
      await deps.setState(waId, state);
      await deps.send(ctaUrlMsg(waId,
        COPY.paymentLink,
        'Complete Payment', r.payment_url));
    } else {
      await deps.setState(waId, state);
    }
    return;
  }

  if (actionId === 'intent:chat') {
    await startHandoff(deps, waId, state, msg.name, 'Chat with Saumyaa', 'chat_request', COPY.bookChat);
    return;
  }
  if (actionId === 'intent:charges') {
    state.seen = true;
    await deps.setState(waId, state);
    await deps.send(replyForIntent(waId, 'charges'));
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
  if (actionId === 'intent:book') {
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

  // Active booking: button/list actions and free-text answers belong to the
  // booking state machine, whatever words they contain.
  if (state.step && state.step.startsWith('bk:')) {
    await handleBooking(deps, waId, state, actionId, rawText, msg.name);
    return;
  }
  if (actionId && actionId.startsWith('bk:')) {
    await handleBooking(deps, waId, state, actionId, rawText, msg.name);
    return;
  }

  // Anything else, typed words included, is a human conversation. Send no
  // automated reply, mark handed off, alert Saumyaa by email only.
  await startHandoff(deps, waId, state, msg.name, rawText || actionId, 'free_text', '');
}

async function openSlots(deps, state) {
  const [slots, heldList] = await Promise.all([
    deps.fetchSlots(bk(state).duration).catch(() => []),
    deps.heldSlots().catch(() => [])
  ]);
  const durMs = Number(bk(state).duration || 60) * 60000;
  const held = (heldList || []).map((x) => typeof x === 'string'
    ? { start: new Date(x).getTime(), duration: 60 }
    : { start: new Date(x.start).getTime(), duration: Number(x.duration || 60) });
  return slots.filter((x) => { const t = new Date(x).getTime();
    return !held.some((h) => t < h.start + h.duration * 60000 && h.start < t + durMs); });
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
function tzOf(state){return bk(state).timeZone||'Asia/Kolkata';}
function dateKey(iso,tz){return new Date(iso).toLocaleDateString('en-CA',{timeZone:tz});}
function dateLabel(iso,tz){return new Date(iso).toLocaleDateString('en-IN',{timeZone:tz,weekday:'short',day:'numeric',month:'short'});}
function timeLabel(iso,tz){const local=new Date(iso).toLocaleTimeString('en-IN',{timeZone:tz,hour:'numeric',minute:'2-digit',hour12:true}).toUpperCase();return tz==='Asia/Kolkata'?local+' IST':local+' ('+istTimeLabel(iso)+')';}
async function sendSlotDates(deps, waId, state) {
  const open = await openSlots(deps, state); const tz=tzOf(state);
  const byDate = new Map();
  for (const slot of open) { const key=dateKey(slot,tz); if(!byDate.has(key))byDate.set(key,[]); byDate.get(key).push(slot); }
  const dates = Array.from(byDate.entries()).slice(0, 10);
  if (!dates.length) { state.step=null; await deps.setState(waId,state);
    await deps.send(ctaUrlMsg(waId,'No open times here just now. See live slots on the website.','Open Booking',LINKS_URL)); return; }
  const rows = dates.map(([key,slots])=>['bk:slotdate:'+key,dateLabel(slots[0],tz),slots.length+' open times'+(tz==='Asia/Kolkata'?', IST':'')]);
  await deps.send(listMsg(waId,'Pick a date.'+(tz==='Asia/Kolkata'?' Times are IST.':' Times are '+(bk(state).tzCity||'local')+' time, India time in brackets.'),'Pick Date',rows));
}
async function sendSlotTimes(deps, waId, state) {
  const tz=tzOf(state);
  const open=(await openSlots(deps,state)).filter((slot)=>dateKey(slot,tz)===bk(state).slotDate).slice(0,10);
  if(!open.length){state.step='bk:slot_date';await deps.setState(waId,state);
    await deps.send(textMsg(waId,'Those times just filled. Pick another date.'));await sendSlotDates(deps,waId,state);return;}
  const rows=open.map((slot)=>['bk:slot:'+slot,timeLabel(slot,tz),dateLabel(slot,tz)+', '+bk(state).duration+' min '+bk(state).format]);
  await deps.send(listMsg(waId,dateLabel(open[0],tz)+'. Pick a time.','Pick Time',rows));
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
