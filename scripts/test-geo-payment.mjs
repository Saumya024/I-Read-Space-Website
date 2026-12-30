import assert from 'assert';
process.env.APPS_SCRIPT_SHARED_SECRET='test-secret';
const { geoCountry, sessionGeoPrice, inrEquivalent } = await import('../api/_geo_pricing.js');
const { makeBookingToken, parseBookingToken } = await import('../api/_booking_token.js');
const { parseCityTimezone } = await import('../api/_timezones.js');
// Geo authority: header only, body ignored
assert.strictEqual(geoCountry({headers:{'x-vercel-ip-country':'GB'},body:{country:'IN'}}),'GB');
assert.strictEqual(geoCountry({headers:{},body:{country:'IN',region:'in'}}),null);
assert.deepStrictEqual(sessionGeoPrice('GB',60,'audio'),{country:'GB',region:'GB',currency:'GBP',amount:40});
assert.deepStrictEqual(sessionGeoPrice('DE',60,'video'),{country:'DE',region:'EU',currency:'EUR',amount:64});
assert.strictEqual(sessionGeoPrice('US',90,'video').amount,114);
assert.strictEqual(sessionGeoPrice(null,60,'audio'),null);
// FX buffer + round up nearest 10, mocked Frankfurter
const fx=await inrEquivalent({currency:'GBP',amount:60},async()=>({json:async()=>({rates:{INR:119.52}})}));
assert.strictEqual(fx.amountInr,7390); assert.strictEqual(fx.buffer,1.03);
// Token: no pricing fields, tamper + expiry rejected
const booking={name:'Test',phone:'919876543210',duration:60,sessionType:'audio',slotStart:'2027-01-27T15:00:00.000Z',timeZone:'Europe/London',country:'IN',region:'in',price:1};
const token=makeBookingToken(booking,1000,60000);
const parsed=parseBookingToken(token,2000);
assert.strictEqual(parsed.timeZone,'Europe/London');
assert.strictEqual(parsed.country,undefined); assert.strictEqual(parsed.price,undefined);
assert.strictEqual(parseBookingToken(token.slice(0,-2)+'xx',2000),null);
assert.strictEqual(parseBookingToken(token,999999),null);
// Timezone parse: matched, country, ambiguous, unknown
assert.strictEqual(parseCityTimezone('London').timezone,'Europe/London');
assert.strictEqual(parseCityTimezone('UAE').timezone,'Asia/Dubai');
assert.strictEqual(parseCityTimezone('United States of America').status,'ambiguous');
assert.strictEqual(parseCityTimezone('Nowhereville').status,'not_found');
console.log('All geo payment tests passed.');
