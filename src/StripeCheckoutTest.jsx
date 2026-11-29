import React,{useEffect,useRef,useState} from 'react';
const appearance={theme:'stripe',labels:'auto',inputs:'spaced',variables:{borderRadius:'4px',colorBackground:'#ffffff',colorDanger:'#df1b41',colorPrimary:'#0570de',colorSuccess:'#00c853',colorText:'#30313d',fontFamily:'default',fontSizeBase:'16px',spacingUnit:'4px'}};
const cash=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n);
function addressKey(address){
 if(!address||address.country!=='US'||!address.line1||!address.city||!address.state||!/^\d{5}(?:-\d{4})?$/.test(address.postal_code||''))return '';
 return JSON.stringify([address.country,address.line1,address.line2||'',address.city,address.state,address.postal_code]);
}
function EmbeddedForm({token,request}){
 const target=useRef(null),[error,setError]=useState(''),[status,setStatus]=useState('Loading Stripe sandbox…'),[quote,setQuote]=useState(null),[stripeTotal,setStripeTotal]=useState('');
 const isCart=request.action==='cart';
 useEffect(()=>{
  const controller=new AbortController();let disposed=false,form,confirming=false,actions,sessionId,quotedAddress='',observedAddress='',observedDetails=null,updating=false,verifiedAt=0;
  const post=async body=>{
   const response=await fetch('/api/create-checkout-session',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(body),signal:controller.signal});
   const j=await response.json();if(!response.ok)throw Error(j.error||'Checkout unavailable');return j;
  };
  async function refresh(address,force=false){
   const key=addressKey(address);
   if(!key)throw Error('Complete your US delivery address first.');
   if(updating)throw Error('Delivery quote is updating. Try again.');
   if(!force&&quotedAddress===key&&Date.now()-verifiedAt<60000)return {changed:false};
   updating=true;quotedAddress='';setError('');setStatus('Checking current CJ shipping…');
   let update;
   try{
    const result=await actions.runServerUpdate(async()=>{update=await post({action:'shipping',sessionId,address});return {type:'object',value:update};});
    if(result.type!=='success'||!update)throw Error(result.error?.message||'Shipping update failed');
    if(disposed)return {changed:true};
    setQuote(q=>({...q,shipping:update.shipping,subtotal:update.subtotal,zip:update.zip}));
    if(observedAddress!==key){setStatus('Delivery address changed. Review your address again.');throw Error('Delivery address changed. Try again.');}
    quotedAddress=key;verifiedAt=Date.now();showTotal(actions.getSession());setStatus('CJ delivery verified. Review the total before paying.');
    return update;
   }finally{updating=false;}
  }
  function showTotal(session){const amount=session?.total?.total?.amount;if(amount!=null&&!disposed)setStripeTotal(String(amount));}
  async function mount(){
   try{
    const key=import.meta.env.VITE_STRIPE_PUBLISHABLE_KEY||'';
    if(!key.startsWith('pk_test_'))throw Error('Configure a sandbox publishable key');
    if(typeof window.Stripe!=='function')throw Error('Stripe.js did not load.');
    const json=await post(request);if(disposed)return;
    sessionId=json.session_id;setQuote(json.quote);
    const stripe=window.Stripe(key);
    const checkout=await stripe.initCheckoutFormSdk({clientSecret:json.client_secret,appearance});
    form=checkout.createForm({layout:'expanded',...(isCart?{expressCheckout:{paymentMethods:{applePay:'never',googlePay:'never',link:'never'}}}:{})});
    const result=await checkout.loadActions();if(disposed)return;
    if(result.type!=='success')throw Error('Stripe could not initialize checkout actions');
    actions=result.actions;
    showTotal(actions.getSession());
    form.on('change',event=>{
     if(disposed)return;
     showTotal(actions.getSession());
     if(!isCart)return;
     const details=event?.value?.shippingAddress;
     const address=details?.address||details;
     if(event?.status?.shippingAddress?.complete!==true||!addressKey(address)){observedAddress='';observedDetails=null;quotedAddress='';return;}
     observedAddress=addressKey(address);observedDetails=address;
     if(observedAddress===quotedAddress||updating||confirming)return;
     refresh(address).catch(e=>{if(!disposed){setStatus('Delivery not verified. Payment is blocked.');setError(e.message);}});
    });
    form.on('confirm',async event=>{
     if(disposed||confirming)return;
     if(updating){setError('Please wait for the delivery quote before paying.');return;}
     confirming=true;setError('');
     try{
      if(isCart){
       const address=observedDetails;
       if(!address||!observedAddress)throw Error('Complete your shipping address first.');
       if(quotedAddress!==observedAddress||Date.now()-verifiedAt>=60000){
        const update=await refresh(address,true);
        if(update.changed){setStatus('Delivery quote updated. Review the total, then tap Pay again.');setError('Shipping details changed. Tap Pay again to approve the updated total.');return;}
       }
      }
      showTotal(actions.getSession());
      setStatus('Submitting sandbox payment…');
      const confirmation=await actions.confirm({formConfirmEvent:event,redirect:'if_required'});
      if(!disposed&&confirmation?.type==='error')setError(confirmation.error?.message||'Payment confirmation failed');
      else if(!disposed){setStatus('Sandbox payment submitted. Check the admin fulfillment dashboard for verified payment status.');if(isCart){try{await fetch('/api/fulfillment-test',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'sync',sessionId}),signal:controller.signal});}catch{/* Payment registration also reconciles from the dashboard or signed webhook. */}}}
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
 return <><p role="status">{status}</p>{stripeTotal&&<p><strong>Stripe total: {stripeTotal}</strong></p>}{quote&&<div className="quote-receipt">{quote.promotion&&<div><span>{quote.promotion.code} ({quote.promotion.percent}% off merchandise)</span><b>−{cash(quote.discount)}</b></div>}<div><span>Merchandise</span><b>{cash(quote.subtotal)}</b></div><div><span>Delivery to {quote.zip}</span><b>{cash(quote.shipping)}</b></div><div><strong>Before sales tax</strong><strong>{cash(quote.subtotal+quote.shipping)}</strong></div></div>}{error&&<p className="error" role="alert">{error}</p>}<div id="checkout-form" ref={target}/><p role="status" aria-live="polite">{status}</p>{error&&<p className="error" role="alert">{error}</p>}</>;
}
export default function StripeCheckoutTest({token,items=[],zip=''}) {
 const [request,setRequest]=useState(null),[promoCode,setPromoCode]=useState(''),[recoveryOptIn,setRecoveryOptIn]=useState(false),panel=useRef(null);
 const fingerprint=JSON.stringify(items);
 useEffect(()=>{setRequest(null)},[fingerprint,zip]);
 useEffect(()=>{if(request)panel.current?.scrollIntoView({block:'start',behavior:'auto'})},[request]);
 if(!token||import.meta.env.VITE_STRIPE_CHECKOUT_TEST_ENABLED!=='true')return null;
 return <section ref={panel} className={request?'stripe-test-panel stripe-test-open':'stripe-test-panel'} aria-label="Administrator Stripe sandbox">
  <p>Administrator sandbox only. Cart tests use live CJ inventory and shipping quotes. Eligible paid test orders can be submitted to CJ in sandbox mode. No real supplier payment or shipment is initiated.</p>
  {request?<button type="button" className="btn secondary full" onClick={()=>setRequest(null)}>Close Stripe test</button>:<>
   <label>Sandbox promotion code (optional)<input maxLength={24} value={promoCode} onChange={e=>setPromoCode(e.target.value.toUpperCase())} placeholder="TEST10"/></label>
   <label><input type="checkbox" checked={recoveryOptIn} onChange={e=>setRecoveryOptIn(e.target.checked)}/> Opt in to one sandbox checkout reminder (configured test inbox only)</label>
   <button type="button" className="btn primary full" disabled={!items.length||!/^\d{5}$/.test(zip)} onClick={()=>setRequest({action:'cart',items:JSON.parse(fingerprint),zip,promoCode:promoCode.trim(),recoveryOptIn})}>Test cart checkout with delivery</button>
   {(!items.length||!/^\d{5}$/.test(zip))&&<p>Add a CJ product to your bag and enter a valid US delivery ZIP above.</p>}
   <button type="button" className="btn secondary full" onClick={()=>setRequest({action:'sample'})}>Test $10 sample (no delivery)</button>
  </>}
  {request&&<EmbeddedForm token={token} request={request}/>}
 </section>;
}
