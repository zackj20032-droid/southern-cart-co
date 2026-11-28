import React,{useEffect,useState} from 'react';
const cash=n=>Number.isInteger(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not verified';
const labels={awaiting_payment:'Awaiting payment',payment_review:'Payment verification hold',refund_or_dispute_hold:'Refund or dispute hold',risk_review:'Fraud review required',funds_unverified:'Funds not verified',awaiting_stripe_funds:'Awaiting available Stripe funds',funding_method_required:'Stripe funds available — CJ funding not connected',verification_unavailable:'Verification unavailable'};
export default function FulfillmentTest({token}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0);
 useEffect(()=>{
  if(!token)return;
  const controller=new AbortController();let running=false;
  async function load(){if(running)return;running=true;try{
   const r=await fetch('/api/fulfillment-test',{headers:{Authorization:'Bearer '+token},signal:controller.signal});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Order verification failed');
   if(!controller.signal.aborted){setData(j);setError('')}
  }catch(e){if(!controller.signal.aborted){setData(null);setError(e.message)}}finally{running=false}}
  load();const timer=setInterval(load,30000);return()=>{clearInterval(timer);controller.abort()};
 },[token,refresh]);
 return <section className="cj-variant-panel" aria-label="Automatic fulfillment sandbox">
 <div className="panel-top"><h3>Automatic fulfillment — sandbox</h3><button type="button" className="btn secondary" onClick={()=>setRefresh(x=>x+1)}>Refresh</button></div>
 <p>Automatically checks recent completed Stripe test cart payments while this dashboard is open. Real CJ orders and supplier charges are blocked. Available Stripe balance is not proof of bank deposit.</p>
 {error?<p role="alert">{error}</p>:!data?<p>Checking Stripe sandbox…</p>:<>
 <p>Payment webhook: {data.webhookConfigured?'Configured (delivery still requires verification)':'Not configured'}</p>
 {!data.orders.length?<p>No completed test cart payments found for your account.</p>:data.orders.map(o=><div key={o.sessionId} className="cj-quote-result"><strong>{labels[o.status]||o.status}</strong><div>Test order {o.sessionId.slice(-10)} · {new Date(o.created*1000).toLocaleString()}</div><div>Customer total: {cash(o.total)} · Stripe net: {cash(o.net)}</div><div>Funds available date: {o.availableOn?new Date(o.availableOn*1000).toLocaleDateString():'Not verified'}</div><small>Signed payment notification: {o.webhookReceived?'Received':'Not recorded'}</small></div>)}
 </>}
 </section>;
}
