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
for (const g of ['hi','hello','hey','namaste','good morning','good evening','hi saumyaa','hello saumya','hey saumyaa']) assert(isGreeting(g), g);

// 2. Charges copy: exact short reply, links page only, no regional line,
// no duration explanation, no quoted price, no country question
assert.strictEqual(COPY.charges, 'Hello, thank you for writing to I Read Space. All charges are listed here: https://ireadspace.com/links.html Which one would you like to book?');
assert(!/regional|international bookings|30 minutes|60 minutes|90 minutes/i.test(COPY.charges));
assert(!/₹|Rs\.?\s?\d|\$\d/.test(COPY.charges + COPY.mentorship + COPY.discount));
assert(!/india or outside/i.test(COPY.charges + COPY.mentorship));
assert(COPY.discount.includes('we do not offer discounts'));
assert.strictEqual(COPY.welcome, 'Hello! Welcome to I Read Space. How can we help you today?');
const chargesReply = replyForIntent('919876543210', 'charges');
assert.deepStrictEqual(
  chargesReply.interactive.action.buttons.map((b) => [b.reply.id, b.reply.title]),
  [['intent:book', 'Book a Session'], ['intent:ask', 'Further Questions']]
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
  return {
    sent, alerts,
    get state() { return state; },
    send: async (p) => { sent.push(p); return {}; },
    getState: async () => state,
    setState: async (id, s) => { state = JSON.parse(JSON.stringify(s)); },
    handoffAlert: async (info) => { alerts.push(info); },
    clientLookup: async () => null,
    fetchSlots: async () => ['2027-01-27T15:00:00.000Z', '2027-01-27T16:00:00.000Z'],
    heldSlots: async () => ['2027-01-27T16:00:00.000Z'],
    slotAvailable: async () => true,
    slotHold: async () => false,
    createOrderAndLink: async (b) => {
      assert.strictEqual(b.duration, 60);
      assert.strictEqual(b.sessionType, 'audio');
      assert.strictEqual(b.slotStart, '2027-01-27T15:00:00.000Z');
      return { orderId: 'order_test', paymentUrl: 'https://rzp.io/rzp/test' };
    }
  };
}
const deps = fakeDeps();
const from = '919876543210';
let n = 0;
const say = (text, extra = {}) => handleMessage({ from, id: 'm' + (++n), name: 'Test', text, ...extra }, deps);

await say('hi saumyaa');
assert.strictEqual(deps.sent.at(-1).interactive.body.text, COPY.welcome);
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Book a Session', 'Prices & Services', 'Ask a Quick Question']);
await say('', { buttonId: 'intent:book' });
assert.strictEqual(deps.sent.at(-1).interactive.body.text, 'Sure! Just pick your booking option.');
assert.deepStrictEqual(deps.sent.at(-1).interactive.action.buttons.map((b) => b.reply.title), ['Book on Website', 'Book Here in Chat']);
await say('', { buttonId: 'book:chat' });
assert(deps.sent.at(-1).text.body.includes('full name'));
await say('Test Client');
await say('14 Aug 1992');
assert(deps.sent.at(-1).interactive.action.buttons[0].reply.id === 'tob:unknown');
await say('', { buttonId: 'tob:unknown' });
await say('Delhi, India');
await say('Career, job change timing');
assert(deps.sent.at(-1).interactive.body.text.includes('How long'));
await say('', { buttonId: 'duration:60' });
assert(deps.sent.at(-1).interactive.body.text.includes('Audio or Video'));
await say('', { buttonId: 'format:audio' });
const dates = deps.sent.at(-1);
assert.strictEqual(dates.interactive.type, 'list');
assert.strictEqual(dates.interactive.action.sections[0].rows.length, 1);
await say('', { listId: dates.interactive.action.sections[0].rows[0].id });
const times = deps.sent.at(-1);
assert.strictEqual(times.interactive.action.sections[0].rows.length, 1, 'held slot filtered out');
assert(times.interactive.action.sections[0].rows[0].title.includes('8:30 PM IST'), 'actual time shown');
await say('', { listId: 'slot:2027-01-27T15:00:00.000Z' });
assert(deps.sent.at(-1).interactive.body.text.includes('8:30 pm IST'));
assert(!/₹|Rs\.?\s?\d/.test(deps.sent.at(-1).interactive.body.text), 'no price quoted before payment');
await say('', { buttonId: 'pay:inr' });
assert(deps.sent.at(-1).text.body.includes('https://rzp.io/rzp/test'));
assert(deps.sent.at(-1).text.body.includes('Held for 30 minutes'));
assert.strictEqual(deps.state.step, null);

// Existing client: tagged, welcome back, birth details skipped
const de = fakeDeps();
de.clientLookup = async () => ({ tags: ['existing_client'], name: 'Old Client', dob: '1 Jan 1990', tob: '9 am', pob: 'Pune, India' });
await handleMessage({ from, id: 'e1', name: 'Old', text: 'hello' }, de);
assert.strictEqual(de.sent.at(-1).interactive.body.text, COPY.welcomeBack);
assert(de.state.tags.includes('existing_client'));
await handleMessage({ from, id: 'e2', name: 'Old', text: '', buttonId: 'intent:book' }, de);
await handleMessage({ from, id: 'e3', name: 'Old', text: '', buttonId: 'book:chat' }, de);
assert(de.sent.at(-1).text.body.includes('key themes'));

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
assert.strictEqual(d3.sent.at(-1).interactive.body.text, COPY.welcome);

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

console.log('All WhatsApp automation tests passed.');
