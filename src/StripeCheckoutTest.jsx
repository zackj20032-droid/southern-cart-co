import React,{useEffect,useRef,useState} from 'react';
const appearance={theme:'stripe',labels:'auto',inputs:'spaced',variables:{borderRadius:'4px',colorBackground:'#ffffff',colorDanger:'#df1b41',colorPrimary:'#0570de',colorSuccess:'#00c853',colorText:'#30313d',fontFamily:'default',fontSizeBase:'16px',spacingUnit:'4px'}};
const cash=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n);
function addressKey(address){
 if(!address||address.country!=='US'||!address.line1||!address.city||!address.state||!/^\d{5}(?:-\d{4})?$/.test(address.postal_code||''))return '';
 return JSON.stringify([address.country,address.line1,address.line2||'',address.city,address.state,address.postal_code]);
}
function EmbeddedForm({token,request}){
 const target=useRef(null),[error,setError]=useState(''),[status,setStatus]=useState('Loading Stripe sandbox…'),[quote,setQuote]=useState(null);
 const isCart=request.action==='cart';
 useEffect(()=>{
  const controller=new AbortController();let disposed=false,form,confirming=false,actions,sessionId,quotedAddress='',observedAddress='',updating=false;
  const post=async body=>{
   const response=await fetch('/api/create-checkout-session',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:controller.signal});
   const j=await response.json();if(!response.ok)throw Error(j.error||'Checkout unavailable');return j;
  };
  async function refresh(address,force=false){
   const key=addressKey(address);
   if(!key)throw Error('Complete your US delivery address first.');
   if(updating)throw Error('Delivery quote is updating. Try again.');
   if(!force&&quotedAddress===key)return {changed:false};
   updating=true;quotedAddress='';setError('');setStatus('Checking current CJ shipping…');
   let update;
   try{
    const result=await actions.runServerUpdate(async()=>{update=await post({action:'shipping',sessionId,address});});
    if(result.type!=='success'||!update)throw Error(result.error?.message||'Shipping update failed');
    if(disposed)return {changed:true};
    setQuote(q=>({...q,shipping:update.shipping,subtotal:update.subtotal,zip:update.zip}));
    if(observedAddress!==key){setStatus('Delivery address changed. Review your address again.');throw Error('Delivery address changed. Try again.');}
    quotedAddress=key;setStatus('CJ delivery verified. Review the total before paying.');
    return update;
   }finally{updating=false;}
  }
  async function mount(){
   try{
    const key=import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY||'';
    if(!key.startsWith('pk_test_'))throw Error('Configure a sandbox publishable key');
    if(typeof window.Stripe!=='function')throw Error('Stripe.js did not load.');
    const json=await post(request);if(disposed)return;
    sessionId=json.session_id;setQuote(json.quote);
    const stripe=window.Stripe(key);
    const checkout=stripe.initCheckoutFormSdk({clientSecret:Promise.resolve(json.client_secret),appearance});
    form=checkout.createForm({layout:'expanded',...(isCart?{expressCheckout:{paymentMethods:{applePay:'never',googlePay:'never',link:'never'}}}:{})});
    const result=await checkout.loadActions();if(disposed)return;
    if(result.type!=='success')throw Error('Stripe could not initialize checkout actions');
    actions=result.actions;
    if(isCart)checkout.on('change',session=>{
     if(disposed)return;
     const address=session.shippingAddress?.address;
     observedAddress=addressKey(address);
     if(!observedAddress){quotedAddress='';return;}
     if(observedAddress===quotedAddress||updating||confirming)return;
     refresh(address).catch(e=>{if(!disposed){setStatus('Delivery not verified. Payment is blocked.');setError(e.message);}});
    });
    form.on('confirm',async event=>{
     if(disposed||confirming)return;
     if(updating){setError('Please wait for the delivery quote before paying.');return;}
     confirming=true;setError('');
     try{
      if(isCart){
       const address=actions.getSession().shippingAddress?.address;
       observedAddress=addressKey(address);
       const update=await refresh(address,true);
       if(disposed)return;
       if(update.changed){setError('Shipping changed. Review your updated total, then tap Pay again.');return;}
       if(quotedAddress!==addressKey(actions.getSession().shippingAddress?.address))throw Error('Address changed. Review delivery before paying.');
      }
      const confirmation=await actions.confirm({formConfirmEvent:event});
      if(!disposed&&confirmation?.type==='error')setError(confirmation.error?.message||'Payment confirmation failed');
      else if(!disposed)setStatus('Sandbox payment submitted. No store order or CJ fulfillment was created.');
     }catch(e){if(!disposed){setError(e.message||'Payment confirmation failed');setStatus('Payment not confirmed. Review checkout.');}}
     finally{confirming=false;}
    });
    form.mount(target.current);
    setStatus(isCart?'Enter the delivery address to verify shipping. Sandbox only.':'Sandbox only — use Stripe test cards.');
   }catch(e){if(!disposed){setStatus('');setError(e.message||'Checkout could not load');}}
  }
  mount();
  return()=>{disposed=true;controller.abort();try{if(form?.destroy)form.destroy();else form?.unmount?.();}catch{}};
 },[token,request,isCart]);
 return <><p role="status">{status}</p>{quote&&<div className="quote-receipt"><div><span>Merchandise</span><b>{cash(quote.subtotal)}</b></div><div><span>Delivery to {quote.zip}</span><b>{cash(quote.shipping)}</b></div><div><strong>Before sales tax</strong><strong>{cash(quote.subtotal+quote.shipping)}</strong></div></div>}{error&&<p className="error" role="alert">{error}</p>}<div id="checkout-form" ref={target}/></>;
}
export default function StripeCheckoutTest({token,items=[],zip=''}) {
 const [request,setRequest]=useState(null),panel=useRef(null);
 const fingerprint=JSON.stringify(items);
 useEffect(()=>{setRequest(null)},[fingerprint,zip]);
 useEffect(()=>{if(request)panel.current?.scrollIntoView({block:'start',behavior:'auto'})},[request]);
 if(!token||import.meta.env.VITE_STRIPE_CHECKOUT_TEST_ENABLED!=='true')return null;
 return <section ref={panel} className={request?'stripe-test-panel stripe-test-open':'stripe-test-panel'} aria-label="Administrator Stripe sandbox">
  <p>Administrator sandbox only. Cart tests include live CJ quotes but do not create or submit orders.</p>
  {request?<button type="button" className="btn secondary full" onClick={()=>setRequest(null)}>Close Stripe test</button>:<>
   <button type="button" className="btn primary full" disabled={!items.length||!/^\d{5}$/.test(zip)} onClick={()=>setRequest({action:'cart',items:JSON.parse(fingerprint),zip})}>Test cart checkout with delivery</button>
   {(!items.length||!/^\d{5}$/.test(zip))&&<p>Add a CJ product to your bag and enter a valid US delivery ZIP above.</p>}
   <button type="button" className="btn secondary full" onClick={()=>setRequest({action:'sample'})}>Test $10 sample (no delivery)</button>
  </>}
  {request&&<EmbeddedForm token={token} request={request}/>}
 </section>;
}
