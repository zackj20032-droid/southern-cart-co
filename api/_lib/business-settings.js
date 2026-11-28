import {createClient} from '@supabase/supabase-js';
export async function businessSettings(client){
 const db=client||createClient(process.env.VITE_SUPABASE_URL,process.env.VITE_SUPABASE_ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.from('sandbox_business_settings').select('*').eq('id',1).single();
 if(error||!data)throw Object.assign(Error('Sandbox settings unavailable; automation held'),{status:503});
 return {...data,retail_multiplier:Number(data.retail_multiplier)};
}
export function validSettings(x){
 return x&&typeof x.retail_multiplier==='number'&&Number.isFinite(x.retail_multiplier)&&x.retail_multiplier>=1&&x.retail_multiplier<=10&&Math.abs(x.retail_multiplier*100-Math.round(x.retail_multiplier*100))<0.00001&&['auto_pricing','inventory_monitor','auto_simulation','auto_emails'].every(k=>typeof x[k]==='boolean')&&['virtual','strict'].includes(x.funding_mode)&&Number.isInteger(x.refund_reserve_pct)&&x.refund_reserve_pct>=0&&x.refund_reserve_pct<=100;
}
export function quotedCost(s){
 if(s.metadata?.cost_version!=='1')return null;
 const vals=['cj_product_cents','cj_freight_cents'].map(k=>s.metadata[k]);
 return vals.every(v=>typeof v==='string'&&/^\d{1,12}$/.test(v))?vals.reduce((n,v)=>n+Number(v),0):null;
}
export function simulationGate(s,o,settings,manual=false){
 if(!['awaiting_stripe_funds','funding_method_required'].includes(o.status))return 'Payment or order on hold';
 if(!manual&&!settings.auto_simulation)return 'Automatic simulation paused';
 if(settings.funding_mode==='strict'){
  if(o.status!=='funding_method_required')return 'Awaiting available Stripe funds';
  const cost=quotedCost(s);
  if(cost===null||!Number.isSafeInteger(o.net)||!Number.isSafeInteger(o.tax)||!Number.isSafeInteger(o.total))return 'Funding estimate incomplete';
  const reserve=Math.ceil(o.total*settings.refund_reserve_pct/100);
  if(o.net-o.tax-reserve<cost)return 'Insufficient net order funds after reserves';
 }
 return null;
}
