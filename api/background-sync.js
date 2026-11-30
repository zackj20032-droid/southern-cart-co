import Stripe from 'stripe';
import {timingSafeEqual,createHash} from 'node:crypto';
import {cj,parseVariants,freight,money} from './_lib/cj.js';
import {inspect,reconcile,startSimulation,notify,simulation} from './fulfillment-test.js';
import {businessSettings} from './_lib/business-settings.js';
import {recoverAbandoned} from './_lib/cart-recovery.js';
import {eligibleAddress,origins} from './_lib/cj-progress.js';
import {autoCjEligible,autoCjSandbox} from './_lib/cj-auto-sandbox.js';
import {emailState} from './_lib/order-notifications.js';
function allowed(req){
 const expected=process.env.SC_SANDBOX_WORKER_SECRET||'',actual=String(req.headers['x-sc-worker-secret']||'');
 return process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'&&/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')&&expected.length>=32&&Buffer.byteLength(actual)===Buffer.byteLength(expected)&&timingSafeEqual(Buffer.from(actual),Buffer.from(expected));
}
async function catalog(p,policy){
 const base={id:p.id,checkedAt:new Date().toISOString(),vid:p.vid,origin:p.origin,previousCost:p.cost==null?null:Number(p.cost),retail:Number(p.price)};
 try{
  if(!p.pid||!p.vid||!['CN','US'].includes(p.origin))return {...base,status:'not_mapped'};
  const variants=parseVariants(await cj('/product/variant/query',{pid:p.pid}));
  const v=variants.find(x=>x.vid===p.vid);
  if(!v)return {...base,status:'variant_unavailable'};
  const raw=await cj('/product/stock/queryByVid',{vid:p.vid});
  const rows=Array.isArray(raw)?raw.filter(x=>x.countryCode===p.origin):[];
  const stock=rows.length&&rows.every(x=>x.cjInventoryNum!=null&&Number.isSafeInteger(Number(x.cjInventoryNum))&&Number(x.cjInventoryNum)>=0)?rows.reduce((n,x)=>n+Number(x.cjInventoryNum),0):null;
  const base2={...base,latestCost:v.cost,stock,costChange:base.previousCost===null?null:money(v.cost-base.previousCost)};
  if(stock===null)return {...base2,status:'stock_unknown'};
  if(stock<=0)return {...base2,status:'out_of_stock'};
  try{
   const q=await freight([{vid:p.vid,qty:1}],'40419',p.origin);
   const shipping=q[0].price,landed=money(v.cost+shipping),recommended=money(landed*policy.retail_multiplier);
   return {...base2,status:'available',referenceZip:'40419',shipping,landed,recommended,multiplier:policy.retail_multiplier};
  }catch{return {...base2,status:'freight_unknown'};}
 }catch{return {...base,status:'check_failed'}}
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST'||!allowed(req))return res.status(403).json({error:'Forbidden'});
 try{
  const body=req.body||{};
  const policy=await businessSettings();
  if(body.kind==='catalog'){
   const rows=body.products;
   if(!Array.isArray(rows)||rows.length>1)return res.status(400).json({error:'Invalid catalog batch'});
   if(!policy.inventory_monitor)return res.status(200).json({worker:'sc-sandbox-v1',kind:'catalog',items:[],paused:true});
   const items=[];for(const p of rows)items.push(await catalog(p,policy));
   return res.status(200).json({worker:'sc-sandbox-v1',kind:'catalog',items});
  }
  if(body.kind!=='orders')return res.status(400).json({error:'Invalid worker task'});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia',maxNetworkRetries:1,timeout:10000});
  const page=await stripe.checkout.sessions.list({limit:50,status:'complete',created:{gte:Math.floor(Date.now()/1000)-7*86400}});
  const candidates=page.data.filter(s=>s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.metadata?.auto_email_v1==='true'&&s.payment_status==='paid');
  if(typeof body.diagnostic==='string'){
   if(!/^SC-[0-9a-f]{30}-(CN|US)$/.test(body.diagnostic))return res.status(400).json({error:'Invalid diagnostic reference'});
   const candidate=candidates.find(s=>eligibleAddress(s)&&body.diagnostic.startsWith('SC-'+createHash('sha256').update(s.id).digest('hex').slice(0,30)+'-'));
   const result=candidate?await autoCjSandbox(stripe,candidate,policy,body.jobNonce,body.diagnostic):{state:'diagnostic_missing'};
   console.info('CJ diagnostic outcome',result);
   return res.status(200).json({worker:'sc-sandbox-v1',kind:'orders',checked:candidate?1:0,accepted:0,pending:0,errors:result.state==='diagnostic_blocked'?1:0,candidates:candidates.length,cjSandbox:result});
  }
  let checked=0,accepted=0,pending=0,errors=0;
  const now=Math.floor(Date.now()/1000), started=Date.now();
  // Old archived test orders remain visible but cannot create new supplier submissions.
  const eligible=candidates.filter(s=>eligibleAddress(s)&&origins(s).length);
  const terminal=s=>origins(s).every(origin=>{try{return ['DELIVERED','CANCELLED','CLOSED','TRASH'].includes(JSON.parse(s.metadata?.['cj_status_'+origin]||'null')?.status)}catch{return false}});
  const ready=s=>Number(s.metadata?.cj_next_check||0)<=now;
  const newOrders=eligible.filter(s=>s.created>1795930851&&autoCjEligible(s,policy)&&!terminal(s)&&s.metadata?.cj_all_claimed!=='true'&&ready(s)).sort((a,b)=>b.created-a.created);
  let cjSandbox={state:'skipped'},statusSync={state:'skipped'};
  const candidate=newOrders[0];
  if(candidate){
   try{
    cjSandbox=await autoCjSandbox(stripe,candidate,policy,body.jobNonce);
    const claimed=cjSandbox.allClaimed===true;
    const retry=cjSandbox.state==='held'?300:120;
    await stripe.checkout.sessions.update(candidate.id,{metadata:{cj_queue_state:cjSandbox.state,cj_queue_reason:cjSandbox.reason||'',cj_next_check:String(now+retry),...(claimed?{cj_all_claimed:'true'}:{})}});
   }catch{
    cjSandbox={state:'review_required',reason:'Worker or ledger unavailable; no blind resubmission'};
    await stripe.checkout.sessions.update(candidate.id,{metadata:{cj_queue_state:cjSandbox.state,cj_queue_reason:cjSandbox.reason,cj_next_check:String(now+300)}}).catch(()=>{});
   }
   console.info('CJ submission outcome',{ref:candidate.id.slice(-10),...cjSandbox});
  }
  // Advance one verified, recent sandbox group per cycle, never a live CJ order.
  const advances=eligible.filter(s=>s.created>1795930851&&autoCjEligible(s,policy)&&s.id!==candidate?.id&&s.metadata?.cj_all_claimed==='true').flatMap(s=>origins(s).map(origin=>({s,origin}))).filter(({s,origin})=>{
   if(s.metadata?.['cj_step_hold_'+origin]){try{if(JSON.parse(s.metadata['cj_step_hold_'+origin]).phase!=='read')return false}catch{return false}}
   try{const v=JSON.parse(s.metadata?.['cj_status_'+origin]||'null');return ['CREATED','IN_CART','UNPAID','PENDING','PROCESSING','SHIPPED'].includes(v?.status)}catch{return false}
  });
  let lifecycle={state:'skipped'};
  if(advances.length&&Date.now()-started<15000){
   const {s,origin}=advances[Math.floor(now/300)%advances.length];
   const reference='SC-'+createHash('sha256').update(s.id).digest('hex').slice(0,30)+'-'+origin;
   try{lifecycle=await autoCjSandbox(stripe,s,policy,body.jobNonce,reference);console.info('CJ automatic sandbox lifecycle',{ref:s.id.slice(-10),...lifecycle});}catch{lifecycle={state:'review_required'}}
  }
  // Reconcile existing claims separately; delivered orders do not consume a status slot.
  const statusCandidates=eligible.filter(s=>s.id!==candidate?.id&&!terminal(s)&&(s.metadata?.cj_all_claimed==='true'||origins(s).some(origin=>s.metadata?.['cj_status_'+origin])||s.created<=1795930851));
  const statusCandidate=statusCandidates.length?statusCandidates[Math.floor(now/300)%statusCandidates.length]:null;
  if(statusCandidate&&Date.now()-started<20000){try{statusSync=await autoCjSandbox(stripe,statusCandidate,policy,body.jobNonce,null,true);if(statusSync.allClaimed)await stripe.checkout.sessions.update(statusCandidate.id,{metadata:{cj_all_claimed:'true'}});}catch{statusSync={state:'review_required'}}}

  // Bound each run. Rotate by minute bucket if many recent sandbox orders exist.
  const offset=candidates.length?Math.floor(Date.now()/300000)*3%candidates.length:0;
  const batch=[...candidates.slice(offset),...candidates.slice(0,offset)].slice(0,3);
  for(let s of batch){
   try{
    s=await reconcile(stripe,s);const o=await inspect(stripe,s);s=await startSimulation(stripe,s,o,policy);
    const before=emailState(s,o,simulation(s,o));s=await notify(stripe,s,o,policy);
    const after=emailState(s,o,simulation(s,o));checked++;accepted+=Math.max(0,after.accepted.length-before.accepted.length);pending+=policy.auto_emails?after.due.length:0;
   }catch{errors++;}
  }
  const recovery=await recoverAbandoned(stripe,policy).catch(()=>({checked:0,sent:0,errors:1}));
  return res.status(200).json({worker:'sc-sandbox-v1',kind:'orders',checked,accepted,pending,errors,candidates:candidates.length,recovery,cjSandbox,statusSync,lifecycle});
 }catch(e){console.warn('Sandbox worker failed',{name:e.name});return res.status(502).json({error:'Worker failed'});}
}
