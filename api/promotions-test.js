import Stripe from 'stripe';
import {requireAdminSession} from './_lib/admin.js';
const allowed=()=>process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'&&/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'');
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(!allowed())return res.status(503).json({error:'Sandbox promotions disabled'});
 try{
  const {client}=await requireAdminSession(req);
  if(req.method==='POST'){
   const b=req.body||{},code=String(b.code||'').trim().toUpperCase();
   if(!/^[A-Z0-9_-]{3,24}$/.test(code)||!Number.isInteger(b.percent)||b.percent<1||b.percent>50||typeof b.active!=='boolean'||b.confirm!==true)return res.status(400).json({error:'Use a 3–24 character code and a 1–50% discount'});
   let expires=null;if(b.expires_at){const n=Date.parse(b.expires_at);if(!Number.isFinite(n))return res.status(400).json({error:'Invalid expiration'});expires=new Date(n).toISOString();}
   const {error}=await client.from('sandbox_promotions').upsert({code,percent:b.percent,active:b.active,expires_at:expires},{onConflict:'code'});
   if(error)return res.status(502).json({error:'Unable to save promotion'});
  }else if(req.method!=='GET')return res.status(405).json({error:'GET or POST required'});
  const {data,error}=await client.from('sandbox_promotions').select('*').order('created_at',{ascending:false}).limit(100);
  if(error)throw Error('Cannot retrieve promotions');
  return res.status(200).json({promotions:data||[]});
 }catch(e){return res.status(e.status||502).json({error:e.status?e.message:'Promotions unavailable'});}
}