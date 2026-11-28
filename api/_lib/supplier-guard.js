import {cj,parseVariants,freight} from './cj.js';
import {quotedCost} from './business-settings.js';

// Read-only verification. No CJ order, wallet or payment endpoints.
export async function checkSupplier(s){
 if(s.metadata?.supplier_guard_v1!=='true')return {ok:false,reason:'Original supplier mapping missing'};
 const keys=Object.keys(s.metadata||{}).filter(k=>/^cart_\d+$/.test(k));
 const lines=keys.map(k=>{const [id,qty,pid,vid,origin]=s.metadata[k].split(':');return {id,qty:Number(qty),pid,vid,origin}});
 if(!lines.length||lines.length>20||lines.some(x=>!x.pid||!x.vid||!['US','CN'].includes(x.origin)||!Number.isSafeInteger(x.qty)||x.qty<1||x.qty>20)||!/^\d{5}$/.test(s.metadata.zip||'')||quotedCost(s)===null)return {ok:false,reason:'Supplier snapshot incomplete'};
 try{
  const variants=new Map(),stockGroups=new Map();
  let products=0;
  for(const x of lines){
   if(!variants.has(x.pid))variants.set(x.pid,parseVariants(await cj('/product/variant/query',{pid:x.pid})));
   const v=variants.get(x.pid).find(v=>v.vid===x.vid);
   if(!v||!Number.isFinite(v.cost)||v.cost<0)return {ok:false,reason:'Supplier variant unavailable'};
   products+=Math.round(v.cost*100)*x.qty;
   const key=x.vid+'|'+x.origin;
   const existing=stockGroups.get(key);
   stockGroups.set(key,{...x,qty:(existing?.qty||0)+x.qty});
  }
  for(const x of stockGroups.values()){
   const raw=await cj('/product/stock/queryByVid',{vid:x.vid});
   const rows=Array.isArray(raw)?raw.filter(r=>r.countryCode===x.origin):[];
   if(!rows.length||!rows.every(r=>r.cjInventoryNum!=null&&Number.isSafeInteger(Number(r.cjInventoryNum))&&Number(r.cjInventoryNum)>=0)||rows.reduce((n,r)=>n+Number(r.cjInventoryNum),0)<x.qty)return {ok:false,reason:'CJ stock insufficient or unverified'};
  }
  let shipping=0;const groups=[];
  for(const origin of new Set(lines.map(x=>x.origin))){
   const items=[...stockGroups.values()].filter(x=>x.origin===origin).map(x=>({vid:x.vid,qty:x.qty}));
   const q=await freight(items,s.metadata.zip,origin);
   if(!q.length||!Number.isFinite(q[0].price)||q[0].price<=0)return {ok:false,reason:'CJ freight unavailable'};
   shipping+=Math.round(q[0].price*100);
   groups.push({origin,logisticName:q[0].name,items});
  }
  if(products>Number(s.metadata.cj_product_cents)||shipping>Number(s.metadata.cj_freight_cents))return {ok:false,reason:'Supplier costs increased after checkout',products,shipping};
  return {ok:true,reason:'Current CJ stock and cost verified',products,shipping,groups};
 }catch{return {ok:false,reason:'CJ verification unavailable'};}
}
