import {createClient} from '@supabase/supabase-js';
import {quoteLiveCart,publicQuote} from './_lib/live-cart-quote.js';
import {productionGate} from './_lib/production-policy.js';
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 if(req.method!=='POST')return res.status(405).json({error:'POST required'});
 if(req.body?.action!=='quote')return res.status(503).json({error:productionGate().reason});
 // Read-only release preview. No production checkout or supplier mutations.
 if(process.env.VERCEL_ENV!=='preview'||process.env.SC_RELEASE_QUOTE_ENABLED!=='true')return res.status(503).json({error:'Release quote preview disabled'});
 const jwt=String(req.headers.authorization||'').replace(/^Bearer\s+/i,'');
 if(!jwt)return res.status(401).json({error:'Sign in required'});
 try{
 const url=process.env.VITE_SUPABASE_URL,anon=process.env.VITE_SUPABASE_ANON_KEY,service=process.env.SUPABASE_SERVICE_ROLE_KEY;
 if(!url||!anon||!service)return res.status(503).json({error:'Release database configuration missing'});
 const auth=createClient(url,anon,{auth:{persistSession:false,autoRefreshToken:false},global:{headers:{Authorization:'Bearer '+jwt}}});
 const {data:{user},error}=await auth.auth.getUser(jwt);
 if(error||!user||!user.email_confirmed_at||user.is_anonymous)return res.status(401).json({error:'Verified account required'});
 const role=await auth.from('staff_roles').select('role').eq('user_id',user.id).maybeSingle();
 if(role.error||role.data?.role!=='admin')return res.status(403).json({error:'Release testing restricted to administrators'});
 const countries=(process.env.SC_VERIFIED_DESTINATIONS||'').split(',').map(x=>x.trim()).filter(x=>/^[A-Z]{2}$/.test(x));
 const db=createClient(url,service,{auth:{persistSession:false,autoRefreshToken:false}});
 const q=await quoteLiveCart(db,req.body.items,req.body.destination,countries);
 return res.status(200).json(publicQuote(q));
 }catch(e){return res.status(e.status===400?400:e.status===409?409:502).json({error:e.status===400||e.status===409?e.message:'Unable to verify release quote'});}
}
