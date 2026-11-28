import {cj,parseVariants,freight,money} from './cj.js';
export async function quoteCart(client,items,zip,country='US'){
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
 const verified=[];
 const variants=new Map();
 for(const i of items){
   const p=products.find(x=>x.id===i.id),d=details.find(x=>x.product_id===i.id);
   if(!d?.pid||!d?.vid||!['CN','US'].includes(d.origin))reject('A product lacks verified variant or warehouse mapping',409);
   if(!variants.has(d.pid))variants.set(d.pid,parseVariants(await cj('/product/variant/query',{pid:d.pid})));
   const v=variants.get(d.pid).find(v=>v.vid===d.vid);
   if(!v)reject('A CJ variant is unavailable',409);
   verified.push({id:p.id,name:p.name,unitPrice:money(Number(p.price)),qty:i.qty,vid:v.vid,origin:d.origin});
 }
 const shippingGroups=await Promise.all([...new Set(verified.map(v=>v.origin))].map(async origin=>{
   const methods=await freight(verified.filter(v=>v.origin===origin).map(v=>({vid:v.vid,qty:v.qty})),String(zip),origin);
   if(!methods.length||!Number.isFinite(methods[0].price)||methods[0].price<=0)reject('No verified shipping rate',409);
   return {origin,selected:methods[0],alternatives:methods};
 }));
 const shipping=money(shippingGroups.reduce((s,g)=>s+g.selected.price,0));
 const subtotal=money(verified.reduce((s,v)=>s+v.unitPrice*v.qty,0));
 if(!Number.isFinite(shipping)||shipping<=0||!Number.isFinite(subtotal)||subtotal<=0)reject('Invalid quote',409);
 return {items:verified.map(({id,name,unitPrice,qty})=>({id,name,unitPrice,qty})),subtotal,shipping,estimatedBeforeTax:money(subtotal+shipping),shippingGroups,quotedAt:new Date().toISOString(),zip:String(zip),country,readyForPayment:false,taxStatus:'not_configured'};
}
