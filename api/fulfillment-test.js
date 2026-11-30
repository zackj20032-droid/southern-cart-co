import Stripe from 'stripe';
import {createHash} from 'node:crypto';
import {requireAdminSession,fail} from './_lib/admin.js';
import {emailState,sendDueEmails} from './_lib/order-notifications.js';
import {readDelivery,buildDeliveryPayloads} from './_lib/delivery-payload.js';
import {checkSupplier} from './_lib/supplier-guard.js';
import {cjProgress,readVerifiedCjOrder,snapshot} from './_lib/cj-progress.js';
import {businessSettings,simulationGate} from './_lib/business-settings.js';

// Sandbox only. Never creates CJ orders, payouts, charges or wallet transfers.
export const config={api:{bodyParser:false}};
const testStripe=()=>new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia'});
const allowed=()=>process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'&&/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'');
const cents=n=>Number.isInteger(n)?n:null;
export async function inspect(stripe,s){
 const base={sessionId:s.id,created:s.created,total:cents(s.amount_total),tax:cents(s.total_details?.amount_tax),shipping:cents(s.total_details?.amount_shipping),status:'awaiting_payment',net:null,availableOn:null,webhookReceived:s.metadata?.fulfillment_test_received==='true'};
 if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid'||!s.payment_intent)return base;
 const id=typeof s.payment_intent==='string'?s.payment_intent:s.payment_intent.id;
 const pi=await stripe.paymentIntents.retrieve(id,{expand:['latest_charge.balance_transaction']});
 const c=pi.latest_charge;
 if(pi.livemode!==false||pi.status!=='succeeded'||!c||typeof c==='string'||!c.paid||!c.captured||pi.amount_received!==s.amount_total||pi.currency!=='usd')return {...base,status:'payment_review'};
 base.paymentVerified=true;
 // Checkout sessions remain "paid" after a refund. Read refunds and charge instead.
 const refunds=await stripe.refunds.list({charge:c.id,limit:100});
 const succeeded=refunds.data.filter(r=>r.status==='succeeded').reduce((n,r)=>n+r.amount,0);
 const pending=refunds.data.filter(r=>['pending','requires_action'].includes(r.status)).reduce((n,r)=>n+r.amount,0);
 const refundedAmount=Math.max(succeeded,Number(c.amount_refunded)||0);
 const refundInfo={refundAmount:succeeded,refundPendingAmount:pending,chargeRefundedAmount:refundedAmount};
 if(succeeded>=pi.amount_received||(!pending&&c.refunded&&refundedAmount>=pi.amount_received))return {...base,...refundInfo,refundAmount:Math.max(succeeded,refundedAmount),status:'refunded'};
 if(pending>0)return {...base,...refundInfo,status:'refund_pending'};
 if(succeeded>0||refundedAmount>0)return {...base,...refundInfo,refundAmount:refundedAmount,status:'partially_refunded'};
 if(c.disputed)return {...base,...refundInfo,status:'dispute_hold'};
 if(s.metadata?.sandbox_cancel_requested==='true')return {...base,status:'cancellation_hold'};
 if(pi.review||c.outcome?.risk_level!=='normal')return {...base,status:'risk_review'};
 if(s.metadata?.sandbox_manual_hold==='true')return {...base,status:'manual_hold'};
 const txn=c.balance_transaction;
 if(!txn||typeof txn==='string'||txn.currency!=='usd'||!Number.isInteger(txn.net)||txn.net<0)return {...base,status:'funds_unverified'};
 const result={...base,net:txn.net,availableOn:txn.available_on};
 if(txn.status!=='available')return {...result,status:'awaiting_stripe_funds'};
 return {...result,status:'funding_method_required'};
}
// Deterministic reference; one simulated supplier order per verified Stripe session.
// Timeline is fictional and cannot trigger a supplier call or financial operation.
export function simulation(session,order){
 const started=Number(session.metadata?.simulation_started_at||0);
 if(!Number.isSafeInteger(started)||started<=0)return null;
 const ref='SIM-'+createHash('sha256').update(session.id).digest('hex').slice(0,16).toUpperCase();
 const elapsed=Math.max(0,Math.floor(Date.now()/1000)-started);
 const safe=['awaiting_stripe_funds','funding_method_required'].includes(order.status);
 const stage=!safe?'on_hold':elapsed>=180?'delivered':elapsed>=90?'shipped':elapsed>=30?'processing':'submitted';
 return {reference:ref,stage,startedAt:started,tracking:elapsed>=90&&safe?'SIM-TRACK-'+ref.slice(4):null,simulatedFunding:true};
}
export async function reconcile(stripe,s,webhook=false){
 if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid')return s;
 const metadata={};
 if(s.metadata?.sandbox_order_registered!=='true')metadata.sandbox_order_registered='true';
 if(webhook&&s.metadata?.fulfillment_test_received!=='true')metadata.fulfillment_test_received='true';
 if(Object.keys(metadata).length)return stripe.checkout.sessions.update(s.id,{metadata});
 return s;
}
export async function startSimulation(stripe,s,o,settings=null,manual=false){
 if(s.metadata?.simulation_started_at)return s;
 const policy=settings||await businessSettings();
 if(simulationGate(s,o,policy,manual))return s;
 if(s.metadata?.delivery_guard_v1==='true'){
  const address=readDelivery(s);
  if(!address.ok)return stripe.checkout.sessions.update(s.id,{metadata:{delivery_check:'hold',delivery_reason:address.reason}});
 }
 if(s.metadata?.supplier_guard_v1==='true'){
  const last=Number(s.metadata?.supplier_check_at||0);
  if(!manual&&s.metadata?.supplier_check_state==='hold'&&Date.now()/1000-last<240)return s;
  const check=await checkSupplier(s);
  s=await stripe.checkout.sessions.update(s.id,{metadata:{supplier_check_state:check.ok?'verified':'hold',supplier_check_reason:check.reason,supplier_check_at:String(Math.floor(Date.now()/1000))}});
  if(!check.ok)return s;
  s=await stripe.checkout.sessions.retrieve(s.id);
  if(s.metadata?.delivery_guard_v1==='true'){
   const prepared=buildDeliveryPayloads(s,check);
   if(!prepared.ok)return stripe.checkout.sessions.update(s.id,{metadata:{delivery_check:'hold',delivery_reason:prepared.reason}});
   // Validate the complete CJ payload locally. Never call CJ order submission here.
   s=await stripe.checkout.sessions.update(s.id,{metadata:{delivery_check:'prepared',delivery_reason:'Recipient and warehouse payload validated locally'}});
  }
  const fresh=await inspect(stripe,s);
  if(simulationGate(s,fresh,policy,manual))return s;
 }
 // Stable timestamp and idempotency key across concurrent requests.
 const pi=await stripe.paymentIntents.retrieve(typeof s.payment_intent==='string'?s.payment_intent:s.payment_intent.id);
 if(pi.status!=='succeeded'||pi.livemode!==false)return s;
 return stripe.checkout.sessions.update(s.id,{metadata:{simulation_started_at:String(pi.created)}},{idempotencyKey:'sc-sandbox-auto-v2-'+s.id});
}
export async function notify(stripe,s,o,settings=null){
 try{const policy=settings||await businessSettings();if(!policy.auto_emails)return s;return await sendDueEmails(stripe,s,o,simulation(s,o));}catch(e){console.warn('Sandbox email reconciliation unavailable',{name:e.name});return s;}
}
async function orderDetails(stripe,s,o){
 const lines=await stripe.checkout.sessions.listLineItems(s.id,{limit:100});
 const policy=await businessSettings().catch(()=>null);
 return {...o,cjProgress:cjProgress(s),cjQueue:{state:s.metadata?.cj_queue_state||null,reason:s.metadata?.cj_queue_reason||null},customerAccount:s.metadata?.owner||null,customer:{name:s.collected_information?.shipping_details?.name||s.shipping_details?.name||s.customer_details?.name||'',email:s.customer_details?.email||'',phone:s.customer_details?.phone||'',address:s.collected_information?.shipping_details?.address||s.shipping_details?.address||null},registered:s.metadata?.sandbox_order_registered==='true',simulation:simulation(s,o),emails:policy?.auto_emails?emailState(s,o,simulation(s,o)):{...emailState(s,o,simulation(s,o)),enabled:false,due:[]},simulationBlock:policy?(simulationGate(s,o,policy)||(s.metadata?.delivery_check==='hold'?s.metadata.delivery_reason:null)||(s.metadata?.supplier_check_state==='hold'?s.metadata.supplier_check_reason:null)):'Settings unavailable',deliveryCheck:s.metadata?.delivery_check||'not_checked',deliveryReason:s.metadata?.delivery_reason||null,supplierCheck:s.metadata?.supplier_check_state||'not_checked',supplierReason:s.metadata?.supplier_check_reason||null,items:lines.data.map(l=>({name:l.description,quantity:l.quantity,amount:l.amount_total})),confirmation:{subject:'Southern Cart Co. — TEST order '+s.id.slice(-10),body:o.status==='refunded'?'Your sandbox payment was fully refunded. No merchandise will ship.':o.status==='refund_pending'?'Your sandbox refund is pending. Simulated fulfillment is on hold.':'Your sandbox payment was recorded. This is a simulated order; no merchandise will ship.',sent:false}};
}
// Read the incoming stream before touching Vercel's lazy JSON body getter.
async function raw(req){
 const chunks=[];let size=0;
 for await(const chunk of req){
  const b=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
  size+=b.length;if(size>1024*1024)throw Error('Body too large');chunks.push(b);
 }
 if(size===0)throw Error('Raw webhook bytes unavailable');
 return Buffer.concat(chunks,size);
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(!allowed())return res.status(503).json({error:'Sandbox fulfillment disabled'});
 const stripe=testStripe();
 if(req.method==='POST'&&req.headers.authorization){
  try{
   const {user,client}=await requireAdminSession(req);
   const body=req.body&&typeof req.body==='object'&&!Buffer.isBuffer(req.body)?req.body:JSON.parse((await raw(req)).toString('utf8'));
   if(!['simulate','sync','cancel','refund','hold','release','retry'].includes(body.action)||typeof body.sessionId!=='string'||!/^cs_test_[A-Za-z0-9]+$/.test(body.sessionId))return res.status(400).json({error:'Invalid sandbox order action'});
   let s=await stripe.checkout.sessions.retrieve(body.sessionId);
   if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.metadata?.owner!==user.id||s.status!=='complete'||s.payment_status!=='paid')return res.status(403).json({error:'Test order access denied'});
   s=await reconcile(stripe,s);
   let status=await inspect(stripe,s);
   if(['hold','release','retry'].includes(body.action)){
    const reason=typeof body.reason==='string'?body.reason.trim().slice(0,240):'';
    if(body.confirm!==true||reason.length<3)return res.status(400).json({error:'Confirm and provide a reason (at least 3 characters)'});
    if(body.action==='hold'&&!['awaiting_stripe_funds','funding_method_required'].includes(status.status))return res.status(409).json({error:'Order is not eligible for a manual hold'});
    if(body.action==='release'&&status.status!=='manual_hold')return res.status(409).json({error:'Only a manual hold can be released; payment and cancellation holds cannot be overridden'});
    if(body.action==='retry'&&!['awaiting_stripe_funds','funding_method_required','refunded','cancellation_hold'].includes(status.status))return res.status(409).json({error:'Resolve the hold before retrying'});
    const prefix='order_'+body.action;
    const log=async phase=>{const {error}=await client.from('sandbox_control_audit').insert({actor:user.id,action:prefix+'_'+phase,order_ref:s.id.slice(-10),detail:{reason,status:status.status}});if(error)throw Object.assign(Error('Control audit unavailable'),{status:503});};
    await log('requested');
    if(body.action!=='retry')s=await stripe.checkout.sessions.update(s.id,{metadata:{sandbox_manual_hold:body.action==='hold'?'true':'false',sandbox_hold_reason:reason}});
    status=await inspect(stripe,s);
    const policy=await businessSettings();
    if(body.action!=='hold'){s=await startSimulation(stripe,s,status,policy);s=await notify(stripe,s,status,policy);}
    await log('applied');
    return res.status(200).json({ok:true,mode:'sandbox',order:await orderDetails(stripe,s,status)});
   }
   if(body.action==='cancel'||body.action==='refund'){
    if(body.confirm!==true)return res.status(400).json({error:'Confirm the sandbox cancellation or refund'});
    if(body.action==='cancel'){
     // Never turn an already shipped order into a cancellation hold.
     const {data:rows,error}=await client.from('sandbox_cj_order_attempts').select('reference,origin,state,cj_order_id,cj_status').eq('session_hash',createHash('sha256').update(s.id).digest('hex'));
     if(error||!Array.isArray(rows))return res.status(503).json({error:'Supplier status unavailable; cancellation not applied'});
     const blocked=['SHIPPED','DELIVERED','CLOSED','TRASH'];
     if(cjProgress(s)?.groups.some(g=>blocked.includes(g.status))||['shipped','delivered'].includes(simulation(s,status)?.stage))return res.status(409).json({error:'Shipped or delivered orders require a return/refund review'});
     for(const row of rows){
      if(blocked.includes(row.cj_status))return res.status(409).json({error:'Shipped or delivered orders require a return/refund review'});
      const verified=snapshot(s,await readVerifiedCjOrder(s,row),row);
      if(!verified||verified.status==='UNKNOWN')return res.status(409).json({error:'Supplier status uncertain; cancellation not applied'});
      if(blocked.includes(verified.status))return res.status(409).json({error:'Shipped or delivered orders require a return/refund review'});
     }
    }
    s=await stripe.checkout.sessions.update(s.id,{metadata:{sandbox_cancel_requested:'true'}});
    if(body.action==='refund'){
     const id=typeof s.payment_intent==='string'?s.payment_intent:s.payment_intent?.id;
     const pi=await stripe.paymentIntents.retrieve(id,{expand:['latest_charge']});
     const c=pi.latest_charge;
     if(pi.livemode!==false||pi.status!=='succeeded'||!c||typeof c==='string'||c.disputed)return res.status(409).json({error:'Payment cannot be safely refunded'});
     const existing=await stripe.refunds.list({charge:c.id,limit:100});
     if(existing.data.some(r=>['pending','requires_action','succeeded'].includes(r.status))){const o=await inspect(stripe,s);s=await notify(stripe,s,o);return res.status(200).json({ok:true,mode:'sandbox',order:await orderDetails(stripe,s,o)});}
     if(c.amount_refunded>0)return res.status(409).json({error:'Payment already partially or fully refunded'});
     const refund=await stripe.refunds.create({payment_intent:pi.id,reason:'requested_by_customer'},{idempotencyKey:'sc-test-refund-'+s.id});
     const o=await inspect(stripe,s);
     // Stripe's refund-create response is authoritative even if the charge read is briefly stale.
     if(refund.status==='succeeded'&&refund.amount===pi.amount_received){o.status='refunded';o.refundAmount=refund.amount;}
     else if(['pending','requires_action'].includes(refund.status)){o.status='refund_pending';o.refundPendingAmount=refund.amount;}
     else if(['failed','canceled'].includes(refund.status)){o.status='cancellation_hold';}
     s=await notify(stripe,s,o);
     return res.status(200).json({ok:true,refundStatus:refund.status,mode:'sandbox',order:await orderDetails(stripe,s,o)});
    }
    const o=await inspect(stripe,s);s=await notify(stripe,s,o);
    return res.status(200).json({ok:true,mode:'sandbox',order:await orderDetails(stripe,s,o)});
   }
   if(body.action==='simulate'&&!['awaiting_stripe_funds','funding_method_required'].includes(status.status))return res.status(409).json({error:'Order is on hold. Cannot simulate fulfillment.'});
   const policy=await businessSettings();
   if(body.action==='simulate'&&!s.metadata?.simulation_started_at){const blocked=simulationGate(s,status,policy,true);if(blocked)return res.status(409).json({error:blocked});}
   s=await startSimulation(stripe,s,status,policy,body.action==='simulate');
   s=await notify(stripe,s,status,policy);
   return res.status(200).json({ok:true,mode:'simulation',order:await orderDetails(stripe,s,status)});
  }catch(e){return fail(res,e)}
 }
 if(req.method==='POST'){
  const secret=process.env.STRIPE_FULFILLMENT_WEBHOOK_SECRET;
  if(!secret)return res.status(503).json({error:'Sandbox webhook not configured'});
  let event;
  const signature=req.headers['stripe-signature'];
  if(typeof signature!=='string'||!signature)return res.status(400).json({error:'Missing webhook signature'});
  let payload;
  try{payload=await raw(req)}catch{console.warn('Stripe webhook raw body unavailable');return res.status(400).json({error:'Raw webhook body unavailable'})}
  try{event=stripe.webhooks.constructEvent(payload,signature,secret.trim())}catch(e){
   const reason=String(e.message||'').includes('Timestamp outside')?'timestamp_outside_tolerance':'signature_mismatch';
   console.warn('Stripe webhook verification rejected',{reason,bytes:payload.length});
   return res.status(400).json({error:'Invalid webhook signature'});
  }
  if(event.livemode!==false)return res.status(400).json({error:'Live events prohibited'});
  if(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type))return res.status(200).json({received:true});
  try{
   let s=await stripe.checkout.sessions.retrieve(event.data.object.id);
   if(s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.status==='complete'&&s.payment_status==='paid'){
    // Repeat delivery is harmless: a monotonic receipt marker, not a purchase.
    s=await reconcile(stripe,s,true);const o=await inspect(stripe,s);s=await startSimulation(stripe,s,o);await notify(stripe,s,o);
   }
   return res.status(200).json({received:true});
  }catch{console.error('Sandbox fulfillment webhook verification failed');return res.status(502).json({error:'Temporary verification failure'})}
 }
 if(req.method!=='GET')return res.status(405).json({error:'GET or signed POST required'});
 try{
  const {user}=await requireAdminSession(req);
  // Archive the pre-reset sandbox orders from the default dashboard only.
  const cutoff=1795930851;
  const archived=req.query?.archive==='1';
  const sessions=await stripe.checkout.sessions.list({limit:100,status:'complete',created:archived?{lte:cutoff}:{gt:cutoff}});
  const carts=sessions.data.filter(s=>s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.metadata?.owner===user.id&&s.payment_status==='paid').slice(0,30);
  const orders=await Promise.all(carts.map(async s=>{try{const o=await inspect(stripe,s);return await orderDetails(stripe,s,o)}catch{return {sessionId:s.id,created:s.created,total:s.amount_total,status:'verification_unavailable',registered:s.metadata?.sandbox_order_registered==='true',simulation:simulation(s,{status:'verification_unavailable'})}}}));
  return res.status(200).json({mode:'sandbox',supplierPaymentsEnabled:false,webhookConfigured:Boolean(process.env.STRIPE_FULFILLMENT_WEBHOOK_SECRET),archived,limited:sessions.has_more||carts.length===30,orders});
 }catch(e){return fail(res,e)}
}
