import {createHash,randomUUID} from 'node:crypto';
import {eligibleAddress,fixedRecipient,snapshot,readVerifiedCjOrder,saveSnapshot,origins} from './cj-progress.js';
import {inspect} from '../fulfillment-test.js';
import {checkSupplier} from './supplier-guard.js';
import {buildDeliveryPayloads} from './delivery-payload.js';
import {simulationGate,businessSettings} from './business-settings.js';
import {cj,createCjSandboxOrder,confirmCjSandboxOrder,simulateCjSandboxStep} from './cj.js';

const endpoint='https://kazqnhkhikxyijijkocl.supabase.co/functions/v1/sc-cj-sandbox-ledger';
const safeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,200}$/.test(x);
export function autoCjEligible(s,policy){
 return policy?.auto_simulation===true&&s.livemode===false&&s.status==='complete'&&s.payment_status==='paid'&&s.metadata?.kind==='cj_cart'&&s.metadata?.cj_auto_v1==='true'&&eligibleAddress(s);
}
export async function autoCjSandbox(stripe,s,policy,nonce,diagnostic=null,statusOnly=false){
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')||!eligibleAddress(s)||typeof nonce!=='string'||!/^[0-9a-f-]{36}$/i.test(nonce))return {state:'skipped'};
 const hash=createHash('sha256').update(s.id).digest('hex');
 const ledger=async(action,row={},extra={})=>{
  const r=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json','x-sc-worker-secret':process.env.SC_SANDBOX_WORKER_SECRET},body:JSON.stringify({p_nonce:nonce,p_action:action,p_owner:s.metadata.owner,p_hash:hash,p_ref:row.reference,p_origin:row.origin,...extra}),signal:AbortSignal.timeout(10000),redirect:'error'});
  if(!r.ok)throw Error('CJ ledger unavailable');return (await r.json()).data;
 };
 const rows=await ledger('list');
 if(!Array.isArray(rows))throw Error('CJ ledger response invalid');
 const reconcile=async(row)=>{
  try{
   const d=await readVerifiedCjOrder(s,row);
   if(!d||![1,'1',true].includes(d.isSandbox)||d.orderNum!==row.reference||!safeId(d.orderId))return false;
   const verified=snapshot(s,d,row);if(!verified)return false;
   if(await ledger('verified',row,{p_id:row.cj_order_id||d.orderId,p_status:verified.status})!==true)return false;
   await saveSnapshot(stripe,s,row.origin,verified);return true;
  }catch{return false;}
 };
 if(diagnostic){
  const row=rows.find(r=>r.reference===diagnostic&&safeId(r.cj_order_id));
  if(!row||row.reference!=='SC-'+hash.slice(0,30)+'-'+row.origin)return {state:'diagnostic_no_verified_order'};
  const fresh=await stripe.checkout.sessions.retrieve(s.id);
  const o=await inspect(stripe,fresh);
  if(!autoCjEligible(fresh,await businessSettings())||o.status!=='funding_method_required'||!o.paymentVerified||simulationGate(fresh,o,{...policy,funding_mode:'strict'},true))return {state:'diagnostic_held'};
  let phase='read',mutationStarted=false;const token=randomUUID();
  if(!diagnostic||s.created<=1795930851)return {state:'diagnostic_held'};
  try{
   const read=async()=>{const d=await readVerifiedCjOrder(fresh,row);const snap=snapshot(fresh,d,row);if(!snap)throw Error('CJ identity verification failed');return {d,snap};};
   let {d,snap}=await read();
   const save=async()=>{if(await ledger('verified',row,{p_id:row.cj_order_id||d.orderId,p_status:snap.status})!==true)throw Error('Ledger rejected verified result');await saveSnapshot(stripe,fresh,row.origin,snap);};
   let previous=null;try{previous=JSON.parse(fresh.metadata?.['cj_step_hold_'+row.origin]||'null')}catch{}
   if(previous&&previous.phase!=='read')return {state:'diagnostic_held',reason:'Previous mutation needs manual review'};
   // A prior read-only failure cannot have initiated payment or confirmation.
   if(previous?.phase==='read')await stripe.checkout.sessions.update(s.id,{metadata:{['cj_step_hold_'+row.origin]:''}});
   const claim=async()=>await ledger('mutation_claim',row,{p_id:token,p_status:phase})===true;
   phase='preflight';
   // No redundant ledger write before mutation: exact fresh CJ identity and payment already verified.
   
   // Each explicitly queued diagnostic performs a single state-dependent step, never retries blindly.
   if(['CREATED','IN_CART'].includes(snap.status)){phase='confirm';if(!await claim())return {state:'diagnostic_held',reason:'Supplier mutation locked'};mutationStarted=true;await confirmCjSandboxOrder(d,row.reference);}
   else{
    const code=d.cjOrderCode;
    if(!/^SD[0-9]{8,40}$/.test(code||''))return {state:'diagnostic_no_suborder'};
    if(snap.status==='UNPAID')phase='pay';
    else if(snap.status==='PENDING')phase='processing';
    else if(snap.status==='PROCESSING'&&!snap.tracking)phase='tracking';
    else if(snap.status==='PROCESSING')phase='shipped';
    else if(snap.status==='SHIPPED')phase='delivered';
    else return {state:'diagnostic_no_action',supplierStatus:snap.status};
    if(!await claim())return {state:'diagnostic_held',reason:'Supplier mutation locked'};mutationStarted=true;await simulateCjSandboxStep(code,phase);
   }
   ({d,snap}=await read());await save();
   const expected={confirm:['UNPAID'],pay:['PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED'],processing:['PROCESSING'],shipped:['SHIPPED','DELIVERED'],delivered:['DELIVERED']};
   if(phase==='tracking'?!snap.tracking:!expected[phase]?.includes(snap.status))throw Error('Supplier mutation outcome uncertain');
   if(await ledger('mutation_release',row,{p_id:token})!==true)throw Error('Supplier lock release failed');
   if(phase==='confirm'&&snap.status==='UNPAID')await stripe.checkout.sessions.update(s.id,{metadata:{['cj_block_'+row.origin]:''}});
   console.info('CJ diagnostic result',{phase,supplierStatus:snap.status,trackingPresent:Boolean(snap.tracking)});
   return {state:'diagnostic_verified',phase,supplierStatus:snap.status,trackingPresent:Boolean(snap.tracking)};
  }catch(e){
   await reconcile(row);
   if(e.cjReasons?.includes(2))await stripe.checkout.sessions.update(s.id,{metadata:{['cj_block_'+row.origin]:'Supplier inventory insufficient (CJ reason 2). Order held; do not pay or resubmit.'}});
   const result={state:mutationStarted?'diagnostic_blocked':'read_retry',phase:mutationStarted?(e.cjPhase||phase):'read',code:e.cjCode||null,reasons:e.cjReasons||[],errorType:String(e.name||'Error').slice(0,60)};
   if(mutationStarted)await stripe.checkout.sessions.update(s.id,{metadata:{['cj_step_hold_'+row.origin]:JSON.stringify(result)}}).catch(()=>{});
   else await stripe.checkout.sessions.update(s.id,{metadata:{['cj_step_hold_'+row.origin]:JSON.stringify(result)}}).catch(()=>{});
   console.warn('CJ diagnostic blocked',result);return result;
  }
 }
 // Existing claims, even uncertain ones, can only be reconciled, never resubmitted.
 const allClaimed=origins(s).length>0&&origins(s).every(origin=>rows.some(r=>r.origin===origin));
 let synced=0;
 if(statusOnly||allClaimed){
  for(const row of rows){
   if(row.state==='verified'&&['DELIVERED','CANCELLED','CLOSED','TRASH'].includes(row.cj_status))continue;
   if(await reconcile(row))synced++;
  }
  return {state:allClaimed?'existing_claims':'status_only',allClaimed,synced};
 }
 if(!autoCjEligible(s,policy))return {state:'held',reason:'Automatic submission disabled',allClaimed:false};
 const fresh=await stripe.checkout.sessions.retrieve(s.id);
 const currentPolicy=await businessSettings();
 const o=await inspect(stripe,fresh);
 if(!autoCjEligible(fresh,currentPolicy)||o.status!=='funding_method_required'||!o.paymentVerified||simulationGate(fresh,o,{...currentPolicy,funding_mode:'strict'}))return {state:'held',reason:simulationGate(fresh,o,{...currentPolicy,funding_mode:'strict'})||o.status||'Payment verification incomplete'};
 const check=await checkSupplier(fresh);
 if(!check.ok)return {state:'held',reason:String(check.reason||'Supplier verification failed').slice(0,160)};
 const prepared=buildDeliveryPayloads(fresh,check);
 if(!prepared.ok)return {state:'held',reason:String(prepared.reason||'Delivery validation failed').slice(0,160)};
 // Submit at most one new warehouse group per scheduled run.
 const order=prepared.orders.find(p=>!rows.some(row=>row.reference===p.orderNumber));
 if(!order)return {state:rows.every(r=>r.state==='verified')?'verified':'review'};
 const final=await stripe.checkout.sessions.retrieve(s.id);
 const finalPolicy=await businessSettings();
 const verified=await inspect(stripe,final);
 if(!autoCjEligible(final,finalPolicy)||verified.status!=='funding_method_required'||!verified.paymentVerified||simulationGate(final,verified,{...finalPolicy,funding_mode:'strict'}))return {state:'held'};
 const row={reference:order.orderNumber,origin:order.fromCountryCode};
 if(await ledger('claim',row)!==true)return {state:'already_claimed',reason:'Existing submission claim; reconcile only'};
 try{
  const payload={...order,...fixedRecipient,isSandbox:1,payType:3,remark:'SOUTHERN CART CO. SANDBOX TEST — NO SHIPMENT'};
  const d=await createCjSandboxOrder(payload);
  if(!safeId(d?.orderId)){await ledger('review',row);return {state:'review'};}
  if(await ledger('created',row,{p_id:d.orderId})!==true)return {state:'review'};
  return {state:await reconcile({...row,state:'created',cj_order_id:d.orderId})?'created_verified':'created',allClaimed:origins(s).every(origin=>origin===row.origin||rows.some(r=>r.origin===origin))};
 }catch(e){await ledger('review',row).catch(()=>{});return {state:'review',reason:e.cjCode?'CJ rejected or could not confirm submission (code '+String(e.cjCode).slice(0,20)+')':'Submission outcome uncertain; reconcile without resubmitting',allClaimed:origins(s).every(origin=>origin===row.origin||rows.some(r=>r.origin===origin))};}
}
