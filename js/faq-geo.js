// FAQ pricing by visitor country only. India markup is the default; a
// confirmed non-India country swaps in that country's prices.
(function(){
  var PRICES={
  intl:{c:[['$27','$33'],['$54','$73'],['$81','$114']],m:'$270'},
  ca:{c:[['C$34','C$41'],['C$67','C$91'],['C$101','C$142']],m:'C$335'},
  au:{c:[['A$39','A$48'],['A$78','A$105'],['A$117','A$164']],m:'A$390'},
  ae:{c:[['AED 84','AED 103'],['AED 169','AED 228'],['AED 253','AED 356']],m:'AED 845'},
  eu:{c:[['€24','€29'],['€47','€64'],['€71','€100']],m:'€235'},
  gb:{c:[['£20','£25'],['£40','£55'],['£61','£86']],m:'£200'},
  sg:{c:[['S$35','S$43'],['S$70','S$94'],['S$104','S$147']],m:'S$350'},
  nz:{c:[['NZ$48','NZ$58'],['NZ$95','NZ$128'],['NZ$143','NZ$201']],m:'NZ$475'},
  jp:{c:[['¥3,100','¥3,700'],['¥6,100','¥8,300'],['¥9,200','¥12,900']],m:'¥30,500'},
  kr:{c:[['₩31,000','₩38,000'],['₩62,000','₩83,000'],['₩93,000','₩130,000']],m:'₩310,000'},
  il:{c:[['₪81','₪99'],['₪162','₪219'],['₪243','₪342']],m:'₪810'},
  pl:{c:[['61 zł','74 zł'],['122 zł','164 zł'],['182 zł','256 zł']],m:'610 zł'}};
  var COUNTRY={CA:'ca',AU:'au',AE:'ae',GB:'gb',SG:'sg',NZ:'nz',JP:'jp',KR:'kr',IL:'il',PL:'pl',AT:'eu',BE:'eu',CY:'eu',EE:'eu',FI:'eu',FR:'eu',DE:'eu',GR:'eu',IE:'eu',IT:'eu',LV:'eu',LT:'eu',LU:'eu',MT:'eu',NL:'eu',PT:'eu',SK:'eu',SI:'eu',ES:'eu',HR:'eu'};
  function apply(country){
    if(!country||country==='IN')return;
    var p=PRICES[COUNTRY[country]]||PRICES.intl;
    var q=document.getElementById('faq-price-q'),a=document.getElementById('faq-price-a');
    if(q)q.textContent='How much does an astrology session cost?';
    if(a)a.textContent='Clarity Sessions are '+p.c[0][0]+', '+p.c[1][0]+' and '+p.c[2][0]+' for 30, 60 and 90 minutes on audio, and '+p.c[0][1]+', '+p.c[1][1]+' and '+p.c[2][1]+' on video. The Four-Week Mentorship is '+p.m+'.';
    var map={'₹1,200':p.c[0][0],'₹1,500':p.c[0][1],'₹2,400':p.c[1][0],'₹3,000':p.c[1][1],'₹3,600':p.c[2][0],'₹4,500':p.c[2][1],'₹12,000':p.m};
    var walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    var nodes=[];while(walker.nextNode())nodes.push(walker.currentNode);
    nodes.forEach(function(n){var t=n.nodeValue;Object.keys(map).forEach(function(k){t=t.split(k).join(map[k]);});n.nodeValue=t;});
  }
  var forced=new URLSearchParams(location.search).get('country');
  if(forced){apply(forced.toUpperCase());return;}
  try{if(Intl.DateTimeFormat().resolvedOptions().timeZone==='Asia/Kolkata')return;}catch(e){}
  fetch('/api/geo').then(function(r){return r.json();}).then(function(d){apply(d&&d.country);}).catch(function(){});
})();
