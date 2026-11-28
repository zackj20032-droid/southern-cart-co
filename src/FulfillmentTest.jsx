import React,{useEffect,useState} from 'react';
const cash=n=>Number.isInteger(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not verified';
const labels={awaiting_payment:'Awaiting payment',payment_review:'Payment verification hold',refund_or_dispute_hold:'Refund or dispute hold',risk_review:'Fraud review required',funds_unverified:'Funds not verified',awaiting_stripe_funds:'Awaiting available Stripe funds',funding_method_required:'Stripe funds available — CJ funding not connected',verification_unavailable:'Verification unavailable'};
export default function FulfillmentTest({token}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[starting,setStarting]=useState(''),[simulationError,setSimulationError]=useState('');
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
 async function simulate(sessionId){
  if(starting)return;setStarting(sessionId);setSimulationError('');
  try{
   const r=await fetch('/api/fulfillment-test',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'simulate',sessionId})});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Simulation failed');
   setRefresh(x=>x+1);
  }catch(e){setSimulationError(e.message)}finally{setStarting('')}
 }
 const stages=['submitted','processing','shipped','delivered','on_hold'];
 return <section className="cj-variant-panel" aria-label="Automatic fulfillment sandbox">
 <div className="panel-top"><h3>Automatic fulfillment — sandbox</h3><button type="button" className="btn secondary" onClick={()=>setRefresh(x=>x+1)}>Refresh</button></div>
 <p>Automatic order verification and simulated supplier fulfillment. Real CJ orders and supplier payments remain disabled. Available Stripe balance is not proof of bank deposit.</p>{simulationError&&<p className="error" role="alert">{simulationError}</p>}
 {error?<p role="alert">{error}</p>:!data?<p>Checking Stripe sandbox…</p>:<>
 <p>Payment webhook: {data.webhookConfigured?'Configured (delivery still requires verification)':'Not configured'}</p>
 <div className="metric-grid">{stages.map(stage=><div key={stage}><small>{stage.replace('_',' ')}</small><strong>{data.orders.filter(o=>o.simulation?.stage===stage).length}</strong></div>)}</div>
 {!data.orders.length?<p>No completed test cart payments found for your account.</p>:data.orders.map(o=><div key={o.sessionId} className="cj-quote-result"><strong>{labels[o.status]||o.status}</strong><div>Test order {o.sessionId.slice(-10)} · {new Date(o.created*1000).toLocaleString()}</div><div>Customer total: {cash(o.total)} · Stripe net: {cash(o.net)}</div><div>Funds available date: {o.availableOn?new Date(o.availableOn*1000).toLocaleDateString():'Not verified'}</div><small>Signed payment notification: {o.webhookReceived?'Received':'Not recorded'} · Order record: {o.registered?'Registered':'Not registered yet'}</small>{o.simulation?<div><strong>SIMULATED CJ: {o.simulation.stage.replace('_',' ')}</strong><div>Reference: {o.simulation.reference}</div>{o.simulation.tracking&&<div>Fictional tracking: {o.simulation.tracking}</div>}<small>No real order or shipment exists. Stages advance over three minutes for testing only.</small></div>:['awaiting_stripe_funds','funding_method_required'].includes(o.status)&&<button className="btn secondary" type="button" disabled={!!starting} onClick={()=>simulate(o.sessionId)}>{starting===o.sessionId?'Starting simulation…':'Simulate funding & CJ fulfillment'}</button>}</div>)}
 </>}
 </section>;
}
