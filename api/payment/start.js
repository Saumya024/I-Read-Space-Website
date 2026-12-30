import { json, appsScript, calSlotAvailable } from '../_razorpay.js';
import { makeBookingToken } from '../_booking_token.js';
import { bookingEmail } from '../_returning.js';
// Creates a 30-minute pending hold + signed prefill token. No price/country
// is accepted or stored as pricing authority; payment page geo decides.
export default async function handler(req,res){
  if(req.method!=='POST')return json(res,405,{error:'Method not allowed'});
  const body=req.body||{}; if(body.website)return json(res,200,{fallback:'whatsapp'});
  if(!body.slotStart||![30,60,90].includes(Number(body.duration)))return json(res,400,{error:'Please choose a time slot.'});
  const available=await calSlotAvailable(Number(body.duration),body.slotStart);
  if(available===false)return json(res,409,{error:'That time was just taken. Please choose another time.'});
  const holdId='irs_hold_'+Date.now().toString(36)+Math.random().toString(36).slice(2,8);
  const booking={...body,duration:Number(body.duration),email:bookingEmail(body.email,body.phone),holdId};
  delete booking.country;delete booking.region;delete booking.investment;delete booking.price;
  const pending=await appsScript({action:'pendingBooking',orderId:holdId,amount:null,currency:null,data:booking}).catch(()=>null);
  if(!pending||!pending.success)return json(res,502,{error:'Your details could not be saved. Please try again.'});
  return json(res,200,{url:'/payment.html?t='+encodeURIComponent(makeBookingToken(booking)),holdId});
}
