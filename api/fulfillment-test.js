import Stripe from 'stripe';
import {createHash} from 'node:crypto';
import {requireAdminSession,fail} from './_lib/admin.js';

// Sandbox only. Never creates CJ orders, payouts, charges or wallet transfers.
export const config={api:{bodyParser:false}};
const testStripe=()=>new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia'});
const allowed=()=>process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'&&/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'');
const cents=n=>Number.isInteger(n)?n:null;
async function inspect(stripe,s){
 const base={sessionId:s.id,created:s.created,total:cents(s.amount_total),tax:cents(s.total_details?.amount_tax),shipping:cents(s.total_details?.amount_shipping),status:'awaiting_payment',net:null,availableOn:null,webhookReceived:s.metadata?.fulfillment_test_received==='true'};
 if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid'||!s.payment_intent)return base;
 const id=typeof s.payment_intent==='string'?s.payment_intent:s.payment_intent.id;
 const pi=await stripe.paymentIntents.retrieve(id,{expand:['latest_charge.balance_transaction']});
 const c=pi.latest_charge;
 if(pi.livemode!==false||pi.status!=='succeeded'||!c||typeof c==='string'||!c.paid||!c.captured||pi.amount_received!==s.amount_total||pi.currency!=='usd')return {...base,status:'payment_review'};
 if(c.refunded||c.amount_refunded>0||c.disputed)return {...base,status:'refund_or_dispute_hold'};
 const refunds=await stripe.refunds.list({charge:c.id,limit:1});
 if(refunds.data.length)return {...base,status:'refund_or_dispute_hold'};
 if(pi.review||c.outcome?.risk_level!=='normal')return {...base,status:'risk_review'};
 const txn=c.balance_transaction;
 if(!txn||typeof txn==='string'||txn.currency!=='usd'||!Number.isInteger(txn.net)||txn.net<0)return {...base,status:'funds_unverified'};
 const result={...base,net:txn.net,availableOn:txn.available_on};
 if(txn.status!=='available')return {...result,status:'awaiting_stripe_funds'};
 return {...result,status:'funding_method_required'};
}
// Deterministic reference; one simulated supplier order per verified Stripe session.
// Timeline is fictional and cannot trigger a supplier call or financial operation.
function simulation(session,order){
 const started=Number(session.metadata?.simulation_started_at||0);
 if(!Number.isSafeInteger(started)||started<=0)return null;
 const ref='SIM-'+createHash('sha256').update(session.id).digest('hex').slice(0,16).toUpperCase();
 const elapsed=Math.max(0,Math.floor(Date.now()/1000)-started);
 const safe=['awaiting_stripe_funds','funding_method_required'].includes(order.status);
 const stage=!safe?'on_hold':elapsed>=180?'delivered':elapsed>=90?'shipped':elapsed>=30?'processing':'submitted';
 return {reference:ref,stage,startedAt:started,tracking:elapsed>=90&&safe?'SIM-TRACK-'+ref.slice(4):null,simulatedFunding:true};
}
async function reconcile(stripe,s){
 if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid')return;
 if(s.metadata?.sandbox_order_registered!=='true'){
  await stripe.checkout.sessions.update(s.id,{metadata:{sandbox_order_registered:'true'}});
 }
}
async function raw(req){
 if(Buffer.isBuffer(req.body))return req.body;
 if(typeof req.body==='string')return Buffer.from(req.body);
 if(req.body!==undefined&&req.body!==null)throw Error('Raw webhook bytes required');
 const chunks=[];let size=0;
 for await(const chunk of req){const b=Buffer.from(chunk);size+=b.length;if(size>1024*1024)throw Error('Body too large');chunks.push(b)}
 return Buffer.concat(chunks);
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(!allowed())return res.status(503).json({error:'Sandbox fulfillment disabled'});
 const stripe=testStripe();
 if(req.method==='POST'&&req.headers.authorization){
  try{
   const {user}=await requireAdminSession(req);
   const body=req.body&&typeof req.body==='object'&&!Buffer.isBuffer(req.body)?req.body:JSON.parse((await raw(req)).toString('utf8'));
   if(body.action!=='simulate'||typeof body.sessionId!=='string'||!/^cs_test_[A-Za-z0-9]+$/.test(body.sessionId))return res.status(400).json({error:'Invalid sandbox simulation request'});
   const s=await stripe.checkout.sessions.retrieve(body.sessionId);
   if(s.livemode!==false||s.metadata?.kind!=='cj_cart'||s.metadata?.owner!==user.id)return res.status(403).json({error:'Test order access denied'});
   const status=await inspect(stripe,s);
   if(!['awaiting_stripe_funds','funding_method_required'].includes(status.status))return res.status(409).json({error:'Order is on hold. Cannot simulate fulfillment.'});
   await reconcile(stripe,s);
   if(!s.metadata?.simulation_started_at){
    // All simultaneous requests use the same idempotency key; Stripe accepts at most one matching update.
    // A stable simulated order reference means repeated requests never create another order.
    await stripe.checkout.sessions.update(s.id,{metadata:{simulation_started_at:String(Math.floor(Date.now()/1000))}},{idempotencyKey:'sc-sandbox-simulation-'+s.id});
   }
   return res.status(200).json({ok:true,mode:'simulation'});
  }catch(e){return fail(res,e)}
 }
 if(req.method==='POST'){
  const secret=process.env.STRIPE_FULFILLMENT_WEBHOOK_SECRET;
  if(!secret)return res.status(503).json({error:'Sandbox webhook not configured'});
  let event;
  try{event=stripe.webhooks.constructEvent(await raw(req),req.headers['stripe-signature'],secret)}catch{return res.status(400).json({error:'Invalid webhook signature'})}
  if(event.livemode!==false)return res.status(400).json({error:'Live events prohibited'});
  if(!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type))return res.status(200).json({received:true});
  try{
   const s=await stripe.checkout.sessions.retrieve(event.data.object.id);
   if(s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.status==='complete'&&s.payment_status==='paid'){
    // Repeat delivery is harmless: a monotonic receipt marker, not a purchase.
    if(s.metadata?.fulfillment_test_received!=='true'||s.metadata?.sandbox_order_registered!=='true')await stripe.checkout.sessions.update(s.id,{metadata:{fulfillment_test_received:'true',sandbox_order_registered:'true'}});
   }
   return res.status(200).json({received:true});
  }catch{console.error('Sandbox fulfillment webhook verification failed');return res.status(502).json({error:'Temporary verification failure'})}
 }
 if(req.method!=='GET')return res.status(405).json({error:'GET or signed POST required'});
 try{
  const {user}=await requireAdminSession(req);
  const sessions=await stripe.checkout.sessions.list({limit:40,status:'complete'});
  const carts=sessions.data.filter(s=>s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.metadata?.owner===user.id).slice(0,10);
  const orders=await Promise.all(carts.map(async s=>{try{const o=await inspect(stripe,s);return {...o,registered:s.metadata?.sandbox_order_registered==='true',simulation:simulation(s,o)}}catch{return {sessionId:s.id,created:s.created,total:s.amount_total,status:'verification_unavailable',registered:s.metadata?.sandbox_order_registered==='true',simulation:simulation(s,{status:'verification_unavailable'})}}}));
  return res.status(200).json({mode:'sandbox',supplierPaymentsEnabled:false,webhookConfigured:Boolean(process.env.STRIPE_FULFILLMENT_WEBHOOK_SECRET),orders});
 }catch(e){return fail(res,e)}
}
