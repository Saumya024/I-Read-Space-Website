import assert from 'assert';
import { extractDmMessages, handleDmMessage, isDmGreeting, greetingMessage } from '../api/_meta_dm.js';

assert.equal(isDmGreeting('Hi'), true);
assert.equal(isDmGreeting('hello!'), true);
assert.equal(isDmGreeting('menu'), true);
assert.equal(isDmGreeting('What are your charges?'), false);
assert.equal(isDmGreeting('hi, what are your charges'), false);
assert.equal(isDmGreeting('book a session'), false);

const g = greetingMessage('123');
const btns = g.message.attachment.payload.buttons;
assert.deepEqual(btns.map(b => b.title), ['Book a Session', 'View Prices/Services', 'Chat with Saumyaa']);
assert.equal(btns[0].url, 'https://ireadspace.com/links.html');
assert.equal(btns[1].url, 'https://ireadspace.com/links.html');
assert.equal(btns[2].payload, 'dm:chat');

function harness() {
  const sent = [], alerts = [], store = {};
  const deps = {
    send: async (p) => sent.push(p),
    getState: async (k) => store[k] || null,
    setState: async (k, s) => { store[k] = JSON.parse(JSON.stringify(s)); },
    handoffAlert: async (i) => alerts.push(i)
  };
  return { sent, alerts, store, deps };
}
const T = 1_800_000_000_000, DAY = 24 * 3600000;

// Greeting opens menu on IG; charges free text is silent handover + 1 alert.
{
  const h = harness();
  await handleDmMessage({ channel: 'ig', from: 'u1', id: 'm1', text: 'Hi', payload: '' }, h.deps, T);
  assert.equal(h.sent.length, 1);
  await handleDmMessage({ channel: 'ig', from: 'u2', id: 'm2', text: 'What are your charges?', payload: '' }, h.deps, T);
  assert.equal(h.sent.length, 1); // no keyword reply
  assert.equal(h.alerts.length, 1);
  // Inside 7 days: greeting silent, window extends, no repeat alert.
  await handleDmMessage({ channel: 'ig', from: 'u2', id: 'm3', text: 'hi', payload: '' }, h.deps, T + 6 * DAY);
  assert.equal(h.sent.length, 1);
  assert.equal(h.alerts.length, 1);
  assert.ok(h.store['ig:u2'].handoverUntil > T + 12 * DAY);
  // After 7 quiet days from last activity, hi brings menu back.
  await handleDmMessage({ channel: 'ig', from: 'u2', id: 'm4', text: 'hi', payload: '' }, h.deps, T + 14 * DAY);
  assert.equal(h.sent.length, 2);
}
// Chat button: warm copy, handover, no alert. Echo takeover silences.
{
  const h = harness();
  await handleDmMessage({ channel: 'fb', from: 'u3', id: 'm1', text: '', payload: 'dm:chat' }, h.deps, T);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0].message.text, /read it personally/);
  assert.equal(h.alerts.length, 0);
  await handleDmMessage({ channel: 'fb', from: 'u4', id: 'e1', text: '', payload: '', echo: true }, h.deps, T);
  await handleDmMessage({ channel: 'fb', from: 'u4', id: 'm9', text: 'hello', payload: '' }, h.deps, T + DAY);
  assert.equal(h.sent.length, 1); // silent during human conversation
}
// Dedupe + extraction (echo, postback, delivery ignored).
{
  const h = harness();
  const m = { channel: 'ig', from: 'u5', id: 'dup', text: 'hi', payload: '' };
  await handleDmMessage(m, h.deps, T);
  await handleDmMessage(m, h.deps, T);
  assert.equal(h.sent.length, 1);
  const evs = extractDmMessages({ object: 'instagram', entry: [{ messaging: [
    { sender: { id: 'page' }, recipient: { id: 'u9' }, message: { mid: 'e', is_echo: true, text: 'x' } },
    { sender: { id: 'u9' }, postback: { mid: 'p', payload: 'dm:chat' } },
    { sender: { id: 'u9' }, delivery: { mids: ['x'] } }
  ] }] });
  assert.equal(evs.length, 2);
  assert.equal(evs[0].echo, true); assert.equal(evs[0].from, 'u9');
  assert.equal(evs[1].payload, 'dm:chat');
}
console.log('meta-dm tests pass');
