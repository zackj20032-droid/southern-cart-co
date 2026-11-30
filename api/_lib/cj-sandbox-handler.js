import Stripe from 'stripe';
import {createHash,randomUUID} from 'node:crypto';
import {requireAdminSession} from './admin.js';
import {inspect} from '../fulfillment-test.js';
import {checkSupplier} from './supplier-guard.js';
import {buildDeliveryPayloads,readDelivery} from './delivery-payload.js';
import {cj,createCjSandboxOrder,simulateCjSandboxStep,confirmCjSandboxOrder} from './cj.js';
const hash=s=>createHash('sha256').update(s).digest('hex');
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(x);
import {fixedRecipient,eligibleAddress,snapshot,readVerifiedCjOrder,saveSnapshot,cjProgress} from './cj-progress.js';
export {fixedRecipient,eligibleAddress};
const publicRow=r=>({reference:r.reference,origin:r.origin,state:r.state,cjOrderId:r.cj_order_id,status:r.cj_status,updatedAt:r.updated_at,source:r.submission_source});
export default async function handler(req,res){
 try{
  if(req.method!=='POST')return res.status(405).json({error:'POST required'});
  const {client,user}=await requireAdminSession(req);
  const {sessionId,action,confirm,step,reference}=req.body||{};
  if(!['status','submit','reconcile','simulate_step'].includes(action)||typeof sessionId!=='string'||!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))return res.status(400).json({error:'Invalid sandbox request'});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia'});
  const s=await stripe.checkout.sessions.retrieve(sessionId);
  if(s.livemode!==false||s.metadata?.owner!==user.id||s.metadata?.kind!=='cj_cart'||s.status!=='complete'||s.payment_status!=='paid')return res.status(403).json({error:'Sandbox order access denied'});
  const sessionHash=hash(s.id);
  const list=async()=>{const {data,error}=await client.from('sandbox_cj_order_attempts').select('reference,origin,state,cj_order_id,cj_status,updated_at,submission_source').eq('session_hash',sessionHash).order('origin');if(error)throw Error('Attempt ledger unavailable');return data||[]};
  const record=async(reference,patch)=>{const {error,data}=await client.from('sandbox_cj_order_attempts').update({...patch,updated_at:new Date().toISOString()}).eq('reference',reference).select('reference').single();if(error||!data)throw Error('Attempt result could not be saved; reconcile by reference')};
  const reconcile=async(row)=>{
   try{
    const d=await readVerifiedCjOrder(s,row);
    if(!d||!(d.isSandbox===1||d.isSandbox==='1'||d.isSandbox===true)||d.orderNum!==row.reference||!safeId(d.orderId))return;
    const verified=snapshot(s,d,row);if(!verified)return;
    const status=verified.status;
    await record(row.reference,{state:'verified',cj_order_id:row.cj_order_id||d.orderId,cj_status:status});
    await saveSnapshot(stripe,s,row.origin,verified);
   }catch{/* Preserve the existing claim. Never resubmit an ambiguous order. */}
  };
  const testRecipient=eligibleAddress(s);
  if(action==='status')return res.json({testRecipient,rows:(await list()).map(publicRow),progress:cjProgress(await stripe.checkout.sessions.retrieve(s.id)),realOrdersEnabled:false});
  if(action==='reconcile'){for(const row of await list())await reconcile(row);return res.json({testRecipient,rows:(await list()).map(publicRow),progress:cjProgress(await stripe.checkout.sessions.retrieve(s.id)),realOrdersEnabled:false})}
  if(action==='simulate_step'){
   if(confirm!==true||!testRecipient||!['confirm','pay','processing','tracking','shipped','delivered'].includes(step))return res.status(400).json({error:'Confirmed designated sandbox test required'});
   const o=await inspect(stripe,s);if(o.status!=='funding_method_required'||!o.paymentVerified)return res.status(409).json({error:'Sandbox order is on payment or fulfillment hold'});
   const row=(await list()).find(r=>r.reference===reference&&safeId(r.cj_order_id));if(!row)return res.status(404).json({error:'CJ sandbox order not found'});
   const latest=await stripe.checkout.sessions.retrieve(s.id);
   const holdKey='cj_step_hold_'+row.origin;
   let hold=null;
   try{hold=JSON.parse(latest.metadata?.[holdKey]||'null')}catch{return res.status(409).json({error:'Supplier hold metadata invalid; manual review required'});}
   if(hold&&hold.phase!=='read')return res.status(409).json({error:'Previous supplier mutation requires manual review. Reconcile only; do not repeat payment or status change.'});
   const verifiedPayment=await inspect(stripe,latest);
   if(verifiedPayment.status!=='funding_method_required'||!verifiedPayment.paymentVerified)return res.status(409).json({error:'Order no longer eligible for supplier mutation'});
   const d=await readVerifiedCjOrder(latest,row);if(!snapshot(latest,d,row))return res.status(409).json({error:'CJ sandbox identity could not be verified'});
   const token=randomUUID();
   const markHold=async()=>{
    const {data,error}=await client.from('sandbox_cj_order_attempts').update({mutation_token:token,mutation_phase:step}).eq('reference',row.reference).eq('owner',user.id).eq('session_hash',sessionHash).is('mutation_token',null).select('reference').maybeSingle();
    if(error||!data)throw Error('Supplier mutation already locked or unavailable');
    await stripe.checkout.sessions.update(s.id,{metadata:{[holdKey]:JSON.stringify({phase:step,state:'mutation_uncertain',at:Math.floor(Date.now()/1000)})}});
   };
   const clearHold=async()=>{
    const fresh=await readVerifiedCjOrder(latest,row);
    const result=snapshot(latest,fresh,row);
    const expected={confirm:['UNPAID'],pay:['PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED'],processing:['PROCESSING'],shipped:['SHIPPED','DELIVERED'],delivered:['DELIVERED']};
    if(!result||(step==='tracking'?!result.tracking:!expected[step]?.includes(result.status)))return false;
    await record(row.reference,{state:'verified',cj_status:result.status});
    await saveSnapshot(stripe,latest,row.origin,result);
    await stripe.checkout.sessions.update(s.id,{metadata:{[holdKey]:''}});
    const {data,error}=await client.from('sandbox_cj_order_attempts').update({mutation_token:null,mutation_phase:null}).eq('reference',row.reference).eq('mutation_token',token).select('reference').maybeSingle();
    if(error||!data)throw Error('Supplier lock release failed');
    return true;
   };
   if(step==='confirm'){
    if(!['CREATED','IN_CART'].includes(d.orderStatus))return res.status(409).json({error:'CJ order is already past confirmation. Refresh order status.'});
    try{await markHold();await confirmCjSandboxOrder(d,row.reference);if(!await clearHold())throw Error('Confirmation outcome uncertain');await stripe.checkout.sessions.update(s.id,{metadata:{['cj_block_'+row.origin]:''}});}catch(e){await reconcile(row);if(e.cjReasons?.includes(2))await stripe.checkout.sessions.update(s.id,{metadata:{['cj_block_'+row.origin]:'Supplier inventory insufficient (CJ reason 2). Order held; do not pay or resubmit.'}});return res.status(409).json({error:'CJ sandbox '+(e.cjPhase||'confirmation')+' rejected'+(e.cjCode?' (code '+e.cjCode+')':'')+(e.cjReasons?.length?' — supplier reason codes '+e.cjReasons.join(', '):'')+'. No real payment was initiated. Refresh status before retrying.'});}
    await reconcile(row);
    return res.json({testRecipient,rows:(await list()).map(publicRow),progress:cjProgress(await stripe.checkout.sessions.retrieve(s.id)),realOrdersEnabled:false});
   }
   const current=snapshot(s,d,row);
   const allowed={processing:['PENDING'],tracking:['PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED'],shipped:['PROCESSING'],delivered:['SHIPPED']};
   if(allowed[step]&&!allowed[step].includes(current.status)){await reconcile(row);return res.status(409).json({error:'CJ currently reports '+current.status+'. '+({processing:'Simulate payment first (PENDING required).',tracking:'A paid, open order is required.',shipped:'Mark processing first (PROCESSING required).',delivered:'Mark shipped first.'}[step])});}
   if(step==='pay'&&d.orderStatus!=='UNPAID')return res.status(409).json({error:'CJ status is '+(snapshot(s,d,row)?.status||'UNKNOWN')+'. Confirm the sandbox order first; simulated payment requires UNPAID.'});
   // CJ distinguishes the internal order ID from its sandbox sub-order code.
   const code=typeof d.cjOrderCode==='string'&&/^SD[0-9]{8,40}$/.test(d.cjOrderCode)?d.cjOrderCode:null;
   if(!code)return res.status(409).json({error:'CJ has not returned a valid sandbox sub-order code for this order. Refresh the status; do not create another order.'});
   try{await markHold();await simulateCjSandboxStep(code,step);if(!await clearHold())throw Error('Supplier mutation outcome uncertain');}
   catch(e){return res.status(409).json({error:e.cjCode==='803'?'CJ could not find the verified sandbox sub-order (803). No new order or payment was created.':e.cjCode==='812'?'CJ rejected simulated payment in the current order state (812). Refresh the confirmed order status before retrying.':e.cjCode==='816'?'CJ rejected the transition from '+current.status+' for '+step+' (816). Do not repeat this step; refresh the supplier status.':e.cjCode==='819'?'CJ requires a paid, open sandbox order before setting tracking (819).':e.cjCode?'CJ rejected this sandbox step (code '+e.cjCode+'). Refresh status before retrying.':'CJ sandbox step unavailable. Refresh status before retrying.'});}
   await reconcile(row);
   return res.json({testRecipient,rows:(await list()).map(publicRow),progress:cjProgress(await stripe.checkout.sessions.retrieve(s.id)),realOrdersEnabled:false});
  }
  if(confirm!==true||!testRecipient)return res.status(400).json({error:'Use the designated fictional recipient and public test address in a new Stripe sandbox checkout, then confirm sandbox submission.'});
  const o=await inspect(stripe,s);
  if(o.status!=='funding_method_required'||!o.paymentVerified)return res.status(409).json({error:'Order must have verified available sandbox funds and no refund, dispute or hold.'});
  const check=await checkSupplier(s);if(!check.ok)return res.status(409).json({error:check.reason});
  const prepared=buildDeliveryPayloads(s,check);if(!prepared.ok)return res.status(409).json({error:prepared.reason});
  for(const order of prepared.orders){
   const fresh=await inspect(stripe,await stripe.checkout.sessions.retrieve(s.id));
   if(fresh.status!=='funding_method_required'||!fresh.paymentVerified)break;
   const payload={...order,...fixedRecipient,isSandbox:1,payType:3,remark:'SOUTHERN CART CO. SANDBOX TEST — NO SHIPMENT'};
   const {error}=await client.from('sandbox_cj_order_attempts').insert({reference:order.orderNumber,owner:user.id,session_hash:sessionHash,origin:order.fromCountryCode});
   if(error){if(error.code==='23505')continue;throw Error('Unable to reserve unique CJ submission reference');}
   try{
    const d=await createCjSandboxOrder(payload);
    if(!safeId(d?.orderId)){await record(order.orderNumber,{state:'review'});continue}
    await record(order.orderNumber,{state:'created',cj_order_id:d.orderId});
    await reconcile({reference:order.orderNumber,origin:order.fromCountryCode,cj_order_id:d.orderId});
   }catch{await record(order.orderNumber,{state:'review'}).catch(()=>{});}
  }
  return res.json({testRecipient,rows:(await list()).map(publicRow),progress:cjProgress(await stripe.checkout.sessions.retrieve(s.id)),realOrdersEnabled:false});
 }catch(e){return res.status(e.status===401?401:e.status===403?403:502).json({error:e.status===401?'Sign in again':e.status===403?'Administrator access required':'CJ sandbox reconciliation unavailable. Check existing attempt before retrying.'});}
}
