import releaseCheckout from './_lib/live-checkout-handler.js';
import Stripe from 'stripe';
import { createClient } from '@supabase/supabase-js';
import { quoteCart } from './_lib/cart-quote.js';
import { createHash } from 'node:crypto';

const countries = 'AG AI AW BB BL BM BQ BS BZ CR CW DM DO GD GL GP GT HN HT JM KN KY LC MF MQ MS NI PA PM PR SV SX TC TT VC VG CA MX US AR BO BR BV CL CO EC FK GF GS GY PE PY SR UY VE AD AL AT AX BA BE BG BY CH CZ DE DK EE ES FI FO FR GB GG GI GR HR HU IE IM IS IT JE LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS RU SE SI SJ SK SM UA VA AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW IO KE KM LR LS LY MA MG ML MZ NA NE NG RE RW SC SH SL SN SO SS ST SZ TD TF TG TN TZ UG YT ZA ZM ZW AE AF AM AZ BD BH BN BT CN CY GE HK ID IL IN IQ JO JP KG KH KR KW KZ LA LB LK MM MN MO MV MY NP OM PH PK QA SA SG TH TJ TL TM TR TW UZ VN YE AU CK FJ GU KI NC NR NU NZ PF PG PN SB TK TO TV VU WF WS'.split(' ');

const shippingOption = amount => ({ shipping_rate_data: { type: 'fixed_amount', display_name: 'CJ standard delivery', fixed_amount: { amount: Math.round(amount*100), currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010001' } });
const signature = quote => createHash('sha256').update(JSON.stringify(quote.items.map(i=>[i.id,i.qty,Math.round(i.unitPrice*100)]))).digest('hex');
const supplierSignature=q=>createHash('sha256').update(JSON.stringify(q.supplierLines)).digest('hex');
const bad = (message,status=400)=>Object.assign(Error(message),{status});
function readAddress(address) {
 const a=address||{};
 const zip=String(a.postal_code||'').trim().slice(0,5);
 if(a.country!=='US'||!/^\d{5}(?:-\d{4})?$/.test(String(a.postal_code||'').trim())||!a.line1||!a.city||!a.state)throw bad('Complete a valid US shipping address');
 return {zip,country:'US'};
}
export default async function handler(req, res) {
  if (req.method==='POST' && req.body?.action==='release_quote') { req.body={...req.body,action:'quote'}; return releaseCheckout(req,res); }
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST required' });
  if (process.env.STRIPE_CHECKOUT_TEST_ENABLED !== 'true' || process.env.VERCEL_ENV === 'production') {
    return res.status(503).json({ error: 'Checkout sandbox is disabled' });
  }
  const jwt = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return res.status(401).json({ error: 'Administrator sign-in required' });
  let client, userId;
  try {
    const url = process.env.VITE_SUPABASE_URL, anon = process.env.VITE_SUPABASE_ANON_KEY;
    if (!url || !anon) throw Error('Auth configuration missing');
    client = createClient(url, anon, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: 'Bearer ' + jwt } } });
    const { data: { user }, error } = await client.auth.getUser(jwt);
    if (error || !user) return res.status(401).json({ error: 'Session expired. Sign in again.' });
    const { data: role, error: roleError } = await client.from('staff_roles').select('role').eq('user_id', user.id).maybeSingle();
    if (roleError) return res.status(503).json({ error: 'Unable to verify administrator status' });
    if (role?.role !== 'admin') return res.status(403).json({ error: 'Administrator access required' });
    userId=user.id;
  } catch {
    return res.status(503).json({ error: 'Authentication unavailable' });
  }
  const key = process.env.STRIPE_SECRET_KEY || '';
  if (!/^(sk|rk)_test_/.test(key)) return res.status(503).json({ error: 'Configure a Stripe sandbox server key' });
  const price = process.env.STRIPE_TEST_PRICE_ID || 'price_...';
  if (!/^price_[A-Za-z0-9]+$/.test(price)) return res.status(503).json({ error: 'Configure STRIPE_TEST_PRICE_ID with a sandbox one-time Price ID' });
  let origin;
  try {
    const domain = new URL(process.env.DOMAIN || '');
    if (domain.protocol !== 'https:' && !(domain.protocol === 'http:' && ['localhost','127.0.0.1'].includes(domain.hostname))) throw Error('Invalid domain');
    origin = domain.origin;
  } catch { return res.status(503).json({ error: 'Configure DOMAIN with the preview site origin' }); }
  const stripe = new Stripe(key, { apiVersion: '2026-03-25.dahlia' });
  const body=req.body||{};
  try {
    if(body.action==='shipping'){
      const sessionId=String(body.sessionId||'');
      if(!/^cs_test_[A-Za-z0-9]+$/.test(sessionId))throw bad('Invalid sandbox session');
      const session=await stripe.checkout.sessions.retrieve(sessionId);
      if(session.livemode||session.status!=='open'||session.metadata?.owner!==userId||session.metadata?.kind!=='cj_cart')throw bad('Invalid or expired cart session',403);
      const {zip,country}=readAddress(body.address);
      const items=Object.keys(session.metadata).filter(k=>/^cart_\d+$/.test(k)).sort((a,b)=>Number(a.slice(5))-Number(b.slice(5))).map(k=>{const [id,qty]=session.metadata[k].split(':');return {id,qty:Number(qty)}});
      const q=await quoteCart(client,items,zip,country,session.metadata.promo_code||'');
      if(session.metadata.supplier_guard_v1==='true'&&supplierSignature(q)!==session.metadata.supplier_hash)throw bad('Supplier mapping changed. Reopen checkout.',409);
      if(signature(q)!==session.metadata.cart_hash)throw bad('Product price or availability changed. Close checkout and reopen it.',409);
      const amount=String(Math.round(q.shipping*100));
      const costSnapshot={cost_version:'1',cj_product_cents:String(q.supplierProductCents),cj_freight_cents:String(q.supplierFreightCents),cj_quote_at:q.quotedAt};
      const changed=session.metadata.shipping_cents!==amount||session.metadata.zip!==zip;
      await stripe.checkout.sessions.update(sessionId,{...(changed?{shipping_options:[shippingOption(q.shipping)]}:{}),metadata:{zip,shipping_cents:amount,...costSnapshot}});
      return res.status(200).json({shipping:q.shipping,subtotal:q.subtotal,zip,changed});
    }
    if(body.action==='quote'){
      const q=await quoteCart(client,body.items,body.zip,body.country||'US',body.promoCode||'');
      return res.status(200).json(q);
    }
    if(body.action!=='cart'&&body.action!=='sample')throw bad('Choose a checkout test');
    const isCart=body.action==='cart';
    const q=isCart?await quoteCart(client,body.items,body.zip,'US',body.promoCode||''):null;
    const metadata=isCart?{owner:userId,kind:'cj_cart',auto_email_v1:'true',supplier_guard_v1:'true',delivery_guard_v1:'true',cj_auto_v1:'true',supplier_hash:supplierSignature(q),promo_code:q.promotion?.code||'',discount_cents:String(Math.round(q.discount*100)),recovery_opt_in:body.recoveryOptIn===true?'true':'false',cost_version:'1',cj_product_cents:String(q.supplierProductCents),cj_freight_cents:String(q.supplierFreightCents),cj_quote_at:q.quotedAt,cart_hash:signature(q),zip:q.zip,shipping_cents:String(Math.round(q.shipping*100)),...Object.fromEntries(q.supplierLines.map((i,n)=>['cart_'+n,[i.id,i.qty,i.pid,i.vid,i.origin].join(':')]))}:{owner:userId,kind:'sample'};
    const params={
      ui_mode:'form',mode:'payment',billing_address_collection:'required',
      phone_number_collection:{enabled:isCart},automatic_tax:{enabled:true},submit_type:'auto',
      shipping_address_collection:{allowed_countries:isCart?['US']:countries},
      name_collection:{individual:{enabled:true,optional:true}},
      saved_payment_method_options:{payment_method_save:'enabled'},
      integration_identifier:'custom_embedded_web_0002',
      customer_creation:'always',return_url:origin+'/?stripe_test_return=1',
      metadata,
      line_items:isCart?q.items.map(i=>({quantity:i.qty,price_data:{currency:'usd',unit_amount:Math.round(i.unitPrice*100),tax_behavior:'exclusive',product_data:{name:i.name}}})):[{price,quantity:1}],
      ...(isCart?{expires_at:Math.floor(Date.now()/1000)+2100,payment_method_types:['card'],shipping_options:[shippingOption(q.shipping)]}:{})
    };
    const session=await stripe.checkout.sessions.create(params);
    if(!session.client_secret||session.livemode!==false)throw bad('Sandbox session unavailable',502);
    return res.status(200).json({client_secret:session.client_secret,session_id:session.id,quote:q});
  }catch(error){
    console.error('Stripe sandbox session failed',{type:error.type,code:error.code,param:error.param,requestId:error.requestId,status:error.status});
    const status=error.status>=400&&error.status<500?error.status:502;
    const message=error.status?error.message:!process.env.CJ_API_KEY&&body.action!=='sample'?'CJ shipping key is missing from this preview.':body.action==='shipping'||body.action==='cart'?'Unable to verify CJ shipping or create the checkout. No payment should be attempted.':'Stripe could not create a test session. Check Stripe Workbench.';
    return res.status(status).json({error:message});
  }
}
