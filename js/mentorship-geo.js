// Mentorship geo pricing. Server-side country via /api/geo (Vercel header).
// India stays \u20B912,000: default markup is rupees and only a confirmed
// non-India country changes it, so there is no flicker in India.
(function(){
  var PRICES={IN:'\u20B912,000',CA:'C$335',AU:'A$390',AE:'AED 845',GB:'\u00A3200',SG:'S$350',NZ:'NZ$475',JP:'\u00A530,500',KR:'\u20A9310,000',IL:'\u20AA810',PL:'610 z\u0142',
  AT:'\u20AC235',BE:'\u20AC235',CY:'\u20AC235',EE:'\u20AC235',FI:'\u20AC235',FR:'\u20AC235',DE:'\u20AC235',GR:'\u20AC235',IE:'\u20AC235',IT:'\u20AC235',LV:'\u20AC235',LT:'\u20AC235',LU:'\u20AC235',MT:'\u20AC235',NL:'\u20AC235',PT:'\u20AC235',SK:'\u20AC235',SI:'\u20AC235',ES:'\u20AC235',HR:'\u20AC235'};
  function apply(country){
    if(!country||country==='IN')return;
    var price=PRICES[country]||'$270';
    document.querySelectorAll('.mentorship-price').forEach(function(el){el.textContent=price;});
  }
  var forced=new URLSearchParams(location.search).get('country');
  if(forced){apply(forced.toUpperCase());return;}
  // Device timezone guard: an India-timezone device never leaves rupees.
  try{if(Intl.DateTimeFormat().resolvedOptions().timeZone==='Asia/Kolkata')return;}catch(e){}
  fetch('/api/geo').then(function(r){return r.json();}).then(function(d){apply(d&&d.country);}).catch(function(){});
})();
