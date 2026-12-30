import crypto from 'crypto';
// Signed, expiring prefilled-booking token. It carries booking details and
// slot only, deliberately NO country/region/currency/price: geo pricing is
// derived from the payment request IP header, so prefill cannot affect it.
function secret(){return (process.env.BOOKING_TOKEN_SECRET||process.env.APPS_SCRIPT_SHARED_SECRET||process.env.WHATSAPP_APP_SECRET||'').trim();}
const FIELDS=['name','email','phone','dob','tob','pob','timeOfBirthAccuracy','area','unclear','sessionType','duration','slotStart','timeZone','returning','returningName','clientType','chart2_name','chart2_dob','chart2_tob','chart2_pob','chart3_name','chart3_dob','chart3_tob','chart3_pob','holdId','channel'];
export function makeBookingToken(booking,now=Date.now(),ttlMs=30*60000){
  if(!secret())throw new Error('Booking token secret not configured');
  const clean={}; for(const f of FIELDS)if(booking[f]!==undefined)clean[f]=booking[f];
  const payload=Buffer.from(JSON.stringify({...clean,iat:now,exp:now+ttlMs,jti:crypto.randomBytes(8).toString('hex')})).toString('base64url');
  const sig=crypto.createHmac('sha256',secret()).update(payload).digest('base64url');
  return payload+'.'+sig;
}
export function parseBookingToken(token,now=Date.now()){
  const [payload,sig]=String(token||'').split('.');
  if(!payload||!sig||!secret())return null;
  const expected=crypto.createHmac('sha256',secret()).update(payload).digest('base64url');
  const a=Buffer.from(expected),b=Buffer.from(sig);
  if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return null;
  try{const data=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));return data.exp>now?data:null;}catch{return null;}
}
export function paymentUrl(booking){return 'https://ireadspace.com/payment.html?t='+encodeURIComponent(makeBookingToken(booking));}
