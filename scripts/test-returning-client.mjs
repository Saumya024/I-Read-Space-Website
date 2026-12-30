// Local tests, no network. Run: node scripts/test-returning-client.mjs
import fs from 'fs';
import assert from 'assert';
import vm from 'vm';
import { lookupReturning, mergeReturning, validPhone, validEmail } from '../api/_returning.js';
import checkHandler from '../api/returning-client/check.js';
import { handleMessage, COPY, RETURNING_LINKS_URL } from '../api/_whatsapp.js';

assert(validPhone('+91 98765 43210'));
assert(!validPhone('123'));
assert(validEmail('a@example.com'));
assert(!validEmail('nope'));

// Lookup exposes client only to server caller; check endpoint strips it.
const matchedApps = async (payload) => {
  assert.strictEqual(payload.action, 'returningClientLookup');
  return { status: 'matched', client: { name: 'Old Client', email: 'old@example.com', dob: '1990-01-01', tob: '09:00', pob: 'Pune, India' } };
};
const lookup = await lookupReturning({ phone: '+919876543210' }, matchedApps);
assert.strictEqual(lookup.status, 'matched');
const merged = mergeReturning({ phone: '+919876543210', area: 'Career & Finances', name: 'Spoof', email: 'spoof@example.com' }, lookup.client);
assert.strictEqual(merged.name, 'Old Client');
assert.strictEqual(merged.email, 'old@example.com');
assert.strictEqual(merged.clientType, 'returning_client');
for (const status of ['name_required', 'not_found']) {
  const out = await lookupReturning({ phone: '+919876543210' }, async () => ({ status, client: { dob: 'secret' } }));
  assert.deepStrictEqual(out, { status, client: null });
}

const legacy = await lookupReturning({ phone: '+919876543210' }, async () => ({ status: 'email_required', client: { name: 'Old Client', email: '' } }));
assert.strictEqual(legacy.status, 'matched');
assert.strictEqual(legacy.client.email, 'booking+919876543210@ireadspace.com');

// Check handler response shape: status only, even if Apps returns a client.
// It calls real appsScript, so only test method/honeypot paths here.
function fakeRes() {
  return { code: 0, body: null, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
}
let res = fakeRes();
await checkHandler({ method: 'GET', headers: {}, body: {} }, res);
assert.strictEqual(res.code, 405);
res = fakeRes();
await checkHandler({ method: 'POST', headers: {}, body: { website: 'bot', phone: '+919876543210' } }, res);
assert.deepStrictEqual(res.body, { status: 'not_found' });

// Apps Script lookup logic extracted with mocked Sheets.
const apps = fs.readFileSync(new URL('../google-apps-script.js', import.meta.url), 'utf8');
const start = apps.indexOf('function returningPhoneKey_');
const end = apps.indexOf('\nfunction waHandoff_');
assert(start > 0 && end > start);
function sheet(headers, rows) {
  return {
    getLastRow: () => rows.length + 1,
    getLastColumn: () => headers.length,
    getRange: (row, col, numRows, numCols) => ({
      getValues: () => row === 1 ? [headers] : rows.slice(row - 2, row - 2 + numRows)
    })
  };
}
const bookingHeaders = ['Name', 'Email', 'Phone', 'Date of Birth', 'Time of Birth', 'Place of Birth', 'Status'];
const bookingRows = [
  ['Asha Rao', '', '+91 98765 43210', '1990-01-01', '09:00', 'Pune, India', 'Paid'],
  ['Asha Rao', 'asha@example.com', '9876543210', '1990-01-01', '09:00', 'Pune, India', ''],
  ['Ravi Rao', 'ravi@example.com', '+91 98765 43210', '1992-02-02', '10:00', 'Delhi, India', 'Paid'],
  ['Solo Client', '', '+44 7700 900123', '1988-03-03', "Don't know time of birth", '', 'Paid'],
  ['Pending Client', 'p@example.com', '+91 90000 00001', '1990-01-01', '09:00', 'Pune, India', 'Pending Payment']
];
const context = {
  console,
  Utilities: { formatDate: () => '' },
  SpreadsheetApp: { openById: () => ({ getSheetByName: (name) => name === 'Sheet1' ? sheet(bookingHeaders, bookingRows) : null }) },
  SHEET_NAME: 'Sheet1',
  normalizeEmail_: (e) => String(e || '').trim().toLowerCase(),
  isValidEmail_: (e) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || '')),
  bookingEmail_: (e, phone) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(e || '')) ? String(e).trim().toLowerCase() : 'booking+' + String(phone || '').replace(/\D/g, '') + '@ireadspace.com'
};
vm.createContext(context);
vm.runInContext(apps.slice(start, end), context);
assert.strictEqual(context.returningClientLookup_({ phone: '+919876543210' }).status, 'name_required');
const asha = context.returningClientLookup_({ phone: '+919876543210', name: 'Asha Rao' });
assert.strictEqual(asha.status, 'matched');
assert.strictEqual(asha.client.email, 'asha@example.com');
const solo = context.returningClientLookup_({ phone: '+447700900123' });
assert.strictEqual(solo.status, 'matched');
assert.strictEqual(solo.client.email, 'booking+447700900123@ireadspace.com');
assert.strictEqual(solo.client.tob, '');
assert.strictEqual(context.returningClientLookup_({ phone: '+919000000001' }).status, 'not_found');
assert.strictEqual(context.returningClientLookup_({ phone: '+919111111111' }).status, 'not_found');

// Intake and server wiring assertions.
const intake = fs.readFileSync(new URL('../intake.html', import.meta.url), 'utf8');
assert(intake.includes('I have booked with Saumyaa before'));
assert(intake.indexOf('intake-returning-toggle') > intake.indexOf('intake-slot-banner'));
assert(intake.includes("fetch('/api/returning-client/check'"));
assert(intake.includes("fetch('/api/returning-client/book'"));
assert(intake.includes('We could not match those details. Please complete the full form, or message on WhatsApp.'));
assert(!intake.slice(intake.indexOf('intake-returning-toggle'), intake.indexOf('intake-details-grid')).includes('—'));
const createOrder = fs.readFileSync(new URL('../api/razorpay/create-order.js', import.meta.url), 'utf8');
assert(createOrder.includes('lookupReturning(body)'));
assert(createOrder.includes('mergeReturning(body, lookup.client)'));
assert(createOrder.includes('prefill:'));
const checkout = fs.readFileSync(new URL('../js/razorpay-checkout.js', import.meta.url), 'utf8');
assert(checkout.includes('order.prefill'));
assert(checkout.includes('returningStatus'));
assert(!intake.includes('intake-email'));
assert(!intake.includes('email_required'));
assert(intake.includes('intake-returning-status'));
assert(intake.includes("scheduleReturningLookup(700)"));
assert(intake.includes("phoneInput.addEventListener('blur'"));
assert(intake.includes('Welcome back. Your details are saved.'));
assert(!intake.includes('Welcome back. Add your WhatsApp number'));
assert(intake.includes('returningLookupCache.key === verifiedKey'));
assert(intake.includes('plausibleReturningPhone'));
assert(createOrder.includes('bookingEmail'));
assert(apps.includes("'Client Type'"));
assert(apps.includes("action === 'returningClientLookup'"));
assert(apps.includes("action === 'returningBooking'"));

// Recognised WhatsApp client gets returning=1, exact copy preserved.
const sent = [];
let state = null;
const deps = {
  send: async (p) => { sent.push(p); },
  getState: async () => state,
  setState: async (id, s) => { state = JSON.parse(JSON.stringify(s)); },
  handoffAlert: async () => {},
  clientLookup: async () => ({ tags: ['existing_client'], name: 'Old Client' }),
  fetchSlots: async () => [], heldSlots: async () => [], slotAvailable: async () => true,
  slotHold: async () => false, createOrderAndLink: async () => ({})
};
await handleMessage({ from: '919876543210', id: 'r1', name: 'Old', text: 'hello' }, deps);
await handleMessage({ from: '919876543210', id: 'r2', name: 'Old', text: '', buttonId: 'intent:book' }, deps);
await handleMessage({ from: '919876543210', id: 'r3', name: 'Old', text: '', buttonId: 'book:website' }, deps);
assert.strictEqual(sent.at(-1).interactive.body.text, COPY.bookWebsite);
assert.strictEqual(sent.at(-1).interactive.action.parameters.url, RETURNING_LINKS_URL);
assert(RETURNING_LINKS_URL.endsWith('?returning=1'));

console.log('All returning-client tests passed.');
