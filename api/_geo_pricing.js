// Geo-priced session amounts. Pricing authority is ONLY the Vercel IP
// country header on the payment request. Client body, timezone, phone and
// payment instrument never select a region or price.
export const SESSION_GEO_PRICES = {
  IN:{currency:'INR',30:{audio:1200,video:1500},60:{audio:2400,video:3000},90:{audio:3600,video:4500}},
  CA:{currency:'CAD',30:{audio:34,video:41},60:{audio:67,video:91},90:{audio:101,video:142}},
  AU:{currency:'AUD',30:{audio:39,video:48},60:{audio:78,video:105},90:{audio:117,video:164}},
  AE:{currency:'AED',30:{audio:84,video:103},60:{audio:169,video:228},90:{audio:253,video:356}},
  GB:{currency:'GBP',30:{audio:20,video:25},60:{audio:40,video:55},90:{audio:61,video:86}},
  SG:{currency:'SGD',30:{audio:35,video:43},60:{audio:70,video:94},90:{audio:104,video:147}},
  NZ:{currency:'NZD',30:{audio:48,video:58},60:{audio:95,video:128},90:{audio:143,video:201}},
  JP:{currency:'JPY',30:{audio:3100,video:3700},60:{audio:6100,video:8300},90:{audio:9200,video:12900}},
  KR:{currency:'KRW',30:{audio:31000,video:38000},60:{audio:62000,video:83000},90:{audio:93000,video:130000}},
  IL:{currency:'ILS',30:{audio:81,video:99},60:{audio:162,video:219},90:{audio:243,video:342}},
  PL:{currency:'PLN',30:{audio:61,video:74},60:{audio:122,video:164},90:{audio:182,video:256}},
  EU:{currency:'EUR',30:{audio:24,video:29},60:{audio:47,video:64},90:{audio:71,video:100}},
  INTL:{currency:'USD',30:{audio:27,video:33},60:{audio:54,video:73},90:{audio:81,video:114}}
};
const EUROZONE=['AT','BE','CY','EE','FI','FR','DE','GR','IE','IT','LV','LT','LU','MT','NL','PT','SK','SI','ES','HR'];
export function geoCountry(req){return String((req&&req.headers&&req.headers['x-vercel-ip-country'])||'').toUpperCase()||null;}
export function sessionGeoPrice(country,duration,format){
  if(!country)return null;
  const key=EUROZONE.includes(country)?'EU':(SESSION_GEO_PRICES[country]?country:'INTL');
  if(!['audio','video'].includes(format))return null;
  const row=SESSION_GEO_PRICES[key]; const amount=row[duration]&&row[duration][format];
  return amount?{country,region:key,currency:row.currency,amount}:null;
}
// FX: Frankfurter (ECB reference rates), cached 6h in-function, stale cache
// used on provider failure. 3% buffer covers rate movement/fees; INR amount
// rounded UP to nearest ₹10. Same geo price value for either instrument.
export const FX_BUFFER=1.03;
const fxCache=new Map();
export async function inrEquivalent(price,fetchImpl=fetch,now=Date.now()){
  if(!price)return null;
  if(price.currency==='INR')return{amountInr:price.amount,rate:1,buffer:1,source:'geo-inr'};
  const cached=fxCache.get(price.currency);
  let rate=cached&&cached.expires>now?cached.rate:null;
  if(!rate){
    try{
      const res=await fetchImpl('https://api.frankfurter.dev/v1/latest?base='+price.currency+'&symbols=INR');
      if(res.ok===false)throw new Error('FX provider '+res.status);
      const data=await res.json(); rate=Number(data&&data.rates&&data.rates.INR);
      if(!Number.isFinite(rate)||rate<=0)throw new Error('FX rate missing');
      fxCache.set(price.currency,{rate,expires:now+6*3600000});
    }catch(e){ if(cached)rate=cached.rate; else throw e; }
  }
  return{amountInr:Math.ceil(price.amount*rate*FX_BUFFER/10)*10,rate,buffer:FX_BUFFER,source:'frankfurter-ecb'};
}
