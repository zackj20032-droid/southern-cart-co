import Stripe from 'stripe';
import {cj} from './_lib/cj.js';
import {quotedCost} from './_lib/business-settings.js';
import {origins,eligibleAddress} from './_lib/cj-progress.js';
import cjSandbox from './_lib/cj-sandbox-handler.js';
import promotions from './_lib/promotions-handler.js';
import customerOrders from './_lib/customer-orders-handler.js';
import {requireAdminSession} from './_lib/admin.js';
import {businessSettings,validSettings} from './_lib/business-settings.js';
const fields=['retail_multiplier','auto_pricing','inventory_monitor','auto_simulation','auto_emails','funding_mode','refund_reserve_pct'];
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||''))return res.status(503).json({error:'Sandbox controls disabled'});
 if(req.query?.view==='cj-sandbox')return cjSandbox(req,res);
 if(req.query?.view==='promotions')return promotions(req,res);
 if(req.query?.view==='my-orders')return customerOrders(req,res);
 try{
  const {client,user}=await requireAdminSession(req);
  if(req.query?.view==='wallet'){
   if(req.method!=='GET')return res.status(405).json({error:'GET required'});
   const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia',maxNetworkRetries:1,timeout:10000});
   const [balance,page]=await Promise.all([cj('/shopping/pay/getBalance').catch(()=>null),stripe.checkout.sessions.list({limit:100,status:'complete',created:{gte:1795930852}})]);
   const cents=x=>x!==null&&x!==undefined&&x!==''&&Number.isFinite(Number(x))&&Number(x)>=0?Math.round(Number(x)*100):null;
   const amount=cents(balance?.amount);
   const items=page.data.filter(s=>s.livemode===false&&s.payment_status==='paid'&&s.metadata?.owner===user.id&&s.metadata?.kind==='cj_cart'&&eligibleAddress(s)).map(s=>{
    const groups=origins(s).map(origin=>{let status='AWAITING_VERIFICATION';try{status=JSON.parse(s.metadata?.['cj_status_'+origin]||'null')?.status||status}catch{}return {origin,status,hold:Boolean(s.metadata?.['cj_step_hold_'+origin])}});
    const outstanding=!groups.length||groups.some(g=>!['PENDING','PROCESSING','UNSHIPPED','SHIPPED','DELIVERED','CANCELLED','CLOSED','TRASH'].includes(g.status));
    return {ref:s.id.slice(-10),cost:quotedCost(s),groups,outstanding,queue:s.metadata?.cj_queue_state||null};
   }).filter(x=>x.outstanding);
   const estimated=items.reduce((n,x)=>n+(x.cost||0),0);
   return res.json({balance:amount,checkedAt:new Date().toISOString(),estimated,unknownCosts:items.filter(x=>x.cost===null).length,orders:items,truncated:page.has_more,realPaymentsEnabled:false,deposit:null});
  }
  if(req.method==='POST'){
   const input=req.body?.settings;
   if(!validSettings(input)||req.body?.confirm!==true)return res.status(400).json({error:'Invalid settings or confirmation missing'});
   const patch=Object.fromEntries(fields.map(k=>[k,input[k]]));
   const {data,error}=await client.from('sandbox_business_settings').update(patch).eq('id',1).select('*').single();
   if(error||!data)return res.status(503).json({error:'Unable to save settings'});
  }else if(req.method!=='GET')return res.status(405).json({error:'GET or POST required'});
  const [settings,audit]=await Promise.all([businessSettings(client),client.from('sandbox_control_audit').select('id,created_at,actor,action,order_ref,detail').order('id',{ascending:false}).limit(30)]);
  if(audit.error)throw Error('Audit unavailable');
  return res.status(200).json({settings,audit:audit.data||[],realSupplierPaymentsEnabled:false});
 }catch(e){return res.status(e.status||502).json({error:e.status===401?'Sign in again':e.status===403?'Administrator access required':'Sandbox business controls unavailable'});}
}
