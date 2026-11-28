import {cjProgress} from './cj-progress.js';
import Stripe from 'stripe';
import {createClient} from '@supabase/supabase-js';
import {inspect,simulation} from '../fulfillment-test.js';
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='GET')return res.status(405).json({error:'GET required'});
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||''))return res.status(503).json({error:'Sandbox history disabled'});
 try{
  const jwt=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
  if(!jwt)return res.status(401).json({error:'Sign in required'});
  const client=createClient(process.env.VITE_SUPABASE_URL,process.env.VITE_SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error}=await client.auth.getUser(jwt);if(error||!user)return res.status(401).json({error:'Sign in again'});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia',timeout:10000,maxNetworkRetries:1});
  const page=await stripe.checkout.sessions.list({limit:100,status:'complete'});
  const own=page.data.filter(s=>s.livemode===false&&s.metadata?.owner===user.id&&s.metadata?.kind==='cj_cart'&&s.payment_status==='paid').slice(0,20);
  const orders=await Promise.all(own.map(async s=>{
   const base={ref:s.id.slice(-10),created:s.created,total:s.amount_total};
   try{const o=await inspect(stripe,s),sim=simulation(s,o),l=await stripe.checkout.sessions.listLineItems(s.id,{limit:100});
    const cj=cjProgress(s);
    const status=o.status==='refunded'?'Refunded':o.status==='refund_pending'?'Refund pending':o.status==='partially_refunded'?'Partially refunded':o.status==='cancellation_hold'?'Cancelled / held':cj?({'awaiting':'CJ sandbox — awaiting supplier confirmation','processing':'CJ sandbox — processing','shipped':'CJ sandbox — shipped','delivered':'CJ sandbox — delivered'}[cj.stage]):sim?.stage==='delivered'?'Simulated delivery':sim?.stage==='shipped'?'Simulated shipment':sim&&sim.stage!=='on_hold'?'Simulated processing':o.paymentVerified?'Payment received — awaiting fulfillment':'Payment verification pending';
    return {...base,status,tracking:cj?null:sim?.tracking||null,cjProgress:cj,refund:o.refundAmount||0,items:l.data.map(x=>({name:x.description,quantity:x.quantity,total:x.amount_total}))};
   }catch{return {...base,status:'Verification unavailable',items:[]};}
  }));
  return res.status(200).json({orders,limited:page.has_more||own.length===20});
 }catch{return res.status(502).json({error:'Order history unavailable'});}
}
