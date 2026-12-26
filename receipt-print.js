/* EATHER receipt renderer: the ONLY one, used by receipt.html and admin.html.
   EatherReceipt.html(d) -> markup for one .rc card. d: id,date,name,phone,addr,city,zone,lines,sub,ship,disc,code,total,pay,ref (numbers or strings). */
(function(){
const NOTE="Exchanges within 14 days with the receipt and unworn items.";
const PAY={cod:"Cash on delivery",insta:"InstaPay",wallet:"E-wallet"};
const e=s=>String(s==null?"":s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const num=v=>{const n=parseFloat(String(v==null?"":v).replace(/[^0-9.\-]/g,""));return isFinite(n)?n:0};
const m=n=>Math.round(Number(n)||0).toLocaleString("en")+" EGP";
const CL=s=>{const t=String(s||"").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,"").trim();return t||"—"};
const PL=(raw,sub)=>{let a=raw;if(typeof a==="string"){const t=a.trim();if(t[0]==="["){try{a=JSON.parse(t)}catch(_){}}}const N=v=>{const n=parseFloat(String(v==null?"":v).replace(/[^0-9.\-]/g,""));return isFinite(n)?n:NaN};let L=Array.isArray(a)?a:String(a||"").split(/[\n;]+/);L=L.map(x=>typeof x==="string"?x.trim().split("|").map(s=>s.trim()):[x.name||x.title||"",x.size||"",x.qty||x.quantity||1,x.price]).filter(f=>f[0]&&!/^code\s/i.test(f[0]));return L.map(f=>{const k=N(f[2]),n=isFinite(k)&&k>0?k:1;let p=N(f[3]);if(!isFinite(p)&&L.length==1&&sub>0)p=sub/n;return{a:f[0],s:f[1]||"—",n,p:isFinite(p)?p:null}})};
function wm(id){const t=e("EATHER   "+id);let h="";for(let i=0;i<24;i++)h+="<b>"+t+"</b>";return'<div class="rc-wm" aria-hidden="true"><i>'+h+'</i></div>'}
function html(d){
const sub=num(d.sub),ship=num(d.ship),total=num(d.total),disc=Math.round(num(d.disc)||(sub?sub+ship-total:0));
const pm=PAY[d.pay]||d.pay||"",cod=d.pay==="cod";
let rows=PL(d.lines,sub).map(r=>`<tr><td dir="auto">${e(r.a)}</td><td class="rc-m">${e(r.s)}</td><td class="rc-n rc-m">${e(r.n)}</td><td class="rc-n">${r.p==null?"—":m(r.p)}</td><td class="rc-n">${r.p==null?"—":m(r.p*r.n)}</td></tr>`).join("");
if(!rows)rows='<tr><td colspan="5">—</td></tr>';
return`<div class="rc">${wm(d.id)}<div class="rc-in">
<div class="rc-top"><div><div class="rc-logo">EATHER</div><div class="rc-sl">Silent Chaos</div></div>
<div class="rc-meta"><span class="rc-lab">Receipt</span><div class="rc-no">${e(d.id)}</div><div class="rc-dt">${e(d.date||new Date().toLocaleDateString("en-GB"))}</div></div></div>
<div class="rc-cols"><div><span class="rc-lab">Customer</span><span dir="auto">${e(d.name)}</span><br>${e(d.phone)}</div>
<div><span class="rc-lab">Ship to</span><span dir="auto">${e(CL(d.addr))}</span><br><span dir="auto">${e(CL(d.city))}${d.zone?" · "+e(d.zone):""}</span></div></div>
<table><tr><th>Item</th><th>Size</th><th class="rc-n">Qty</th><th class="rc-n">Price</th><th class="rc-n">Total</th></tr>${rows}</table>
<div class="rc-tot">${sub?`<div><span>Subtotal</span><span>${m(sub)}</span></div>`:""}${disc>0?`<div><span>Discount${d.code?" ("+e(d.code)+")":""}</span><span>− ${m(disc)}</span></div>`:""}<div><span>Shipping</span><span>${m(ship)}</span></div><div class="rc-g"><span>Total</span><span>${m(total)}</span></div></div>
<div class="rc-pay"><span class="rc-lab">Payment</span><div class="rc-big">${e(pm)}</div>${d.ref?"Ref "+e(d.ref)+"<br>":""}${cod?"Amount due on delivery: ":"Status: "}<b>${cod?m(total):"Paid"}</b></div>
<div class="rc-ft"><div class="rc-ty">Thank you for choosing EATHER</div>${e(NOTE)}<br>https://eather.online · support@eather.online</div>
</div></div>`}
window.EatherReceipt={html,PL,CL,num,e};
})();
