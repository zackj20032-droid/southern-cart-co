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
  const {client}=await requireAdminSession(req);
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
