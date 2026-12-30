// Local tests, no network, no real keys. Run: node scripts/test-whatsapp.mjs
import fs from 'fs';
import assert from 'assert';
import crypto from 'crypto';
import { matchIntent, verifySignature, handleMessage, replyForIntent, COPY, slotLabel, isGreeting } from '../api/_whatsapp.js';
import { extractMessages } from '../api/whatsapp/webhook.js';

// 1. Intent routing, incl Hinglish and priority rules
assert.strictEqual(matchIntent('What are your charges?'), 'charges');
assert.strictEqual(matchIntent('charges kya hai'), 'charges');
assert.strictEqual(matchIntent('kitna lagega session ka'), 'charges');
assert.strictEqual(matchIntent('discount on charges milega?'), 'discount');
assert.strictEqual(matchIntent('kam karo please, mehenga hai'), 'discount');
assert.strictEqual(matchIntent('I want to book a session'), 'book');
assert.strictEqual(matchIntent('book karna hai'), 'book');
assert.strictEqual(matchIntent('kab milega slot'), 'slots');
assert.strictEqual(matchIntent('mentorship charges'), 'mentorship');
assert.strictEqual(matchIntent('Saumyaa, mentorship charges please'), 'mentorship');
assert.strictEqual(matchIntent('help me book a session'), 'book');
assert.strictEqual(matchIntent('doubt about charges'), 'charges');
assert.strictEqual(matchIntent('question hai, charges kya hai'), 'charges');
assert.strictEqual(matchIntent('talk to saumyaa about charges'), 'handoff');
assert.strictEqual(matchIntent('talk to saumyaa'), 'handoff');
assert.strictEqual(matchIntent('payment failed, money deducted'), 'handoff');
assert.strictEqual(matchIntent('need to reschedule my session'), 'reschedule');
assert.strictEqual(matchIntent('hindi me baat ho sakti hai'), 'language');
assert.strictEqual(matchIntent('birth time nahi pata'), 'details');
assert.strictEqual(matchIntent('random words here'), null);
for (const g of ['hi','hello','hey','namaste','good morning','good evening','hi saumyaa','hello saumya','hey saumyaa','menu','start','reset']) assert(isGreeting(g), g);

// 2. Charges copy: exact short reply, links page only, no regional line,
// no duration explanation, no quoted price, no country question
assert(COPY.charges.startsWith('You can explore all our session formats')); assert(COPY.charges.includes('reply CHAT'));
assert(!/regional|international bookings|30 minutes|60 minutes|90 minutes/i.test(COPY.charges));
assert(!/₹|Rs\.?\s?\d|\$\d/.test(COPY.charges + COPY.mentorship + COPY.discount));
assert(!/india or outside/i.test(COPY.charges + COPY.mentorship));
assert(COPY.discount.includes('we do not offer discounts'));
assert.strictEqual(COPY.welcome, 'Hello! Welcome to I Read Space. How may we help you today?');
const chargesReply = replyForIntent('919876543210', 'charges');
assert.deepStrictEqual(
  chargesReply.interactive.action.buttons.map((b) => [b.reply.id, b.reply.title]),
  [['intent:book', 'Book a Session'], ['intent:chat', 'Chat with Saumyaa']]
);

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
    send: async (p) => { sent.push(p); return {}; },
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
    createOrderAndLink: async (b) => { depsRef.lastBooking = b; return { orderId: 'order_test', paymentUrl: 'https://rzp.io/rzp/test' }; },
    lastInternational: null,
    createInternationalPending: async (b) => { depsRef.lastInternational = b; return { manualId: 'irs_intl_test' }; }
  };
  return depsRef;
}
const deps = fakeDeps();
const from = '919876543210';
let n = 0;
const say = (text, extra = {}) => handleMessage({ from, id: 'm' + (++n), name: 'Test', text, ...extra }, deps);

await say('hi saumyaa');
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.welcome);
assert.strictEqual(deps.sent.at(-1).interactive.type, 'button');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
await say('', { buttonId: 'intent:book' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.bookChoice);
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Website (Fastest)', 'Book Here in Chat']);
await say('', { buttonId: 'book:website' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.bookWebsite);
await say('faq');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa'], 'typed FAQ routes to main menu, no FAQ flow');
await say('charges');
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.charges);
await say('', { listId: 'intent:chat' });
assert.strictEqual(deps.sent.at(-1).text.body, COPY.bookChat);
assert.strictEqual(deps.state.handedOff, true);
const stoppedAt = deps.sent.length;
await say('charges');
assert.strictEqual(deps.sent.length, stoppedAt, 'handover stops automation for non-greeting messages');
await say('hi');
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.welcome, 'greeting clears handover for restart');
assert.strictEqual(deps.state.handedOff, false);

// Existing client: tagged and welcome back
const de = fakeDeps();
de.clientLookup = async () => ({ tags: ['existing_client'], name: 'Old Client', dob: '1 Jan 1990', tob: '9 am', pob: 'Pune, India' });
await handleMessage({ from, id: 'e1', name: 'Old', text: 'hello' }, de);
assert.strictEqual(de.sent.at(-1).interactive.body.text, COPY.welcomeBack);
assert.deepStrictEqual(de.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
assert(de.state.tags.includes('existing_client'));

// Personal question and Saumyaa echo both hand over
const dp = fakeDeps();
await handleMessage({ from, id: 'p1', name: 'T', text: 'Will my marriage happen next year?' }, dp);
assert.strictEqual(dp.sent.at(-1).text.body, COPY.bookChat);
assert.strictEqual(dp.state.handedOff, true);
const dx = fakeDeps();
await handleMessage({ from, id: 'x1', name: '', text: '', echo: true }, dx);
assert.strictEqual(dx.sent.length, 0);
assert.strictEqual(dx.state.handedOff, true);

// 6. Discount: fixed reply, no handoff, no pause
const d2 = fakeDeps();
await handleMessage({ from, id: 'd1', name: 'T', text: 'any discount?' }, d2);
assert(d2.sent.at(-1).interactive.body.text.includes('we do not offer discounts'));
assert.strictEqual(d2.alerts.length, 0);
assert(!d2.state.pausedUntil);

// 7. Handoff pauses automation; menu resumes
const d3 = fakeDeps();
await handleMessage({ from, id: 'h1', name: 'T', text: 'talk to saumyaa' }, d3);
assert.strictEqual(d3.alerts.length, 1);
const sentCount = d3.sent.length;
await handleMessage({ from, id: 'h2', name: 'T', text: 'charges?' }, d3);
assert.strictEqual(d3.sent.length, sentCount, 'paused conversation stays silent');
await handleMessage({ from, id: 'h3', name: 'T', text: 'menu' }, d3);
assert.strictEqual(d3.sent.length, sentCount + 1, 'menu clears handover and greets');
assert.strictEqual(d3.state.handedOff, false);
assert.deepStrictEqual(d3.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);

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
await drive(dn, [btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio')]);
assert.strictEqual(dn.sent.at(-1).interactive.action.sections[0].rows.length, 1, 'one date with open slots');
await drive(dn, [lst('bk:slotdate:2027-01-27')]);
const slotRows = dn.sent.at(-1).interactive.action.sections[0].rows;
assert.strictEqual(slotRows.length, 1, 'held slot excluded from list');
assert(slotRows[0].title.includes('IST'));
await drive(dn, [lst(slotRows[0].id)]);
assert(bodyOf(dn).includes('Your full name?'));
await drive(dn, ['New Client', 'not-an-email']);
assert(bodyOf(dn).includes('email looks incomplete'));
await drive(dn, ['new@example.com', '14 Aug 1992']);
assert(bodyOf(dn).includes('exact time of birth'));
await drive(dn, [btn('bk:tob_unknown'), 'Delhi, India']);
assert(bodyOf(dn).includes('primary area'));
await drive(dn, [lst('bk:area:Career'), btn('bk:add_unclear'), 'Career change timing is unclear']);
assert(bodyOf(dn).includes('add one more chart'));
await drive(dn, [btn('bk:add_chart'), 'Partner Name', '1 Jan 1990', btn('bk:tob_unknown'), 'Pune, India']);
assert(bodyOf(dn).includes('Here is your session'));
assert(bodyOf(dn).includes('Pay in INR'));
assert(bodyOf(dn).includes('International Payment'));
assert(!/₹|\$\d|india or outside|other currency/i.test(JSON.stringify(dn.sent)), 'no price or country in chat booking');
await drive(dn, [btn('bk:pay_inr')]);
assert.strictEqual(dn.sent.at(-1).interactive.type, 'cta_url');
assert.strictEqual(dn.sent.at(-1).interactive.action.parameters.display_text, 'Pay Securely');
assert.strictEqual(dn.lastBooking.name, 'New Client');
assert.strictEqual(dn.lastBooking.email, 'new@example.com');
assert.strictEqual(dn.lastBooking.tob, 'Exact time not known');
assert.strictEqual(dn.lastBooking.area, 'Career');
assert.strictEqual(dn.lastBooking.unclear, 'Career change timing is unclear');
assert.strictEqual(dn.lastBooking.chart2_name, 'Partner Name');
assert.strictEqual(dn.lastBooking.clientType, 'new_client');
assert.strictEqual(dn.lastBooking.phone, from);

// Change time from summary keeps details; cancel clears booking
const dc = fakeDeps();
await drive(dc, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:30'), btn('bk:format:video'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'C Client', 'c@example.com', '2 Feb 1991', '9:40 am', 'Jaipur, India', lst('bk:area:Health'), btn('bk:skip')]);
assert(bodyOf(dc).includes('Here is your session'), '30 min skips additional chart');
await drive(dc, [btn('bk:change'), btn('bk:change_time'), lst('bk:slotdate:2027-01-27'),
  lst('bk:slot:2027-01-27T15:00:00.000Z')]);
assert(bodyOf(dc).includes('Here is your session'), 'change time returns to summary');
await drive(dc, [btn('bk:cancel')]);
assert(bodyOf(dc).includes('cancelled that booking attempt'));
assert.deepStrictEqual(dc.state.booking, {});

// Returning recognised: confirm, skip phone/name/birth, area only
const dr = fakeDeps();
dr.returningLookup = async () => ({ status: 'matched', client: { name: 'Old Client', email: 'old@example.com', dob: '1990-01-01', tob: '09:00', pob: 'Pune, India' } });
await drive(dr, [btn('book:chat')]);
assert(bodyOf(dr).includes('booked with Saumyaa before'));
await drive(dr, [btn('bk:returning_yes'), btn('bk:duration:60'), btn('bk:format:video'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z')]);
assert(bodyOf(dr).includes('primary area'), 'returning skips name/email/birth');
assert(!JSON.stringify(dr.sent).includes('1990-01-01'), 'stored birth details never sent to chat');
await drive(dr, [lst('bk:area:Money'), btn('bk:skip'), btn('bk:skip'), btn('bk:pay_inr')]);
assert.strictEqual(dr.lastBooking.clientType, 'returning_client');
assert.strictEqual(dr.lastBooking.email, 'old@example.com');
assert.strictEqual(dr.lastBooking.dob, '1990-01-01');
assert.strictEqual(dr.sent.at(-1).interactive.action.parameters.display_text, 'Pay Securely');

// Returning missing email: asked once, then matched
const dm = fakeDeps();
dm.returningLookup = async (id, name, email) => email
  ? { status: 'matched', client: { name: 'Old Client', email, dob: '1990-01-01', tob: '', pob: 'Pune, India' } }
  : { status: 'email_required', client: null };
await drive(dm, [btn('book:chat'), btn('bk:returning_yes')]);
assert(bodyOf(dm).includes('your email'));
await drive(dm, ['old@example.com']);
assert(bodyOf(dm).includes('How long'));

// Ambiguous phone: name check, then email check, then duration
const da = fakeDeps();
da.returningLookup = async (id, name, email) => {
  if (!name) return { status: 'name_required', client: null };
  if (!email) return { status: 'email_required', client: null };
  return { status: 'matched', client: { name, email, dob: '1988-03-03', tob: '08:00', pob: 'Goa, India' } };
};
await drive(da, [btn('book:chat'), btn('bk:returning_yes')]);
assert(bodyOf(da).includes('more than one booking'));
await drive(da, ['Family Member']);
assert(bodyOf(da).includes('your email'));
await drive(da, ['fam@example.com']);
assert(bodyOf(da).includes('How long'));

// Booked before but no match: explain, choices, continue with full details
const dnm = fakeDeps();
await drive(dnm, [btn('book:chat'), btn('bk:booked_before')]);
assert(bodyOf(dnm).includes('could not find a previous booking'));
assert.deepStrictEqual(dnm.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
  ['Continue Here', 'Website (Fastest)', 'Chat with Saumyaa']);
await drive(dnm, [btn('bk:continue_full')]);
assert(bodyOf(dnm).includes('How long'));

// Slot taken at confirm: back to dates, details kept, no payment created
const dt = fakeDeps();
dt.slotAvailable = async () => false;
await drive(dt, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'T Client', 't@example.com', '3 Mar 1993', '7 am', 'Surat, India', lst('bk:area:Business'),
  btn('bk:skip'), btn('bk:skip'), btn('bk:pay_international')]);
assert(JSON.stringify(dt.sent).includes('just taken'));
assert.strictEqual(dt.lastBooking, null);

// Payment creation failure hands over and stops automation
const df = fakeDeps();
df.createOrderAndLink = async () => { throw new Error('Razorpay unavailable'); };
await drive(df, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  'F Client', 'f@example.com', '4 Apr 1994', '6 am', 'Indore, India', lst('bk:area:Relationships'),
  btn('bk:skip'), btn('bk:skip'), btn('bk:pay_inr')]);
assert.strictEqual(df.sent.at(-1).text.body, COPY.bookChat);
assert.strictEqual(df.state.handedOff, true);
assert.strictEqual(df.alerts.at(-1).reason, 'payment_failure');
const dfCount = df.sent.length;
await drive(df, ['charges']);
assert.strictEqual(df.sent.length, dfCount, 'automation stays stopped after payment handover');
await drive(df, ['reset']);
assert.strictEqual(df.sent.at(-1).interactive.body.text, COPY.welcome, 'reset clears payment handover');
assert.strictEqual(df.state.handedOff, false);

// International manual: no Razorpay, exact copy, alert details, handover stops
const di = fakeDeps();
di.returningLookup = async () => ({ status: 'matched', client: { name: 'Old Client', email: 'old@example.com', dob: '1990-01-01', tob: '09:00', pob: 'Pune, India' } });
di.createOrderAndLink = async () => { throw new Error('Razorpay must not be called'); };
await drive(di, [btn('book:chat'), btn('bk:returning_yes'), btn('bk:duration:60'), btn('bk:format:video'),
  lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
  lst('bk:area:Money'), btn('bk:skip'), btn('bk:skip'), btn('bk:pay_international')]);
assert.strictEqual(di.sent.at(-1).text.body, COPY.internationalPayment);
assert.strictEqual(di.lastInternational.clientType, 'returning_client');
assert.strictEqual(di.lastInternational.dob, '1990-01-01');
assert.strictEqual(di.state.handedOff, true);
assert.strictEqual(di.alerts.at(-1).reason, 'international_payment');
for (const bit of ['Old Client','60 minutes, Video','IST','+'+from,'old@example.com','Area: Money']) assert(di.alerts.at(-1).details.includes(bit), bit);
const diCount = di.sent.length;
await drive(di, ['charges']);
assert.strictEqual(di.sent.length, diCount, 'international handover stays silent for non-greetings');
await drive(di, ['hi']);
assert.strictEqual(di.sent.at(-1).interactive.body.text, COPY.welcomeBack, 'greeting clears international handover');
assert.strictEqual(di.state.handedOff, false);

// Stuck-state escape: greeting interrupts detail step, cancel/stop exit booking
for (const escape of ['hi', 'hello', 'menu', 'start', 'reset', 'cancel', 'stop']) {
  const ds = fakeDeps();
  await drive(ds, [btn('book:chat'), btn('bk:first_time'), btn('bk:duration:60'), btn('bk:format:audio'),
    lst('bk:slotdate:2027-01-27'), lst('bk:slot:2027-01-27T15:00:00.000Z'),
    'Stuck Client', 'stuck@example.com', '14 Aug 1992']);
  assert(bodyOf(ds).includes('exact time of birth'), 'reached time-of-birth step before ' + escape);
  assert(ds.state.step && ds.state.step.startsWith('bk:'), 'mid-booking before ' + escape);
  await drive(ds, [escape]);
  assert.strictEqual(ds.sent.at(-1).interactive.body.text, COPY.welcome, escape + ' returns to greeting');
  assert.deepStrictEqual(ds.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title),
    ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa'], escape + ' sends 3-button greeting');
  assert.strictEqual(ds.state.step, null, escape + ' clears step');
  assert.deepStrictEqual(ds.state.booking, {}, escape + ' clears booking');
  assert(!ds.state.pausedUntil, escape + ' clears pause');
  assert.strictEqual(ds.state.handedOff, false, escape + ' clears handover');
  assert.strictEqual(ds.alerts.length, 0, escape + ' does not hand over');
}
// Cancel outside booking still reaches reschedule flow, not greeting
const drc = fakeDeps();
await handleMessage({ from, id: 'rc1', name: 'T', text: 'cancel' }, drc);
assert.strictEqual(drc.sent.at(-1).text.body, COPY.reschedule, 'cancel outside booking asks reschedule details');

console.log('All WhatsApp automation tests passed.');
