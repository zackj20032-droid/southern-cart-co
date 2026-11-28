import {cjProgress} from './cj-progress.js';
import {Resend} from 'resend';
import {createHash} from 'node:crypto';

export const notificationTypes=['order','payment','processing','shipped','delivered','cancellation','refund'];
const eligible=s=>process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'&&/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')&&s.livemode===false&&s.metadata?.kind==='cj_cart'&&s.metadata?.auto_email_v1==='true'&&s.status==='complete'&&s.payment_status==='paid';
const configured=()=>Boolean(process.env.RESEND_API_KEY&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.RESEND_TEST_TO||''));
const cash=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100);
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const supplierStage=(s,t)=>Boolean(cjProgress(s)&&['processing','shipped','delivered'].includes(t));
const key=(s,t)=>(supplierStage(s,t)?'resend_cj_':'resend_auto_')+t;
const good=['awaiting_stripe_funds','funding_method_required'];
function due(s,o,sim){
 if(!eligible(s)||!o.paymentVerified)return [];
 const t=[];
 const cj=cjProgress(s);if(cj)sim={stage:cj.stage};
 // Do not replay obsolete shipping or payment notices after a refund or cancellation.
 if(o.status==='refunded')t.push('refund');
 else if(o.status==='cancellation_hold')t.push('cancellation');
 else if(good.includes(o.status)){
  t.push('order','payment');
  if(['processing','shipped','delivered'].includes(sim?.stage))t.push('processing');
  if(['shipped','delivered'].includes(sim?.stage)&&(!cj||cj.groups.every(g=>g.tracking)))t.push('shipped');
  if(sim?.stage==='delivered')t.push('delivered');
 }
 return t.filter(x=>!s.metadata?.[key(s,x)]);
}
export function emailState(s,o,sim){
 return {enabled:eligible(s),configured:configured(),due:due(s,o,sim),accepted:notificationTypes.filter(t=>s.metadata?.[key(s,t)])};
}
export async function sendDueEmails(stripe,s,o,sim){
 if(!configured())return s;
 const planned=due(s,o,sim);
 if(!planned.length)return s;
 const resend=new Resend(process.env.RESEND_API_KEY);
 const order=s.id.slice(-10);
 const track='SIM-TRACK-'+createHash('sha256').update(s.id).digest('hex').slice(0,16).toUpperCase();
 const cj=cjProgress(s);
 const cjTrack=cj?.groups.map(g=>g.tracking).filter(Boolean).join(', ')||'';
 const content={
  order:['Order confirmation','Your sandbox order was registered.'],
  payment:['Payment confirmation','Stripe confirmed the sandbox payment. Original total: '+cash(s.amount_total)+'.'],
  processing:['Order processing',cj?'CJ sandbox confirmed processing for all supplier groups.':'Your simulated supplier order entered processing.'],
  shipped:['Shipment confirmation',cj?'CJ sandbox confirmed shipment. Test tracking: '+cjTrack+'.':'Your simulated shipment was marked shipped. Fictional tracking: '+track+'.'],
  delivered:['Delivery confirmation',cj?'CJ sandbox confirmed delivery for all supplier groups. No physical shipment occurred.':'Your simulated shipment reached the delivered stage.'],
  cancellation:['Cancellation confirmation','Your simulated fulfillment was placed on cancellation hold. This does not itself issue a refund.'],
  refund:['Refund confirmation','Stripe confirmed a full sandbox refund of '+cash(s.amount_total)+'.']
 };
 // Limit work per request. Dashboard reconciliation retries unsent notifications.
 for(const type of planned.slice(0,2)){
  try{
   const [label,message]=content[type];
   const title='[TEST] Southern Cart Co. — '+label;
   const text='Southern Cart Co.\nAUTOMATED SANDBOX NOTICE — NO REAL PURCHASE OR SHIPMENT\n\n'+message+'\nTest order: '+order+'\nOriginal test total: '+cash(s.amount_total);
   const html='<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#203528;padding:24px;border:1px solid #d9e1da"><h2>Southern Cart Co.</h2><p style="color:#9a5700;font-weight:bold">AUTOMATED SANDBOX NOTICE — NO REAL PURCHASE OR SHIPMENT</p><h3>'+escape(label)+'</h3><p>'+escape(message)+'</p><p>Test order: '+escape(order)+'</p><p>Original test total: '+escape(cash(s.amount_total))+'</p></div>';
   const {data,error}=await resend.emails.send({from:'Southern Cart Co. <onboarding@resend.dev>',to:[process.env.RESEND_TEST_TO],subject:title,text,html},{idempotencyKey:'sc-auto-email-v1-'+(supplierStage(s,type)?'cj-':'')+type+'-'+createHash('sha256').update(s.id).digest('hex')});
   if(error||!data?.id){console.warn('Automatic sandbox email not accepted',{type,name:error?.name});break;}
   s=await stripe.checkout.sessions.update(s.id,{metadata:{[key(s,type)]:data.id}});
   console.info('Automatic sandbox email accepted',{type,emailId:data.id});
  }catch(e){console.warn('Automatic sandbox email needs reconciliation',{type,name:e.name});break;}
 }
 return s;
}
