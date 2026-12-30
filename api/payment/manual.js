import { json, appsScript } from '../_razorpay.js';
import { parseBookingToken } from '../_booking_token.js';
import { geoCountry,sessionGeoPrice } from '../_geo_pricing.js';
import { lookupReturning,mergeReturning,bookingEmail } from '../_returning.js';
// International-card instrument: same geo price, Saumyaa handles manually.
export default async function handler(req,res){
  if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
  let booking=parseBookingToken((req.body||{}).token);
  if(!booking)return json(res,410,{error:'This payment link has expired. Please message on WhatsApp to book again.'});
  const country=geoCountry(req); const price=sessionGeoPrice(country,booking.duration,booking.sessionType);
  if(booking.returning){const out=await lookupReturning(booking);if(out.status==='matched'&&out.client)booking=mergeReturning(booking,out.client);}
  booking.email=bookingEmail(booking.email,booking.phone);
  const manualId='irs_intl_'+String(booking.phone||'').replace(/\D/g,'')+'_'+new Date(booking.slotStart).getTime();
  const pending=await appsScript({action:'pendingBooking',orderId:manualId,amount:price?price.amount:null,currency:price?price.currency:null,status:'Pending International Payment',data:{...booking,investment:price?(price.currency+' '+price.amount+' international card'):'International manual'}}).catch(()=>null);
  if(!pending||!pending.success)return json(res,502,{error:'That did not go through. Please try again or message on WhatsApp.'});
  const details=['Name: '+(booking.name||''),'Session: '+booking.duration+' minutes, '+(booking.sessionType==='video'?'Video':'Audio'),'Slot: '+booking.slotStart,'Phone: +'+String(booking.phone||'').replace(/\D/g,''),'Geo country: '+(country||'unknown'),'Geo price: '+(price?price.currency+' '+price.amount:'unknown'),'Instrument: International card (manual)'].join('\n');
  await appsScript({action:'waHandoff',waId:String(booking.phone||'').replace(/\D/g,''),name:booking.name||'',reason:'international_card',lastMessage:'International card payment requested',details}).catch(()=>null);
  return json(res,200,{success:true,manualId,geo:price});
}
