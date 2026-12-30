import assert from 'assert';import fs from 'fs';
process.env.APPS_SCRIPT_SHARED_SECRET='test-secret';process.env.RAZORPAY_KEY_ID='rzp_test_x';process.env.RAZORPAY_KEY_SECRET='secret';
const results=[];const pass=(n)=>results.push([n,'PASS']);
let appsCalls=[];let slotHeld=false;let razorpayCalls=[];
global.fetch=async(url,opts={})=>{
 const u=String(url);
 if(u.includes('frankfurter'))return{ok:true,json:async()=>({rates:{INR:119.52}})};
 if(u.includes('api.cal.com'))return{ok:true,json:async()=>({data:{'2027-01-27':[{start:'2027-01-27T15:00:00.000Z'}]}})};
 if(u.includes('api.razorpay.com')){const body=opts.body?JSON.parse(opts.body):{};razorpayCalls.push({url:u,body});
   return{ok:true,json:async()=>({id:'order_e2e',amount:body.amount,currency:'INR'})};}
 if(u.includes('script.google.com')){const body=JSON.parse(opts.body);appsCalls.push(body);
   if(body.action==='slotHold')return{ok:true,text:async()=>JSON.stringify({success:true,held:slotHeld})};
   if(body.action==='returningClientLookup')return{ok:true,text:async()=>JSON.stringify({success:true,status:'matched',client:{name:'Old Client',email:'',dob:'1990-01-01',tob:'9 am',pob:'Pune, India'}})};
   return{ok:true,text:async()=>JSON.stringify({success:true,slots:[]})};}
 throw new Error('unexpected fetch '+u);
};
const mockRes=()=>({statusCode:0,body:null,headers:{},setHeader(k,v){this.headers[k]=v},status(c){this.statusCode=c;return this},json(b){this.body=b;return this},send(b){this.body=b;return this}});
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
// Geo India session creates Razorpay Checkout order, reused on reload; no Payment Link
razorpayCalls=[];appsCalls=[];
res=mockRes();await paySession({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:{token}},res);
assert.strictEqual(res.body.checkout.orderId,'order_e2e');assert.strictEqual(res.body.checkout.amount,240000);assert.strictEqual(res.body.geo.amount,2400);assert(!('redirectUrl' in res.body));
let orderCalls=razorpayCalls.filter(c=>c.url.endsWith('/orders'));
assert.strictEqual(orderCalls.length,1);assert.strictEqual(orderCalls[0].body.amount,240000);assert(!('reference_id' in orderCalls[0].body));
assert.strictEqual(razorpayCalls.filter(c=>c.url.includes('/payment_links')).length,0);
assert(appsCalls.some(c=>c.action==='pendingBooking'&&String(c.orderId).startsWith('irs_')&&c.amount===2400&&c.currency==='INR'));assert(orderCalls[0].body.receipt.startsWith('irs_'));
pass('geo India session Checkout order + pending row, no Payment Link');
res=mockRes();await paySession({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:{token}},res);
assert.strictEqual(res.body.checkout.orderId,'order_e2e');
assert.strictEqual(razorpayCalls.filter(c=>c.url.endsWith('/orders')).length,1);
pass('geo India Checkout order reused for same token, no second order');
// Geo UK Pay in INR creates INR-equivalent Checkout order, reused on retry
razorpayCalls=[];appsCalls=[];
res=mockRes();await payLink({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,instrument:'inr_equivalent'}},res);
assert.strictEqual(res.body.checkout.orderId,'order_e2e');assert.strictEqual(res.body.amount,4930);assert.strictEqual(res.body.geo.amount,40);assert(!('redirectUrl' in res.body));
orderCalls=razorpayCalls.filter(c=>c.url.endsWith('/orders'));
assert.strictEqual(orderCalls.length,1);assert.strictEqual(orderCalls[0].body.amount,493000);
assert.strictEqual(razorpayCalls.filter(c=>c.url.includes('/payment_links')).length,0);
assert(appsCalls.some(c=>c.action==='pendingBooking'&&c.amount===4930&&c.geoCurrency==='GBP'&&c.geoAmount===40));
pass('geo UK Pay in INR Checkout order, same GBP 40 value');
res=mockRes();await payLink({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token,instrument:'inr_equivalent'}},res);
assert.strictEqual(razorpayCalls.filter(c=>c.url.endsWith('/orders')).length,1);
pass('geo UK INR Checkout order reused for same token');
// International manual same geo price + alert
appsCalls=[];res=mockRes();await payManual({method:'POST',headers:{'x-vercel-ip-country':'GB'},body:{token}},res);
assert.strictEqual(res.body.geo.amount,40);assert(appsCalls.some(c=>c.action==='waHandoff'&&c.details.includes('GBP 40')));pass('geo UK international manual + alert');
// Slot hold start + taken slot
res=mockRes();await payStart({method:'POST',headers:{},body:booking},res);assert(res.body.url.startsWith('/api/payment?t='));pass('slot hold + payment link start');
slotHeld=true;res=mockRes();await createOrder({method:'POST',headers:{'x-vercel-ip-country':'IN'},body:booking},res);
assert.strictEqual(res.statusCode,409);slotHeld=false;pass('slot taken/hold blocks payment');
// Static real-user surfaces
const intake=fs.readFileSync(new URL('../intake.html',import.meta.url),'utf8');
assert(intake.includes('Checking your saved details'));assert(intake.includes("'/api/payment'")&&intake.includes("action: 'start'"));pass('website returning immediate check + non-India payment route');
const payment=fs.readFileSync(new URL('../payment.html',import.meta.url),'utf8');
assert(payment.includes("location.replace('/api/payment'+location.search)"));assert(!payment.includes('Loading your session'));pass('old payment.html is blank redirect shim, no loading page');
// GET /api/payment: India blank brand page auto-opens Checkout sheet
res=mockRes();await paymentApi({method:'GET',headers:{'x-vercel-ip-country':'IN'},query:{t:token}},res);
assert.strictEqual(res.statusCode,200);assert(res.body.includes('background:#431039'));assert(res.body.includes('checkout.razorpay.com/v1/checkout.js'));assert(res.body.includes('new Razorpay'));assert(res.body.includes('rel="preconnect"'));assert(res.body.includes('rel="preload"'));assert(res.body.includes('transition:none'));assert(res.body.includes('position:fixed'));assert(!res.body.includes('order_e2e'));assert(!res.body.includes('Loading'));assert(!res.body.includes('rzp.io'));assert(!res.body.includes('reference_id'));assert(!res.body.includes('Payment Request'));assert(res.body.includes('I Read Space'));assert(res.body.includes('₹2,400'));assert(res.body.includes('60 minutes'));assert(!res.body.includes('Open Secure Payment</button><script>const btn=document.getElementById("pay");let cfg=null,opened'));pass('GET India instant branded summary card, Checkout opens over it');
// GET non-India: minimal instrument choice only
res=mockRes();await paymentApi({method:'GET',headers:{'x-vercel-ip-country':'GB'},query:{t:token}},res);
assert.strictEqual(res.statusCode,200);assert(res.body.includes('Pay in INR'));assert(res.body.includes('International Card'));assert(res.body.includes('GBP 40'));assert(!res.body.includes('Loading'));pass('GET UK minimal instrument choice');
// GET non-India Pay in INR: same blank Checkout page, INR equivalent
res=mockRes();await paymentApi({method:'GET',headers:{'x-vercel-ip-country':'GB'},query:{t:token,instrument:'inr_equivalent'}},res);
assert.strictEqual(res.statusCode,200);assert(res.body.includes('new Razorpay'));assert(res.body.includes('inr_equivalent'));assert(!res.body.includes('493000'));assert(!res.body.includes('Loading'));assert(!res.body.includes('rzp.io'));assert(res.body.includes('GBP 40'));pass('GET UK Pay in INR branded card auto-opens Checkout');
// GET expired/invalid: simple expired + WhatsApp
res=mockRes();await paymentApi({method:'GET',headers:{'x-vercel-ip-country':'IN'},query:{t:'bad.token'}},res);
assert.strictEqual(res.statusCode,410);assert(res.body.includes('This payment link has expired'));assert(res.body.includes('https://wa.me/919217679635'));pass('GET expired simple page + WhatsApp');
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
const paySrc=fs.readFileSync(new URL('../api/payment.js',import.meta.url),'utf8');assert(paySrc.includes('checkoutPage'));assert(!paySrc.includes('/payment_links'));assert(!paySrc.includes('redirectUrl'));
pass('Checkout sheet only, no Payment Link page or receipt hash exposure');
