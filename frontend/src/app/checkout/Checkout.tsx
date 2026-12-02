'use client';
import {useEffect,useMemo,useRef,useState} from 'react';
import Link from 'next/link';
import Icon from '@/components/Icon';
import PayMethods from '@/components/PayMethods';
import {API,postJSON,priceOf} from '@/lib/api';
import {readCart,writeCart} from '@/lib/cart';
import {track,sessionId} from '@/lib/tracking';
import {fbTrack,fbIds} from '@/lib/pixel';
import ThanaPicker from './ThanaPicker';
import {deliveryDays,daysFor} from '@/lib/delivery';
import {getToken,logout,readDraft,saveDraft,DRAFT,validBD,localBD} from '@/lib/auth';
import CheckoutOTP from './CheckoutOTP';
import {getProfile} from '@/lib/profile';
import QtyRule,{toCap,toBulk,qtyRuleStock} from '@/components/QtyRule';
import {waLink} from '@/lib/contact';

export default function Checkout({productId,initialQty=1,initialColor='Black',settings={},links={}}:{productId:string;initialQty?:number;initialColor?:string;settings?:any;links?:any}){
  const[items,setItems]=useState<{product_id:string;quantity:number;frame_color:string}[]>([]);
  const[byId,setById]=useState<Record<string,any>>({});
  const begun=useRef(false); // Facebook: InitiateCheckout once, when the products and prices are known
  useEffect(()=>{if(begun.current||!items.length||!items.every(i=>byId[i.product_id]))return;begun.current=true;
    fbTrack('InitiateCheckout',{content_ids:[...new Set(items.map(i=>i.product_id))],content_type:'product',num_items:items.reduce((n,i)=>n+i.quantity,0),value:items.reduce((n,i)=>n+priceOf(byId[i.product_id])*i.quantity,0)})},[items,byId]);
  // Payment options: PayStation only when it is switched on; bKash/Nagad Send Money when a number is saved in Admin → Settings.
  const psOn=!!settings.paystation_enabled;const accs=settings.payment_accounts||{};
  const chans=(['bkash','nagad'] as const).filter(k=>accs[k]?.enabled&&accs[k]?.number);
  // Cash on Delivery first: a new visitor from Facebook trusts "pay when it arrives"; paying before is optional (with a small discount)
  const[pay,setPay]=useState('cod');
  const[mp,setMp]=useState({channel:chans[0]||'bkash',trx_id:'',sender_number:''});const[quote,setQuote]=useState<any>(null);const[coupon,setCoupon]=useState('');const[cp,setCp]=useState<any>(null);const[cpMsg,setCpMsg]=useState('');
  const[f,setF]=useState({customer_name:'',phone:'',email:'',address:'',district:'Dhaka',thana:'',shop_name:'',dealer_opt_in:false});
  const[me,setMe]=useState<any>(null);const[isDealer,setIsDealer]=useState(false);
  useEffect(()=>{setIsDealer(getProfile()?.dealer?.status==='Active')},[]);const[welcome,setWelcome]=useState(false);
  const[state,setState]=useState<{kind:string;text?:string;order?:any}>({kind:'idle'});const[otp,setOtp]=useState(false);const detailsSent=useRef(false);
  const[showEmail,setShowEmail]=useState(false);const[other,setOther]=useState('');const autoCp=useRef(false);const cpRemoved=useRef(false);
  const mainBtn=useRef<HTMLButtonElement>(null);const[mainSeen,setMainSeen]=useState(false);
  useEffect(()=>{const b=mainBtn.current;if(!b||typeof IntersectionObserver==='undefined')return;const io=new IntersectionObserver(([e])=>setMainSeen(e.isIntersecting));io.observe(b);return()=>io.disconnect()});
  const pct=Number(settings.digital_payment_discount_percent??2);const dd=deliveryDays(settings);
  useEffect(()=>{
    const list=productId?[{product_id:productId,quantity:initialQty,frame_color:initialColor}]:readCart();
    setItems(list);
    const d=readDraft();const token=getToken();
    if(d){setF(v=>({...v,...d.f}));if(d.pay&&(d.pay!=='paystation'||psOn))setPay(d.pay);if(d.coupon){autoCp.current=true;setCoupon(d.coupon);setTimeout(()=>applyCoupon(d.coupon),600)}if(d.f?.email)setShowEmail(true);if(d.mp)setMp(m=>({...m,...d.mp}));if(token){setWelcome(true);try{sessionStorage.removeItem(DRAFT)}catch{}}}
    if(token)fetch(API+'/customers/me',{headers:{Authorization:'Bearer '+token}}).then(r=>{if(r.status===401){logout();return null}return r.ok?r.json():null}).then(x=>{if(!x?.customer)return;setMe(x.customer);
      setF(v=>({...v,customer_name:v.customer_name||x.customer.name||'',phone:x.customer.phone||v.phone,email:v.email||x.customer.email||'',address:v.address||x.customer.address||'',district:d?.f?.district||x.customer.district||v.district,
        ...(!v.thana&&x.customer.thana&&!d?.f?.thana?{thana:x.customer.thana,district:x.customer.district||v.district}:{})}))}).catch(()=>{});
    const ids=[...new Set(list.map(i=>i.product_id))];
    if(ids.length)fetch(`${API}/products?ids=${ids.join(',')}`).then(r=>r.json()).then((a:any[])=>setById(Object.fromEntries(a.map(p=>[p._id,p])))).catch(()=>{});
    track('checkout_started',{product_id:productId||undefined,metadata:{items:list.length}});
  },[productId,initialQty,initialColor]);
  // A valid mobile number typed: keep a small draft (name, number, district, products) so EMXIN can call if the order is not finished.
  useEffect(()=>{if(!validBD(f.phone)||!items.length||otp||state.kind==='ok'||state.kind==='busy'||state.kind==='redirect')return;
    const t=setTimeout(()=>{const tok=getToken();
      if(!detailsSent.current){detailsSent.current=true;track('checkout_details')}
      fetch(API+'/checkout/draft',{method:'POST',keepalive:true,headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},
        body:JSON.stringify({phone:localBD(f.phone),name:f.customer_name,district:f.district,session_id:sessionId(),items:items.map(i=>({product_id:i.product_id,quantity:i.quantity,frame_color:i.frame_color||''}))})}).catch(()=>{})},1500);
    return()=>clearTimeout(t)},[f.phone,f.customer_name,f.district,items,state.kind,otp]);
  const changeQty=(k:number,q:number)=>setItems(list=>{const n=list.map((x,j)=>j===k?{...x,quantity:Math.max(1,q)}:x);if(!productId)writeCart(n);return n});
  const removeItem=(k:number)=>setItems(list=>{const n=list.filter((_,j)=>j!==k);if(!productId)writeCart(n);return n});
  const thana=f.thana.trim();
  const qty=items.reduce((n,x)=>n+x.quantity,0);
  const threshold=Number(settings.bulk_threshold_qty||20);
  const bulk=qty>=threshold;
  // retail orders: max N pcs of each product (bulk / dealer orders of 20+ pcs have no per-product cap)
  const cap=Number(settings.retail_max_qty_per_product||5);
  const overCap=!bulk?[...new Set(items.map(i=>i.product_id))].filter(id=>items.reduce((n,x)=>x.product_id===id?n+x.quantity:n,0)>cap):[];
  const qs=qtyRuleStock(items.filter(i=>byId[i.product_id]),byId,threshold,overCap);
  useEffect(()=>{if(bulk&&pay==='cod')setPay(chans.length?'manual':'paystation')},[bulk,pay]);
  const cartParam=encodeURIComponent(items.map(i=>`${i.product_id}:${i.quantity}`).join(','));
  const est=useMemo(()=>{
    const sub=items.reduce((s,i)=>s+priceOf(byId[i.product_id])*i.quantity,0);
    // a coupon for some products only is worked out on those products (the server quote below is the exact figure)
    const base=cp?.product_ids?.length?items.reduce((s,i)=>cp.product_ids.includes(i.product_id)?s+priceOf(byId[i.product_id])*i.quantity:s,0):sub;
    let c=0;if(cp){c=cp.type==='percentage'?base*cp.value/100:cp.value;if(cp.max_discount)c=Math.min(c,cp.max_discount);c=Math.round(Math.min(c,base))}
    const del=Number(f.district.toLowerCase()==='dhaka'?settings.dhaka_delivery_charge??70:settings.outside_dhaka_delivery_charge??130);
    const gross=sub-c+del;const saving=Math.round(sub*pct/100); // advance payment discount: on the products' actual price only (not lowered by a coupon, never on delivery)
    const total=pay!=='cod'?Math.round(gross-saving):Math.round(gross);
    return {sub,c,del,saving,total,adv:bulk?Math.round(total*Number(settings.bulk_advance_percent??50)/100):0};
  },[items,byId,cp,bulk,f.district,pay,settings,pct]);
  const digital=pay!=='cod';
  // Exact amount from the server (delivery, extra shipping, dealer tier) — a Send Money customer must send exactly this.
  useEffect(()=>{if(!items.length)return;const t=setTimeout(()=>{const tok=getToken();fetch(API+'/orders/quote',{method:'POST',headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:JSON.stringify({items,district:f.district,payment_method:pay,coupon_code:cp?.code||null,dealer_opt_in:f.dealer_opt_in})}).then(r=>r.ok?r.json():null).then(setQuote).catch(()=>setQuote(null))},250);return()=>clearTimeout(t)},[items,f.district,pay,cp,f.dealer_opt_in]);
  // the two totals side by side: Cash on Delivery vs paying first by bKash / Nagad
  const digSave=!bulk&&chans.length>0?Math.round(est.saving):0;const grandNow=quote?Math.round(quote.grand_total):est.total;
  const codTotal=pay==='cod'?grandNow:grandNow+digSave;const digTotal=pay==='cod'?grandNow-digSave:grandNow;
  const sendAmt=quote?Math.round(quote.is_bulk?quote.advance_required:quote.grand_total):(bulk?est.adv:est.total);
  const acc=accs[mp.channel]||{};const chLabel=mp.channel==='nagad'?'Nagad':'bKash';
  const copy=(t:string)=>{try{navigator.clipboard?.writeText(t)}catch{}};
  const[offers,setOffers]=useState<any[]>([]);const[showOffers,setShowOffers]=useState(false);const[copied,setCopied]=useState('');
  useEffect(()=>{if(!est.sub)return;const t=setTimeout(()=>fetch(`${API}/coupons/available?subtotal=${Math.round(est.sub)}&cart=${cartParam}`,{headers:getToken()?{Authorization:'Bearer '+getToken()}:{}}).then(r=>r.ok?r.json():[]).then(x=>setOffers(Array.isArray(x)?x:[])).catch(()=>{}),300);return()=>clearTimeout(t)},[est.sub,cartParam]);
  useEffect(()=>{if(autoCp.current||cpRemoved.current||cp||coupon.trim()||!offers.length||!est.sub)return;
    const save=(o:any)=>{const base=o.product_ids?.length?items.reduce((s,i)=>o.product_ids.includes(i.product_id)?s+priceOf(byId[i.product_id])*i.quantity:s,0):est.sub;
      let v=o.type==='percentage'?base*Number(o.value)/100:Number(o.value);if(o.max_discount)v=Math.min(v,Number(o.max_discount));return Math.min(v||0,base)};
    const best=offers.filter(o=>o.eligible&&o.fits_cart!==false).map(o=>({o,v:save(o)})).filter(x=>x.v>0).sort((a,b)=>b.v-a.v)[0];
    if(!best)return;autoCp.current=true;setCoupon(best.o.code);applyCoupon(best.o.code,true)},[offers,est.sub,cp,coupon,items,byId]);
  function removeCoupon(){cpRemoved.current=true;setCp(null);setCoupon('');setCpMsg('Coupon removed.');try{const d=readDraft();if(d?.coupon){d.coupon='';saveDraft(d)}}catch{}}
  const useOffer=(code:string)=>{setCoupon(code);setShowOffers(false);applyCoupon(code)};
  const copyCode=(code:string)=>{try{navigator.clipboard?.writeText(code)}catch{}setCopied(code);setTimeout(()=>setCopied(''),1500)};
  async function applyCoupon(code?:string,auto=false){const c=(code??coupon).trim().toUpperCase();const prev=cp;setCpMsg('');if(!c)return;if(prev&&prev.code===c){setCpMsg(`${c} is already applied.`);return}setCp(null);try{const r=await fetch(`${API}/coupons/validate?code=${encodeURIComponent(c)}&subtotal=${est.sub}&cart=${cartParam}`,{headers:getToken()?{Authorization:'Bearer '+getToken()}:{}});const j=await r.json();if(!r.ok)throw new Error(j.detail);setCp(j);setCoupon(c);setOther('');const only=j.product_ids?.length?items.filter(i=>j.product_ids.includes(i.product_id)).map(i=>byId[i.product_id]?.name).filter(Boolean):[];setCpMsg(`${auto?'🎉 Best offer applied for you':'Coupon applied'}${only.length&&only.length<new Set(items.map(i=>i.product_id)).size?' on '+[...new Set(only)].join(', ')+' only':''}${j.description?': '+j.description:''}`)}catch(e:any){if(auto){setCoupon('');return}if(prev){setCp(prev);setCoupon(prev.code);setCpMsg(`${c}: ${e.message||'this code does not work'}. Your ${prev.code} offer is still applied.`);return}setCpMsg(e.message||'Invalid coupon')}}
  async function go(e:React.FormEvent){
    e.preventDefault();
    const token=getToken();
    if(thana.length<2){setState({kind:'err',text:'Please select your thana / area.'});document.getElementById('co-thana')?.focus();return}
    track('checkout_submitted',{metadata:{guest:!token}});
    if(!token){ // not logged in: confirm the number by SMS code right here (box on this page), then the order is placed
      if(!validBD(f.phone)){setState({kind:'err',text:'Enter your mobile number as 01XXXXXXXXX (11 digits).'});return}
      saveDraft({f,pay,mp,coupon:cp?.code||coupon});setState({kind:'idle'});setOtp(true);return;
    }
    return placeOrder(token);
  }
  async function placeOrder(token:string){
    setState({kind:'busy'});
    try{
      const r=await postJSON('/orders',{...f,thana,email:f.email||null,shop_name:f.shop_name||null,items,payment_method:pay,coupon_code:cp?.code||null,...fbIds(),event_source_url:location.href.slice(0,500),...(pay==='manual'?{manual_channel:mp.channel,trx_id:mp.trx_id,sender_number:mp.sender_number}:{})},token);
      if(!productId)writeCart([]);
      // Facebook: same event ID as the server's Conversions API event, so the order is counted once
      fbTrack('Purchase',{value:Number(r.pricing?.grand_total)||0,content_ids:[...new Set(items.map(i=>i.product_id))],content_type:'product',num_items:items.reduce((n,i)=>n+i.quantity,0),
        contents:items.map(i=>({id:i.product_id,quantity:i.quantity,item_price:priceOf(byId[i.product_id])}))},r.order_id);
      if(r.paystation?.payment_url){setState({kind:'redirect'});location.href=r.paystation.payment_url;return}
      setState({kind:'ok',order:r});
    }catch(err:any){
      if(/must match your verified account/i.test(err.message))setState({kind:'err',text:`Use the mobile number of your account (${me?.phone||'verified number'}). To order for another number, log out and register that number.`});
      else if(/Authentication|expired/i.test(err.message)){logout();saveDraft({f,pay,mp,coupon});location.href='/login?next='+encodeURIComponent(location.pathname+location.search)}
      else setState({kind:'err',text:err.message});
    }
  }
  if(state.kind==='ok'){const r=state.order;const m=r.manual_payment;const p=r.pricing||{};const tkf=(n:any)=>'৳ '+Math.round(Number(n)||0).toLocaleString('en-IN');
    const online=!m&&r.paystation;const cod=Number(p.cod_due)>0;
    return <div className="panel order-done"><span className="done-ico"><Icon name="check" size={34} stroke={3}/></span><h2>Thank you! Order placed.</h2>
    <p>Your order ID is <b>{r.order_id}</b>. {m?'We are checking your payment now.':online?'Complete the online payment to finish your order.':'Our team will call you to confirm before dispatch.'}</p>
    <p className="od-eta"><Icon name="truck" size={17}/>Delivery in <b>{daysFor(r.district||f.district,settings)} days</b> after we confirm your order{Number(p.cod_due)>0?' · pay the rider when it arrives':''}.</p>
    {m&&<div className="mp-done"><Icon name="checkCircle" size={18}/><span><b>{m.channel_label} payment received for verification</b><br/>TrxID <b>{m.trx_id}</b> · {tkf(m.amount_expected)}{m.is_advance?' advance':''}. Once EMXIN verifies it, your order will be confirmed and handed to the courier. We will SMS you, and you can follow it in My Orders.</span></div>}
    <div className="od-sum">
      {Number(p.payment_discount)>0&&<div className="sum-row good"><span>Advance Payment Discount</span><b>{tkf(p.payment_discount)}</b></div>}
      {m&&<div className="sum-row"><span>Sent by {m.channel_label} <small className="muted">(being verified)</small></span><b>{tkf(m.amount_expected)}</b></div>}
      {online&&<div className="sum-row total"><span>To pay online</span><b>{tkf(p.is_bulk?p.advance_required:p.grand_total)}</b></div>}
      {cod?<div className="sum-row total"><span>Pay on delivery</span><b>{tkf(p.cod_due)}</b></div>:m&&<div className="sum-row good strong"><span>Due on delivery</span><b>৳ 0</b></div>}
    </div>
    {r.paystation&&!r.paystation.payment_url&&<p className="note-warn">{r.paystation.message} You can also pay from <Link href="/account">My Account</Link>.</p>}
    <div className="row-gap"><Link className="btn" href={`/track-order?order_id=${r.order_id}`}>Track order</Link><Link className="btn btn-outline" href="/account">My orders</Link></div></div>}
  if(state.kind==='redirect')return <div className="panel order-done"><span className="spinner"/><h2>Redirecting to secure payment…</h2><p className="muted">Complete the payment with bKash, Nagad, Rocket, Upay, card or internet banking on PayStation.</p></div>;
  if(!items.length)return <div className="empty-state panel"><Icon name="cart" size={40}/><h3>Your cart is empty</h3><Link className="btn" href="/shop">Browse products</Link></div>;
  const logged=!!me;
  const grand=quote?Math.round(quote.grand_total):est.total;const tk=(n:number)=>'৳ '+Math.round(n).toLocaleString('en-IN');
  const dhaka=Number(settings.dhaka_delivery_charge??70),outside=Number(settings.outside_dhaka_delivery_charge??130);
  const wa=waLink(links?.whatsapp,`Hi EMXIN, I want to order: ${items.map(i=>byId[i.product_id]?.name).filter(Boolean).join(', ')}`);const msgr=links?.messenger_url||'https://m.me/emxintechnologies';
  return <><form className="co" onSubmit={go}>
    <div className="co-main">
      {/* phones: what you are buying, the total and why it is safe, before any form */}
      <div className="co-top">
        <div className="co-top-items">{items.map(i=>{const p=byId[i.product_id];const img=p?.images?.[0]||p?.media?.find((m:any)=>m.type!=='video')?.url;
          return <div key={i.product_id+i.frame_color} className="co-top-it"><span className="co-thumb">{img?<img src={img} alt=""/>:<Icon name="glasses" size={20}/>}</span><span><b>{p?.name||'…'}</b><small>{i.frame_color} · Qty {i.quantity}</small></span></div>})}</div>
        <div className="co-top-total"><span>Total{pay==='cod'&&!bulk?' · pay on delivery':''}</span><b>{tk(grand)}</b></div>
        <p className="co-top-eta"><Icon name="truck" size={14}/><span>{f.thana?<>Delivery to {f.district} in <b>{daysFor(f.district,settings)} days</b></>:<>Delivery: Dhaka <b>{dd.dhaka} days</b> · outside Dhaka <b>{dd.outside} days</b></>}</span></p>
        {(quote?quote.coupon_discount:est.c)>0&&<p className="co-top-save"><Icon name="percent" size={14} stroke={2.4}/>Offer applied: you save <b>{tk(quote?quote.coupon_discount:est.c)}</b></p>}
      </div>
      <ul className="co-trust" aria-label="Why order from EMXIN">
        <li><Icon name="truck" size={18}/><span><b>Cash on Delivery</b><small>পণ্য হাতে পেয়ে টাকা দিন</small></span></li>
        <li><Icon name="badgeCheck" size={18}/><span><b>100% Original</b><small>Official EMXIN stock</small></span></li>
        <li><Icon name="phone" size={18}/><span><b>We call to confirm</b><small>Nothing ships before that</small></span></li>
      </ul>
      {welcome&&<p className="note-good big"><Icon name="checkCircle" size={18}/> Welcome{me?.name?`, ${me.name.split(' ')[0]}`:''}! Your account is ready and your details are filled in — review and place your order.</p>}
      {!logged&&<div className="co-guest"><Icon name="user" size={18}/><span><b>No account needed.</b> We SMS a 6-digit code to confirm your number.</span></div>}
      <section className="panel"><h2><span className="step">1</span>Delivery Details <span className="bn">/ ডেলিভারির তথ্য</span></h2><div className="grid-2">
        <label className="qr-field"><span>Full Name <span className="bn">/ নাম</span> <em>*</em></span><input required value={f.customer_name} onChange={e=>setF({...f,customer_name:e.target.value})}/></label>
        <label className="qr-field"><span>Mobile Number <span className="bn">/ মোবাইল নম্বর</span> <em>*</em></span><input required type="tel" placeholder="017XXXXXXXX" value={f.phone} readOnly={logged} onChange={e=>setF({...f,phone:e.target.value})}/>{logged?<small className="muted">Verified account number</small>:<small className="muted">এই নম্বরে ৬ সংখ্যার কোড যাবে, আর আমরা এই নম্বরে ফোন করে অর্ডার নিশ্চিত করব।</small>}</label>
        <label className="qr-field span-2"><span>Address <span className="bn">/ ঠিকানা</span> <em>*</em> <small className="muted">বাসা/ফ্ল্যাট, রোড বা কাছের জায়গা</small></span><input id="co-addr" required minLength={5} maxLength={300} autoComplete="street-address" value={f.address} onChange={e=>setF({...f,address:e.target.value})} placeholder="e.g. House 100, Howlader Mansion, Road 5"/></label>
        <div className="qr-field span-2"><label htmlFor="co-thana">Thana <span className="bn">/ থানা</span> <em>*</em> <small className="muted">কয়েকটা অক্ষর লিখে বেছে নিন</small></label>
          <ThanaPicker inputId="co-thana" thana={f.thana} district={f.district} onPick={(p,done)=>{setF(v=>({...v,...p}));if(done)setTimeout(()=>{if(f.address.trim().length<5)document.getElementById('co-addr')?.focus();else document.getElementById('co-pay')?.scrollIntoView({behavior:'smooth',block:'start'})},60)}}/>
          <small className="muted">{f.thana?`Delivery to ${f.district}: ${tk(f.district.toLowerCase()==='dhaka'?dhaka:outside)} · ${daysFor(f.district,settings)} days`:`Delivery: ${tk(dhaka)} Dhaka (${dd.dhaka} days) · ${tk(outside)} outside Dhaka (${dd.outside} days)`}</small></div>
        {showEmail||f.email?<label className="qr-field"><span>Email <span className="bn">/ ইমেইল</span> <small className="muted">(optional)</small></span><input type="email" value={f.email} onChange={e=>setF({...f,email:e.target.value})}/></label>
          :<button type="button" className="co-addmail" onClick={()=>setShowEmail(true)}>+ Email / ইমেইল (optional)</button>}
        {(bulk||f.dealer_opt_in)&&<label className="qr-field span-2"><span>Shop / Business Name <em>*</em></span><input required value={f.shop_name} onChange={e=>setF({...f,shop_name:e.target.value})}/></label>}
      </div></section>
      <section className="panel" id="co-pay"><h2><span className="step">2</span>Payment Method <span className="bn">/ পেমেন্ট</span></h2><div className="pay-opts">
        {!bulk&&<label className={'pay-opt cod'+(pay==='cod'?' on':'')}><input type="radio" name="pay" checked={pay==='cod'} onChange={()=>setPay('cod')}/><Icon name="truck" size={26}/><span><b>Cash on Delivery</b><small>পণ্য হাতে পেয়ে টাকা দিন · pay the rider when the parcel arrives</small>{digSave>0&&<strong className="pay-total">মোট {tk(codTotal)}</strong>}</span><em className="pop">MOST CHOSEN</em></label>}
        {chans.length>0&&<label className={'pay-opt'+(pay==='manual'?' on':'')}><input type="radio" name="pay" checked={pay==='manual'} onChange={()=>setPay('manual')}/><Icon name="phone" size={26}/><span><b>Pay now by bKash / Nagad {bulk&&<small className="muted">· {settings.bulk_advance_percent??50}% advance</small>}</b><small>Send Money করে TrxID দিন</small>{digSave>0&&<><strong className="pay-total good">মোট {tk(digTotal)}</strong><span className="pay-win">💰 আগে পেমেন্টে <b>{tk(digSave)}</b> বেশি ছাড়!</span></>}</span>{digSave>0?null:<em className="save">SAVE {pct}%</em>}</label>}
        {pay==='manual'&&<div className="mp-box">
          {chans.length>1&&<div className="mp-tabs">{chans.map(k=><button type="button" key={k} className={'mp-tab '+k+(mp.channel===k?' on':'')} onClick={()=>setMp({...mp,channel:k})}>{k==='bkash'?'bKash':'Nagad'}</button>)}</div>}
          <ol className="mp-steps">
            <li>Open the <b>{chLabel}</b> app → <b>Send Money</b></li>
            <li>Send to <button type="button" className="mp-copy" onClick={()=>copy(acc.number)} title="Copy number"><b>{acc.number}</b><Icon name="copy" size={14}/></button> <small className="muted">({chLabel} {acc.account_type||'personal'})</small></li>
            <li>Amount <button type="button" className="mp-copy amt" onClick={()=>copy(String(sendAmt))} title="Copy amount"><b>৳ {sendAmt.toLocaleString('en-IN')}</b><Icon name="copy" size={14}/></button>{bulk&&<small className="muted"> ({settings.bulk_advance_percent??50}% advance — the rest is paid on delivery)</small>}</li>
            <li>Enter the <b>TrxID</b> from the {chLabel} message and your {chLabel} number below</li>
          </ol>
          <div className="grid-2">
            <label className="qr-field"><span>Transaction ID (TrxID) <em>*</em></span><input required value={mp.trx_id} onChange={e=>setMp({...mp,trx_id:e.target.value.toUpperCase().replace(/\s/g,'')})} placeholder="e.g. 9KX7A2B1QZ" autoComplete="off"/></label>
            <label className="qr-field"><span>Sent from ({chLabel} number) <em>*</em></span><input required type="tel" value={mp.sender_number} onChange={e=>setMp({...mp,sender_number:e.target.value})} placeholder="017XXXXXXXX"/></label>
          </div>
          <small className="muted">Please send the exact amount. No separate save needed — the TrxID is sent with your order when you tap Place Order below{logged?'':' (it stays filled in while you confirm your number)'}. EMXIN verifies it, then confirms your order and sends it to the courier.</small>
        </div>}
        {psOn&&<label className={'pay-opt'+(pay==='paystation'?' on':'')}><input type="radio" name="pay" checked={pay==='paystation'} onChange={()=>setPay('paystation')}/><Icon name="lockCard" size={26}/><span><b>Digital Payment {bulk&&<small className="muted">· {settings.bulk_advance_percent??50}% advance</small>}</b><small>Secure checkout by PayStation</small><PayMethods small/></span><em className="save">SAVE {pct}%</em></label>}
        {(pay==='paystation'||pay==='manual')&&<div className="save-box"><Icon name="percent" size={18} stroke={2.4}/><span>You save <b>৳ {(quote?Math.round(quote.payment_discount):est.saving).toLocaleString('en-IN')}</b> with the <b>Advance Payment Discount</b>: {pct}% off the product price (not delivery) whenever you pay before delivery.</span></div>}
      </div>
        {bulk&&<p className="note-good"><Icon name="info" size={15}/> Bulk order ({threshold}+ pcs): pay {settings.bulk_advance_percent??50}% advance by bKash / Nagad; the rest is paid on delivery after EMXIN confirms. Dealer discount is applied by EMXIN on confirmation.</p>}
        {bulk?<label className="co-dealer on"><input type="checkbox" checked={f.dealer_opt_in} onChange={e=>setF({...f,dealer_opt_in:e.target.checked})}/><span><b>I am an EMXIN dealer / I want dealer pricing</b><small>Approved dealers get {(settings.dealer_tiers||[5])[0]}%–{(settings.dealer_tiers||[5,8,12,15]).slice(-1)[0]}% off bulk orders. Not a dealer yet? Tick this and EMXIN will contact you.</small></span></label>
        :<Link className="co-dealer" href="/dealer"><Icon name="handshake" size={22}/><span><b>Buying for your shop?</b><small>Order {threshold}+ pcs as an EMXIN dealer and save {(settings.dealer_tiers||[5])[0]}%–{(settings.dealer_tiers||[5,8,12,15]).slice(-1)[0]}%. Already a dealer? Just order {threshold}+ pcs.</small></span><Icon name="arrowRight" size={16}/></Link>}
      </section>
    </div>
    <aside className="panel co-sum"><h3>Order Summary <span className="bn">/ অর্ডারের হিসাব</span></h3>
      <div className="co-items">{items.map((i,k)=>{const p=byId[i.product_id];const img=p?.images?.[0]||p?.media?.find((m:any)=>m.type!=='video')?.url;const max=Math.max(1,(Number(p?.stock)||99)-items.reduce((n,x,j)=>j!==k&&x.product_id===i.product_id?n+x.quantity:n,0));
        return <div className="co-item2" key={i.product_id+i.frame_color}>
          <span className="co-thumb">{img?<img src={img} alt=""/>:<Icon name="glasses" size={22}/>}</span>
          <div className="co-info"><b>{p?.name||'…'}</b><small>{i.frame_color} · ৳ {priceOf(p).toLocaleString('en-IN')} each</small>
            <div className="co-qty" role="group" aria-label={`Quantity for ${p?.name||'item'}`}>
              <button type="button" aria-label="Less" disabled={i.quantity<=1} onClick={()=>changeQty(k,i.quantity-1)}>−</button><span>{i.quantity}</span>
              <button type="button" aria-label="More" disabled={i.quantity>=max} onClick={()=>changeQty(k,i.quantity+1)}>+</button>
              <button type="button" className="co-rm" aria-label="Remove" title="Remove" onClick={()=>removeItem(k)}><Icon name="trash" size={15}/></button></div></div>
          <b className="co-line">৳ {(priceOf(p)*i.quantity).toLocaleString('en-IN')}</b></div>})}</div>
      {overCap.length>0&&<QtyRule qty={qty} cap={cap} bulk={threshold} dealer={isDealer} names={overCap.map(id=>byId[id]?.name||'this item')}
        onCap={()=>setItems(l=>{const n=toCap(l,cap,overCap);if(!productId)writeCart(n);return n})} onBulk={qs.canBulk?()=>setItems(l=>{const n=toBulk(l,threshold,overCap,qs.stock);if(!productId)writeCart(n);return n}):undefined} short={qs.short} requestHref={qs.requestHref}/>}
      <Link className="co-editcart" href="/cart"><Icon name="cart" size={16}/>Edit cart · add more items<Icon name="arrowRight" size={15}/></Link>
      {!cp&&(()=>{const o=offers.find(x=>x.eligible);return o?<div className="co-offer-hint"><Icon name="percent" size={16} stroke={2.4}/><span>Offer for you: <b>{o.label}</b></span><button type="button" className="btn btn-sm" onClick={()=>useOffer(o.code)}>Apply {o.code}</button></div>:null})()}
      {cp?<div className="cp-on"><Icon name="percent" size={16} stroke={2.4}/><span><b>{cp.code||coupon}</b> applied{(quote?.coupon_discount??est.c)>0&&<> · you save <b>৳ {Math.round(quote?quote.coupon_discount:est.c).toLocaleString('en-IN')}</b></>}</span><button type="button" className="cp-x" onClick={removeCoupon} aria-label="Remove coupon"><Icon name="close" size={14}/>Remove</button></div>
        :null}
      {cp&&<div className="coupon cp-other"><input placeholder="Have another code? Type it here" value={other} onChange={e=>setOther(e.target.value.toUpperCase())} onKeyDown={e=>{if(e.key==='Enter'){e.preventDefault();if(other.trim())applyCoupon(other)}}}/><button type="button" className="btn btn-outline btn-sm" disabled={!other.trim()} onClick={()=>applyCoupon(other)}>Use this</button></div>}
      {cp?null:<div className="coupon"><input placeholder="Coupon code" value={coupon} onChange={e=>setCoupon(e.target.value.toUpperCase())}/><button type="button" className="btn btn-outline btn-sm" onClick={()=>applyCoupon()}>Apply</button></div>}{cpMsg&&<small className={cp&&!/still applied|already applied/.test(cpMsg)?'qr-okline':'qr-warn'}>{cpMsg}</small>}{cp?.product_ids?.length>0&&!items.some(i=>cp.product_ids.includes(i.product_id))&&<small className="qr-warn">Coupon {cp.code} does not work on the products now in your cart. Please remove it.</small>}
      {offers.length>0&&<button type="button" className="co-offers-btn" onClick={()=>setShowOffers(true)}><Icon name="percent" size={15} stroke={2.4}/>View available coupons<em>{offers.length}</em></button>}
      {showOffers&&<div className="co-modal" role="dialog" aria-modal="true" aria-labelledby="offers-title"><button type="button" className="co-modal-bg" aria-label="Close" onClick={()=>setShowOffers(false)}/>
        <div className="co-modal-box"><div className="co-modal-head"><h3 id="offers-title">Available coupons</h3><button type="button" className="co-x" aria-label="Close" onClick={()=>setShowOffers(false)}>×</button></div>
          <p className="muted tiny">Tap <b>Apply</b> to use a coupon on this order, or copy the code.</p>
          <div className="co-offer-list">{offers.map(o=><div key={o.code} className={'co-offer'+(o.eligible?'':' off')}>
            <div className="co-offer-top"><b>{o.label}</b></div>
            {o.description&&<p>{o.description}</p>}
            {o.product_ids?.length>0&&<small className={o.fits_cart?'co-only':'co-short'}>{o.fits_cart?'Works on: ':'Not for the products in your cart. Works on: '}{(o.products||[]).join(', ')}{o.product_ids.length>(o.products||[]).length?'…':''}</small>}
            <small className="muted">{o.min_order>1?`Min. order ৳ ${Math.round(o.min_order).toLocaleString('en-IN')}`:'No minimum'}{o.ends_at?` · valid till ${new Date(new Date(o.ends_at).getTime()-1).toLocaleDateString('en-GB',{timeZone:'UTC'})}`:''}</small>
            {!o.eligible&&o.fits_cart!==false&&<small className="co-short">Add ৳ {Math.round(o.short_by).toLocaleString('en-IN')} more to use this</small>}
            <div className="co-offer-act"><span className="co-code">{o.code}</span><button type="button" className="btn btn-ghost btn-sm" onClick={()=>copyCode(o.code)}>{copied===o.code?'Copied ✓':'Copy'}</button><button type="button" className="btn btn-sm" disabled={!o.eligible} onClick={()=>useOffer(o.code)}>Apply</button></div>
          </div>)}</div></div></div>}
      <div className="sum-row"><span>Subtotal</span><span>৳ {est.sub.toLocaleString('en-IN')}</span></div>
      {quote?.bulk_discount>0&&<div className="sum-row good"><span>Dealer discount</span><span>− ৳ {Math.round(quote.bulk_discount).toLocaleString('en-IN')}</span></div>}
      {(quote?quote.coupon_discount:est.c)>0&&<div className="sum-row good"><span>Coupon {cp?.code&&<small className="sum-note">{cp.code}</small>}<button type="button" className="sum-x" onClick={removeCoupon} title="Remove coupon" aria-label="Remove coupon"><Icon name="close" size={12}/></button></span><span>− ৳ {Math.round(quote?quote.coupon_discount:est.c).toLocaleString('en-IN')}</span></div>}
      {digital&&<div className="sum-row good strong"><span>Advance Payment Discount <small className="sum-note">{pct}% off products · paid before delivery</small></span><span className="sum-amt">− ৳ {(quote?Math.round(quote.payment_discount):est.saving).toLocaleString('en-IN')}</span></div>}
      <div className="sum-row"><span>Delivery ({f.district}) <small className="sum-note">{daysFor(f.district,settings)} days</small></span><span>৳ {est.del}</span></div>
      {quote?.estimated_shipping>0&&<div className="sum-row"><span>Extra shipping (weight)</span><span>৳ {Math.round(quote.estimated_shipping).toLocaleString('en-IN')}</span></div>}
      <div className="sum-row total"><span>Total</span><b>৳ {(quote?Math.round(quote.grand_total):est.total).toLocaleString('en-IN')}</b></div>
      {bulk&&<div className="sum-row"><span>Pay now (advance)</span><b>৳ {(quote?Math.round(quote.advance_required):est.adv).toLocaleString('en-IN')}</b></div>}
      {bulk&&!(quote?.bulk_discount>0)&&<p className="sum-check"><Icon name="checkCircle" size={16}/><span><b>Dealer / bulk discount</b> is added by EMXIN when your order is confirmed. You pay the advance now; the final price can only go down.</span></p>}
      {state.kind==='err'&&<p className="form-err" role="alert">{state.text}</p>}
      {items.filter(i=>byId[i.product_id]?.usage_notice).filter((i,n,a)=>a.findIndex(x=>x.product_id===i.product_id)===n).map(i=><div key={i.product_id} className="use-warn" role="note"><Icon name="info" size={18} stroke={2.4}/><p><b>{byId[i.product_id].name}: দায়িত্বশীল ব্যবহার</b><span>{byId[i.product_id].usage_notice}</span><small>অর্ডার করে আপনি এই শর্তে রাজি হচ্ছেন · By ordering you agree to this.</small></p></div>)}
      <button ref={mainBtn} className="btn btn-lg btn-block" disabled={overCap.length>0||state.kind==='busy'}>{state.kind==='busy'?'অর্ডার হচ্ছে… / Placing order…':pay==='paystation'?<><Icon name="secure" size={19}/>Pay ৳ {sendAmt.toLocaleString('en-IN')} securely</>:<><Icon name="check" size={19}/>অর্ডার করুন · Place Order</>}</button>
      {!logged&&state.kind!=='busy'&&<p className="co-nextstep"><Icon name="phone" size={15}/>পরের ধাপে আপনার মোবাইলে ৬ সংখ্যার কোড যাবে — কোড দিলেই অর্ডার কনফার্ম।</p>}
      {logged&&pay==='manual'&&<p className="co-nextstep">{tk(sendAmt)} {chLabel}-এ পাঠানোর TrxID সহ অর্ডার যাবে।</p>}
      <p className="muted tiny">By placing this order you agree to our <Link href="/terms" target="_blank">Terms</Link>, including that EMXIN may <Link href="/terms#order-cancellation" target="_blank">cancel an order affected by a system error</Link> and refund any payment in full. Nothing is sent to the courier until EMXIN confirms your order.</p>
      <p className="co-help">Question before ordering? {wa&&<><a href={wa} target="_blank" rel="noopener">WhatsApp</a> · </>}<a href={msgr} target="_blank" rel="noopener">Messenger</a>{links?.support_phone&&<> · <a href={'tel:'+links.support_phone}>Call {links.support_phone}</a></>}</p>
    </aside>
    {!otp&&!mainSeen&&state.kind!=='busy'&&<div className="co-sticky" role="region" aria-label="Place order">
      <span><small>{pay==='cod'&&!bulk?'Pay on delivery':'Total'}</small><b>{tk(grand)}</b></span>
      <button className="btn btn-lg" disabled={overCap.length>0}><Icon name="check" size={18}/>অর্ডার করুন</button></div>}
  </form>
    {otp&&<CheckoutOTP phone={f.phone} name={f.customer_name} email={f.email} district={f.district} thana={thana} address={f.address} onClose={()=>setOtp(false)}
      onDone={tok=>{setOtp(false);setWelcome(false);fetch(API+'/customers/me?lite=1',{headers:{Authorization:'Bearer '+tok}}).then(r=>r.ok?r.json():null).then(x=>x&&setMe(x)).catch(()=>{});placeOrder(tok)}}/>}
  </>;
}
