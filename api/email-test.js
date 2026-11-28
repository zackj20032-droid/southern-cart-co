import {Resend} from 'resend';
import {createHash} from 'node:crypto';
import Stripe from 'stripe';
import {requireAdminSession} from './_lib/admin.js';

const events={
 order:['Order confirmation','Your order was received.'],
 payment:['Payment confirmation','Your payment was confirmed.'],
 processing:['Order processing','Your order is being prepared.'],
 shipped:['Shipment confirmation','Your order has shipped.'],
 delivered:['Delivery confirmation','Your order was delivered.'],
 refund:['Refund confirmation','Your refund was processed.'],
 cancellation:['Cancellation confirmation','Your order was placed on cancellation hold.']
};
const configured=()=>Boolean(process.env.RESEND_API_KEY&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(process.env.RESEND_TEST_TO||''));
const cash=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((n||0)/100);
const escape=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(process.env.VERCEL_ENV!=='preview'||process.env.STRIPE_CHECKOUT_TEST_ENABLED!=='true'||!/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||''))return res.status(503).json({error:'Email sandbox disabled'});
 try{
  const {user}=await requireAdminSession(req);
  if(req.method==='GET')return res.status(200).json({configured:configured(),templateConfigured:Boolean(process.env.RESEND_TEMPLATE_ID),types:Object.keys(events),mode:'test'});
  if(req.method!=='POST')return res.status(405).json({error:'GET or POST required'});
  if(!configured())return res.status(503).json({error:'Configure RESEND_API_KEY and RESEND_TEST_TO in preview first.'});
  const {type,sessionId}=req.body||{};
  if(!Object.hasOwn(events,type)||typeof sessionId!=='string'||!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))return res.status(400).json({error:'Choose a test order and notification type'});
  const stripe=new Stripe(process.env.STRIPE_SECRET_KEY,{apiVersion:'2026-03-25.dahlia'});
  const session=await stripe.checkout.sessions.retrieve(sessionId);
  if(session.livemode!==false||session.metadata?.owner!==user.id||session.metadata?.kind!=='cj_cart'||session.status!=='complete'||session.payment_status!=='paid')return res.status(403).json({error:'Verified test order required'});
  const key='resend_test_'+type;
  if(session.metadata?.[key])return res.status(200).json({id:session.metadata[key],duplicate:true,status:'previously_accepted'});
  const order=session.id.slice(-10);
  const [label,message]=events[type];
  const subject='[TEST] Southern Cart Co. — '+label;
  const text='Southern Cart Co.\nTEST NOTIFICATION — NOT A REAL ORDER UPDATE\n\n'+label+'\nExample message: '+message+'\nTest order: '+order+'\nOriginal test total: '+cash(session.amount_total)+'\nNo real payment, shipment or refund is being initiated by this email.';
  const html='<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#203528;padding:24px;border:1px solid #d9e1da"><h2>Southern Cart Co.</h2><p style="color:#9a5700;font-weight:bold">TEST NOTIFICATION — NOT A REAL ORDER UPDATE</p><h3>'+escape(label)+'</h3><p>Example message: '+escape(message)+'</p><p>Test order: '+escape(order)+'</p><p>Original test total: '+escape(cash(session.amount_total))+'</p><p>No real payment, shipment or refund is being initiated by this email.</p></div>';
  const template=process.env.RESEND_TEMPLATE_ID;
  const payload={from:'Southern Cart Co. <onboarding@resend.dev>',to:[process.env.RESEND_TEST_TO],subject,...(template?{template:{id:template,variables:{NOTICE_TYPE:label,NOTICE_MESSAGE:message,ORDER_REF:order,ORDER_TOTAL:cash(session.amount_total)}}}:{html,text})};
  const resend=new Resend(process.env.RESEND_API_KEY);
  const idempotencyKey='sc-test-email-v1-'+type+'-'+createHash('sha256').update(session.id).digest('hex');
  const {data,error}=await resend.emails.send(payload,{idempotencyKey});
  if(error||!data?.id){console.warn('Resend test email failed',{name:error?.name});return res.status(502).json({error:'Resend rejected the test email. Check the sending-only key, registered recipient and template settings in Resend.'});}
  // Persist the accepted ID beyond Resend's 24-hour dedupe window.
  try{await stripe.checkout.sessions.update(session.id,{metadata:{[key]:data.id}});}catch{console.warn('Test email accepted but Stripe receipt marker failed',{emailId:data.id});return res.status(200).json({id:data.id,status:'accepted',recordWarning:true});}
  console.info('Resend test email accepted',{emailId:data.id,type});
  return res.status(200).json({id:data.id,status:'accepted'});
 }catch(e){console.warn('Sandbox email request failed',{name:e.name});return res.status(e.status||502).json({error:'Unable to verify or send test email.'});}
}
