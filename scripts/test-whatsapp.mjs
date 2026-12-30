// Local tests, no network, no real keys. Run: node scripts/test-whatsapp.mjs
import fs from 'fs';
import assert from 'assert';
import crypto from 'crypto';
import { verifySignature, handleMessage, replyForIntent, COPY, slotLabel, isGreeting, HANDOVER_SILENCE_MS, RAZORPAY_PAYMENT_LINK_OPTIONS, parseBirthDetails, parseChartDetails, parseDobOnly } from '../api/_whatsapp.js';
import { extractMessages } from '../api/whatsapp/webhook.js';

// 1. No keyword routing: only exact greetings start automation
for (const t of ['charges','book','chat','faq','prices','discount','mentorship','hi charges','hello book a session','menu please','reset now','talk to saumyaa','payment failed']) assert(!isGreeting(t), t + ' must not start automation');
for (const g of ['hi','hello','hey','namaste','good morning','good evening','hi saumyaa','hello saumya','hey saumyaa','menu','start','reset']) assert(isGreeting(g), g);

// 2. Charges copy: exact short reply, links page only, no regional line,
// no duration explanation, no quoted price, no country question
assert.strictEqual(COPY.charges, 'Here you go:'); assert(!COPY.charges.includes('http')); assert(!COPY.charges.includes('local currency')); assert(!COPY.charges.includes('Tap Chat')); assert(!COPY.charges.includes('reply CHAT'));
assert(!/regional|international bookings|30 minutes|60 minutes|90 minutes/i.test(COPY.charges));
assert(!/₹|Rs\.?\s?\d|\$\d/.test(COPY.charges));
assert(!/india or outside/i.test(COPY.charges));
assert.strictEqual(COPY.welcome, 'Hello, and welcome to I Read Space!');
assert.strictEqual(COPY.welcomeBack, 'Welcome back. Lovely to hear from you again.');
assert.strictEqual(COPY.welcomeSession, 'Saumyaa may be in a session at the moment, so a personal response might take a little time.');
assert.strictEqual(COPY.welcomeStart, 'For a quicker way to get started, you can book a session or explore our prices and services below.');
const chargesReply = replyForIntent('919876543210', 'charges');
assert.strictEqual(chargesReply.interactive.type, 'cta_url');
assert.strictEqual(chargesReply.interactive.body.text, COPY.charges);
assert.deepStrictEqual(chargesReply.interactive.action, { name: 'cta_url', parameters: { display_text: 'View Prices/Services', url: 'https://ireadspace.com/links.html' } });
assert(!chargesReply.interactive.action.buttons, 'prices step has no Book/Chat reply buttons');


// Payment Links show UPI, Cards and Wallets only.
assert.deepStrictEqual(RAZORPAY_PAYMENT_LINK_OPTIONS, {
  checkout: {
    method: { netbanking: false, upi: true, card: true, wallet: true },
    config: {
      display: {
        sequence: ['upi', 'card', 'wallet'],
        preferences: { show_default_blocks: false },
        hide: [
          { method: 'netbanking' },
          { method: 'emi' },
          { method: 'cardless_emi' },
          { method: 'paylater' }
        ]
      }
    }
  }
});

// 3. Webhook HMAC verification
const raw = JSON.stringify({ entry: [] });
const sig = 'sha256=' + crypto.createHmac('sha256', 'test_secret').update(raw).digest('hex');
assert(verifySignature(raw, sig, 'test_secret'));
assert(!verifySignature(raw, sig, 'wrong_secret'));
assert(!verifySignature(raw, 'sha256=deadbeef', 'test_secret'));
assert(!verifySignature(raw, '', 'test_secret'));

// 4. Payload extraction: text, button, list, status ignored
const msgs = extractMessages({ entry: [{ changes: [{ value: {
  contacts: [{ wa_id: '919876543210', profile: { name: 'Test' } }],
  messages: [
    { from: '919876543210', id: 'w1', type: 'text', text: { body: 'charges?' } },
    { from: '919876543210', id: 'w2', type: 'interactive', interactive: { button_reply: { id: 'duration:60', title: '60 Minutes' } } },
    { from: '919876543210', id: 'w3', type: 'interactive', interactive: { list_reply: { id: 'slot:2027-01-27T15:00:00.000Z', title: 'x' } } }
  ],
  statuses: [{ id: 'w0', status: 'delivered' }]
} }] }] });
assert.strictEqual(msgs.length, 3);
assert.strictEqual(msgs[0].text, 'charges?');
assert.strictEqual(msgs[1].buttonId, 'duration:60');
assert(msgs[2].listId.startsWith('slot:'));

// 5. Full booking flow with fake deps: book, duration, format, slot list,
// details, pay choice, payment link, hold recheck, state cleared.
function fakeDeps() {
  const sent = []; const alerts = []; let state = null;
  const depsRef = {
    sent, alerts,
    get state() { return state; },
    send: async (p) => { sent.push(p); return {}; }, sleep: async (ms) => { depsRef.sleeps.push(ms); }, sleeps: [],
    getState: async () => state,
    setState: async (id, s) => { state = JSON.parse(JSON.stringify(s)); },
    handoffAlert: async (info) => { alerts.push(info); },
    clientLookup: async () => null,
    returningLookup: async () => ({ status: 'not_found', client: null }),
    lastBooking: null,
    fetchSlots: async () => ['2027-01-27T15:00:00.000Z', '2027-01-27T16:00:00.000Z'],
    heldSlots: async () => ['2027-01-27T16:00:00.000Z'],
    slotAvailable: async () => true,
    slotHold: async () => false,
    createPaymentLink: async (b) => { depsRef.lastBooking = b; return { holdId: 'hold_test', paymentUrl: 'https://ireadspace.com/payment.html?t=test' }; }
  };
  return depsRef;
}
const deps = fakeDeps();
const from = '919876543210';
let n = 0;
const say = (text, extra = {}) => handleMessage({ from, id: 'm' + (++n), name: 'Test', text, ...extra }, deps);

await say('hi saumyaa');
assert.strictEqual(deps.sent.length, 3, 'greeting is three sequential messages'); assert.deepStrictEqual(deps.sleeps,[900,900]);
assert.strictEqual(deps.sent[0].type, 'text'); assert.strictEqual(deps.sent[0].text.body, COPY.welcome);
assert.strictEqual(deps.sent[1].type, 'text'); assert.strictEqual(deps.sent[1].text.body, COPY.welcomeSession);
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.welcomeStart);
assert.strictEqual(deps.sent.at(-1).interactive.type, 'button');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
await say('', { buttonId: 'intent:book' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.bookChoice);
assert(!/Website|Book Here in Chat/.test(COPY.bookChoice), 'book choice body does not list buttons');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Website (Fastest)', 'Book Here in Chat']);
await say('', { buttonId: 'book:website' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.bookWebsite);
assert(!COPY.bookWebsite.includes('http'), 'website CTA body has no duplicate URL');
assert.strictEqual(deps.sent.at(-1).interactive.type, 'cta_url');
await say('hi');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa'], 'greeting sends main menu, no FAQ flow');
await say('', { buttonId: 'intent:charges' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.charges, 'prices only from button action');
assert.strictEqual(deps.sent.at(-1).interactive.type, 'cta_url');
assert.strictEqual(deps.sent.at(-1).interactive.action.parameters.display_text, 'View Prices/Services');
const alertsBeforeChat = deps.alerts.length;
await say('', { listId: 'intent:chat' });
assert.strictEqual(COPY.bookChat, 'Of course. Please share your message here, whether it is a question, an update, or something that worked for you. Saumyaa will read it personally and reply here.');
assert.strictEqual(deps.sent.at(-1).text.body, COPY.bookChat);
assert.strictEqual(deps.state.handedOff, true);
assert.strictEqual(deps.state.handoverReason, 'chat_request');
assert.strictEqual(deps.alerts.length, alertsBeforeChat, 'chat_request handoff sends no email alert');
const stoppedAt = deps.sent.length;
await say('charges');
await say('hi');
await say('menu');
await say('reset');
assert.strictEqual(deps.sent.length, stoppedAt, 'handover is silent inside the 7-day window, greeting/menu/reset included');
assert.strictEqual(deps.state.handedOff, true);

// Existing client: tagged and welcome back
const de = fakeDeps();
de.clientLookup = async () => ({ tags: ['existing_client'], name: 'Old Client', dob: '1 Jan 1990', tob: '9 am', pob: 'Pune, India' });
await handleMessage({ from, id: 'e1', name: 'Old', text: 'hello' }, de);
assert.strictEqual(de.sent.length, 3, 'returning greeting is three sequential messages');
assert.strictEqual(de.sent[0].text.body, COPY.welcomeBack);
assert.strictEqual(de.sent[1].text.body, COPY.welcomeSession);
assert.strictEqual(de.sent.at(-1).interactive.body.text, COPY.welcomeStart);
assert.deepStrictEqual(de.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
assert(de.state.tags.includes('existing_client'));

// Keyword-rich human conversation: no automated reply, silent email handover
for (const text of ['Will my marriage happen next year?', 'charges book chat prices discount mentorship slot payment failed', 'book', 'prices', 'chat', 'faq']) {
  const dp = fakeDeps();
  await handleMessage({ from, id: 'p-' + text, name: 'T', text }, dp);
  assert.strictEqual(dp.sent.length, 0, 'free text gets silence: ' + text);
  assert.strictEqual(dp.state.handedOff, true);
  assert.strictEqual(dp.alerts.length, 1);
  assert.strictEqual(dp.alerts[0].reason, 'free_text');
  await handleMessage({ from, id: 'p2-' + text, name: 'T', text: 'hi' }, dp);
  assert.strictEqual(dp.sent.length, 0, 'hi after handover stays silent');
}
// Saumyaa echo hands over for 7 quiet days; hi/menu/reset inside window stay silent
const dx = fakeDeps();
await handleMessage({ from, id: 'x1', name: '', text: '', echo: true }, dx);
assert.strictEqual(dx.sent.length, 0);
assert.strictEqual(dx.state.handedOff, true);
for (const t of ['hi', 'menu', 'reset', 'charges', 'book']) {
  await handleMessage({ from, id: 'x-' + t, name: 'T', text: t }, dx);
  assert.strictEqual(dx.sent.length, 0, 'echo then ' + t + ' stays silent');
  assert.strictEqual(dx.state.handedOff, true);
}

// 6. Typed discount/charges/book/chat words never trigger automation
for (const text of ['any discount?', 'charges?', 'book a session', 'chat', 'talk to saumyaa', 'need to reschedule']) {
  const d2 = fakeDeps();
  await handleMessage({ from, id: 'd-' + text, name: 'T', text }, d2);
  assert.strictEqual(d2.sent.length, 0, text);
  assert.strictEqual(d2.state.handedOff, true);
  assert.strictEqual(d2.alerts.length, 1);
}

// 8. Slot label carries IST
assert(slotLabel('2027-01-27T15:00:00.000Z').includes('IST'));

// 9. Apps Script manifest allows MailApp handoff alerts
const manifest = JSON.parse(fs.readFileSync(new URL('../appsscript.json', import.meta.url), 'utf8'));
assert(manifest.oauthScopes.includes('https://www.googleapis.com/auth/script.send_mail'));

// 10. No secret-shaped strings, no em dashes in new code
for (const f of ['api/_whatsapp.js', 'api/whatsapp/webhook.js', 'scripts/test-whatsapp.mjs']) {
  const text = fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
  assert(!/rzp_(test|live)_[A-Za-z0-9]/.test(text), f + ' contains a Razorpay key');
  assert(!/EAA[A-Za-z0-9]{20,}/.test(text), f + ' contains a Meta token shape');
  assert(!text.includes('\u2014'), f + ' contains an em dash');
}


// 11. Native chat booking fallback: full new-client path. Held slot excluded,
// details one by one, summary, Pay Securely CTA, no price/country anywhere.
async function drive(d, steps) {
  let i = 0;
  for (const step of steps) {
    i++;
    const msg = typeof step === 'string' ? { text: step } : step;
    await handleMessage({ from, id: 'bk' + Math.random().toString(36).slice(2) + i, name: 'Test', text: '', ...msg }, d);
  }
}
const btn = (id) => ({ buttonId: id });
const lst = (id) => ({ listId: id });
const bodyOf = (d) => JSON.stringify(d.sent.at(-1));

const dn = fakeDeps();
await drive(dn, [btn('intent:book'), btn('book:chat')]);
assert(bodyOf(dn).includes('first session with Saumyaa'));
assert.deepStrictEqual(dn.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['First Time', 'Booked Before'], 'no Chat button on first/booked-before');
await drive(dn, [btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist')]);
assert.strictEqual(dn.sent.at(-1).interactive.action.sections[0].rows.length, 1, 'one date with open slots');
await drive(dn, [lst('bk:slotdate:2027-01-27')]);
const slotRows = dn.sent.at(-1).interactive.action.sections[0].rows;
assert.strictEqual(slotRows.length, 1, 'held slot excluded from list');
assert(slotRows[0].title.includes('IST'));
await drive(dn, [lst(slotRows[0].id)]);
assert(bodyOf(dn).includes('Full name')&&bodyOf(dn).includes('Date of birth'));
await drive(dn, ['14 Aug 1992']);
assert(bodyOf(dn).includes('all four together'), 'incomplete details get one combined clarification');
await drive(dn, [btn('bk:tob_unknown')]);
assert(bodyOf(dn).includes('No worries. Just share your full name and date of birth.'));
await drive(dn, ['New Client, 14 Aug 1992']);
assert(bodyOf(dn).includes('primary area'));
await drive(dn, [lst('bk:area:Career & Wealth'), btn('bk:add_unclear'), 'Career change timing is unclear']);
assert(bodyOf(dn).includes('add one more chart'));
await drive(dn, [btn('bk:add_chart'), btn('bk:tob_unknown')]);
assert(bodyOf(dn).includes('No worries. Just share their full name and date of birth.'));
await drive(dn, ['Partner Name, 1 Jan 1990']);
assert(bodyOf(dn).includes('Here is your session'));
assert(bodyOf(dn).includes('Your session details are saved and your selected time is held. I have filled everything in for you. Please complete the payment to confirm your booking.'));
assert(!bodyOf(dn).includes('Pay in INR') && !bodyOf(dn).includes('International Payment'), 'no pricing-region choice in chat');
assert(!/₹|\$\d|india or outside|other currency/i.test(JSON.stringify(dn.sent)), 'no price or country in chat booking');
assert.strictEqual(dn.sent.at(-1).interactive.type, 'cta_url');
assert.strictEqual(dn.sent.at(-1).interactive.action.parameters.display_text, 'Complete Payment');
assert.strictEqual(dn.lastBooking.name, 'New Client');
assert.strictEqual(dn.lastBooking.email, 'booking+919876543210@ireadspace.com');
assert.strictEqual(dn.lastBooking.pob, '');
assert.strictEqual(dn.lastBooking.tob, 'Exact time not known');
assert.strictEqual(dn.lastBooking.area, 'Career & Wealth');
assert.strictEqual(dn.lastBooking.unclear, 'Career change timing is unclear');
assert.strictEqual(dn.lastBooking.chart2_name, 'Partner Name');
assert.strictEqual(dn.lastBooking.chart2_tob, 'Exact time not known');
assert.strictEqual(dn.lastBooking.chart2_pob, '');
assert.strictEqual(dn.lastBooking.clientType, 'new_client');
assert.strictEqual(dn.lastBooking.phone, from);

// Summary has no change/cancel flow; typed cancel still escapes to menu
const dc = fakeDeps();
await drive(dc, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:30'), btn('bk:format:video'), btn('bk:tz:ist'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'C Client', '2 Feb 1991, 9:40 am, Jaipur, India', lst('bk:area:Health & Wellbeing'), btn('bk:skip')]);
assert(bodyOf(dc).includes('Here is your session'), '30 min skips additional chart');
assert(!bodyOf(dc).includes('Change Time') && !bodyOf(dc).includes('Cancel Booking'));
assert.strictEqual(dc.sent.at(-1).interactive.action.parameters.display_text, 'Complete Payment');
assert.deepStrictEqual(dc.state.booking, {});

// Returning recognised: confirm, skip phone/name/birth, area only
const dr = fakeDeps();
dr.returningLookup = async () => ({ status: 'matched', client: { name: 'Old Client', email: 'old@example.com', dob: '1990-01-01', tob: '09:00', pob: 'Pune, India' } });
await drive(dr, [btn('book:chat')]);
assert(bodyOf(dr).includes('booked with Saumyaa before'));
assert.deepStrictEqual(dr.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Yes, Booked Before', 'First Time'], 'no Chat button on recognised step');
await drive(dr, [btn('bk:returning_yes'), btn('bk:duration:60'), btn('bk:format:video'), btn('bk:tz:ist'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z')]);
assert(bodyOf(dr).includes('primary area'), 'returning skips name/email/birth');
assert(!JSON.stringify(dr.sent).includes('1990-01-01'), 'stored birth details never sent to chat');
await drive(dr, [lst('bk:area:Career & Wealth'), btn('bk:skip'), btn('bk:skip')]);
assert.strictEqual(dr.lastBooking.clientType, 'returning_client');
assert.strictEqual(dr.lastBooking.email, 'old@example.com');
assert.strictEqual(dr.lastBooking.dob, '1990-01-01');
assert.strictEqual(dr.sent.at(-1).interactive.action.parameters.display_text, 'Complete Payment');

// Returning missing email: never asked, dummy used at payment
const dm = fakeDeps();
dm.returningLookup = async () => ({ status: 'matched', client: { name: 'Old Client', email: '', dob: '1990-01-01', tob: '', pob: 'Pune, India' } });
await drive(dm, [btn('book:chat'), btn('bk:returning_yes')]);
assert(bodyOf(dm).includes('How long'));
assert(!JSON.stringify(dm.sent).toLowerCase().includes('your email'));
await drive(dm, [btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist'), lst('bk:slotdate:2027-01-27'),
  lst('bk:slot:2027-01-27T15:00:00.000Z'), lst('bk:area:Career & Wealth'), btn('bk:skip'), btn('bk:skip')]);
assert.strictEqual(dm.lastBooking.email, 'booking+919876543210@ireadspace.com');

// Ambiguous phone: name check, then duration
const da = fakeDeps();
da.returningLookup = async (id, name) => name
  ? { status: 'matched', client: { name, email: '', dob: '1988-03-03', tob: '08:00', pob: 'Goa, India' } }
  : { status: 'name_required', client: null };
await drive(da, [btn('book:chat'), btn('bk:returning_yes')]);
assert(bodyOf(da).includes('more than one booking'));
await drive(da, ['Family Member']);
assert(bodyOf(da).includes('How long'));

// Booked before but no match: explain, choices, continue with full details
const dnm = fakeDeps();
await drive(dnm, [btn('book:chat'), btn('bk:booked_before')]);
assert(bodyOf(dnm).includes('could not find a previous booking'));
assert.deepStrictEqual(dnm.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Continue Here', 'Website (Fastest)']);
await drive(dnm, [btn('bk:continue_full')]);
assert(bodyOf(dnm).includes('How long'));

// Slot taken at confirm: back to dates, details kept, no payment created
const dt = fakeDeps();
dt.slotAvailable = async () => false;
await drive(dt, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'T Client', '3 Mar 1993\n7 am\nSurat, India', lst('bk:area:Career & Wealth'),
  btn('bk:skip'), btn('bk:skip')]);
assert(JSON.stringify(dt.sent).includes('just taken'));
assert.strictEqual(dt.lastBooking, null);

// Payment creation failure hands over and stops automation
const df = fakeDeps();
df.createPaymentLink = async () => { throw new Error('hold unavailable'); };
await drive(df, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'F Client', '4 Apr 1994, 6 am, Indore, India', lst('bk:area:Relationships'),
  btn('bk:skip'), btn('bk:skip')]);
assert(bodyOf(df).includes('payment link did not come through'), 'INR failure offers retry, not silence');
assert.deepStrictEqual(df.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Try Again']);
assert.strictEqual(df.state.handedOff, undefined);
assert.strictEqual(df.state.step, 'bk:summary');
df.createPaymentLink = async (b) => { df.lastBooking = b; return { holdId: 'hold_retry', paymentUrl: 'https://ireadspace.com/payment.html?t=retry' }; };
await drive(df, [btn('bk:complete_payment')]);
assert.strictEqual(df.sent.at(-1).interactive.action.parameters.display_text, 'Complete Payment', 'retry creates link');
assert.strictEqual(df.state.paymentLock.method, 'website');

// Website payment link: no pricing choice, stale old buttons get pointer
const di = fakeDeps();
di.returningLookup = async () => ({ status: 'matched', client: { name: 'Old Client', email: 'old@example.com', dob: '1990-01-01', tob: '09:00', pob: 'Pune, India' } });
await drive(di, [btn('book:chat'), btn('bk:returning_yes'), btn('bk:duration:60'), btn('bk:format:video'), btn('bk:tz:ist'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  lst('bk:area:Career & Wealth'), btn('bk:skip'), btn('bk:skip')]);
assert.strictEqual(di.sent.at(-1).interactive.action.parameters.display_text, 'Complete Payment');
assert.strictEqual(di.lastBooking.clientType, 'returning_client');
await drive(di, [btn('bk:pay_inr')]);
assert.strictEqual(di.sent.at(-1).text.body, 'Please use the Complete Payment button above. Your details are filled in there.', 'stale INR button gets short pointer');
assert.strictEqual(di.state.paymentLock.method, 'website');

// Stuck-state escape: greeting interrupts detail step, cancel/stop exit booking
for (const escape of ['hi', 'hello', 'menu', 'start', 'reset', 'cancel', 'stop']) {
  const ds = fakeDeps();
  await drive(ds, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist'),
    lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
    '14 Aug 1992']);
  assert(bodyOf(ds).includes('exact time of birth'), 'reached time-of-birth step before ' + escape);
  assert(ds.state.step && ds.state.step.startsWith('bk:'), 'mid-booking before ' + escape);
  await drive(ds, [escape]);
  assert.strictEqual(ds.sent.at(-3).text.body, COPY.welcome, escape + ' returns to greeting'); assert.strictEqual(ds.sent.at(-2).text.body, COPY.welcomeSession); assert.strictEqual(ds.sent.at(-1).interactive.body.text, COPY.welcomeStart);
  assert.deepStrictEqual(ds.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
    ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa'], escape + ' sends 3-button greeting');
  assert.strictEqual(ds.state.step, null, escape + ' clears step');
  assert.deepStrictEqual(ds.state.booking, {}, escape + ' clears booking');
  assert(!ds.state.pausedUntil, escape + ' clears pause');
  assert.strictEqual(ds.state.handedOff, false, escape + ' exits active booking, no handover');
  assert.strictEqual(ds.alerts.length, 0, escape + ' does not hand over');
}
// Cancel outside booking is free text: silence plus silent handover
const drc = fakeDeps();
await handleMessage({ from, id: 'rc1', name: 'T', text: 'cancel' }, drc);
assert.strictEqual(drc.sent.length, 0, 'cancel outside booking gets no automated reply');
assert.strictEqual(drc.state.handedOff, true);

// Handover expiry: 7 days from last human activity, extended by human
// messages, no repeat alerts inside the window.
const DAY = 24 * 3600000;
assert.strictEqual(HANDOVER_SILENCE_MS, 7 * DAY);

// Client free text inside handover extends the window, silently.
const dh = fakeDeps();
await handleMessage({ from, id: 'h1', name: 'T', text: 'What remedy should I do?' }, dh);
assert.strictEqual(dh.sent.length, 0);
assert.strictEqual(dh.alerts.length, 1, 'first handover alerts once');
assert(dh.state.handoverUntil > Date.now() + 6.9 * DAY, 'handover lasts 7 days');
dh.state.lastHumanActivity = Date.now() - 6 * DAY;
dh.state.handoverUntil = Date.now() + DAY;
dh.state.pausedUntil = dh.state.handoverUntil;
await handleMessage({ from, id: 'h2', name: 'T', text: 'Are you there?' }, dh);
assert.strictEqual(dh.sent.length, 0, 'client message inside handover gets no auto reply');
assert.strictEqual(dh.alerts.length, 1, 'no alert spam inside handover');
assert(dh.state.handoverUntil > Date.now() + 6.9 * DAY, 'client activity extends handover by 7 days');

// Greeting just before expiry stays silent and extends; after expiry it
// clears the handover and sends the menu.
dh.state.handoverUntil = Date.now() + 60000;
dh.state.pausedUntil = dh.state.handoverUntil;
await handleMessage({ from, id: 'h3', name: 'T', text: 'hi' }, dh);
assert.strictEqual(dh.sent.length, 0, 'greeting before 7-day expiry stays silent');
assert.strictEqual(dh.state.handedOff, true);
assert(dh.state.handoverUntil > Date.now() + 6.9 * DAY, 'greeting inside window extends silence');
dh.state.handoverUntil = Date.now() - 1;
dh.state.pausedUntil = dh.state.handoverUntil;
await handleMessage({ from, id: 'h4', name: 'T', text: 'menu' }, dh);
assert.strictEqual(dh.sent.at(-3).text.body, COPY.welcome, 'menu after 7 quiet days resumes'); assert.strictEqual(dh.sent.at(-1).interactive.body.text, COPY.welcomeStart);
assert.deepStrictEqual(dh.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
assert.strictEqual(dh.state.handedOff, false, 'expiry clears handover on greeting');
assert.strictEqual(dh.alerts.length, 1, 'resuming menu sends no handover alert');

// Saumyaa echo extends the window; menu resumes only after 7 quiet days.
const decho = fakeDeps();
await handleMessage({ from, id: 'eh1', name: '', text: '', echo: true }, decho);
assert.strictEqual(decho.alerts.length, 0, 'echo itself sends no alert');
decho.state.handoverUntil = Date.now() + DAY;
decho.state.pausedUntil = decho.state.handoverUntil;
await handleMessage({ from, id: 'eh2', name: '', text: '', echo: true }, decho);
assert.strictEqual(decho.sent.length, 0, 'echo extension sends nothing');
assert.strictEqual(decho.alerts.length, 0, 'echo extension sends no alert');
assert(decho.state.handoverUntil > Date.now() + 6.9 * DAY, 'Saumyaa reply extends handover by 7 days');
decho.state.handoverUntil = Date.now() - 1;
decho.state.pausedUntil = decho.state.handoverUntil;
await handleMessage({ from, id: 'eh3', name: 'T', text: 'hi' }, decho);
assert.strictEqual(decho.sent.at(-3).text.body, COPY.welcome, 'hi after echo plus 7 quiet days resumes menu'); assert.strictEqual(decho.sent.at(-1).interactive.body.text, COPY.welcomeStart);
assert.strictEqual(decho.state.handedOff, false);

// Remedy question after expiry: still no automated reply, fresh handover
// and one fresh alert.
const drem = fakeDeps();
await handleMessage({ from, id: 'r1', name: 'T', text: 'Hello, I have a question' }, drem);
assert.strictEqual(drem.alerts.length, 1);
drem.state.handoverUntil = Date.now() - 1;
drem.state.pausedUntil = drem.state.handoverUntil;
await handleMessage({ from, id: 'r2', name: 'T', text: 'Which remedy should I do for Saturn?' }, drem);
assert.strictEqual(drem.sent.length, 0, 'remedy question after expiry gets no automated reply');
assert.strictEqual(drem.state.handedOff, true, 'remedy question re-hands over');
assert.strictEqual(drem.alerts.length, 2, 'new free text after expiry alerts again');
assert(drem.state.handoverUntil > Date.now() + 6.9 * DAY, 're-handover starts a fresh 7-day window');

// Legacy handover state: pausedUntil was handover time plus 24 hours, so
// greeting at that timestamp is still inside the 7-day silence.
const dleg = fakeDeps();
await handleMessage({ from, id: 'leg1', name: 'T', text: 'A personal question' }, dleg);
delete dleg.state.handoverUntil;
delete dleg.state.lastHumanActivity;
dleg.state.pausedUntil = Date.now() - 1000;
await handleMessage({ from, id: 'leg2', name: 'T', text: 'hi' }, dleg);
assert.strictEqual(dleg.sent.length, 0, 'legacy handover does not resume after only 24 hours');
assert.strictEqual(dleg.state.handedOff, true);
assert(dleg.state.handoverUntil > Date.now() + 6.9 * DAY, 'legacy activity extends to a full 7 days');

console.log('All WhatsApp automation tests passed.');


// DOB formats exact: dotted, slash, dash, month names; dotted DOB is not
// mistaken for birth time.
for (const dob of ['25.06.2006','25/6/2006','25-06-2006','25 Jun 2006','25 June 2006','June 25, 2006','2006-06-25']) {
  assert.strictEqual(parseDobOnly(dob), dob, dob);
  const birth = parseBirthDetails('Asha Rao\n' + dob + '\n9:40 am\nPune, India'); assert.strictEqual(birth.name,'Asha Rao');
  assert.deepStrictEqual(birth, { name:'Asha Rao', dob, tob: '9:40 am', pob: 'Pune, India' }, dob);
  const chart = parseChartDetails('Asha Rao, ' + dob + ', 9:40 am, Pune, India');
  assert.strictEqual(chart.dob, dob); assert.strictEqual(chart.tob, '9:40 am');
  const unknown = parseChartDetails('Asha Rao, ' + dob, true);
  assert.strictEqual(unknown.dob, dob); assert.strictEqual(unknown.pob, '');
}
assert.strictEqual(parseDobOnly('31.02.2006'), null, 'invalid calendar date rejected');
assert.strictEqual(parseBirthDetails('25.06.2006, Pune, India'), null, 'dotted DOB alone is not a time');

// Parallel openSlots: Cal and held each 120ms, together well under serial.
const dpar = fakeDeps();
dpar.fetchSlots = async () => { await new Promise((r) => setTimeout(r, 120)); return ['2027-01-27T15:00:00.000Z']; };
dpar.heldSlots = async () => { await new Promise((r) => setTimeout(r, 120)); return []; };
const parStart = Date.now();
await drive(dpar, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'), btn('bk:tz:ist')]);
const parMs = Date.now() - parStart;
assert(parMs < 210, 'slots+held parallel, took ' + parMs + 'ms');
console.log('parallel slots+held ms', parMs);

// Local timezone: city parse, slots local + IST bracket, summary both
const dtz = fakeDeps();
await drive(dtz, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio')]);
assert(bodyOf(dtz).includes('Would you like to see session times in India time, or in your local time?'));
assert.deepStrictEqual(dtz.sent.at(-1).interactive.action.buttons.map((b)=>b.reply.title),['India Time (IST)','My Local Time']);
await drive(dtz,[btn('bk:tz:local')]);
assert(bodyOf(dtz).includes('Which city are you in?'));
await drive(dtz,['London']);
assert(JSON.stringify(dtz.sent).includes('Showing times in London time'));
const tzDateRows=dtz.sent.at(-1).interactive.action.sections[0].rows;
await drive(dtz,[lst(tzDateRows[0].id)]);
assert(bodyOf(dtz).includes('IST'), 'local slot shows IST in brackets');
await drive(dtz,[lst(dtz.sent.at(-1).interactive.action.sections[0].rows[0].id),'TZ Client','1 Jan 1990, 9 am, London, UK',lst('bk:area:Career & Wealth'),btn('bk:skip'),btn('bk:skip')]);
assert.strictEqual(dtz.lastBooking.timeZone,'Europe/London');
assert(bodyOf(dtz).includes('IST') && bodyOf(dtz).includes('filled everything in for you'));
assert.strictEqual(dtz.sent.at(-1).interactive.action.parameters.display_text,'Complete Payment');
// Ambiguous country asks clarification list
const damb=fakeDeps();
await drive(damb,[btn('book:chat'),btn('bk:first_time'),btn('bk:duration:30'),btn('bk:format:audio'),btn('bk:tz:local'),'United States of America']);
assert(bodyOf(damb).includes('Which one did you mean?'));

for (const dob of ['25/06-2006','25-06/2006','25.06/2006','25 06-2006']) assert(parseBirthDetails('Asha Rao\n'+dob+'\n9:40 am\nPune, India'), 'mixed separator '+dob);
assert(!fs.readFileSync(new URL('../api/_whatsapp.js',import.meta.url),'utf8').includes('options above'));
