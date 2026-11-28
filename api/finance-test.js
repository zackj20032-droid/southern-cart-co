import Stripe from 'stripe';
import {businessSettings} from './_lib/business-settings.js';
import {requireAdminSession} from './_lib/admin.js';

const int=n=>Number.isSafeInteger(n)?n:null;
const parseCents=s=>typeof s==='string'&&/^\d{1,12}$/.test(s)?Number(s):null;
const asId=x=>typeof x==='string'?x:x?.id;
const usd=xs=>Array.isArray(xs)?xs.filter(x=>x.currency==='usd').reduce((n,x)=>n+x.amount,0):null;
const sum=(rows,key)=>rows.every(x=>Number.isSafeInteger(x[key]))?rows.reduce((n,x)=>n+x[key],0):null;
const cashFlow=tx=>tx&&typeof tx==='object'&&tx.currency==='usd'&&Number.isSafeInteger(tx.net)&&Number.isSafeInteger(tx.fee)?tx:null;

async function order(stripe,s){
 const base={ref:s.id.slice(-10),created:s.created,gross:int(s.amount_total),merchandise:int(s.amount_subtotal),shipping:int(s.total_details?.amount_shipping),tax:int(s.total_details?.amount_tax),quoteAt:null,cjProducts:null,cjFreight:null,refunds:null,pendingRefunds:null,fees:null,netReceipts:null,projectedContribution:null,estimatedFunding:null,hold:true,status:'verification_unavailable'};
 // Cost data is the original server-side checkout quote, not a CJ invoice.
 if(s.metadata?.cost_version==='1'){
  base.cjProducts=parseCents(s.metadata.cj_product_cents);
  base.cjFreight=parseCents(s.metadata.cj_freight_cents);
  base.quoteAt=s.metadata.cj_quote_at||null;
 }
 try{
  const pi=await stripe.paymentIntents.retrieve(asId(s.payment_intent),{expand:['latest_charge.balance_transaction']});
  const charge=pi.latest_charge;
  if(pi.livemode!==false||pi.currency!=='usd'||pi.status!=='succeeded'||!charge||typeof charge==='string'||!charge.paid||!charge.captured||pi.amount_received!==base.gross)return {...base,status:'payment_review'};
  const refunds=await stripe.refunds.list({charge:charge.id,limit:100,expand:['data.balance_transaction']});
  if(refunds.has_more)return {...base,status:'refund_history_incomplete'};
  const confirmed=refunds.data.filter(r=>r.status==='succeeded');
  base.refunds=confirmed.reduce((n,r)=>n+r.amount,0);
  base.pendingRefunds=refunds.data.filter(r=>['pending','requires_action'].includes(r.status)).reduce((n,r)=>n+r.amount,0);
  const tx=cashFlow(charge.balance_transaction);
  const refundTx=confirmed.map(r=>cashFlow(r.balance_transaction));
  if(tx&&refundTx.every(Boolean)){
   base.fees=tx.fee+refundTx.reduce((n,t)=>n+t.fee,0);
   base.netReceipts=tx.net+refundTx.reduce((n,t)=>n+t.net,0);
  }
  const refunded=base.refunds>=base.gross;
  const cancel=s.metadata?.sandbox_cancel_requested==='true';
  base.status=refunded?'refunded':base.pendingRefunds>0?'refund_pending':charge.disputed?'dispute_hold':base.refunds>0?'partial_refund_hold':cancel?'cancellation_hold':pi.review||charge.outcome?.risk_level!=='normal'?'risk_hold':s.metadata?.sandbox_manual_hold==='true'?'manual_hold':'paid';
  base.hold=base.status!=='paid';
  base.availableOn=tx?.available_on??null;
  base.balanceStatus=tx?.status??null;
  // No real CJ orders have been placed, even for simulated delivered orders.
  const cost=base.cjProducts!==null&&base.cjFreight!==null?base.cjProducts+base.cjFreight:null;
  if(base.status==='paid'||base.status==='manual_hold'){
   base.estimatedFunding=cost;
   if(base.netReceipts!==null&&base.tax!==null&&cost!==null)base.projectedContribution=base.netReceipts-base.tax-cost;
  }else if(refunded||cancel){base.estimatedFunding=0;}
  // Tax allocation on partial refunds is unknown; do not invent a reversal.
  base.taxReserve=refunded?0:base.tax;
  if(charge.disputed){base.netReceipts=null;base.fees=null;}
  return base;
 }catch{return base;}
}

export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||''))return res.status(503).json({error:'Finance sandbox disabled'});
 if(req.method!=='GET')return res.status(405).json({error:'GET required'});
 try{
  const {client}=await requireAdminSession(req);
  const policy=await businessSettings(client);
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia',maxNetworkRetries:1,timeout:10000});
  const [balance,page]=await Promise.all([stripe.balance.retrieve(),stripe.checkout.sessions.list({limit:100,status:'complete'})]);
  if(balance.livemode!==false)throw Error('Live balance refused');
  const carts=page.data.filter(s=>s.livemode===false&&s.currency==='usd'&&s.metadata?.kind==='cj_cart'&&s.status==='complete'&&s.payment_status==='paid'&&s.payment_intent);
  const rows=[];
  for(let i=0;i<Math.min(carts.length,20);i+=4)rows.push(...await Promise.all(carts.slice(i,i+4).map(s=>order(stripe,s))));
  const pending=usd(balance.pending),available=usd(balance.available);
  const outstanding=rows.filter(r=>['paid','manual_hold'].includes(r.status));
  const unknownFunding=outstanding.filter(r=>r.estimatedFunding===null).length;
  const unresolved=rows.filter(r=>!['paid','refunded','cancellation_hold'].includes(r.status)).length;
  const knownFunding=outstanding.reduce((n,r)=>n+(r.estimatedFunding??0),0);
  const reserve=sum(rows,'taxReserve');
  const pendingRefunds=sum(rows,'pendingRefunds');
  const truncated=page.has_more||carts.length>20;
  const eligible=rows.filter(r=>r.status==='paid'&&r.projectedContribution!==null);
  const projectedKnown=eligible.reduce((n,r)=>n+r.projectedContribution,0);
  const allKnown=!truncated&&!unknownFunding&&!unresolved&&reserve!==null&&pendingRefunds!==null&&available!==null;
  const contingency=rows.every(r=>Number.isSafeInteger(r.gross)&&Number.isSafeInteger(r.refunds))?rows.reduce((n,r)=>n+Math.ceil(Math.max(0,r.gross-r.refunds)*policy.refund_reserve_pct/100),0):null;
  const spendable=allKnown&&contingency!==null?Math.max(0,available-reserve-pendingRefunds-contingency):null;
  const fundingGap=spendable!==null?Math.max(0,knownFunding-spendable):null;
  return res.status(200).json({mode:'sandbox',scope:'Latest 20 completed USD CJ cart payments (from latest 100 completed Checkout sessions)',truncated,asOf:new Date().toISOString(),balance:{available,pending},summary:{orders:rows.length,gross:sum(rows,'gross'),merchandise:sum(rows,'merchandise'),shipping:sum(rows,'shipping'),taxCollected:sum(rows,'tax'),taxReserve:reserve,refunds:sum(rows,'refunds'),pendingRefunds,fees:sum(rows,'fees'),netReceipts:sum(rows,'netReceipts'),knownFunding,unknownFunding,unresolved,contingency,refundReservePct:policy.refund_reserve_pct,spendable,projectedKnown,projectedCount:eligible.length,outstandingCount:outstanding.length,fundingGap},rows});
 }catch(e){console.warn('Sandbox financial overview unavailable',{name:e.name,code:e.code});return res.status(e.status===401||e.status===403?e.status:502).json({error:e.status===401?'Sign in again.':e.status===403?'Administrator access required.':'Unable to retrieve verified sandbox financial data.'});}
}
