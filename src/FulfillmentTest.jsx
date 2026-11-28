import React,{useEffect,useState} from 'react';
const cash=n=>Number.isInteger(n)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100):'Not verified';
const labels={manual_hold:'Manual fulfillment hold',awaiting_payment:'Awaiting payment',payment_review:'Payment verification hold',refund_or_dispute_hold:'Refund or dispute hold',refunded:'Refunded',refund_pending:'Refund pending — fulfillment stopped',partially_refunded:'Partially refunded — fulfillment stopped',dispute_hold:'Disputed — fulfillment stopped',risk_review:'Fraud review required',funds_unverified:'Funds not verified',awaiting_stripe_funds:'Awaiting available Stripe funds',funding_method_required:'Stripe funds available — CJ funding not connected',verification_unavailable:'Verification unavailable',cancellation_hold:'Cancellation requested — fulfillment held'};
function TestEmail({token,sessionId}){
 const [type,setType]=useState('order'),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const options=[['order','Order confirmation'],['payment','Payment confirmation'],['processing','Processing'],['shipped','Shipment'],['delivered','Delivery'],['refund','Refund'],['cancellation','Cancellation']];
 async function send(){
  if(busy)return;
  setBusy(true);setStatus('');
  try{
   const r=await fetch('/api/email-test',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({sessionId,type})});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Email test failed');
   setStatus((j.duplicate?'Already accepted by Resend: ':'Accepted by Resend: ')+j.id+(j.recordWarning?' (receipt marker not saved; check Resend before retrying)':'')+'. Check delivery in your Resend dashboard.');
  }catch(e){setStatus(e.message)}finally{setBusy(false)}
 }
 return <details><summary>Resend notification test</summary><p>Send an example to the configured Resend account email only. This does not change the order or send to customers.</p><label>Notification type <select value={type} disabled={busy} onChange={e=>{setType(e.target.value);setStatus('')}}>{options.map(([v,label])=><option key={v} value={v}>{label}</option>)}</select></label><button type="button" className="btn secondary" disabled={busy} onClick={send}>{busy?'Sending…':'Send test email'}</button>{status&&<p role="status">{status}</p>}</details>
}
export default function FulfillmentTest({token,customerView=false}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[refresh,setRefresh]=useState(0),[starting,setStarting]=useState(''),[simulationError,setSimulationError]=useState(''),[actionNotice,setActionNotice]=useState('');
 useEffect(()=>{
  if(!token)return;
  const controller=new AbortController();let running=false;
  async function load(){if(running)return;running=true;try{
   const r=await fetch('/api/fulfillment-test',{headers:{Authorization:'Bearer '+token},signal:controller.signal});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Order verification failed');
   if(!customerView){for(const o of j.orders.filter(o=>!o.registered||(!o.simulation&&!o.simulationBlock&&['awaiting_stripe_funds','funding_method_required'].includes(o.status))||(o.emails?.configured&&o.emails.due.length)).slice(0,3)){const sync=await fetch('/api/fulfillment-test',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action:'sync',sessionId:o.sessionId}),signal:controller.signal});if(sync.ok){const updated=await sync.json();if(updated.order)j.orders=j.orders.map(item=>item.sessionId===updated.order.sessionId?updated.order:item)}}}
   if(!controller.signal.aborted){setData(j);setError('')}
  }catch(e){if(!controller.signal.aborted){setData(null);setError(e.message)}}finally{running=false}}
  load();const timer=setInterval(load,30000);return()=>{clearInterval(timer);controller.abort()};
 },[token,refresh,customerView]);
 async function simulate(sessionId,action='simulate'){
  if(action==='cancel'&&!window.confirm('Place this simulated order on cancellation hold?'))return;
  if(action==='refund'&&!window.confirm('Issue a full Stripe TEST refund? No real money will move.'))return;
  let reason='';if(['hold','release','retry'].includes(action)){reason=window.prompt('Enter the reason for this sandbox '+action+' (required for audit history).')?.trim()||'';if(reason.length<3)return;}
  if(starting)return;setStarting(sessionId);setSimulationError('');setActionNotice('');
  try{
   const r=await fetch('/api/fulfillment-test',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({action,sessionId,confirm:true,reason})});
   const j=await r.json();if(!r.ok)throw Error(j.error||'Simulation failed');
   if(j.order)setData(old=>old?{...old,orders:old.orders.map(o=>o.sessionId===j.order.sessionId?j.order:o)}:old);
   setActionNotice(action==='refund'?(j.order?.status==='refunded'?'Refund successful — '+cash(j.order.refundAmount)+' returned in Stripe sandbox.':j.order?.status==='refund_pending'?'Refund submitted. Waiting for Stripe confirmation.':'Refund status: '+(labels[j.order?.status]||j.refundStatus||'Check Stripe')):action==='cancel'?'Test fulfillment cancellation requested.':action==='hold'?'Manual hold recorded.':action==='release'?'Manual hold released; safety checks still apply.':action==='retry'?'Reconciliation retried; check order status.':'Simulation started.');
   setRefresh(x=>x+1);
  }catch(e){setSimulationError(e.message)}finally{setStarting('')}
 }
 const stages=['submitted','processing','shipped','delivered','on_hold','refunded'];
 const refundHeld=['refund_or_dispute_hold','refunded','refund_pending','partially_refunded','dispute_hold'];
 return <section className="cj-variant-panel" aria-label="Automatic fulfillment sandbox">
 <div className="panel-top"><h3>{customerView?'My sandbox orders':'Automatic fulfillment — sandbox'}</h3><button type="button" className="btn secondary" onClick={()=>setRefresh(x=>x+1)}>Refresh</button></div>
 <p>Automatic order verification and simulated supplier fulfillment. Real CJ orders and supplier payments remain disabled. Available Stripe balance is not proof of bank deposit.</p>{simulationError&&<p className="error" role="alert">{simulationError}</p>}{actionNotice&&<p role="status" aria-live="polite"><strong>{actionNotice}</strong></p>}
 {error?<p role="alert">{error}</p>:!data?<p>Checking Stripe sandbox…</p>:<>
 <p>Payment webhook: {data.webhookConfigured?'Configured (delivery still requires verification)':'Not configured'}</p>
 {!customerView&&<div className="metric-grid">{stages.map(stage=><div key={stage}><small>{stage.replace('_',' ')}</small><strong>{data.orders.filter(o=>stage==='refunded'?o.status==='refunded':o.status!=='refunded'&&o.simulation?.stage===stage).length}</strong></div>)}</div>}
 {!data.orders.length?<p>No completed test cart payments found for your account.</p>:data.orders.map(o=><div key={o.sessionId} className="cj-quote-result"><strong>{labels[o.status]||o.status}</strong><div>Test order {o.sessionId.slice(-10)} · {new Date(o.created*1000).toLocaleString()}</div><div>Customer total: {cash(o.total)}{!customerView&&' · Stripe net: '+cash(o.net)}</div>{Number.isInteger(o.refundAmount)&&o.refundAmount>0&&<div><strong>Refunded: {cash(o.refundAmount)}</strong></div>}{Number.isInteger(o.refundPendingAmount)&&o.refundPendingAmount>0&&<div>Refund pending: {cash(o.refundPendingAmount)}</div>}{o.items?.map((item,i)=><div key={i}>{item.quantity} × {item.name} · {cash(item.amount)}</div>)}{!customerView&&<div>Funds available date: {o.availableOn?new Date(o.availableOn*1000).toLocaleDateString():'Not verified'}</div>}<small>Signed payment notification: {o.webhookReceived?'Received':'Not recorded'} · Order record: {o.registered?'Registered':'Not registered yet'}</small>{!customerView&&!o.simulation&&o.simulationBlock&&<div className="notice">Simulation hold: {o.simulationBlock}</div>}{o.simulation?<div><strong>SIMULATED CJ: {o.status==='refunded'?'stopped — refunded':o.simulation.stage.replace('_',' ')}</strong><div>Reference: {o.simulation.reference}</div>{o.simulation.tracking&&<div>Fictional tracking: {o.simulation.tracking}</div>}<small>No real order or shipment exists. Stages advance over three minutes for testing only.</small></div>:!customerView&&['awaiting_stripe_funds','funding_method_required'].includes(o.status)&&<button className="btn secondary" type="button" disabled={!!starting} onClick={()=>simulate(o.sessionId)}>{starting===o.sessionId?'Starting simulation…':'Simulate funding & CJ fulfillment'}</button>}{o.confirmation&&<details><summary>Order confirmation (email preview only)</summary><p>{o.confirmation.subject}</p><p>{o.confirmation.body}</p><p>Order total: {cash(o.total)}</p></details>}{!customerView&&o.emails&&<details open><summary>Automatic email notifications</summary>{o.emails.enabled?<><p>{o.emails.configured?'Enabled for this new sandbox order.':'Resend configuration missing.'}</p><div>Accepted by Resend: {o.emails.accepted.length?o.emails.accepted.join(', '):'None yet'}</div><div>Due / awaiting retry: {o.emails.due.length?o.emails.due.join(', '):'None'}</div><small>Accepted means Resend received the request, not confirmed inbox delivery. Stage emails reconcile in the background; delivery may take several scheduler runs.</small></>:<p>Automatic emails are disabled for this order or by business settings.</p>}</details>}{!customerView&&<TestEmail token={token} sessionId={o.sessionId}/>}{!customerView&&<div className="dash-actions">{['awaiting_stripe_funds','funding_method_required'].includes(o.status)&&<button type="button" className="btn secondary" disabled={!!starting} onClick={()=>simulate(o.sessionId,'hold')}>Place on hold</button>}{o.status==='manual_hold'&&<button type="button" className="btn secondary" disabled={!!starting} onClick={()=>simulate(o.sessionId,'release')}>Release manual hold</button>}{['awaiting_stripe_funds','funding_method_required','refunded','cancellation_hold'].includes(o.status)&&<button type="button" className="btn secondary" disabled={!!starting} onClick={()=>simulate(o.sessionId,'retry')}>Retry reconciliation</button>}<button type="button" className="btn secondary" disabled={!!starting||[...refundHeld,'cancellation_hold'].includes(o.status)} onClick={()=>simulate(o.sessionId,'cancel')}>Cancel test fulfillment</button><button type="button" className="btn secondary" disabled={!!starting||refundHeld.includes(o.status)} onClick={()=>simulate(o.sessionId,'refund')}>Issue test refund</button></div>}</div>)}
 </>}
 </section>;
}
