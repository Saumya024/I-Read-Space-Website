import assert from 'assert';import fs from 'fs';
process.env.APPS_SCRIPT_SHARED_SECRET='test-secret';process.env.RAZORPAY_KEY_ID='rzp_test_x';process.env.RAZORPAY_KEY_SECRET='secret';
const results=[];const pass=(n)=>results.push([n,'PASS']);
let appsCalls=[];let slotHeld=false;let razorpayCalls=[];
global.fetch=async(url,opts={})=>{
 const u=String(url);
 if(u.includes('frankfurter'))return{ok:true,json:async()=>({rates:{INR:119.52}})};
 if(u.includes('api.cal.com'))return{ok:true,json:async()=>({data:{'2027-01-27':[{start:'2027-01-27T15:00:00.000Z'}]}})};
 if(u.includes('api.razorpay.com')){const body=opts.body?JSON.parse(opts.body):{};razorpayCalls.push({url:u,body});
   if(u.includes('/payment_links'))return{ok:true,json:async()=>({id:'plink_e2e',short_url:'https://rzp.io/rzp/test123',amount:body.amount,currency:'INR',reference_id:body.reference_id,notes:body.notes,status:'created',expire_by:Math.floor(Date.now()/1000)+1800,created_at:Math.floor(Date.now()/1000)})};
   return{ok:true,json:async()=>({id:'order_e2e',amount:body.amount,currency:'INR'})};}
 if(u.includes('script.google.com')){const body=JSON.parse(opts.body);appsCalls.push(body);
   if(body.action==='slotHold')return{ok:true,text:async()=>JSON.stringify({success:true,held:slotHeld})};
   if(body.action==='returningClientLookup')return{ok:true,text:async()=>JSON.stringify({success:true,status:'matched',client:{name:'Old Client',email:'',dob:'1990-01-01',tob:'9 am',pob:'Pune, India'}})};
   return{ok:true,text:async()=>JSON.stringify({success:true,slots:[]})};}
 throw new Error('unexpected fetch '+u);
};
const mockRes=()=>({statusCode:0,body:null,setHeader(){},status(c){this.statusCode=c;return this},json(b){this.body=b;return this}});
const {default:createOrder}=await import('../api/razorpay/create-order.js');
const {default:paymentApi}=await import('../api/payment.js');
const paySession=(req,res)=>paymentApi({...req,body:{...req.body,action:'session'}},res);
const payManual=(req,res)=>paymentApi({...req,body:{...req.body,action:'manual'}},res);
const payStart=(req,res)=>paymentApi({...req,body:{...req.body,action:'start'}},res);
const payLink=(req,res)=>paymentApi({...req,body:{...req.body,action:'link'}},res);
const {makeBookingToken}=await import('../api/_booking_token.js');
const booking={name:'Test Client',phone:'919876543210',duration:60,sessionType:'audio',slotStart:'2027-01-27T15:00:00.000Z',timeZone:'Europe/London',area:'Career & Wealth',dob:'1990-01-01',tob:'9 am',pob:'Pune, India'};
const token=makeBookingToken(booking);
// Geo India: body tries GB, header IN wins, India price
let res=mockRes();await createOrder({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:{...booking,country:'GB',region:'gb'}},res);
assert.strictEqual(res.body.amount,240000);pass('geo India payment, body region ignored');
// Geo UK needs instrument, then INR equivalent same £40 value
res=mockRes();await createOrder({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,country:'IN'}},res);
assert.strictEqual(res.body.needsInstrument,true);assert.strictEqual(res.body.geo.amount,40);pass('geo UK instrument choice required');
res=mockRes();await createOrder({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,instrument:'inr_equivalent'}},res);
assert.strictEqual(res.body.amount,493000);pass('geo UK INR equivalent £40 -> ₹4,930 with buffer/rounding');
// Payment session prefill + geo, token has no pricing authority
res=mockRes();await paySession({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token}},res);
assert.strictEqual(res.body.geo.currency,'GBP');assert.strictEqual(res.body.inrEquivalent,4930);assert.deepStrictEqual(res.body.instruments,['inr_equivalent','international_card']);pass('prefill token + geo session');
// Geo India session creates Razorpay Payment Link for instant redirect, reused on reload
razorpayCalls=[];appsCalls=[];
res=mockRes();await paySession({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:{token}},res);
assert.strictEqual(res.body.redirectUrl,'https://rzp.io/rzp/test123');assert.strictEqual(res.body.geo.amount,2400);
let linkCalls=razorpayCalls.filter(c=>c.url.includes('/payment_links'));
assert.strictEqual(linkCalls.length,1);assert.strictEqual(linkCalls[0].body.amount,240000);
assert.strictEqual(linkCalls[0].body.notes.irs_order_id,'order_e2e');assert(linkCalls[0].body.reference_id.startsWith('irs_'));
assert(linkCalls[0].body.callback_url.includes('booking-confirmed.html?kind=session'));assert.strictEqual(linkCalls[0].body.customer.contact,'+919876543210');assert.strictEqual(linkCalls[0].body.options.checkout.method.netbanking,false);
assert(appsCalls.some(c=>c.action==='pendingBooking'&&c.orderId==='order_e2e'&&c.amount===2400&&c.currency==='INR'));
pass('geo India session Payment Link redirect + webhook notes/order id');
res=mockRes();await paySession({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:{token}},res);
assert.strictEqual(res.body.redirectUrl,'https://rzp.io/rzp/test123');
assert.strictEqual(razorpayCalls.filter(c=>c.url.includes('/payment_links')).length,1);
assert.strictEqual(razorpayCalls.filter(c=>c.url.endsWith('/orders')).length,1);
pass('geo India Payment Link reused for same token, no second order');
// Geo UK Pay in INR creates INR-equivalent Payment Link, reused on retry
razorpayCalls=[];appsCalls=[];
res=mockRes();await payLink({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,instrument:'inr_equivalent'}},res);
assert.strictEqual(res.body.redirectUrl,'https://rzp.io/rzp/test123');assert.strictEqual(res.body.amount,4930);assert.strictEqual(res.body.geo.amount,40);
linkCalls=razorpayCalls.filter(c=>c.url.includes('/payment_links'));
assert.strictEqual(linkCalls.length,1);assert.strictEqual(linkCalls[0].body.amount,493000);
assert.strictEqual(linkCalls[0].body.notes.irs_order_id,'order_e2e');
assert(appsCalls.some(c=>c.action==='pendingBooking'&&c.amount===4930&&c.geoCurrency==='GBP'&&c.geoAmount===40));
pass('geo UK Pay in INR Payment Link redirect, same \u00a340 value');
res=mockRes();await payLink({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,instrument:'inr_equivalent'}},res);
assert.strictEqual(razorpayCalls.filter(c=>c.url.includes('/payment_links')).length,1);
pass('geo UK INR Payment Link reused for same token');
// International manual same geo price + alert
appsCalls=[];res=mockRes();await payManual({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token}},res);
assert.strictEqual(res.body.geo.amount,40);assert(appsCalls.some(c=>c.action==='waHandoff'&&c.details.includes('GBP 40')));pass('geo UK international manual + alert');
// Slot hold start + taken slot
res=mockRes();await payStart({method:'POST',headers:{},body:booking},res);assert(res.body.url.startsWith('/payment.html?t='));pass('slot hold + payment link start');
slotHeld=true;res=mockRes();await createOrder({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:booking},res);
assert.strictEqual(res.statusCode,409);slotHeld=false;pass('slot taken/hold blocks payment');
// Static real-user surfaces
const intake=fs.readFileSync(new URL('../intake.html',import.meta.url),'utf8');
assert(intake.includes('Checking your saved details'));assert(intake.includes("'/api/payment'")&&intake.includes("action: 'start'"));pass('website returning immediate check + non-India payment route');
const payment=fs.readFileSync(new URL('../payment.html',import.meta.url),'utf8');
assert(payment.includes("action:'session'")&&payment.includes("action:'link'")&&payment.includes("action:'manual'"));assert(!fs.existsSync(new URL('../api/payment/start.js',import.meta.url)));assert(!payment.includes('filled everything in for you')&&!payment.includes('Your session details are saved')&&!payment.includes('id="intro"'));assert(!payment.includes('session is confirmed'));assert(!payment.includes('razorpay-checkout.js')&&!payment.includes('IRSRazorpay'));assert(payment.includes('if(d.redirectUrl){redirectToPayment(d.redirectUrl);return}'));assert(payment.includes('location.replace(url)'));assert(payment.includes('setTimeout(()=>{actions.innerHTML=\'<a class="pay-btn" href="\'+url+\'">Open Secure Payment</a>\'},2500)'));assert(!payment.includes('showIndiaFallback'));assert(payment.includes('Pay in INR')&&payment.includes('International Card'));assert(!payment.includes('title.hidden=false'));assert(payment.includes('function showExpired(){title.hidden=true'));assert(payment.includes('https://wa.me/919217679635')&&payment.includes('Chat on WhatsApp'));assert(payment.includes('align-items:center')&&payment.includes('#actions:empty,#status:empty{display:none}'));pass('payment instant Razorpay link redirect, fallback only if redirect fails, non-India instrument choice, expired WhatsApp state centred');
const checkout=fs.readFileSync(new URL('../js/razorpay-checkout.js',import.meta.url),'utf8');
assert(checkout.includes("sequence: ['upi', 'card', 'wallet']"));assert(checkout.includes("{ method: 'netbanking' }"));pass('Razorpay UPI/card/wallet only');
const home=fs.readFileSync(new URL('../index.html',import.meta.url),'utf8');
assert(home.length<150000);assert(home.includes('saumya-hero-740.webp'));assert(!home.includes('data:image'));pass('homepage loading size/images');
const schedule=fs.readFileSync(new URL('../js/schedule.js',import.meta.url),'utf8');
assert(schedule.includes('Promise.all'));pass('schedule slots parallel loading');
for(const [n,s] of results)console.log(s,n);
console.log('E2E matrix handler/static cases passed:',results.length);

const rz=await import('../api/_razorpay.js');
assert.strictEqual(rz.validRazorpayPaymentLink({short_url:'https://rzp.io/i/abc',status:'created',amount:240000,currency:'INR',reference_id:'irs_x',expire_by:Math.floor(Date.now()/1000)+1800},{amount:240000,currency:'INR',reference_id:'irs_x'}),true);
assert.strictEqual(rz.validRazorpayPaymentLink({short_url:'https://rzp.io/i/abc',status:'expired',amount:240000,currency:'INR',expire_by:Math.floor(Date.now()/1000)-10}),false);
assert.strictEqual(rz.validRazorpayPaymentLink({status:'created'}),false);
assert(payment.includes('checkoutFallback')&&payment.includes('checkout.razorpay.com/v1/checkout.js'));
pass('Razorpay link validation + checkout fallback, no broken redirect');
