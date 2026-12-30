import { json } from '../_razorpay.js';
import { parseBookingToken } from '../_booking_token.js';
import { geoCountry,sessionGeoPrice,inrEquivalent } from '../_geo_pricing.js';
export default async function handler(req,res){
  if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
  const booking=parseBookingToken((req.body||{}).token);
  if(!booking)return json(res,410,{error:'This payment link has expired. Please message on WhatsApp to book again.'});
  const country=geoCountry(req); const price=sessionGeoPrice(country,booking.duration,booking.sessionType);
  if(!price)return json(res,200,{booking:{duration:booking.duration,sessionType:booking.sessionType,slotStart:booking.slotStart,timeZone:booking.timeZone||'Asia/Kolkata'},geoUnknown:true,instruments:['international_card']});
  let inr=null; try{inr=await inrEquivalent(price);}catch(e){}
  return json(res,200,{
    booking:{duration:booking.duration,sessionType:booking.sessionType,slotStart:booking.slotStart,timeZone:booking.timeZone||'Asia/Kolkata',name:booking.name||''},
    geo:{country:price.country,currency:price.currency,amount:price.amount},
    inrEquivalent:inr?inr.amountInr:null,
    instruments:country==='IN'?['inr']:['inr_equivalent','international_card']
  });
}
