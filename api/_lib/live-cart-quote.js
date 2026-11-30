import {createClient} from '@supabase/supabase-js';
import {normalizeDestination,normalizeCart,retailCents} from './live-quote-rules.js';
import {cj,parseVariants,freight} from './cj.js';
const fail=(message,status=409)=>{throw Object.assign(new Error(message),{status})};
const cents=n=>{const x=Math.round(Number(n)*100);if(!Number.isSafeInteger(x)||x<=0||x>100000000)fail('Supplier quote unavailable');return x;};
export async function quoteLiveCart(db,items,destination,allowedCountries){
 const cart=normalizeCart(items),address=normalizeDestination(destination,allowedCountries);
 const ids=cart.map(x=>x.id);
 const [p,d]=await Promise.all([db.from('products').select('id,name,active').in('id',ids),db.from('product_supplier_details').select('product_id,pid,vid,origin').in('product_id',ids)]);
 if(p.error||d.error||p.data?.length!==ids.length||d.data?.length!==ids.length)fail('Catalog verification unavailable');
 const lines=[],variants=new Map(),stockGroups=new Map();
 for(const x of cart){
  const product=p.data.find(y=>y.id===x.id),supplier=d.data.find(y=>y.product_id===x.id);
  if(!product?.active||!supplier?.pid||!supplier?.vid||!['US','CN'].includes(supplier.origin))fail('Product unavailable');
  if(!variants.has(supplier.pid))variants.set(supplier.pid,parseVariants(await cj('/product/variant/query',{pid:supplier.pid})));
  const variant=variants.get(supplier.pid).find(y=>y.vid===supplier.vid);
  if(!variant)fail('Product variant unavailable');
  const key=supplier.origin+'|'+supplier.vid;
  const existing=stockGroups.get(key);
  stockGroups.set(key,{origin:supplier.origin,vid:supplier.vid,qty:(existing?.qty||0)+x.qty});
  const reference=await freight([{vid:supplier.vid,qty:1}],'40419',supplier.origin,'US');
  const unitCostCents=cents(variant.cost);
  lines.push({...x,name:product.name,origin:supplier.origin,pid:supplier.pid,vid:supplier.vid,unitCostCents,unitPriceCents:retailCents(unitCostCents,cents(reference[0].price))});
 }
 for(const x of stockGroups.values()){
  const raw=await cj('/product/stock/queryByVid',{vid:x.vid});
  const rows=Array.isArray(raw)?raw.filter(y=>y.countryCode===x.origin):[];
  if(!rows.length||!rows.every(y=>y.cjInventoryNum!==null&&y.cjInventoryNum!==undefined&&y.cjInventoryNum!==''&&Number.isSafeInteger(Number(y.cjInventoryNum))&&Number(y.cjInventoryNum)>=0)||rows.reduce((n,y)=>n+Number(y.cjInventoryNum),0)<x.qty)fail('Insufficient verified warehouse inventory');
 }
 const groups=[];
 for(const origin of new Set(lines.map(x=>x.origin))){
  const groupLines=[...stockGroups.values()].filter(x=>x.origin===origin);
  const options=await freight(groupLines,address.postal,origin,address.country);
  const selected=options[0];
  groups.push({origin,logisticName:selected.name,freightCents:cents(selected.price),estimatedDays:selected.days});
 }
 const subtotalCents=lines.reduce((n,x)=>n+x.unitPriceCents*x.qty,0);
 const shippingCents=groups.reduce((n,x)=>n+x.freightCents,0);
 const supplierCents=lines.reduce((n,x)=>n+x.unitCostCents*x.qty,shippingCents);
 if(![subtotalCents,shippingCents,supplierCents].every(x=>Number.isSafeInteger(x)&&x>0&&x<=100000000))fail('Quote exceeds supported limits');
 return {address,lines,groups,subtotalCents,shippingCents,supplierCents,quotedAt:new Date().toISOString()};
}
// Explicit public projection: never return supplier IDs, costs, wallet or wholesale data.
export function publicQuote(q){return {destination:q.address,items:q.lines.map(({id,name,qty,unitPriceCents})=>({id,name,qty,unitPriceCents})),subtotalCents:q.subtotalCents,shippingCents:q.shippingCents,estimatedBeforeTaxCents:q.subtotalCents+q.shippingCents,deliveryEstimates:q.groups.map(x=>({days:x.estimatedDays})),quotedAt:q.quotedAt,readyForPayment:false};}
