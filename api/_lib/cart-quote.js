import {businessSettings} from './business-settings.js';
import {cj,parseVariants,freight,money} from './cj.js';
export async function quoteCart(client,items,zip,country='US',promoCode=''){
 const reject=(message,status=400)=>{throw Object.assign(Error(message),{status})};
 if(country!=='US'||!/^\d{5}$/.test(String(zip||'')))reject('Enter a valid US five-digit delivery ZIP');
 if(!Array.isArray(items)||items.length<1||items.length>20)reject('Cart must contain 1–20 item lines');
 if(items.some(i=>!i||typeof i.id!=='string'||!/^[0-9a-f-]{36}$/i.test(i.id)||!Number.isInteger(i.qty)||i.qty<1||i.qty>20))reject('Invalid cart item or quantity');
 const ids=[...new Set(items.map(i=>i.id))];
 if(ids.length!==items.length)reject('Duplicate cart lines');
 const [{data:products,error:pe},{data:details,error:de}]=await Promise.all([
   client.from('products').select('id,name,price,active').in('id',ids),
   client.from('product_supplier_details').select('product_id,pid,vid,origin').in('product_id',ids)
 ]);
 if(pe||!products||products.length!==ids.length||products.some(p=>!p.active||!Number.isFinite(Number(p.price))||Number(p.price)<=0))reject('A product is unavailable or has an invalid price',409);
 if(de||!details||details.length!==ids.length)reject('A product lacks verified CJ variant mapping',409);
 const policy=process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'?await businessSettings(client):null;
 const verified=[];
 const variants=new Map();
 for(const i of items){
   const p=products.find(x=>x.id===i.id),d=details.find(x=>x.product_id===i.id);
   if(!d?.pid||!d?.vid||!['CN','US'].includes(d.origin))reject('A product lacks verified variant or warehouse mapping',409);
   if(!variants.has(d.pid))variants.set(d.pid,parseVariants(await cj('/product/variant/query',{pid:d.pid})));
   const v=variants.get(d.pid).find(v=>v.vid===d.vid);
   if(!v)reject('A CJ variant is unavailable',409);
   let unitPrice=money(Number(p.price));
   if(process.env.VERCEL_ENV==='preview'&&process.env.STRIPE_CHECKOUT_TEST_ENABLED==='true'){
    // Check actual CJ-managed inventory at checkout, not factory inventory or cached stock.
    const raw=await cj('/product/stock/queryByVid',{vid:v.vid});
    const rows=Array.isArray(raw)?raw.filter(x=>x.countryCode===d.origin):[];
    if(!rows.length||!rows.every(x=>x.cjInventoryNum!=null&&Number.isSafeInteger(Number(x.cjInventoryNum))&&Number(x.cjInventoryNum)>=0))reject('CJ warehouse stock cannot be verified. Try again later.',409);
    const stock=rows.reduce((n,x)=>n+Number(x.cjInventoryNum),0);
    if(stock<i.qty)reject('Not enough verified CJ warehouse stock for '+p.name,409);
    // Preview-only price. Never change the shared catalog or use destination-dependent item pricing.
    // Reference freight is for one unit to ZIP 40419, matching the original pricing strategy.
    if(policy.auto_pricing){
    const {data:snapshot}=await client.from('sandbox_sync_catalog').select('checked_at,snapshot').eq('product_id',p.id).maybeSingle();
    const snap=snapshot?.snapshot;
    if(snapshot&&Date.now()-Date.parse(snapshot.checked_at)<3600000&&snap?.vid===v.vid&&snap?.origin===d.origin&&snap?.referenceZip==='40419'&&snap?.status==='available'&&snap?.latestCost===v.cost&&snap?.multiplier===policy.retail_multiplier&&Number.isFinite(snap.recommended)&&snap.recommended>0){
     unitPrice=money(snap.recommended);
    }else{
     const ref=await freight([{vid:v.vid,qty:1}],'40419',d.origin);
     unitPrice=money(money(v.cost+ref[0].price)*policy.retail_multiplier);
    }
    if(!Number.isFinite(unitPrice)||unitPrice<=0)reject('Supplier pricing could not be verified',409);
    }
   }
   verified.push({id:p.id,name:p.name,unitPrice,qty:i.qty,vid:v.vid,pid:d.pid,origin:d.origin,supplierUnitCost:v.cost});
 }
 const shippingGroups=await Promise.all([...new Set(verified.map(v=>v.origin))].map(async origin=>{
   const methods=await freight(verified.filter(v=>v.origin===origin).map(v=>({vid:v.vid,qty:v.qty})),String(zip),origin);
   if(!methods.length||!Number.isFinite(methods[0].price)||methods[0].price<=0)reject('No verified shipping rate',409);
   return {origin,selected:methods[0],alternatives:methods};
 }));
 const shipping=money(shippingGroups.reduce((s,g)=>s+g.selected.price,0));
 const originalSubtotal=money(verified.reduce((s,v)=>s+v.unitPrice*v.qty,0));
 let promotion=null;
 if(promoCode){
  const code=String(promoCode).trim().toUpperCase();
  if(!/^[A-Z0-9_-]{3,24}$/.test(code))reject('Invalid promotion code');
  const {data,error}=await client.from('sandbox_promotions').select('code,percent,active,expires_at').eq('code',code).maybeSingle();
  if(error||!data?.active||(data.expires_at&&Date.parse(data.expires_at)<=Date.now()))reject('Promotion is unavailable or expired',409);
  promotion={code,percent:data.percent};
  for(const v of verified)v.unitPrice=money(v.unitPrice*(100-data.percent)/100);
 }
 const subtotal=money(verified.reduce((s,v)=>s+v.unitPrice*v.qty,0));
 if(!Number.isFinite(shipping)||shipping<=0||!Number.isFinite(subtotal)||subtotal<=0)reject('Invalid quote',409);
 const supplierProductCents=verified.reduce((n,v)=>n+Math.round(v.supplierUnitCost*100)*v.qty,0);
 if(Math.round((subtotal+shipping)*100)<=supplierProductCents+Math.round(shipping*100))reject('Price or discount does not cover the quoted supplier cost',409);
 return {promotion,originalSubtotal,discount:money(originalSubtotal-subtotal),supplierLines:verified.map(({id,pid,vid,origin,qty})=>({id,pid,vid,origin,qty})),supplierProductCents,supplierFreightCents:Math.round(shipping*100),items:verified.map(({id,name,unitPrice,qty})=>({id,name,unitPrice,qty})),subtotal,shipping,estimatedBeforeTax:money(subtotal+shipping),shippingGroups,quotedAt:new Date().toISOString(),zip:String(zip),country,readyForPayment:false,taxStatus:'not_configured'};
}
